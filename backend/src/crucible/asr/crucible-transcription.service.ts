/**
 * TRANSCRIBE ON A CRUCIBLE: the `asr` door, and the venue rule's host (P5).
 *
 * `WhisperService.transcribe` is the one seam every caller goes through (the
 * queue, the simple-transcribe door). It hands the VIDEO itself here, not an
 * extracted WAV: the server reads any container ffmpeg reads and windows it
 * (900 s windows, 15 s overlap), so nothing is chunked or extracted on this
 * side. `transcript.json` comes back, and an SRT and its plain text are
 * written in the job's output directory for the caller to relocate.
 *
 * What the job sends (all three params are required and Crucible defaults
 * none), Qwen3-ASR's (asr-models.ts qwenAsrParams): `language` "en" unless
 * stated (Qwen cannot detect), `vad_filter: false`, and words, which cut its
 * 180 s pieces into cues.
 *
 * Salvaged from the reference branch's `crucible-transcription.service.ts`
 * (bbb7ef6). Its registry and servers seam are NOT used: P1's
 * `CrucibleServersService` is the real one. Added: the venue rule's host,
 * P4's in-flight ledger, and the settings/view door the pane reads.
 */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { readAlignment, type UploadResult } from '@crucible/client';
import { CrucibleClientFactory } from '../client-factory';
import { CRUCIBLE_IN_FLIGHT_LEDGER } from '../crucible.constants';
import { CrucibleServersService } from '../crucible-servers.service';
import type { InFlightLedger } from '../in-flight-ledger';
import { CrucibleProbeService } from '../probe';
import type { TranscriptionServerView, TranscriptionView } from '../wire/transcription-wire';
import { QWEN_ALIGNER_MODEL, QWEN_ASR_MODEL, asrOfferOf, qwenAsrParams, qwenUnavailable, type AsrOffer } from './asr-models';
import {
  CrucibleAsrJobFailed,
  classifyAsrRefusal,
  runAsrJob,
  runCrucibleJob,
  type AsrBlobCache,
  type AsrJobProgress,
  type CrucibleJobRunOptions,
  type CrucibleJobWords,
} from './crucible-asr-job';
import { alignmentToWords, type AlignWindowPlan } from './crucible-align';
import { transcriptToSrt, type TranscriptWord } from './crucible-transcript';
import { decideTranscriptionRoute, type TranscriptionRoute, type TranscriptionVenueHost } from './transcription-venue';

/** `/v1/info` is read at most this often per server for the venue rule. */
export const ASR_OFFER_CACHE_MS = 30_000;
/** Uploads remembered for reuse (a parked task's video), oldest dropped first. */
export const ASR_BLOB_CACHE_MAX = 32;

export interface CrucibleTranscriptionRequest {
  readonly server: string;
  readonly model: string;
  /** The media file, sent as it is. */
  readonly videoFile: string;
  /** Where the SRT and TXT are written: the job's temp directory. */
  readonly outputDir: string;
  /** The SRT's and TXT's base name (no extension). */
  readonly baseName: string;
  /** Briefcase's queue job id: the ledger's `localId`, the log prefix and the clientRef's stem. */
  readonly localId: string;
  readonly language?: string | null;
  /** What is known about the video, for Qwen's spelling of names (asr-context.ts). */
  readonly context?: string | null;
  readonly signal?: AbortSignal;
  readonly onProgress?: (percent: number, message: string) => void;
}

export interface CrucibleTranscriptionOutcome {
  readonly srtFile: string;
  /** The cues' text, one per line: the transcript's plain text. */
  readonly txtFile: string;
  readonly jobId: string;
  readonly cues: number;
  /** The words the cues were cut from, with their times: the same job's, so they match the SRT. */
  readonly words: readonly TranscriptWord[];
  readonly model: string;
  readonly revision: string;
  readonly language: string;
}

export interface CrucibleAlignRequest {
  readonly server: string;
  /** The aligner (`qwen3-aligner`). */
  readonly model: string;
  /** One of the aligner's ISO codes (asr-models.ts qwenLanguage). */
  readonly language: string;
  /** Every window of the run (crucible-align.ts planAlignWindows), each with its audio cut. */
  readonly windows: ReadonlyArray<{ readonly plan: AlignWindowPlan; readonly file: string }>;
  /** Briefcase's queue job id: the ledger's `localId`, the log prefix and the clientRef's stem. */
  readonly localId: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (percent: number, message: string) => void;
}

