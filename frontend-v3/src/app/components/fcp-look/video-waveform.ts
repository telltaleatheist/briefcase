// A video's waveform, as Scout's timeline and the Cut Room both draw it: min/max peaks of its
// sound on an exact sample grid (backend database/waveform-peaks.ts), at whatever resolution the
// view needs.
//
// - The overview (the whole video, 100 buckets a second) is streamed from the backend once, and
//   filled in as it arrives. Halvings of it (200 ms, 400 ms, ...) are built when it is complete,
//   so a zoomed-out view reads a few buckets a pixel, not thousands.
// - Zoomed in past 10 ms a pixel, the stretch in view is fetched as detail tiles (down to one
//   sample a bucket) from the backend's window endpoint. Until a tile arrives the overview stands
//   in for it, so the view never goes blank.
//
// Bucket k of a run is at exactly start + (firstSample + k * samplesPerBucket) / rate seconds
// on the player's clock. Nothing is inferred from a length and a duration.

export const WAVEFORM_HEADER_BYTES = 40;
const WAVEFORM_MAGIC = 0x46574342; // 'BCWF'
/** The overview's bucket, in samples (10 ms at 48 kHz). */
export const OVERVIEW_SAMPLES_PER_BUCKET = 480;
/** Detail tiles: this many buckets each, at 2^level samples a bucket, level 0..MAX_DETAIL_LEVEL. */
export const TILE_BUCKETS = 4096;
export const MAX_DETAIL_LEVEL = 6;
/**
 * At least this many buckets a column: a bucket that straddles two columns marks its peak in
 * both, so with four a column a peak is drawn at most a quarter of a pixel from where it is.
 */
const BUCKETS_PER_COLUMN = 4;
/** Detail tiles kept (each 16 KB); the least recently drawn go first. */
const MAX_TILES = 96;
/** Tiles asked for this long after the view last moved, so a zoom or scroll in progress asks once. */
const TILE_DEBOUNCE_MS = 90;
const MAX_TILE_REQUESTS = 3;

/** A stretch of the video (player seconds). */
export interface WaveSpan { in: number; out: number; }

export type WaveformState =
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'failed'; message: string };

export interface WaveformHeader {
  rate: number;
  samplesPerBucket: number;
  start: number;
  firstSample: number;
  duration: number;
}

/** A run of buckets on the grid. `length` may be less than the arrays while it is still arriving. */
interface Run {
  samplesPerBucket: number;
  firstSample: number;
  min: Int16Array;
  max: Int16Array;
  length: number;
}

interface Tile {
  run: Run | null;
  state: 'wanted' | 'loading' | 'ready' | 'failed';
  /** When a draw last needed it (ms). */
  used: number;
}

/** Per-column peaks (-1..1); NaN where there is no sound to show (past its ends, or not read yet). */
export interface WaveColumns {
  min: Float32Array;
  max: Float32Array;
}

/** How the waveform reaches the backend: fetch by default, a fake in specs. */
export type WaveformFetch = (url: string, init?: RequestInit) => Promise<Response>;

export function parseHeader(bytes: Uint8Array): WaveformHeader {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < WAVEFORM_HEADER_BYTES || v.getUint32(0, true) !== WAVEFORM_MAGIC) {
    throw new Error('the server did not send a waveform');
  }
  return {
    rate: v.getUint32(8, true),
    samplesPerBucket: v.getUint32(12, true),
    start: v.getFloat64(16, true),
    firstSample: v.getFloat64(24, true),
    duration: v.getFloat64(32, true),
  };
}

/** What a failed waveform request says went wrong. */
async function errorOf(res: Response): Promise<string> {
  try {
    const body = await res.json();
    if (body?.error) return String(body.error);
  } catch { /* not JSON */ }
  return `the server answered ${res.status}`;
}

export class VideoWaveform {
  state: WaveformState = { kind: 'loading' };
  /** The grid, once the header has arrived. */
  header: WaveformHeader | null = null;
  /** The overview, then its halvings (built when it is complete). */
  private levels: Run[] = [];
  private tiles = new Map<string, Tile>();
  private tileTimer: ReturnType<typeof setTimeout> | null = null;
  private tileRequests = 0;
  private listeners = new Set<() => void>();
  private abort = new AbortController();

  constructor(private readonly base: string, private readonly fetcher: WaveformFetch = (u, i) => fetch(u, i)) {
    void this.load();
  }

  /** Call `fn` whenever there is more to draw (data arrived, or the state changed). */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(): void {
    for (const fn of this.listeners) fn();
  }

  /** Stop reading: the video was closed or replaced. */
  dispose(): void {
    this.abort.abort();
    if (this.tileTimer) clearTimeout(this.tileTimer);
    this.listeners.clear();
  }

  private fail(message: string): void {
    this.state = { kind: 'failed', message };
    this.changed();
  }

