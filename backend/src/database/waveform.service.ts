import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  FfmpegBridge,
  FfprobeBridge,
  getRuntimePaths,
  verifyBinary,
} from '../bridges';
import {
  OVERVIEW_SAMPLES_PER_BUCKET,
  PeakBucketer,
  WAVEFORM_FORMAT_VERSION,
  WAVEFORM_RATE,
  encodeHeader,
  playerStart,
} from './waveform-peaks';

/** A waveform can't be made for this file, and why, in words for the user. */
export class WaveformUnavailableError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** The file a waveform is made from: where it is, which version of it, and its clock. */
export interface WaveformSource {
  path: string;
  /** Path + size + mtime: a file replaced in place (a normalize, a re-encode) gets a new waveform. */
  key: string;
  /** The player time (s) of the first decoded sample (see playerStart). */
  start: number;
  duration: number;
}

/** Someone reading an overview while it is made. */
export interface OverviewListener {
  data(bytes: Buffer): void;
  end(): void;
  fail(error: Error): void;
}

interface OverviewJob {
  source: WaveformSource;
  header: Buffer;
  made: Buffer[];
  listeners: Set<OverviewListener>;
  processId: string;
  done: boolean;
}

/** The disk cache's ceiling; past it the least recently read waveforms go. ~120 three-hour streams. */
const CACHE_MAX_BYTES = 512 * 1024 * 1024;
/** Pass pairs on to readers at least this often while an overview is made (~41 s of sound). */
const FLUSH_BUCKETS = 4096;
/** A window decodes from this far before where it starts (then drops it), so the decoder is warm. */
const WINDOW_PREROLL_SAMPLES = WAVEFORM_RATE / 2;

/**
 * The OS's cache folder for Briefcase's waveforms: ~/Library/Caches/briefcase/waveforms on a Mac,
 * %LOCALAPPDATA%\briefcase\Cache\waveforms on Windows, $XDG_CACHE_HOME/briefcase/waveforms
 * elsewhere. A waveform is derived from the file alone, so it belongs to no library, and the OS
 * may clear it: it is made again on the next open.
 */
export function waveformCacheDir(): string {
  const home = process.env.HOME || os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Caches', 'briefcase', 'waveforms');
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return path.join(local, 'briefcase', 'Cache', 'waveforms');
  }
  return path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'briefcase', 'waveforms');
}

/**
 * A video's waveform: min/max peaks of its sound on an exact sample grid (waveform-peaks.ts).
 *
 * The overview (the whole video, 100 buckets a second) is decoded once, streamed to whoever asked
 * as it is made, and kept on disk; a window (a stretch at down to one sample a bucket, for deep
 * zoom) is decoded on demand from just that stretch. Nothing is held in memory but what is being
 * made: ffmpeg's output is bucketed as it arrives.
 */
@Injectable()
export class WaveformService {
  private readonly logger = new Logger(WaveformService.name);
  private readonly jobs = new Map<string, OverviewJob>();
  private readonly sources = new Map<string, WaveformSource>();
  private ffmpeg: FfmpegBridge;
  private ffprobe: FfprobeBridge;
  /** Resolved ffmpeg path the current bridges were built for; gates lazy rebuild. */
  private ffmpegBinaryPath?: string;

  constructor() {
    // Resolve the binary paths but DEFER verification to use time
    // (ensureFfmpegReady). Verifying (and throwing) here would take the whole Nest
    // bootstrap down whenever ffmpeg hasn't been downloaded yet, preventing the
    // backend from serving the first-run setup wizard.
    const { ffmpeg, ffprobe } = getRuntimePaths();
    if (fs.existsSync(ffmpeg) && fs.existsSync(ffprobe)) {
      this.ffmpeg = new FfmpegBridge(ffmpeg);
      this.ffprobe = new FfprobeBridge(ffprobe);
      this.ffmpegBinaryPath = ffmpeg;
    } else {
      this.logger.warn(
        `WaveformService: FFmpeg not installed yet (expected at ${ffmpeg}). ` +
        `Deferring until first-run setup installs the ffmpeg-tools component.`
      );
    }
  }

