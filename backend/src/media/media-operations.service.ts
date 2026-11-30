// Atomic media operations service - each operation is standalone and emits progress

// Through Crucible, keys are the serving server's (Settings › AI): no local key is required.
import { Injectable, Logger } from '@nestjs/common';
import { MediaEventService } from './media-event.service';
import { WaveformService } from '../database/waveform.service';
import { wordSnapperFor } from '../analysis/word-snap-audio';
import { MediaProcessingService } from './media-processing.service';
import { WhisperService, isTranscriptionRetryable, type WhisperRoute } from './whisper.service';
import { DownloaderService } from '../downloader/downloader.service';
import { FileScannerService } from '../database/file-scanner.service';
import { DatabaseService, type VideoRecord } from '../database/database.service';
import { buildAsrContext, titleFromFilename } from '../crucible/asr/asr-context';
import { AIAnalysisService, usableStoredChapters, type Chapter } from '../analysis/ai-analysis.service';
import {
  AnalysisPart,
  AnalysisRange,
  describeParts,
  formatHms,
  resolveAnalysisParts,
  resolveAnalysisRange,
} from '../analysis/analysis-parts';
import { mergeAnalysisReport } from '../analysis/analysis-report';
import { parseProviderModel } from '../analysis/model-utils';
import { isCancellation } from '../analysis/cancellation';
import { SharedConfigService } from '../config/shared-config.service';
import { FfmpegService, DEFAULT_LOUDNESS_TARGET } from '../ffmpeg/ffmpeg.service';
import { ThumbnailService } from '../database/thumbnail.service';
import { WebArchiveService } from '../web-archive/web-archive.service';
import {
  GetInfoResult,
  DownloadResult,
  ImportResult,
  FixAspectRatioResult,
  NormalizeAudioResult,
  ProcessVideoResult,
  TranscribeResult,
  AnalyzeResult,
} from '../common/interfaces/task.interface';
import * as fs from 'fs';
import * as path from 'path';
import { chapterPlace, leafChapterRows } from '../database/chapter-outline';

@Injectable()
export class MediaOperationsService {
  private readonly logger = new Logger(MediaOperationsService.name);

  constructor(
    private readonly downloaderService: DownloaderService,
    private readonly fileScannerService: FileScannerService,
    private readonly databaseService: DatabaseService,
    private readonly mediaProcessingService: MediaProcessingService,
    private readonly whisperService: WhisperService,
    private readonly aiAnalysisService: AIAnalysisService,
    private readonly eventService: MediaEventService,
    private readonly ffmpegService: FfmpegService,
    private readonly thumbnailService: ThumbnailService,
    private readonly webArchiveService: WebArchiveService,
    private readonly configService: SharedConfigService,
    private readonly waveformService: WaveformService,
  ) {}

  /**
   * Get video info/metadata without downloading
   */
  async getVideoInfo(url: string, jobId?: string): Promise<GetInfoResult> {
    try {
      this.logger.log(`[${jobId || 'standalone'}] Getting video info for: ${url}`);

      this.eventService.emitTaskProgress(jobId || '', 'get-info', 10, 'Fetching video metadata...');

      const info = await this.downloaderService.getVideoInfo(url);

      this.eventService.emitTaskProgress(jobId || '', 'get-info', 100, 'Metadata retrieved');

      return {
        success: true,
        data: {
          title: info.title,
          uploader: info.uploader,
          duration: info.duration,
          uploadDate: info.uploadDate,
          thumbnail: info.thumbnail,
          isLive: info.isLive || false,
        },
      };
    } catch (error) {
      this.logger.error(`Failed to get video info: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get video info',
      };
    }
  }

  /**
   * Download video only (no import, no processing)
   */
  async downloadVideo(
    url: string,
    options: {
      quality?: string;
      convertToMp4?: boolean;
      useCookies?: boolean;
      browser?: string;
      displayName?: string;
      outputDir?: string;
      keepRecordingLive?: boolean;
    },
    jobId?: string,
  ): Promise<DownloadResult> {
    try {
      this.logger.log(`[${jobId || 'standalone'}] Downloading video: ${url}`);

      this.eventService.emitTaskProgress(jobId || '', 'download', 0, 'Starting download...');

      const result = await this.downloaderService.downloadVideo(
        {
          url,
          // No coercion: absent/'best' means best available; the downloader
          // honors an explicit height cap. (Fallback audit: '|| 720' here
          // silently capped "Best available" for every site.)
          quality: options.quality,
          convertToMp4: options.convertToMp4 !== false,
          useCookies: options.useCookies !== false,
          browser: options.browser || 'auto',
          displayName: options.displayName,
          outputDir: options.outputDir,
          keepRecordingLive: options.keepRecordingLive === true,
          fixAspectRatio: false, // Never process during download
          useRmsNormalization: false,
          useCompression: false,
        },
        jobId,
      );

      if (!result.success || !result.outputFile) {
        throw new Error(result.error || 'Download failed');
      }

      this.eventService.emitTaskProgress(jobId || '', 'download', 100, 'Download complete');

      // Extract title from the actual output filename - no fallbacks
      const path = require('path');
      const filename = path.basename(result.outputFile, path.extname(result.outputFile));

      return {
        success: true,
        data: {
          videoPath: result.outputFile,
          title: filename,
        },
        warnings: result.warnings,
      };
    } catch (error) {
      this.logger.error(`Download failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Download failed',
      };
    }
  }