  private async load(): Promise<void> {
    let res: Response;
    try {
      res = await this.fetcher(this.base, { signal: this.abort.signal });
    } catch (err) {
      if (this.abort.signal.aborted) return;
      this.fail(`the waveform could not be fetched (${(err as Error).message})`);
      return;
    }
    if (!res.ok) {
      this.fail(await errorOf(res));
      return;
    }
    if (!res.body) {
      this.fail('the server sent no waveform');
      return;
    }
    const reader = res.body.getReader();
    let head = new Uint8Array(0);
    let odd: Uint8Array | null = null; // a pair split across chunks
    let run: Run | null = null;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        let bytes: Uint8Array = value;
        if (!run) {
          head = concat(head, bytes);
          if (head.byteLength < WAVEFORM_HEADER_BYTES) continue;
          this.header = parseHeader(head);
          const expected = Math.ceil(this.header.duration * this.header.rate / this.header.samplesPerBucket) + 64;
          run = {
            samplesPerBucket: this.header.samplesPerBucket, firstSample: this.header.firstSample,
            min: new Int16Array(Math.max(1024, expected)), max: new Int16Array(Math.max(1024, expected)), length: 0,
          };
          this.levels = [run];
          bytes = head.subarray(WAVEFORM_HEADER_BYTES);
        }
        if (odd) { bytes = concat(odd, bytes); odd = null; }
        const whole = bytes.byteLength - (bytes.byteLength % 4);
        if (whole < bytes.byteLength) odd = bytes.slice(whole);
        appendPairs(run, bytes.subarray(0, whole));
        this.changed();
      }
    } catch (err) {
      if (this.abort.signal.aborted) return;
      this.fail(`the waveform stopped partway (${(err as Error).message})`);
      return;
    }
    if (!run || run.length === 0) {
      this.fail('the server sent an empty waveform');
      return;
    }
    this.levels = buildLevels(run);
    this.state = { kind: 'ready' };
    this.changed();
  }

  /**
   * The sound from t0 to t1 (player seconds) in n columns: each column the min and max of every
   * bucket that overlaps it, from the finest data there is for that zoom. Columns with nothing to
   * show are NaN. Asks for the detail tiles a deep zoom needs; onChange fires when they arrive.
   */
  columns(t0: number, t1: number, n: number): WaveColumns | null {
    const h = this.header;
    if (!h || !this.levels.length || !(t1 > t0) || n < 1) return null;
    const min = new Float32Array(n).fill(NaN);
    const max = new Float32Array(n).fill(NaN);
    const samplesPerColumn = (t1 - t0) * h.rate / n;
    const s0 = (t0 - h.start) * h.rate;
    const base = this.levels[0];

    // The coarsest overview level with BUCKETS_PER_COLUMN buckets a column, or the base one.
    let level = base;
    for (const l of this.levels) if (l.samplesPerBucket * BUCKETS_PER_COLUMN <= samplesPerColumn) level = l;

    if (samplesPerColumn >= base.samplesPerBucket || this.state.kind !== 'ready') {
      fillFrom(level, s0, samplesPerColumn, 0, n, min, max);
      return { min, max };
    }

    // Deep zoom: detail tiles, the overview wherever a tile hasn't arrived.
    const detail = Math.max(0, Math.min(MAX_DETAIL_LEVEL, Math.floor(Math.log2(samplesPerColumn / BUCKETS_PER_COLUMN))));
    const spb = 1 << detail;
    const tileSamples = TILE_BUCKETS * spb;
    const first = Math.max(0, Math.floor(s0 / tileSamples));
    const last = Math.floor((s0 + samplesPerColumn * n) / tileSamples);
    const now = Date.now();
    let missing = false;
    for (let i = first; i <= last; i++) {
      // Columns [ca, cb) fall in tile i.
      const ca = Math.max(0, Math.floor((i * tileSamples - s0) / samplesPerColumn));
      const cb = Math.min(n, Math.ceil(((i + 1) * tileSamples - s0) / samplesPerColumn));
      if (cb <= ca) continue;
      const tile = this.tile(detail, i);
      tile.used = now;
      if (tile.state === 'ready' && tile.run) fillFrom(tile.run, s0, samplesPerColumn, ca, cb, min, max);
      else {
        fillFrom(base, s0, samplesPerColumn, ca, cb, min, max);
        if (tile.state === 'wanted') missing = true;
      }
    }
    if (missing) this.scheduleTiles();
    return { min, max };
  }

  private tile(level: number, index: number): Tile {
    const key = `${level}:${index}`;
    let t = this.tiles.get(key);
    if (!t) {
      t = { run: null, state: 'wanted', used: Date.now() };
      this.tiles.set(key, t);
    }
    return t;
  }

  /** After the view has been still a moment, fetch the tiles the last draws wanted. */
  private scheduleTiles(): void {
    if (this.tileTimer) clearTimeout(this.tileTimer);
    this.tileTimer = setTimeout(() => {
      this.tileTimer = null;
      this.fetchTiles();
    }, TILE_DEBOUNCE_MS);
  }

  private fetchTiles(): void {
    // Wanted tiles no draw has asked for since the view moved on are dropped, not fetched.
    const stale = Date.now() - 4 * TILE_DEBOUNCE_MS;
    const wanted = [...this.tiles.entries()]
      .filter(([, t]) => t.state === 'wanted')
      .sort((a, b) => b[1].used - a[1].used);
    for (const [key, t] of wanted) {
      if (t.used < stale) { this.tiles.delete(key); continue; }
      if (this.tileRequests >= MAX_TILE_REQUESTS) break;
      const [level, index] = key.split(':').map(Number);
      void this.fetchTile(key, t, level, index);
    }
  }

  private async fetchTile(key: string, tile: Tile, level: number, index: number): Promise<void> {
    tile.state = 'loading';
    this.tileRequests++;
    const spb = 1 << level;
    const url = `${this.base}/window?start=${index * TILE_BUCKETS * spb}&samplesPerBucket=${spb}&buckets=${TILE_BUCKETS}`;
    try {
      const res = await this.fetcher(url, { signal: this.abort.signal });
      if (!res.ok) throw new Error(await errorOf(res));
      const bytes = new Uint8Array(await res.arrayBuffer());
      const h = parseHeader(bytes);
      const n = (bytes.byteLength - WAVEFORM_HEADER_BYTES) >> 2;
      const run: Run = { samplesPerBucket: h.samplesPerBucket, firstSample: h.firstSample, min: new Int16Array(n), max: new Int16Array(n), length: 0 };
      appendPairs(run, bytes.subarray(WAVEFORM_HEADER_BYTES));
      tile.run = run;
      tile.state = 'ready';
    } catch (err) {
      if (this.abort.signal.aborted) return;
      // The overview keeps standing in for this stretch: true peaks, only coarser.
      console.warn(`[waveform] detail for ${key} not loaded: ${(err as Error).message}`);
      tile.state = 'failed';
    } finally {
      this.tileRequests--;
    }
    this.evictTiles();
    this.changed();
    if ([...this.tiles.values()].some(t => t.state === 'wanted')) this.fetchTiles();
  }

  private evictTiles(): void {
    if (this.tiles.size <= MAX_TILES) return;
    const done = [...this.tiles.entries()].filter(([, t]) => t.state === 'ready' || t.state === 'failed')
      .sort((a, b) => a[1].used - b[1].used);
    for (const [key] of done.slice(0, this.tiles.size - MAX_TILES)) this.tiles.delete(key);
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (!a.byteLength) return b;
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

/** Little-endian (min, max) Int16 pairs onto the end of a run, growing it when it is full. */
function appendPairs(run: Run, bytes: Uint8Array): void {
  const n = bytes.byteLength >> 2;
  if (run.length + n > run.min.length) {
    const size = Math.max(run.length + n, Math.ceil(run.min.length * 1.5));
    const min = new Int16Array(size), max = new Int16Array(size);
    min.set(run.min.subarray(0, run.length));
    max.set(run.max.subarray(0, run.length));
    run.min = min;
    run.max = max;
  }
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < n; i++) {
    run.min[run.length + i] = v.getInt16(i * 4, true);
    run.max[run.length + i] = v.getInt16(i * 4 + 2, true);
  }
  run.length += n;
}