  /**
   * Resolve + verify ffmpeg/ffprobe at USE time (never at boot). getRuntimePaths()
   * re-reads downloaded-component state on every call, so a binary installed by
   * first-run setup is picked up here WITHOUT a backend restart.
   */
  private ensureFfmpegReady(): void {
    const { ffmpeg, ffprobe } = getRuntimePaths();
    if (this.ffmpegBinaryPath === ffmpeg && fs.existsSync(ffmpeg) && fs.existsSync(ffprobe)) {
      return;
    }
    if (!fs.existsSync(ffmpeg) || !fs.existsSync(ffprobe)) {
      throw new WaveformUnavailableError(
        'FFmpeg is not installed: complete first-run setup or install it in Settings → Components.', 503,
      );
    }
    verifyBinary(ffmpeg, 'FFmpeg');
    verifyBinary(ffprobe, 'FFprobe');
    this.ffmpeg = new FfmpegBridge(ffmpeg);
    this.ffprobe = new FfprobeBridge(ffprobe);
    this.ffmpegBinaryPath = ffmpeg;
  }

  /** The file's identity and clock (probed once per version of the file). */
  async describe(videoPath: string): Promise<WaveformSource> {
    this.ensureFfmpegReady();
    let stat: fs.Stats;
    try {
      stat = fs.statSync(videoPath);
    } catch {
      throw new WaveformUnavailableError('The video file is not on disk.', 404);
    }
    const key = crypto.createHash('sha1')
      .update(`${videoPath}\n${stat.size}\n${stat.mtimeMs}\nv${WAVEFORM_FORMAT_VERSION}`)
      .digest('hex');
    const known = this.sources.get(key);
    if (known) return known;

    const probe = await this.ffprobe.probe(videoPath);
    if (!probe.streams.some(s => s.codec_type === 'audio')) {
      throw new WaveformUnavailableError('This video has no sound.', 422);
    }
    const duration = parseFloat(probe.format.duration ?? '');
    const containerStart = parseFloat(probe.format.start_time ?? '');
    const source: WaveformSource = {
      path: videoPath,
      key,
      start: playerStart(containerStart),
      duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
    };
    if (this.sources.size >= 256) this.sources.clear();
    this.sources.set(key, source);
    return source;
  }

  /**
   * The mono 48 kHz float decode of the first audio stream, from `seekSeconds` (on ffmpeg's clock,
   * which starts at the container start) for `seconds`. aresample's async fill with first_pts=0
   * pads a stream that starts late (audio after video, or after a seek point) with silence and
   * fills gaps, so sample n of the output is exactly n / 48000 s after the seek point.
   */
  private decodeArgs(videoPath: string, seekSeconds?: number, seconds?: number): string[] {
    return [
      '-v', 'error', '-nostdin',
      ...(seekSeconds !== undefined ? ['-ss', seekSeconds.toFixed(6)] : []),
      '-i', videoPath,
      ...(seconds !== undefined ? ['-t', seconds.toFixed(6)] : []),
      '-map', '0:a:0', '-vn', '-sn', '-dn',
      '-af', `aresample=${WAVEFORM_RATE}:async=1:first_pts=0`,
      '-ac', '1',
      '-f', 'f32le', '-',
    ];
  }

  private cachePath(source: WaveformSource): string {
    return path.join(waveformCacheDir(), `${source.key}.bcwf`);
  }

  /** The finished overview on disk, or null. Reading it marks it recently used. */
  cachedOverview(source: WaveformSource): string | null {
    const p = this.cachePath(source);
    if (!fs.existsSync(p)) return null;
    const now = new Date();
    try { fs.utimesSync(p, now, now); } catch { /* read-only cache: still usable */ }
    return p;
  }

  /**
   * Read the overview while it is made: the header and every pair so far now, the rest as it
   * comes. One decode serves everyone reading the same file; it stops when the last reader goes
   * (a closed Scout tab must not keep a three-hour decode running), and a finished one is kept
   * on disk. Returns the unsubscribe.
   */
  readOverview(source: WaveformSource, listener: OverviewListener): () => void {
    let job = this.jobs.get(source.key);
    if (!job) job = this.startOverview(source);
    listener.data(Buffer.concat([job.header, ...job.made]));
    job.listeners.add(listener);
    const j = job;
    return () => {
      if (!j.listeners.delete(listener) || j.done || j.listeners.size > 0) return;
      this.logger.log(`Waveform of ${path.basename(source.path)}: nobody is reading it, stopping`);
      j.done = true;
      this.jobs.delete(source.key);
      this.ffmpeg.abort(j.processId);
    };
  }

