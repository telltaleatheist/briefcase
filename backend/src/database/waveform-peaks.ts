// The waveform's data: min/max peaks of the sound, on a grid of whole samples, and the binary
// form they travel and are cached in. Pure: no ffmpeg, no files (waveform.service.ts runs those).
//
// Every waveform is decoded to mono at WAVEFORM_RATE. Sample 0 is at `start` on the player's
// clock (seconds), and bucket k of a run covers samples [firstSample + k*S, firstSample + (k+1)*S)
// with S a whole number of samples, so bucket k starts at exactly
//   start + (firstSample + k*S) / rate
// seconds. Nothing is inferred from a length and a duration; the last bucket of a run may be
// partial (it covers whatever samples are left).
//
// The overview is the whole video at OVERVIEW_SAMPLES_PER_BUCKET (100 buckets a second). A window
// is a stretch of it at any S down to one sample, decoded on demand for deep zoom.

/** The rate every waveform is decoded at (Hz). 48 kHz: every common source rate resamples to it,
 *  and a 10 ms bucket is a whole number of samples. */
export const WAVEFORM_RATE = 48000;
/** The overview's bucket: 480 samples, 10 ms, 100 buckets a second. */
export const OVERVIEW_SAMPLES_PER_BUCKET = 480;
/** A window's limits: buckets per request, and the span one request may decode. */
export const WINDOW_MAX_BUCKETS = 16384;
export const WINDOW_MAX_SAMPLES = 120 * WAVEFORM_RATE;

/** 'BCWF', little-endian. */
export const WAVEFORM_MAGIC = 0x46574342;
export const WAVEFORM_FORMAT_VERSION = 1;
/** magic u32, version u16, header bytes u16, rate u32, samplesPerBucket u32, start f64,
 *  firstSample f64, duration f64. Then (min, max) Int16 pairs to the end. */
export const WAVEFORM_HEADER_BYTES = 40;

export interface WaveformHeader {
  rate: number;
  samplesPerBucket: number;
  /** The player time (s) of sample 0. */
  start: number;
  /** The sample bucket 0 starts at. 0 for the overview. */
  firstSample: number;
  /** The video's duration (s) as probed: how far a waveform still being read has to go. */
  duration: number;
}

export function encodeHeader(h: WaveformHeader): Buffer {
  const b = Buffer.alloc(WAVEFORM_HEADER_BYTES);
  b.writeUInt32LE(WAVEFORM_MAGIC, 0);
  b.writeUInt16LE(WAVEFORM_FORMAT_VERSION, 4);
  b.writeUInt16LE(WAVEFORM_HEADER_BYTES, 6);
  b.writeUInt32LE(h.rate, 8);
  b.writeUInt32LE(h.samplesPerBucket, 12);
  b.writeDoubleLE(h.start, 16);
  b.writeDoubleLE(h.firstSample, 24);
  b.writeDoubleLE(h.duration, 32);
  return b;
}

export function decodeHeader(b: Buffer): WaveformHeader {
  if (b.length < WAVEFORM_HEADER_BYTES || b.readUInt32LE(0) !== WAVEFORM_MAGIC) {
    throw new Error('Not a Briefcase waveform');
  }
  if (b.readUInt16LE(4) !== WAVEFORM_FORMAT_VERSION) throw new Error('Unknown waveform version');
  return {
    rate: b.readUInt32LE(8),
    samplesPerBucket: b.readUInt32LE(12),
    start: b.readDoubleLE(16),
    firstSample: b.readDoubleLE(24),
    duration: b.readDoubleLE(32),
  };
}

/** A sample (-1..1, clipped there) as Int16. */
function q(v: number): number {
  const c = v > 1 ? 1 : v < -1 ? -1 : v;
  return Math.round(c * 32767);
}

/**
 * Turns a stream of mono float32 little-endian samples (as ffmpeg pipes them, in chunks of any
 * byte length) into min/max pairs, one per `samplesPerBucket` samples. The first `skip` samples
 * are dropped (a window's pre-roll); at most `maxBuckets` are made. Pairs are collected until
 * drain() takes them, so a caller can pass them on as they are made.
 */
export class PeakBucketer {
  private carry: Buffer | null = null;
  private skipLeft: number;
  private inBucket = 0;
  private lo = 0;
  private hi = 0;
  private pending: Int16Array[] = [];
  private block: Int16Array;
  private blockLen = 0;
  private made = 0;

  constructor(
    private readonly samplesPerBucket: number,
    skip = 0,
    private readonly maxBuckets = Number.POSITIVE_INFINITY,
  ) {
    if (!Number.isInteger(samplesPerBucket) || samplesPerBucket < 1) throw new Error('samplesPerBucket must be a whole number >= 1');
    this.skipLeft = Math.max(0, Math.floor(skip));
    this.block = new Int16Array(8192);
  }