/** The overview, then each halving of the one before, down to a few hundred buckets. */
export function buildLevels(base: Run): Run[] {
  const levels = [base];
  let prev = base;
  while (prev.length > 512) {
    const n = Math.ceil(prev.length / 2);
    const min = new Int16Array(n), max = new Int16Array(n);
    for (let k = 0; k < n; k++) {
      const a = 2 * k, b = Math.min(prev.length - 1, a + 1);
      min[k] = Math.min(prev.min[a], prev.min[b]);
      max[k] = Math.max(prev.max[a], prev.max[b]);
    }
    prev = { samplesPerBucket: prev.samplesPerBucket * 2, firstSample: prev.firstSample, min, max, length: n };
    levels.push(prev);
  }
  return levels;
}

/**
 * Columns [ca, cb) from one run: column c covers samples [s0 + c*w, s0 + (c+1)*w) of the grid,
 * and takes the min and max of every bucket overlapping that. Columns outside the run stay NaN.
 */
function fillFrom(run: Run, s0: number, w: number, ca: number, cb: number, min: Float32Array, max: Float32Array): void {
  const S = run.samplesPerBucket;
  for (let c = ca; c < cb; c++) {
    const a = s0 + c * w - run.firstSample;
    const ka = Math.max(0, Math.floor(a / S));
    const kb = Math.min(run.length, Math.max(Math.floor(a / S) + 1, Math.ceil((a + w) / S)));
    if (kb <= ka) continue;
    let lo = run.min[ka], hi = run.max[ka];
    for (let k = ka + 1; k < kb; k++) {
      if (run.min[k] < lo) lo = run.min[k];
      if (run.max[k] > hi) hi = run.max[k];
    }
    min[c] = lo / 32767;
    max[c] = hi / 32767;
  }
}