  private startOverview(source: WaveformSource): OverviewJob {
    const header = encodeHeader({
      rate: WAVEFORM_RATE,
      samplesPerBucket: OVERVIEW_SAMPLES_PER_BUCKET,
      start: source.start,
      firstSample: 0,
      duration: source.duration,
    });
    const job: OverviewJob = {
      source, header, made: [], listeners: new Set(), done: false,
      processId: `waveform-${crypto.randomBytes(6).toString('hex')}`,
    };
    this.jobs.set(source.key, job);
    const bucketer = new PeakBucketer(OVERVIEW_SAMPLES_PER_BUCKET);
    let flushedAt = 0;
    const flush = () => {
      const bytes = bucketer.drain();
      flushedAt = bucketer.buckets;
      if (!bytes.length) return;
      job.made.push(bytes);
      for (const l of job.listeners) l.data(bytes);
    };
    const t0 = Date.now();
    this.logger.log(`Waveform of ${path.basename(source.path)}: reading its sound`);
    this.ffmpeg.runWithPipe(this.decodeArgs(source.path), chunk => {
      if (job.done) return;
      bucketer.push(chunk);
      if (bucketer.buckets - flushedAt >= FLUSH_BUCKETS) flush();
    }, { processId: job.processId }).then(result => {
      if (job.done) return; // stopped: nobody was reading
      job.done = true;
      this.jobs.delete(source.key);
      if (!result.success) {
        const error = new Error(`The sound could not be read: ${result.error || 'ffmpeg failed'}`);
        this.logger.error(`Waveform of ${path.basename(source.path)} failed: ${error.message}`);
        for (const l of job.listeners) l.fail(error);
        return;
      }
      bucketer.finish();
      flush();
      if (bucketer.buckets === 0) {
        const error = new Error('The sound could not be read: ffmpeg decoded nothing');
        for (const l of job.listeners) l.fail(error);
        return;
      }
      this.logger.log(`Waveform of ${path.basename(source.path)}: ${bucketer.buckets} buckets in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      this.store(source, [job.header, ...job.made]);
      for (const l of job.listeners) l.end();
    }, (err: Error) => {
      job.done = true;
      this.jobs.delete(source.key);
      for (const l of job.listeners) l.fail(err);
    });
    return job;
  }

  /** Keep a finished overview, then trim the cache back under its ceiling, oldest read first. */
  private store(source: WaveformSource, parts: Buffer[]): void {
    const dir = waveformCacheDir();
    const dest = this.cachePath(source);
    const tmp = `${dest}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tmp, Buffer.concat(parts));
      fs.renameSync(tmp, dest);
    } catch (err) {
      this.logger.warn(`Waveform not cached (${(err as Error).message}); it will be read again next time`);
      try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
      return;
    }
    try {
      const entries = fs.readdirSync(dir)
        .filter(f => f.endsWith('.bcwf'))
        .map(f => {
          const st = fs.statSync(path.join(dir, f));
          return { file: path.join(dir, f), size: st.size, used: st.mtimeMs };
        })
        .sort((a, b) => b.used - a.used);
      let total = 0;
      for (const e of entries) {
        total += e.size;
        if (total > CACHE_MAX_BYTES && e.file !== dest) fs.rmSync(e.file, { force: true });
      }
    } catch (err) {
      this.logger.warn(`Waveform cache not trimmed: ${(err as Error).message}`);
    }
  }

  /**
   * A window: `buckets` buckets of `samplesPerBucket` samples from sample `firstSample` (on the
   * overview's grid: sample 0 is at source.start), decoded from just that stretch. Returned as a
   * header and pairs, like the overview. Past the end of the sound it is shorter.
   */
  async window(source: WaveformSource, firstSample: number, samplesPerBucket: number, buckets: number): Promise<Buffer> {
    this.ensureFfmpegReady();
    const preroll = Math.min(firstSample, WINDOW_PREROLL_SAMPLES);
    const seekSample = firstSample - preroll;
    const need = samplesPerBucket * buckets;
    const bucketer = new PeakBucketer(samplesPerBucket, preroll, buckets);
    const result = await this.ffmpeg.runWithPipe(
      // A little past the end so the last bucket is whole; the bucketer stops at `buckets`.
      this.decodeArgs(source.path, seekSample / WAVEFORM_RATE, (preroll + need) / WAVEFORM_RATE + 0.05),
      chunk => bucketer.push(chunk),
    );
    if (!result.success) throw new Error(`The sound could not be read: ${result.error || 'ffmpeg failed'}`);
    bucketer.finish();
    return Buffer.concat([
      encodeHeader({ rate: WAVEFORM_RATE, samplesPerBucket, start: source.start, firstSample, duration: source.duration }),
      bucketer.drain(),
    ]);
  }
}