  /** Buckets made so far (complete ones, and the partial last one after finish()). */
  get buckets(): number {
    return this.made;
  }

  /** True once maxBuckets are made: the rest of the stream is not needed. */
  get full(): boolean {
    return this.made >= this.maxBuckets;
  }

  push(chunk: Buffer): void {
    if (this.full) return;
    let bytes = chunk;
    if (this.carry) {
      bytes = Buffer.concat([this.carry, chunk]);
      this.carry = null;
    }
    const whole = bytes.length - (bytes.length % 4);
    if (whole < bytes.length) this.carry = Buffer.from(bytes.subarray(whole));
    if (whole === 0) return;
    // Float32Array needs a 4-byte aligned offset; copy when the chunk isn't.
    const aligned = bytes.byteOffset % 4 === 0 ? bytes : Buffer.from(bytes.subarray(0, whole));
    const samples = new Float32Array(aligned.buffer, aligned.byteOffset, whole / 4);
    this.take(samples);
  }

  private take(samples: Float32Array): void {
    let i = 0;
    const n = samples.length;
    if (this.skipLeft > 0) {
      const s = Math.min(this.skipLeft, n);
      this.skipLeft -= s;
      i = s;
    }
    const S = this.samplesPerBucket;
    let lo = this.lo, hi = this.hi, inBucket = this.inBucket;
    while (i < n) {
      const end = Math.min(n, i + (S - inBucket));
      if (inBucket === 0) { lo = samples[i]; hi = lo; }
      for (let j = i; j < end; j++) {
        const v = samples[j];
        if (v < lo) lo = v;
        else if (v > hi) hi = v;
      }
      inBucket += end - i;
      i = end;
      if (inBucket === S) {
        this.emit(lo, hi);
        inBucket = 0;
        if (this.full) break;
      }
    }
    this.lo = lo; this.hi = hi; this.inBucket = inBucket;
  }

  private emit(lo: number, hi: number): void {
    if (this.blockLen === this.block.length) {
      this.pending.push(this.block);
      this.block = new Int16Array(this.block.length);
      this.blockLen = 0;
    }
    this.block[this.blockLen++] = q(lo);
    this.block[this.blockLen++] = q(hi);
    this.made++;
  }

  /** The stream ended: a partial last bucket is closed with the samples it has. */
  finish(): void {
    if (this.inBucket > 0 && !this.full) {
      this.emit(this.lo, this.hi);
      this.inBucket = 0;
    }
  }

  /** The (min, max) pairs made since the last drain, as little-endian bytes. */
  drain(): Buffer {
    const parts = [...this.pending, this.block.subarray(0, this.blockLen)];
    this.pending = [];
    this.block = new Int16Array(this.block.length);
    this.blockLen = 0;
    const total = parts.reduce((a, p) => a + p.length, 0);
    const out = Buffer.alloc(total * 2);
    let o = 0;
    for (const p of parts) {
      Buffer.from(p.buffer, p.byteOffset, p.length * 2).copy(out, o);
      o += p.length * 2;
    }
    return out;
  }
}

/** Why a window request is refused, or null when it is a sound one. */
export function windowRequestError(firstSample: number, samplesPerBucket: number, buckets: number): string | null {
  if (!Number.isInteger(firstSample) || firstSample < 0) return 'start must be a whole sample index >= 0';
  if (!Number.isInteger(samplesPerBucket) || samplesPerBucket < 1 || samplesPerBucket > OVERVIEW_SAMPLES_PER_BUCKET) {
    return `samplesPerBucket must be a whole number from 1 to ${OVERVIEW_SAMPLES_PER_BUCKET}`;
  }
  if (!Number.isInteger(buckets) || buckets < 1 || buckets > WINDOW_MAX_BUCKETS) {
    return `buckets must be a whole number from 1 to ${WINDOW_MAX_BUCKETS}`;
  }
  if (samplesPerBucket * buckets > WINDOW_MAX_SAMPLES) return `a window may span at most ${WINDOW_MAX_SAMPLES / WAVEFORM_RATE} s`;
  return null;
}

/**
 * The player's clock against ffmpeg's. ffmpeg (without -copyts) puts the container's start time
 * at 0; Chromium plays a positive container start where it is (an MP4 whose streams begin at 2 s
 * shows its first frame at currentTime 2), and only rebases a negative one (encoder priming) to
 * 0. So sample 0 of what ffmpeg decodes is at the container start on the player's clock, or at 0.
 */
export function playerStart(containerStart: number | undefined): number {
  return Number.isFinite(containerStart) && (containerStart as number) > 0 ? (containerStart as number) : 0;
}
