// backend/src/media/align-words.service.ts
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseService } from '../database/database.service';
import { FfmpegService } from '../ffmpeg/ffmpeg.service';
import { CrucibleTranscriptionService } from '../crucible/asr/crucible-transcription.service';
import { planAlignWindows, stretchOf } from '../crucible/asr/crucible-align';
import { qwenLanguage } from '../crucible/asr/asr-models';
import { parseSrtSegments } from '../search/transcript-moments';
import type { TaskResult } from '../common/interfaces/task.interface';
import { MediaEventService } from './media-event.service';
import { TranscriptionUnavailableError, isTranscriptionRetryable, type WhisperRoute } from './whisper.service';

/** The Socket.IO event a video's stored words changing goes out as (DatabaseService.onTranscriptWordsChanged). */
export const TRANSCRIPT_WORDS_CHANGED_EVENT = 'transcript-words-changed';

/**
 * ALIGN WORDS: words with their times for a video transcribed before words
 * were kept (database/transcript-words.ts), placed by Crucible's `align` job
 * over the transcript's own text (crucible/asr/crucible-align.ts).
 *
 * The `align-words` queue task's body. It runs on the GPU lane of the server
 * the align venue rule chose (crucible-lanes placeAlignWords), reserved by its
 * align submit as a transcription is by its asr submit. Crucible not there is
 * not a failure: the task parks (the error is rethrown for the queue), and the
 * words are never placed any other way.
 *
 * The run: the transcript's SRT cut into windows at cue boundaries, each
 * window's audio cut here with the app's ffmpeg (16 kHz mono FLAC, padded),
 * one align job over them all, then every window's words stored at once in
 * the library the task started in, and only if the transcript is still the
 * one they were placed from. A failed window fails the task by its stretch;
 * no partial words are kept. The cut audio is removed whatever happens.
 *
 * Also the one bridge that tells the renderer a video's words changed: every
 * store or removal (a transcription, an alignment, a deleted transcript) goes
 * out as {@link TRANSCRIPT_WORDS_CHANGED_EVENT} with `{videoId, wordCount, source}`.
 */
@Injectable()
export class AlignWordsService implements OnModuleInit {
  private readonly logger = new Logger(AlignWordsService.name);

  constructor(
    private readonly databaseService: DatabaseService,
    private readonly ffmpegService: FfmpegService,
    private readonly crucible: CrucibleTranscriptionService,
    private readonly eventService: MediaEventService,
  ) {}

  onModuleInit(): void {
    this.databaseService.onTranscriptWordsChanged((change) => this.eventService.emitEvent(TRANSCRIPT_WORDS_CHANGED_EVENT, change));
  }

  /**
   * Align the words of `videoId`'s transcript on the server `route` names (the
   * queue's placement), or where the align venue rule puts it now. Resolves
   * with the task's result; REJECTS only with what the queue parks on
   * (isTranscriptionRetryable): a busy card, a server that stopped answering.
   */
  async alignWords(videoId: string, jobId: string, route?: WhisperRoute): Promise<TaskResult> {
    const progress = (percent: number, message: string): void => this.eventService.emitTaskProgress(jobId, 'align-words', percent, message);
    let tempDir: string | null = null;
    try {
      if (route === undefined) {
        const decided = await this.crucible.alignRoute();
        if (decided.kind === 'none') throw new TranscriptionUnavailableError(decided.reason);
        route = { kind: 'crucible', server: decided.server, model: decided.model };
      }
      const signal = route.signal;
      // The library this video is in now: the words are stored there, whichever is open when they land.
      const dbPath = this.databaseService.getCurrentDbPath();
      if (dbPath === null) throw new Error('No library is open.');
      const video = this.databaseService.getVideoById(videoId);
      if (!video) throw new Error(`Video not found: ${videoId}`);
      const videoPath = video.current_path as string;
      if (!videoPath || !fs.existsSync(videoPath)) throw new Error(`The video file is missing: ${videoPath || videoId}`);
      const transcript = this.databaseService.getTranscript(videoId);
      const srt = transcript?.srt_format ?? null;
      if (!transcript || !srt) throw new Error('This video has no transcript to align. Transcribe it first.');
      const language = qwenLanguage(transcript.language, "Qwen3's aligner places words in");
      const plans = planAlignWindows(parseSrtSegments(srt));
      if (plans.length === 0) throw new Error('The transcript has no text to align.');

      progress(0, 'Cutting the audio...');
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefcase-align-'));
      const windows: Array<{ plan: (typeof plans)[number]; file: string }> = [];
      for (const plan of plans) {
        const file = path.join(tempDir, `${plan.index}.flac`);
        try {
          await this.ffmpegService.extractAudioWindow(videoPath, plan.audioStart, plan.audioEnd - plan.audioStart, file, signal);
        } catch (err) {
          throw new Error(`The audio of ${stretchOf(plan.cueStart, plan.cueEnd)} could not be cut: ${(err as Error)?.message ?? err}`);
        }
        windows.push({ plan, file });
        progress(Math.round(((plan.index + 1) / plans.length) * 9), `Cutting the audio... ${plan.index + 1} of ${plans.length} stretches`);
      }

      const outcome = await this.crucible.align({
        server: route.server,
        model: route.model,
        language,
        windows,
        localId: jobId,
        ...(signal === undefined ? {} : { signal }),
        onProgress: progress,
      });

      progress(95, 'Saving the words...');
      this.databaseService.saveTranscriptWordsAt(
        dbPath,
        videoId,
        outcome.words.map((w) => ({ start: w.start, end: w.end, text: w.word })),
        'align',
        outcome.model,
        srt,
      );
      this.logger.log(`[${jobId}] Stored ${outcome.words.length} aligned word(s) for video ${videoId}`);
      progress(100, `Aligned ${outcome.words.length} words`);
      return { success: true, data: { wordCount: outcome.words.length } };
    } catch (error) {
      // The queue's to act on, not a failure: the task PARKS until Crucible can take it.
      if (isTranscriptionRetryable(error)) throw error;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`[${jobId}] Aligning the words of ${videoId} failed: ${message}`);
      return { success: false, error: message };
    } finally {
      if (tempDir !== null) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (err) {
          this.logger.warn(`[${jobId}] The cut audio at ${tempDir} could not be removed: ${(err as Error)?.message ?? err}`);
        }
      }
    }
  }
}