  /**
   * Import video to library database
   */
  async importToLibrary(
    videoPath: string,
    options: {
      duplicateHandling?: 'skip' | 'replace' | 'keep-both';
    } = {},
    jobId?: string,
  ): Promise<ImportResult> {
    try {
      this.logger.log(`[${jobId || 'standalone'}] Importing video: ${videoPath}`);

      this.eventService.emitTaskProgress(jobId || '', 'import', 10, 'Checking for duplicates...');

      const duplicateHandling = new Map<string, 'skip' | 'replace' | 'keep-both'>();
      duplicateHandling.set(videoPath, options.duplicateHandling || 'keep-both');

      this.eventService.emitTaskProgress(jobId || '', 'import', 30, 'Calculating file hash...');

      const importResult = await this.fileScannerService.importVideos([videoPath], duplicateHandling);

      this.eventService.emitTaskProgress(jobId || '', 'import', 70, 'Extracting metadata...');

      let videoId: string | undefined;
      let wasAlreadyImported = false;

      if (importResult.imported.length > 0) {
        videoId = importResult.imported[0];
        this.logger.log(`[${jobId || 'standalone'}] Video imported with ID: ${videoId}`);
      } else if (importResult.errors.some(err => err.includes('Already imported'))) {
        // Video already exists - find it by hash
        const fileHash = await this.databaseService.hashFile(videoPath);
        const existingVideo = this.databaseService.findVideoByHash(fileHash);

        if (existingVideo) {
          videoId = existingVideo.id as string;
          wasAlreadyImported = true;
          this.logger.log(`[${jobId || 'standalone'}] Video already in library with ID: ${videoId}`);

          // Update download date
          this.databaseService.updateVideoDownloadDate(videoId, new Date().toISOString());

          // Only delete the freshly-downloaded duplicate once we've CONFIRMED the
          // existing library copy is still on disk. Otherwise we'd destroy the only
          // remaining copy of the file. If the existing copy is missing, adopt the
          // new download by relinking the record to it.
          const existingPath = existingVideo.current_path as string | undefined;
          const existingOnDisk = !!existingPath && fs.existsSync(existingPath);
          const sameFile = !!existingPath && path.resolve(existingPath) === path.resolve(videoPath);

          if (existingOnDisk) {
            if (fs.existsSync(videoPath) && !sameFile) {
              fs.unlinkSync(videoPath);
              this.logger.log(`[${jobId || 'standalone'}] Deleted duplicate file: ${videoPath}`);
            }
          } else if (fs.existsSync(videoPath)) {
            // Existing library file is gone — keep the new download and relink.
            this.logger.warn(
              `[${jobId || 'standalone'}] Existing library file missing (${existingPath}); relinking record ${videoId} to new download: ${videoPath}`,
            );
            this.databaseService.updateVideoPath(videoId, videoPath);
          }
        }
      }

      if (!videoId) {
        throw new Error('Failed to import video: ' + importResult.errors.join(', '));
      }

      this.eventService.emitTaskProgress(jobId || '', 'import', 100, 'Import complete');

      // Emit video-imported event so frontend refreshes
      this.eventService.emitVideoImported(videoId, path.basename(videoPath), videoPath);

      return {
        success: true,
        data: {
          videoId,
          wasAlreadyImported,
        },
      };
    } catch (error) {
      this.logger.error(`Import failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Import failed',
      };
    }
  }

  /**
   * Fix aspect ratio for vertical videos
   */
  async fixAspectRatio(
    videoIdOrPath: string,
    options: {} = {},
    jobId?: string,
  ): Promise<FixAspectRatioResult> {
    try {
      this.logger.log(`[${jobId || 'standalone'}] Fixing aspect ratio for: ${videoIdOrPath}`);

      // Determine if this is a video ID or file path
      // UUIDs follow pattern: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
      let videoPath: string;
      let videoId: string | undefined;

      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const isUUID = uuidPattern.test(videoIdOrPath);

      if (isUUID || !fs.existsSync(videoIdOrPath)) {
        // It's a video ID - get path from database
        const video = this.databaseService.getVideoById(videoIdOrPath);
        if (!video) {
          throw new Error(`Video not found: ${videoIdOrPath}`);
        }
        videoPath = video.current_path as string;
        videoId = videoIdOrPath;
      } else {
        // It's a file path
        videoPath = videoIdOrPath;
      }

      this.logger.log(`[${jobId || 'standalone'}] Fix aspect ratio using path: ${videoPath}`);
      this.eventService.emitTaskProgress(jobId || '', 'fix-aspect-ratio', 5, 'Analyzing video dimensions...');

      // Already 16:9: nothing to correct, so don't spend an x264 pass proving
      // it. A null answer means the probe failed, and then we do the work
      // rather than skip on a guess.
      const probed = await this.ffmpegService.needsAspectRatioFix(videoPath);
      if (probed === false) {
        this.logger.log(`[${jobId || 'standalone'}] Already 16:9, nothing to fix: ${videoPath}`);
        this.eventService.emitTaskProgress(jobId || '', 'fix-aspect-ratio', 100, 'Already 16:9 — no change needed');
        return {
          success: true,
          data: {
            outputPath: videoPath,
            wasProcessed: false,
          },
        };
      }

      const result = await this.mediaProcessingService.processMedia(
        videoPath,
        { fixAspectRatio: true },
        jobId,
        'fix-aspect-ratio'  // Pass task type for progress relay
      );

      if (!result.success) {
        throw new Error(result.error || 'Aspect ratio fix failed');
      }

      this.eventService.emitTaskProgress(jobId || '', 'fix-aspect-ratio', 100, 'Aspect ratio fixed');

      return {
        success: true,
        data: {
          outputPath: result.outputFile || videoPath,
          wasProcessed: result.outputFile !== videoPath, // False if video didn't need processing
        },
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Fix aspect ratio failed';
      this.logger.error(`Fix aspect ratio failed: ${errorMsg}`);
      // Emit failure progress so UI updates immediately
      this.eventService.emitTaskProgress(jobId || '', 'fix-aspect-ratio', -1, `Failed: ${errorMsg}`);
      return {
        success: false,
        error: errorMsg,
      };
    }
  }

  /**
   * Normalize audio levels
   */
  async normalizeAudio(
    videoIdOrPath: string,
    options: {
      level?: number;
      method?: 'rms' | 'ebu-r128';
    } = {},
    jobId?: string,
  ): Promise<NormalizeAudioResult> {
    try {
      console.log('=== MediaOperationsService.normalizeAudio CALLED ===');
      console.log(`VideoIdOrPath: ${videoIdOrPath}, Options: ${JSON.stringify(options)}, JobId: ${jobId}`);
      this.logger.log(`[${jobId || 'standalone'}] Normalizing audio for: ${videoIdOrPath}`);

      // Determine if this is a video ID or file path
      // UUIDs follow pattern: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
      let videoPath: string;
      let videoId: string | undefined;

      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const isUUID = uuidPattern.test(videoIdOrPath);

      if (isUUID || !fs.existsSync(videoIdOrPath)) {
        // It's a video ID - get path from database
        const video = this.databaseService.getVideoById(videoIdOrPath);
        if (!video) {
          throw new Error(`Video not found: ${videoIdOrPath}`);
        }
        videoPath = video.current_path as string;
        videoId = videoIdOrPath;
      } else {
        // It's a file path
        videoPath = videoIdOrPath;
      }

      this.eventService.emitTaskProgress(jobId || '', 'normalize-audio', 5, 'Analyzing audio levels...');

      // Use loudnorm filter for proper audio normalization (EBU R128 standard)
      // This normalizes to target integrated loudness (LUFS) so all videos have consistent perceived volume
      const targetLoudness = options.level ?? DEFAULT_LOUDNESS_TARGET;
      const normalizedPath = await this.ffmpegService.normalizeAudio(videoPath, targetLoudness, jobId);

      if (!normalizedPath) {
        throw new Error('Audio normalization failed');
      }

      this.eventService.emitTaskProgress(jobId || '', 'normalize-audio', 100, 'Audio normalized');

      return {
        success: true,
        data: {
          outputPath: normalizedPath,
        },
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Audio normalization failed';
      this.logger.error(`Normalize audio failed: ${errorMsg}`);
      // Emit failure progress so UI updates immediately
      this.eventService.emitTaskProgress(jobId || '', 'normalize-audio', -1, `Failed: ${errorMsg}`);
      return {
        success: false,
        error: errorMsg,
      };
    }
  }

  /**
   * Process video with combined operations (aspect ratio + audio normalization)
   * This does both in a single FFmpeg pass to avoid double re-encoding
   */
  async processVideo(
    videoIdOrPath: string,
    options: {
      fixAspectRatio?: boolean;
      normalizeAudio?: boolean;
      level?: number;
      method?: 'rms' | 'ebu-r128';
    } = {},
    jobId?: string,
  ): Promise<ProcessVideoResult> {
    try {
      this.logger.log(`[${jobId || 'standalone'}] Processing video: ${videoIdOrPath}`);

      // Determine if this is a video ID or file path
      // UUIDs follow pattern: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
      let videoPath: string;
      let videoId: string | undefined;

      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const isUUID = uuidPattern.test(videoIdOrPath);

      if (isUUID || !fs.existsSync(videoIdOrPath)) {
        // It's a video ID - get path from database
        const video = this.databaseService.getVideoById(videoIdOrPath);
        if (!video) {
          throw new Error(`Video not found: ${videoIdOrPath}`);
        }
        videoPath = video.current_path as string;
        videoId = videoIdOrPath;
      } else {
        // It's a file path
        videoPath = videoIdOrPath;
      }

      this.eventService.emitTaskProgress(jobId || '', 'process-video', 5, 'Analyzing video...');

      const wantsAspectFix = options.fixAspectRatio || false;
      const wantsNormalize = options.normalizeAudio || false;
      const loudnessTarget = options.level ?? DEFAULT_LOUDNESS_TARGET;

      // Only re-encode the video when its geometry is actually wrong. A file
      // that is already 16:9 gets no x264 pass at all, and a null answer (the
      // probe failed) means do the work rather than skip on a guess.
      let needsAspectFix = wantsAspectFix;
      if (wantsAspectFix) {
        const probed = await this.ffmpegService.needsAspectRatioFix(videoPath);
        if (probed === false) {
          this.logger.log(`[${jobId || 'standalone'}] Already 16:9, skipping aspect-ratio fix: ${videoPath}`);
          needsAspectFix = false;
        }
      }

      // Nothing to do at all. Say so instead of burning a re-encode.
      if (!needsAspectFix && !wantsNormalize) {
        this.eventService.emitTaskProgress(jobId || '', 'process-video', 100, 'Already 16:9 — no changes needed');
        return {
          success: true,
          data: {
            outputPath: videoPath,
            aspectRatioFixed: false,
            audioNormalized: false,
            skipped: true,
          },
        };
      }

      // Audio only. normalizeAudio copies the video stream instead of
      // re-encoding it, and no-ops entirely when the file is already on target.
      if (!needsAspectFix && wantsNormalize) {
        const normalizedPath = await this.ffmpegService.normalizeAudio(videoPath, loudnessTarget, jobId);
        if (!normalizedPath) {
          throw new Error('Audio normalization failed');
        }
        this.eventService.emitTaskProgress(jobId || '', 'process-video', 100, 'Audio normalized');
        return {
          success: true,
          data: {
            outputPath: normalizedPath,
            aspectRatioFixed: false,
            audioNormalized: true,
          },
        };
      }

      // Single re-encode with both aspect ratio and audio normalization
      const result = await this.mediaProcessingService.processMedia(
        videoPath,
        {
          fixAspectRatio: needsAspectFix,
          // One implementation, EBU R128 loudnorm, whatever `method` says. The
          // old gate ran a crude gain for 'rms'/unset and silently skipped
          // normalization entirely for 'ebu-r128'.
          normalizeLoudness: wantsNormalize,
          loudnessTarget,
        },
        jobId,
        'process-video'  // Pass task type for progress relay
      );

      if (!result.success) {
        throw new Error(result.error || 'Video processing failed');
      }

      this.eventService.emitTaskProgress(jobId || '', 'process-video', 100, 'Video processed');

      return {
        success: true,
        data: {
          outputPath: result.outputFile || videoPath,
          aspectRatioFixed: needsAspectFix,
          audioNormalized: wantsNormalize,
        },
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Video processing failed';
      this.logger.error(`Process video failed: ${errorMsg}`);
      // Emit failure progress so UI updates immediately
      this.eventService.emitTaskProgress(jobId || '', 'process-video', -1, `Failed: ${errorMsg}`);
      return {
        success: false,
        error: errorMsg,
      };
    }
  }

  /**
   * Everything the library knows about a video that could spell a name in it:
   * the title (the file name until analysis gives it another), the suggested
   * title, source URL, upload date, the video it was cut from, its tags and
   * its description. A field that cannot be read is left out, never a reason
   * to transcribe without the rest.
   */
  private asrContextFor(video: VideoRecord): string | null {
    let parentTitle: string | null = null;
    if (video.parent_id) {
      const parent = this.databaseService.getVideoById(video.parent_id);
      if (parent) parentTitle = titleFromFilename(parent.filename);
    }
    let tags: string[] = [];
    try {
      tags = this.databaseService.getTags(video.id).map((tag) => tag.tag_name);
    } catch (err) {
      this.logger.warn(`Could not read the tags of ${video.id} for transcription: ${(err as Error).message}`);
    }
    return buildAsrContext({
      title: titleFromFilename(video.filename),
      suggestedTitle: video.suggested_title ?? null,
      sourceUrl: video.source_url,
      uploadDate: video.upload_date,
      parentTitle,
      tags,
      description: video.ai_description,
    });
  }

  /**
   * Transcribe a video on Crucible (the asr job the queue placed it on).
   */
  async transcribeVideo(
    videoIdOrPath: string,
    jobId?: string,
    /** The server and model the queue placed this task on. Absent: the venue rule decides now. */
    route?: WhisperRoute,
  ): Promise<TranscribeResult> {
    try {
      this.logger.log(`[${jobId || 'standalone'}] Transcribing video: ${videoIdOrPath}`);

      // Determine if this is a video ID or file path
      // UUIDs follow pattern: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
      let videoPath: string;
      let videoId: string | undefined;
      // What is known about the video, for Qwen's spelling of names. A bare path: its file name (WhisperService).
      let context: string | null | undefined;

      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const isUUID = uuidPattern.test(videoIdOrPath);

      if (isUUID || !fs.existsSync(videoIdOrPath)) {
        // It's a video ID - get path from database
        const video = this.databaseService.getVideoById(videoIdOrPath);
        if (!video) {
          throw new Error(`Video not found: ${videoIdOrPath}`);
        }
        videoPath = video.current_path as string;
        videoId = videoIdOrPath;
        context = this.asrContextFor(video);
      } else {
        // It's a file path
        videoPath = videoIdOrPath;
      }

      // The library this video is in now: the transcript is saved there, whichever is open when it lands.
      const dbPath = this.databaseService.getCurrentDbPath();

      this.eventService.emitTaskProgress(jobId || '', 'transcribe', 0, 'Starting transcription...');

      const outcome = await this.whisperService.transcribe(videoPath, { jobId, route, ...(context === undefined ? {} : { context }) });
      const transcriptFile = outcome.srtPath;
      const transcriptTxtFile = outcome.txtPath;

      this.eventService.emitTaskProgress(jobId || '', 'transcribe', 95, 'Saving transcript...');

      const transcriptSrt = fs.readFileSync(transcriptFile, 'utf8');
      const transcriptText = fs.readFileSync(transcriptTxtFile, 'utf8');

      // If we have a videoId, save to database
      if (videoId) {
        this.databaseService.insertTranscript({
          videoId,
          plainText: transcriptText,
          srtFormat: transcriptSrt,
          whisperModel: outcome.model,
          language: outcome.language || 'en',
          words: { words: outcome.words.map((w) => ({ start: w.start, end: w.end, text: w.word })), source: 'asr', model: outcome.model },
          dbPath,
        });
        this.logger.log(`[${jobId || 'standalone'}] Transcript saved to database for video ${videoId}`);

        // Clean up temp files
        if (fs.existsSync(transcriptFile)) fs.unlinkSync(transcriptFile);
        if (fs.existsSync(transcriptTxtFile)) fs.unlinkSync(transcriptTxtFile);
      }

      this.eventService.emitTaskProgress(jobId || '', 'transcribe', 100, 'Transcription complete');

      return {
        success: true,
        data: {
          transcriptPath: videoId ? undefined : transcriptFile, // Only return path if not saved to DB
        },
      };
    } catch (error) {
      // The queue's to act on, not a failure: a busy card, a silent server or
      // no server able to transcribe right now PARKS the task.
      if (isTranscriptionRetryable(error)) throw error;
      this.logger.error(`Transcription failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Transcription failed',
      };
    }
  }