export interface CrucibleAlignOutcome {
  readonly jobId: string;
  /** The aligner that placed them, as alignment.json names it. */
  readonly model: string;
  /** Every word of every window, in the video's time, with the transcript's punctuated text. */
  readonly words: readonly TranscriptWord[];
}

const ALIGN_JOB_WORDS: CrucibleJobWords = {
  work: 'word alignment',
  failedTo: "align this video's words",
  during: 'while it aligned the words',
  media: 'audio',
};

/** `812.0 KB`, `1.4 GB`: one decimal, binary units. */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}

/** `HH:MM:SS`, the app's time format. */
export function hms(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Crucible's progress → the transcribe task's `{percent, message}`.
 *
 *   0–2     WhisperService's own start
 *   3–6     uploading the video (by bytes sent; the message says how many)
 *   7       queued on the server
 *   9       warming (the whisper model loading)
 *   10–14   decoding (drives no fraction on the server; moved by processed_s/total_s when sent)
 *   15–95   transcribing: the SERVER's fraction, never re-derived here
 *   95–100  saving (MediaOperationsService)
 */
export function asrProgressToTask(server: string, p: AsrJobProgress): { percent: number; message: string } {
  const where = (processed: number | null, total: number | null): string =>
    processed !== null && total !== null && total > 0 ? ` ${hms(processed)} of ${hms(total)}` : '';
  switch (p.kind) {
    case 'uploading': {
      if (p.sentBytes === null || p.totalBytes <= 0 || p.sentBytes <= 0) {
        return { percent: 3, message: `Uploading the video to Crucible on ${server}...` };
      }
      const share = Math.min(1, p.sentBytes / p.totalBytes);
      return { percent: 3 + Math.round(share * 3), message: `Uploading the video to Crucible on ${server}... ${formatBytes(p.sentBytes)} of ${formatBytes(p.totalBytes)}` };
    }
    case 'queued':
      return { percent: 7, message: `Queued on Crucible on ${server}${p.position !== null && p.position > 0 ? ` (position ${p.position})` : ''}...` };
    case 'waiting-card':
      return { percent: 7, message: p.line };
    case 'warming':
      return { percent: 9, message: `Crucible on ${server}: ${p.message ?? 'loading the model...'}` };
    case 'decoding': {
      const share = p.processedS !== null && p.totalS !== null && p.totalS > 0 ? Math.min(1, Math.max(0, p.processedS / p.totalS)) : 0;
      return { percent: 10 + Math.round(share * 4), message: `Reading the audio on ${server}...${where(p.processedS, p.totalS)}` };
    }
    case 'working': {
      const fraction = Math.min(1, Math.max(0, Number.isFinite(p.fraction) ? p.fraction : 0));
      return { percent: 15 + Math.round(fraction * 80), message: `Transcribing on ${server}...${where(p.processedS, p.totalS)}` };
    }
  }
}

/**
 * Crucible's progress → the align-words task's `{percent, message}`.
 *
 *   0–9     AlignWordsService: cutting each stretch's audio
 *   10–14   sending the stretches' audio
 *   15      queued on the server
 *   17      warming (the aligner loading)
 *   20–94   aligning: the SERVER's fraction (stretches done of all)
 *   95–100  saving (AlignWordsService)
 */
export function alignProgressToTask(server: string, p: AsrJobProgress): { percent: number; message: string } {
  switch (p.kind) {
    case 'uploading': {
      if (p.sentBytes === null || p.totalBytes <= 0 || p.sentBytes <= 0) {
        return { percent: 10, message: `Sending the audio to Crucible on ${server}...` };
      }
      const share = Math.min(1, p.sentBytes / p.totalBytes);
      return { percent: 10 + Math.round(share * 4), message: `Sending the audio to Crucible on ${server}... ${formatBytes(p.sentBytes)} of ${formatBytes(p.totalBytes)}` };
    }
    case 'queued':
      return { percent: 15, message: `Queued on Crucible on ${server}${p.position !== null && p.position > 0 ? ` (position ${p.position})` : ''}...` };
    case 'waiting-card':
      return { percent: 15, message: p.line };
    case 'warming':
      return { percent: 17, message: `Crucible on ${server}: ${p.message ?? 'loading the word aligner...'}` };
    case 'decoding':
      return { percent: 18, message: `Reading the audio on ${server}...` };
    case 'working': {
      const fraction = Math.min(1, Math.max(0, Number.isFinite(p.fraction) ? p.fraction : 0));
      const count = p.processed !== null && p.total !== null && p.total > 0 ? ` ${p.processed} of ${p.total} stretches` : '';
      return { percent: 20 + Math.round(fraction * 74), message: `Aligning words on ${server}...${count}` };
    }
  }
}

@Injectable()
export class CrucibleTranscriptionService {
  private readonly logger = new Logger('CrucibleTranscription');
  private readonly offers = new Map<string, { at: number; offer: AsrOffer }>();
  /**
   * Uploads not yet consumed by a job, per server and file (path, size and
   * mtime: a changed file is a new key). A task parked at the submit (the lane
   * busy) keeps its upload here, so its next run names the same blob instead
   * of sending the whole video again.
   */
  private readonly blobs = new Map<string, UploadResult>();

  /** Replaceable by a spec. */
  now: () => number = Date.now;
  /** Only a spec shortens these. */
  jobTiming: Pick<CrucibleJobRunOptions, 'doorDelaysMs' | 'streamDelaysMs' | 'uploadTickMs'> = {};

  constructor(
    private readonly servers: CrucibleServersService,
    private readonly probes: CrucibleProbeService,
    private readonly factory: CrucibleClientFactory,
    @Optional() @Inject(CRUCIBLE_IN_FLIGHT_LEDGER) private readonly ledger?: InFlightLedger,
  ) {}

  // ── the venue rule ─────────────────────────────────────────────────────

  private host(): TranscriptionVenueHost {
    return {
      selected: () => this.servers.selected(),
      reach: async (server) => {
        const answer = await this.probes.reach(server);
        return { reach: answer.reach, message: answer.probe.outcome === 'ok' ? undefined : answer.probe.message };
      },
      asrOffer: (server) => this.asrOffer(server),
    };
  }

  /** Where a transcription runs right now. Never throws: a venue that cannot be decided is `none`, with why. */
  async route(): Promise<TranscriptionRoute> {
    try {
      return await decideTranscriptionRoute(this.host());
    } catch (err) {
      const why = (err as Error)?.message ?? String(err);
      this.logger.warn(`The transcription venue could not be decided (${why}).`);
      return { kind: 'none', reason: `Where to transcribe could not be decided (${why}).` };
    }
  }

  /** Where a word alignment runs right now (the aligner alone). Never throws, as {@link route}. */
  async alignRoute(): Promise<TranscriptionRoute> {
    try {
      return await decideTranscriptionRoute(this.host(), 'align');
    } catch (err) {
      const why = (err as Error)?.message ?? String(err);
      this.logger.warn(`The word alignment venue could not be decided (${why}).`);
      return { kind: 'none', reason: `Where to align the words could not be decided (${why}).` };
    }
  }

  /** `/v1/info` read for asr, cached {@link ASR_OFFER_CACHE_MS}. */
  async asrOffer(server: string, fresh = false): Promise<AsrOffer> {
    const cached = this.offers.get(server);
    if (!fresh && cached !== undefined && this.now() - cached.at < ASR_OFFER_CACHE_MS) return cached.offer;
    const client = await this.factory.clientFor(server, { timeoutMs: 5_000 });
    const offer = asrOfferOf(await client.info({ timeoutMs: 5_000 }));
    this.offers.set(server, { at: this.now(), offer });
    return offer;
  }

  forget(server?: string): void {
    if (server === undefined) this.offers.clear();
    else this.offers.delete(server);
  }

  // ── the pane's view ────────────────────────────────────────────────────

  async view(): Promise<TranscriptionView> {
    let selected: string | null = null;
    try {
      selected = this.servers.routing().selected;
    } catch {
      selected = null;
    }
    let server: TranscriptionServerView | null = null;
    let model = QWEN_ASR_MODEL;
    if (selected !== null) {
      const view: TranscriptionServerView = {
        name: selected, reach: null, backend: null, qwen: null, aligner: null, unavailable: null,
      };
      try {
        const answer = await this.probes.reach(selected);
        view.reach = answer.reach;
        if (answer.reach !== 'ready' && answer.reach !== 'busy') {
          view.unavailable = answer.probe.outcome === 'ok' ? `Crucible on ${selected} isn't answering.` : answer.probe.message;
        } else {
          const offer = await this.asrOffer(selected, true);
          view.backend = offer.backend;
          model = offer.model;
          view.qwen = offer.qwen;
          view.aligner = offer.aligner;
          view.unavailable = qwenUnavailable(selected, offer);
        }
      } catch (err) {
        view.unavailable = `Crucible on ${selected} couldn't be read (${(err as Error)?.message ?? err}).`;
      }
      server = view;
    }
    return { model, aligner: QWEN_ALIGNER_MODEL, server, route: await this.route() };
  }

  // ── the job ────────────────────────────────────────────────────────────

  /**
   * One transcription on `server` with `model`. Resolves with the SRT written;
   * rejects with the runner's outcomes (crucible-asr-job.ts): parked, unavailable,
   * cancelled, or failed.
   */
  async transcribe(request: CrucibleTranscriptionRequest): Promise<CrucibleTranscriptionOutcome> {
    const { server, model, localId } = request;
    const log = (line: string): void => this.logger.log(`[${localId}] ${line}`);
    // speech_only goes to a server that states it takes it (asr-models.ts); a
    // server whose /v1/info can't be read now gets none, and the job itself
    // meets whatever is wrong with the server.
    let speechOnly = false;
    try {
      speechOnly = (await this.asrOffer(server)).speechOnly;
    } catch {
      speechOnly = false;
    }
    const params = qwenAsrParams(request.language, request.context, { speechOnly });
    let client;
    try {
      client = await this.factory.clientFor(server);
    } catch (err) {
      // Resolving the engine behind the address is the first thing that can meet a dead server.
      throw classifyAsrRefusal(err, server, 'the transcription');
    }
    let last = 0;
    log(`transcribing ${path.basename(request.videoFile)} on ${server} with ${model} (language ${params.language}, vad_filter ${params.vad_filter}, word_timestamps ${params.word_timestamps}, ${params.context ? `context of ${params.context.length} characters` : 'no context'}, ${params.speech_only ? 'silence and music taken out first (speech_only)' : 'every second heard (this server has no speech_only)'})`);

    const outcome = await runAsrJob({
      client,
      server,
      model,
      params,
      file: request.videoFile,
      filename: safeUploadName(request.videoFile),
      // Unique per submission: a lost submit answer is found again by it.
      clientRef: `briefcase:transcribe:${localId}:${randomBytes(4).toString('hex')}`,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      onLog: log,
      onProgress: (p) => {
        const mapped = asrProgressToTask(server, p);
        // Never backwards: the queue's bar must not bounce.
        const percent = Math.max(last, mapped.percent);
        last = percent;
        request.onProgress?.(percent, mapped.message);
      },
      blobCache: this.blobCacheFor(server, request.videoFile),
      uploadFile: (file, filename, opts) => this.factory.uploadFile(server, file, filename, opts),
      ...(this.ledger === undefined ? {} : {
        ledger: {
          record: (jobId: string) => this.ledger!.record({ server, kind: 'job', id: jobId, jobType: 'asr', model, localId }),
          settle: (jobId: string) => this.ledger!.settle(server, 'job', jobId),
        },
      }),
      ...this.jobTiming,
    });

    const { srt, cues, transcript, plainText, words } = transcriptToSrt(outcome.transcript);
    fs.mkdirSync(request.outputDir, { recursive: true });
    const srtFile = path.join(request.outputDir, `${request.baseName}.srt`);
    const txtFile = path.join(request.outputDir, `${request.baseName}.txt`);
    const temp = `${srtFile}.${process.pid}.part`;
    fs.writeFileSync(temp, srt, 'utf-8');
    fs.renameSync(temp, srtFile);
    fs.writeFileSync(txtFile, plainText, 'utf-8');
    log(`${server} transcribed it: ${cues} cue(s), ${words.length} timed word(s)${transcript.durationS !== null ? `, ${hms(transcript.durationS)}` : ''}, language ${transcript.language}, ${transcript.model}${transcript.revision ? `@${transcript.revision.slice(0, 12)}` : ''}`);
    return { srtFile, txtFile, jobId: outcome.jobId, cues, words, model: transcript.model, revision: transcript.revision, language: transcript.language };
  }

  /**
   * One word alignment on `server`: every window's audio uploaded, ONE `align`
   * job over all of them, `alignment.json` mapped to words in the video's
   * time (crucible-align.ts). Rejects with the runner's outcomes (parked,
   * unavailable, cancelled, failed), or AlignWindowsFailed when any window
   * came back without its words: then nothing is returned at all.
   */
  async align(request: CrucibleAlignRequest): Promise<CrucibleAlignOutcome> {
    const { server, model, localId } = request;
    const log = (line: string): void => this.logger.log(`[${localId}] ${line}`);
    let client;
    try {
      client = await this.factory.clientFor(server);
    } catch (err) {
      throw classifyAsrRefusal(err, server, 'the word alignment');
    }
    let last = 0;
    const plans = request.windows.map((w) => w.plan);
    log(`aligning the words of ${plans.length} stretch(es) on ${server} with ${model} (language ${request.language})`);
    const outcome = await runCrucibleJob({
      client,
      server,
      model,
      jobType: 'align',
      params: { language: request.language, chunks: plans.map((plan) => ({ index: plan.index, text: plan.text })) },
      inputs: request.windows.map((w) => ({ file: w.file, filename: `${w.plan.index}.flac` })),
      artifact: 'alignment.json',
      words: ALIGN_JOB_WORDS,
      // Unique per submission: a lost submit answer is found again by it.
      clientRef: `briefcase:align-words:${localId}:${randomBytes(4).toString('hex')}`,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      onLog: log,
      onProgress: (p) => {
        const mapped = alignProgressToTask(server, p);
        // Never backwards: the queue's bar must not bounce.
        const percent = Math.max(last, mapped.percent);
        last = percent;
        request.onProgress?.(percent, mapped.message);
      },
      uploadFile: (file, filename, opts) => this.factory.uploadFile(server, file, filename, opts),
      ...(this.ledger === undefined ? {} : {
        ledger: {
          record: (jobId: string) => this.ledger!.record({ server, kind: 'job', id: jobId, jobType: 'align', model, localId }),
          settle: (jobId: string) => this.ledger!.settle(server, 'job', jobId),
        },
      }),
      ...this.jobTiming,
    });
    let alignment;
    try {
      alignment = readAlignment(outcome.bytes);
    } catch (err) {
      throw new CrucibleAsrJobFailed(server, outcome.jobId, 'crucible_alignment_unreadable', `alignment.json is unreadable (${(err as Error).message})`, ALIGN_JOB_WORDS.failedTo);
    }
    const words = alignmentToWords(plans, alignment, server);
    log(`${server} aligned ${words.length} word(s) over ${plans.length} stretch(es) with ${alignment.model}`);
    return { jobId: outcome.jobId, model: alignment.model, words };
  }

  private blobCacheFor(server: string, file: string): AsrBlobCache | undefined {
    let key: string;
    try {
      const stat = fs.statSync(file);
      key = [server, path.resolve(file), stat.size, stat.mtimeMs].join('\0');
    } catch {
      return undefined; // runAsrJob names the missing file
    }
    return {
      get: () => this.blobs.get(key) ?? null,
      set: (upload) => {
        this.blobs.delete(key);
        this.blobs.set(key, upload);
        while (this.blobs.size > ASR_BLOB_CACHE_MAX) this.blobs.delete(this.blobs.keys().next().value!);
      },
      drop: () => { this.blobs.delete(key); },
    };
  }
}

/**
 * The file's name on the server. The EXTENSION is what ffmpeg reads the
 * container off, so it is kept exactly; the stem is reduced to safe characters
 * (the server stores it as a file name, and a title can hold anything).
 */
export function safeUploadName(file: string): string {
  const ext = path.extname(file).toLowerCase().replace(/[^.a-z0-9]/g, '');
  const stem = path.basename(file, path.extname(file)).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 80);
  return `${stem || 'media'}${ext || '.bin'}`;
}