  /**
   * AI analysis of video transcript: the parts the task asked for
   * (analysis-parts.ts; all three when unsaid). Only the stored output of the
   * parts the run made is replaced:
   *
   *   metadata  AI tags, the description and the suggested title
   *   chapters  the chapter outline
   *   flags     the AI flag sections: all of them, or with a range only those
   *             that start inside it (one chapter's)
   *
   * and the analysis row's report is merged the same way (analysis-report.ts).
   */
  async analyzeVideo(
    videoId: string,
    options: {
      aiModel: string;
      aiProvider?: 'local' | 'ollama' | 'claude' | 'openai' | 'claude-cli';
      customInstructions?: string;
      parts?: AnalysisPart[];
      range?: AnalysisRange;
    },
    jobId?: string,
  ): Promise<AnalyzeResult> {
    console.log('=== MediaOperationsService.analyzeVideo CALLED ===');
    console.log(`VideoId: ${videoId}, Options: ${JSON.stringify(options)}, JobId: ${jobId}`);

    try {
      this.logger.log(`[${jobId || 'standalone'}] Analyzing video: ${videoId}`);

      // What was asked, checked before any work: an impossible request fails
      // by name (never run as something else).
      const asked = resolveAnalysisParts(options.parts);
      const range = resolveAnalysisRange(options.range, asked);

      // Get video and transcript from database
      const video = this.databaseService.getVideoById(videoId);
      if (!video) {
        throw new Error('Video not found');
      }

      // Verify and update video metadata using ffprobe. The duration is what
      // tells a clip with no speech from a short one that is all speech.
      const probedSeconds = await this.verifyVideoMetadata(videoId, video.current_path, video, jobId);
      const durationSeconds = probedSeconds ?? video.duration_seconds ?? null;

      const transcript = this.databaseService.getTranscript(videoId);
      if (!transcript) {
        throw new Error('Transcript not found - transcribe video first');
      }

      // NOTE: the existing analysis is NOT cleared here.
      //
      // It used to be, and that made a cancel destructive: the clear ran before
      // the first model call, so pressing stop two seconds into a re-analysis
      // wiped the analysis row, the AI sections, the AI tags and the
      // description, and the run that would have replaced them never produced
      // anything. Same for any failure — a run that died on call one left the
      // video worse off than not re-analyzing at all.
      //
      // Each part's stored output is replaced right before the results are
      // written (below the analyzeTranscript await), and only for the parts
      // the run made: `analyses` has video_id as its PRIMARY KEY and the insert
      // is INSERT OR REPLACE, and each part's save deletes its own old rows
      // (AI tags, AI sections, chapters) before re-inserting them.

      // Metadata without chapters is written from the video's stored chapters.
      const existingChapters =
        asked.has('metadata') && !asked.has('chapters') ? this.storedChaptersForMetadata(videoId) : undefined;

      this.eventService.emitTaskProgress(jobId || '', 'analyze', 0, 'Starting AI analysis...');

      const transcriptText = transcript.plain_text as string;
      const transcriptSrt = transcript.srt_format as string;

      // Parse SRT to segments
      const segments = this.parseSrtToSegments(transcriptSrt);

      // Its words with their times, for placing flags on them (none: cue times),
      // and its frame rate, as the ffprobe above stored it.
      const words = this.databaseService.getTranscriptWords(videoId)?.words ?? [];
      const fps = this.databaseService.getVideoById(videoId)?.fps ?? null;
      const snapSource = { words, fps: fps && fps > 0 ? fps : null, videoPath: (video.current_path as string) ?? null };

      // Create temp file for analysis output
      const os = require('os');
      const tmpDir = os.tmpdir();
      const analysisOutputPath = path.join(tmpDir, `${jobId || 'analysis'}_analysis.txt`);

      // Extract provider from model name prefix if present (shared parser).
      // Model format: "provider:model" (e.g. "openai:gpt-4o", "ollama:qwen2.5:7b").
      const parsedModel = parseProviderModel(options.aiModel, options.aiProvider);
      const cleanModelName = parsedModel.model;
      const provider = parsedModel.provider;
      if (cleanModelName !== options.aiModel) {
        this.logger.log(`[${jobId || 'standalone'}] Stripped provider prefix: ${options.aiModel} -> ${cleanModelName}`);
      }

      // Require explicit provider - no fallbacks
      if (!provider) {
        throw new Error('AI provider is required for analysis. No provider specified and none could be extracted from model name.');
      }

      // Use filename (always present) - strip extension for display
      const videoTitle = video.filename.replace(/\.[^/.]+$/, '');

      // Load categories from config
      const categories = this.loadCategories();

      // Use native AIAnalysisService (replaces Python bridge)
      const analysisResult = await this.aiAnalysisService.analyzeTranscript({
        provider,
        model: cleanModelName,
        transcript: transcriptText,
        segments,
        outputFile: analysisOutputPath,
        customInstructions: options.customInstructions,
        videoTitle,
        categories,
        onProgress: (progress) => {
          this.eventService.emitTaskProgress(jobId || '', 'analyze', progress.progress, progress.message, {
            eta: progress.eta,
            elapsedMs: progress.elapsedMs,
          });
        },
        // Threading the job id is what makes this analysis CANCELLABLE:
        // AIAnalysisService registers the run under it and the queue's
        // 'job.cancel-requested' for the same id aborts the in-flight
        // generation, stops every stage loop and releases the models.
        jobId,
        parts: [...asked],
        ...(range ? { range } : {}),
        ...(existingChapters ? { existingChapters } : {}),
        durationSeconds,
        wordSnapper: (sentences) => wordSnapperFor(sentences, snapSource, this.waveformService),
      });

      // EVERY database write in this method is below this await. A cancelled
      // run throws out of analyzeTranscript rather than returning partial
      // results, so none of them — analysis row, tags, description, suggested
      // title, sections, chapters, has_analysis — is ever reached.

      // Log analysis result
      this.logger.log(`[${jobId || 'standalone'}] Analysis result:`, JSON.stringify({
        sections_count: analysisResult.sections_count,
        has_sections: !!analysisResult.sections,
        sections_length: analysisResult.sections?.length || 0,
        has_tags: !!analysisResult.tags,
        has_description: !!analysisResult.description,
        description_preview: analysisResult.description?.substring(0, 50),
        has_suggested_title: !!analysisResult.suggested_title,
        suggested_title: analysisResult.suggested_title,
      }));

      // The parts this run made: only their stored output is replaced.
      const made = new Set(analysisResult.parts);
      const tag = jobId || 'standalone';
      const previous = this.databaseService.getAnalysis(videoId);

      // Now — and only now, with real results in hand — replace what the run
      // made. Description and suggested title are nulled when metadata ran
      // rather than relying on the writes below, because a run that
      // legitimately produces neither must not leave the OLD ones sitting under
      // a new analysis. User-created markers and tags are always preserved
      // (only source='ai' rows are deleted).
      if (made.has('metadata')) {
        this.databaseService.deleteAITagsForVideo(videoId);
        this.databaseService.updateVideoDescription(videoId, null);
        this.databaseService.updateVideoSuggestedTitle(videoId, null);

        // Add new AI-generated tags from people and topics
        if (analysisResult.tags) {
          const allTags: string[] = [...(analysisResult.tags.people ?? []), ...(analysisResult.tags.topics ?? [])];
          for (const tagName of allTags) {
            const tagId = `ai-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
            this.databaseService.insertTag({
              id: tagId,
              videoId,
              tagName: tagName,
              source: 'ai',
              confidence: 0.8,
            });
          }
          this.logger.log(`[${tag}] Saved ${allTags.length} AI tags`);
        }
        if (analysisResult.description) {
          this.databaseService.updateVideoDescription(videoId, analysisResult.description);
          this.logger.log(`[${tag}] Saved AI description`);
        }
        if (analysisResult.suggested_title) {
          this.databaseService.updateVideoSuggestedTitle(videoId, analysisResult.suggested_title);
          this.logger.log(`[${tag}] Saved suggested title: ${analysisResult.suggested_title}`);
        }
      }

      if (made.has('flags')) {
        // One chapter's flags replace only the stored flags that start inside it.
        const runRange = analysisResult.range;
        if (runRange) this.databaseService.deleteAIAnalysisSectionsInRange(videoId, runRange.start, runRange.end);
        else this.databaseService.deleteAIAnalysisSections(videoId);
        for (const section of analysisResult.sections ?? []) {
          const sectionId = `section-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
          this.databaseService.insertAnalysisSection({
            id: sectionId,
            videoId,
            // The exact times (on the words, when the video has them), not the whole seconds shown.
            startSeconds: section.start_seconds,
            endSeconds: section.end_seconds,
            timestampText: `${section.start_time}${section.end_time ? ' - ' + section.end_time : ''}`,
            title: section.title ?? section.category,
            description: section.description,
            category: section.category,
            source: 'ai',
            // A flag the flags model marked: verdict 'flag' (Confirmed),
            // ranker 'highlights-v1', no score (nli_score stays NULL).
            verdict: section.verdict,
            ranker: section.ranker,
          });
        }
        this.logger.log(
          `[${tag}] Saved ${analysisResult.sections?.length ?? 0} analysis sections` +
            (runRange ? ` inside ${formatHms(runRange.start)}-${formatHms(runRange.end)}` : ''),
        );
      }

      // Save chapters (delete existing to avoid duplicates). A chapter whose
      // summary failed is not stored: it has no content, only its failure.
      const chaptersToSave = (analysisResult.chapters ?? []).filter((chapter) => !chapter.failed);
      if (made.has('chapters') && chaptersToSave.length > 0) {
        this.logger.log(`[${tag}] Saving ${chaptersToSave.length} chapters...`);
        this.databaseService.deleteChapters(videoId);

        const chapterIds = new Map<number, string>();
        for (const chapter of chaptersToSave) {
          const chapterId = `chapter-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
          const startSeconds = this.parseTimeToSeconds(chapter.start_time);
          const endSeconds = chapter.end_time ? this.parseTimeToSeconds(chapter.end_time) : startSeconds + 60;

          this.databaseService.insertChapter({
            id: chapterId,
            videoId,
            sequence: chapter.sequence,
            startSeconds,
            endSeconds,
            title: chapter.title,
            description: chapter.summary || '',
            source: 'ai',
            ...chapterPlace(chapter, chapterId, chapterIds),
          });
        }
        this.logger.log(`[${tag}] Saved ${chaptersToSave.length} chapters`);
      } else if (made.has('chapters')) {
        this.logger.log(`[${tag}] No chapters to save (chapters: ${analysisResult.chapters?.length || 0})`);
      }

      // The analysis row: its report keeps the previous report's half this run
      // did not make, and its title suggestion changes only with metadata.
      const analysisText = mergeAnalysisReport(previous?.ai_analysis, fs.readFileSync(analysisOutputPath, 'utf8'), {
        metadata: made.has('metadata'),
        flags: made.has('flags'),
        range: analysisResult.range ?? null,
      });
      const suggestedTitle = made.has('metadata') ? analysisResult.suggested_title : previous?.summary ?? undefined;
      const sectionsCount = this.databaseService.countAIAnalysisSections(videoId);
      this.databaseService.insertAnalysis({
        videoId,
        aiAnalysis: analysisText,
        summary: suggestedTitle || undefined,  // Save title suggestion as summary
        sectionsCount,
        aiModel: cleanModelName,
        aiProvider: provider,
      });
      this.logger.log(
        `[${tag}] Analysis saved to database: made ${describeParts(made)} ` +
          `(${sectionsCount} sections stored, title: ${suggestedTitle || 'none'})`,
      );

      // Emit finalizing progress before completing
      this.eventService.emitTaskProgress(jobId || '', 'analyze', 95, 'Finalizing and saving results...');

      // Clean up temp file
      if (fs.existsSync(analysisOutputPath)) fs.unlinkSync(analysisOutputPath);

      this.eventService.emitTaskProgress(jobId || '', 'analyze', 100, 'Analysis complete');

      // Emit analysis-completed event AFTER all data is saved
      // This ensures the frontend can reload and get ALL the data at once.
      // What is stored now, which includes the metadata a partial run kept.
      const saved = this.databaseService.getVideoById(videoId);
      this.eventService.emitAnalysisCompleted(
        videoId,
        (saved?.suggested_title as string | null | undefined) || '',
        (saved?.ai_description as string | null | undefined) || '',
      );

      this.logger.log(`[${jobId || 'standalone'}] Emitted analysis-completed event for video ${videoId}`);

      return {
        success: true,
        data: {
          sectionsCount,
        },
        // Non-fatal degradations from the analysis itself (currently: flag
        // detection fell back to the per-chapter LLM pass because the NLI
        // ranking environment is missing). QueueManagerService merges these onto
        // job.warnings, which the queue row and library card already render.
        warnings: analysisResult.warnings,
      };
    } catch (error) {
      // A user cancellation is not an analysis failure. It reaches here after
      // the pipeline unwound WITHOUT persisting anything (every write above is
      // downstream of the analyzeTranscript await), so all that is left is to
      // report it honestly: log level, not error level, and a result the queue
      // recognises. QueueManagerService.executeTask checks isJobCancelled
      // before it inspects `success`, so this never emits task.failed.
      if (isCancellation(error)) {
        this.logger.log(
          `[${jobId || 'standalone'}] Analysis cancelled for video ${videoId} — nothing was saved`,
        );
        return { success: false, error: 'Analysis cancelled' };
      }
      this.logger.error(`Analysis failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Analysis failed',
      };
    }
  }

  /**
   * Whether a metadata run on this video writes from its stored chapters
   * (true) or makes the chapters first (false), read exactly as the run reads
   * them. The queue asks it at placement: making chapters runs the scorer
   * stage on the server's card, which decides the task's lane.
   */
  hasStoredChaptersForMetadata(videoId: string): boolean {
    return usableStoredChapters(this.storedChaptersForMetadata(videoId)).length > 0;
  }

  /**
   * The video's stored chapters as metadata's input: the outline's LEAVES (a
   * parent's children tile it and carry the summaries; parents have none), in
   * order, with their summaries. Empty when the video has none.
   */
  private storedChaptersForMetadata(videoId: string): Chapter[] {
    return leafChapterRows(this.databaseService.getChapters(videoId))
      .map((r, i) => ({
        sequence: i + 1,
        start_time: formatHms(r.start_seconds),
        end_time: formatHms(r.end_seconds),
        title: r.title,
        summary: r.description ?? '',
      }));
  }

  /**
   * AI analysis of a captured webpage (MHTML). Uses the extracted text from
   * the text_content table to generate a suggested filename via LLM.
   */
  async analyzeWebpage(
    videoId: string,
    options: {
      aiModel: string;
      aiProvider?: 'local' | 'ollama' | 'claude' | 'openai' | 'claude-cli';
    },
    jobId?: string,
  ): Promise<AnalyzeResult> {
    try {
      this.logger.log(`[${jobId || 'standalone'}] Analyzing webpage: ${videoId}`);

      const video = this.databaseService.getVideoById(videoId);
      if (!video) {
        throw new Error('Webpage not found');
      }
      if (video.media_type !== 'webpage') {
        throw new Error(`Cannot analyze as webpage: media_type is '${video.media_type}'`);
      }

      let textContent = this.databaseService.getTextContent(videoId);
      if (!textContent || !textContent.extracted_text || textContent.extracted_text.trim().length === 0) {
        // Backfill text_content on demand. This covers MHTMLs imported before
        // the webpage.imported event handler existed, or cases where the
        // initial backfill silently failed.
        this.logger.log(
          `[${jobId || 'standalone'}] text_content missing for ${videoId}, extracting from MHTML...`,
        );
        this.eventService.emitTaskProgress(jobId || '', 'analyze', 5, 'Extracting page text...');

        const absolutePath = video.current_path as string;
        if (!absolutePath || !fs.existsSync(absolutePath)) {
          throw new Error(`Webpage file not found on disk: ${absolutePath}`);
        }

        let extractedText = '';
        try {
          extractedText = this.webArchiveService.extractTextFromMhtml(absolutePath);
        } catch (err: any) {
          throw new Error(
            `Failed to extract text from MHTML: ${err?.message || 'unknown error'}`,
          );
        }

        if (!extractedText || extractedText.trim().length === 0) {
          throw new Error(
            'No readable text could be extracted from this MHTML file. The archive may be empty or corrupted.',
          );
        }

        this.databaseService.insertTextContent({
          mediaId: videoId,
          extractedText,
          extractionMethod: 'mhtml-parse',
        });
        textContent = this.databaseService.getTextContent(videoId);
        if (!textContent || !textContent.extracted_text) {
          throw new Error('Failed to persist extracted text to database.');
        }
        this.logger.log(
          `[${jobId || 'standalone'}] Backfilled text_content for ${videoId} (${extractedText.length} chars)`,
        );
      }

      this.eventService.emitTaskProgress(jobId || '', 'analyze', 10, 'Loading page text...');

      // Resolve provider from model name prefix when possible (shared parser).
      const parsedModel = parseProviderModel(options.aiModel, options.aiProvider);
      const cleanModelName = parsedModel.model;
      const provider = parsedModel.provider;

      if (!provider) {
        throw new Error('AI provider is required for analysis.');
      }

      // The previous suggested title is NOT cleared here — same reasoning as
      // analyzeVideo: clearing before the call means a cancelled or failed run
      // destroys the old title and puts nothing in its place. It is cleared
      // below, once the call has actually returned.
      this.eventService.emitTaskProgress(jobId || '', 'analyze', 30, 'Generating title with AI...');

      const currentTitle = video.filename.replace(/\.[^/.]+$/, '');

      const suggestedTitle = await this.aiAnalysisService.generateTitleFromWebpageText(
        {
          provider,
          model: cleanModelName,
        },
        textContent.extracted_text,
        currentTitle,
        // Makes this cancellable — see generateTitleFromWebpageText.
        jobId,
      );

      if (suggestedTitle) {
        this.databaseService.updateVideoSuggestedTitle(videoId, suggestedTitle);
        this.logger.log(`[${jobId || 'standalone'}] Saved suggested title for webpage: ${suggestedTitle}`);
      } else {
        // The model answered but the answer was rejected. That IS a result:
        // retire the stale title rather than leaving the old one in place.
        this.databaseService.updateVideoSuggestedTitle(videoId, null);
        this.logger.warn(`[${jobId || 'standalone'}] AI did not return a valid title for webpage ${videoId}`);
      }

      this.eventService.emitTaskProgress(jobId || '', 'analyze', 100, 'Analysis complete');
      this.eventService.emitAnalysisCompleted(videoId, suggestedTitle || '', '');

      return {
        success: true,
        data: {
          sectionsCount: 0,
        },
      };
    } catch (error) {
      if (isCancellation(error)) {
        this.logger.log(
          `[${jobId || 'standalone'}] Webpage analysis cancelled for ${videoId} — nothing was saved`,
        );
        return { success: false, error: 'Analysis cancelled' };
      }
      this.logger.error(`Webpage analysis failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Webpage analysis failed',
      };
    }
  }

  /**
   * Verify and update video metadata using ffprobe
   * Called during analysis to ensure metadata is accurate
   * Returns the probed duration in seconds, or null when the probe had none.
   */
  private async verifyVideoMetadata(
    videoId: string,
    videoPath: string,
    currentVideo: { duration_seconds: number | null; width?: number | null; height?: number | null; fps?: number | null },
    jobId?: string
  ): Promise<number | null> {
    try {
      this.logger.log(`[${jobId || 'standalone'}] Verifying video metadata for: ${videoPath}`);

      const metadata = await this.ffmpegService.getVideoMetadata(videoPath);

      // Check if any metadata needs updating
      const updates: { durationSeconds?: number; width?: number; height?: number; fps?: number } = {};
      let needsUpdate = false;

      // Check duration (allow small tolerance of 0.5 seconds)
      if (metadata.duration !== undefined && metadata.duration > 0) {
        const currentDuration = currentVideo.duration_seconds || 0;
        if (Math.abs(currentDuration - metadata.duration) > 0.5) {
          updates.durationSeconds = metadata.duration;
          needsUpdate = true;
          this.logger.log(`[${jobId || 'standalone'}] Duration mismatch: stored=${currentDuration}s, actual=${metadata.duration}s`);
        }
      }

      // Check width
      if (metadata.width !== undefined && metadata.width > 0) {
        if (currentVideo.width !== metadata.width) {
          updates.width = metadata.width;
          needsUpdate = true;
          this.logger.log(`[${jobId || 'standalone'}] Width mismatch: stored=${currentVideo.width}, actual=${metadata.width}`);
        }
      }

      // Check height
      if (metadata.height !== undefined && metadata.height > 0) {
        if (currentVideo.height !== metadata.height) {
          updates.height = metadata.height;
          needsUpdate = true;
          this.logger.log(`[${jobId || 'standalone'}] Height mismatch: stored=${currentVideo.height}, actual=${metadata.height}`);
        }
      }

      // Check fps (allow small tolerance)
      if (metadata.fps !== undefined && metadata.fps > 0) {
        const currentFps = currentVideo.fps || 0;
        if (Math.abs(currentFps - metadata.fps) > 0.1) {
          updates.fps = metadata.fps;
          needsUpdate = true;
          this.logger.log(`[${jobId || 'standalone'}] FPS mismatch: stored=${currentFps}, actual=${metadata.fps}`);
        }
      }

      // Update database if needed
      if (needsUpdate) {
        this.databaseService.updateVideoTechnicalMetadata(videoId, updates);
        this.logger.log(`[${jobId || 'standalone'}] Video metadata updated: ${JSON.stringify(updates)}`);
      } else {
        this.logger.log(`[${jobId || 'standalone'}] Video metadata verified - no updates needed`);
      }
      return metadata.duration !== undefined && metadata.duration > 0 ? metadata.duration : null;
    } catch (error: any) {
      // Log but don't fail the analysis if metadata verification fails
      this.logger.warn(`[${jobId || 'standalone'}] Failed to verify video metadata: ${error.message}`);
      return null;
    }
  }

  /**
   * Re-probe the file and update the stored width/height/fps/duration to match
   * the actual media. Call after any file-modifying task (fix-aspect-ratio,
   * strip-black-bars, ...) so the DB geometry reflects reality — otherwise
   * dimension-based logic (e.g. the aspect-ratio skip) acts on stale
   * pre-processing values and would either re-process a fixed video forever or
   * skip an unfixed one. Never throws (verifyVideoMetadata swallows probe errors).
   */
  async refreshVideoDimensions(videoId: string, videoPath: string, jobId?: string): Promise<void> {
    const current = this.databaseService.getVideoById(videoId) as
      | { duration_seconds: number | null; width?: number | null; height?: number | null; fps?: number | null }
      | undefined;
    if (!current) return;
    await this.verifyVideoMetadata(videoId, videoPath, current, jobId);
  }

  /**
   * Parse SRT content into segments for AI analysis
   */
  private parseSrtToSegments(srtContent: string): any[] {
    console.log(`[parseSrtToSegments] SRT content length: ${srtContent?.length || 0}`);
    console.log(`[parseSrtToSegments] SRT preview: ${srtContent?.substring(0, 300)}`);

    const segments: any[] = [];

    // Normalize line endings: convert \r\n (Windows) to \n (Unix)
    // This is critical on Windows where SRT files may have \r\n line endings
    const normalizedContent = srtContent.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const blocks = normalizedContent.split('\n\n').filter(b => b.trim());
    console.log(`[parseSrtToSegments] Found ${blocks.length} blocks (after line ending normalization)`);

    for (const block of blocks) {
      const lines = block.split('\n');
      if (lines.length < 3) {
        console.log(`[parseSrtToSegments] Skipping block with ${lines.length} lines`);
        continue;
      }

      const timestampLine = lines[1];
      const textLines = lines.slice(2);

      const match = timestampLine.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})/);
      if (match) {
        const startHours = parseInt(match[1]);
        const startMinutes = parseInt(match[2]);
        const startSeconds = parseInt(match[3]);
        const startMs = parseInt(match[4]);

        const endHours = parseInt(match[5]);
        const endMinutes = parseInt(match[6]);
        const endSeconds = parseInt(match[7]);
        const endMs = parseInt(match[8]);

        const start = startHours * 3600 + startMinutes * 60 + startSeconds + startMs / 1000;
        const end = endHours * 3600 + endMinutes * 60 + endSeconds + endMs / 1000;

        segments.push({
          start,
          end,
          text: textLines.join(' '),
        });
      } else {
        console.log(`[parseSrtToSegments] No timestamp match for line: "${timestampLine}"`);
      }
    }

    console.log(`[parseSrtToSegments] Parsed ${segments.length} segments`);
    if (segments.length > 0) {
      console.log(`[parseSrtToSegments] First segment: start=${segments[0].start}, end=${segments[0].end}, text="${segments[0].text.substring(0, 50)}"`);
      console.log(`[parseSrtToSegments] Last segment: start=${segments[segments.length-1].start}, end=${segments[segments.length-1].end}`);
    }

    return segments;
  }

  /**
   * Parse time string (HH:MM:SS or MM:SS) to seconds
   */
  private parseTimeToSeconds(timeStr: string): number {
    if (!timeStr) return 0;

    const parts = timeStr.trim().split(':');
    let seconds = 0;

    if (parts.length === 3) {
      // HH:MM:SS
      seconds = parseInt(parts[0]) * 3600 + parseInt(parts[1]) * 60 + parseInt(parts[2]);
    } else if (parts.length === 2) {
      // MM:SS
      seconds = parseInt(parts[0]) * 60 + parseInt(parts[1]);
    } else if (parts.length === 1) {
      // Just seconds
      seconds = parseInt(parts[0]);
    }

    return seconds;
  }

  /**
   * Regenerate thumbnail for a video after file-modifying operations
   * Deletes the old thumbnail and generates a new one from the updated file
   * Non-fatal: if it fails, the thumbnail will be lazily regenerated on next request
   */
  async regenerateThumbnail(videoId: string, videoPath: string): Promise<void> {
    try {
      this.logger.log(`Regenerating thumbnail for video ${videoId}`);
      this.thumbnailService.deleteThumbnail(videoId);
      await this.ffmpegService.createThumbnail(videoPath, undefined, videoId);
      this.logger.log(`Thumbnail regenerated for video ${videoId}`);
    } catch (error) {
      this.logger.warn(`Failed to regenerate thumbnail for video ${videoId}: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Set a video flag in the database
   * Used to track processing state (aspect_ratio_fixed, audio_normalized, etc.)
   */
  async setVideoFlag(
    videoId: string,
    flagName: 'aspect_ratio_fixed' | 'audio_normalized',
    value: 0 | 1,
  ): Promise<void> {
    const db = this.databaseService.getDatabase();
    db.prepare(`UPDATE videos SET ${flagName} = ? WHERE id = ?`).run(value, videoId);
    this.logger.log(`Set ${flagName} = ${value} for video ${videoId}`);
  }

  /**
   * Load analysis categories from config file
   * Throws error if categories not configured - forces proper initialization via Settings
   */
  private loadCategories(): any[] {
    // Analysis without categories is broken by definition — a missing/empty file
    // is a hard error, NO FALLBACKS.
    const categoriesPath = path.join(this.configService.getConfigDir(), 'analysis-categories.json');

    if (!fs.existsSync(categoriesPath)) {
      throw new Error(
        `Analysis categories file not found at ${categoriesPath}. Analysis cannot run without categories.`,
      );
    }

    const parsed = JSON.parse(fs.readFileSync(categoriesPath, 'utf8'));

    // Handle both formats: array directly or { categories: [...] }
    const categories = Array.isArray(parsed) ? parsed : parsed.categories;

    if (!categories || categories.length === 0) {
      throw new Error(
        `No analysis categories configured in ${categoriesPath}. Configure categories before analyzing.`,
      );
    }

    return categories;
  }
}
