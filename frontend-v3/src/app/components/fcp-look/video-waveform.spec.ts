import { OVERVIEW_SAMPLES_PER_BUCKET, TILE_BUCKETS, VideoWaveform, WAVEFORM_HEADER_BYTES, WaveformFetch, buildLevels } from './video-waveform';
import { waveReach } from './fcp-canvas';

const RATE = 48000;

/** A waveform response: the header, then (min, max) pairs. */
function waveBytes(h: { samplesPerBucket: number; start?: number; firstSample?: number; duration: number }, pairs: Array<[number, number]>): Uint8Array {
  const b = new Uint8Array(WAVEFORM_HEADER_BYTES + pairs.length * 4);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x46574342, true);
  v.setUint16(4, 1, true);
  v.setUint16(6, WAVEFORM_HEADER_BYTES, true);
  v.setUint32(8, RATE, true);
  v.setUint32(12, h.samplesPerBucket, true);
  v.setFloat64(16, h.start ?? 0, true);
  v.setFloat64(24, h.firstSample ?? 0, true);
  v.setFloat64(32, h.duration, true);
  pairs.forEach(([lo, hi], i) => {
    v.setInt16(WAVEFORM_HEADER_BYTES + i * 4, Math.round(lo * 32767), true);
    v.setInt16(WAVEFORM_HEADER_BYTES + i * 4 + 2, Math.round(hi * 32767), true);
  });
  return b;
}

/** A response streaming `bytes` in chunks cut at the given offsets. */
function streamed(bytes: Uint8Array, cuts: number[]): Response {
  const parts: Uint8Array[] = [];
  let at = 0;
  for (const c of [...cuts, bytes.byteLength]) { parts.push(bytes.slice(at, c)); at = c; }
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) { parts.forEach(p => ctrl.enqueue(p)); ctrl.close(); },
  });
  return new Response(body, { status: 200 });
}

/** 60 s of silence with one loud bucket at `clickAt` seconds. */
function overviewWithClick(clickAt: number, start = 0): Uint8Array {
  const n = 60 * 100;
  const pairs: Array<[number, number]> = Array.from({ length: n }, () => [0, 0]);
  pairs[Math.floor((clickAt - start) * 100)] = [-0.9, 0.9];
  return waveBytes({ samplesPerBucket: OVERVIEW_SAMPLES_PER_BUCKET, start, duration: 60 }, pairs);
}

async function ready(w: VideoWaveform): Promise<void> {
  for (let i = 0; i < 50 && w.state.kind === 'loading'; i++) await new Promise(r => setTimeout(r, 5));
}

describe('VideoWaveform', () => {
  it('reads the overview however the stream is cut, and draws a click in the column of its true time', async () => {
    const bytes = overviewWithClick(37.25);
    const fetcher: WaveformFetch = async () => streamed(bytes, [3, 41, 42, 1001, 5003]);
    const w = new VideoWaveform('/w', fetcher);
    await ready(w);
    expect(w.state.kind).toBe('ready');
    // 30..40 s in 1000 columns (10 ms each): the click's bucket is column 725.
    const cols = w.columns(30, 40, 1000)!;
    const loud = [...cols.max].findIndex(v => v > 0.5);
    expect(loud).toBe(725);
    expect(cols.max[724]).toBe(0);
    // The whole minute in 300 columns: one column holds it, the one for 37.25 s.
    const wide = w.columns(0, 60, 300)!;
    expect([...wide.max].findIndex(v => v > 0.5)).toBe(Math.floor(37.25 / 0.2));
    w.dispose();
  });

  it('puts bucket 0 at the start the server says (a video whose streams begin at 2 s)', async () => {
    const w = new VideoWaveform('/w', async () => streamed(overviewWithClick(12.5, 2), []));
    await ready(w);
    const cols = w.columns(12, 13, 100)!;
    expect([...cols.max].findIndex(v => v > 0.5)).toBe(50);
    // Before the sound starts there is nothing to draw.
    expect(Number.isNaN(w.columns(0, 1, 10)!.max[0])).toBe(true);
    w.dispose();
  });

  it('says why when the server has no waveform', async () => {
    const w = new VideoWaveform('/w', async () => new Response(JSON.stringify({ success: false, error: 'This video has no sound.' }), { status: 422 }));
    await ready(w);
    expect(w.state).toEqual({ kind: 'failed', message: 'This video has no sound.' });
  });

  it('says the waveform stopped when the stream breaks off', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) { ctrl.enqueue(overviewWithClick(1).slice(0, 400)); ctrl.error(new Error('network gone')); },
    });
    const w = new VideoWaveform('/w', async () => new Response(body));
    await ready(w);
    expect(w.state.kind).toBe('failed');
    expect((w.state as { message: string }).message).toContain('stopped partway');
  });

  it('zoomed past 10 ms a column, fetches detail tiles and draws from them when they come', async () => {
    const urls: string[] = [];
    const clickSample = Math.round(37.2512 * RATE);
    const fetcher: WaveformFetch = async (url: string) => {
      urls.push(url);
      if (!url.includes('/window')) return streamed(overviewWithClick(37.2512), []);
      const q = new URL(url, 'http://x').searchParams;
      const first = Number(q.get('start')), spb = Number(q.get('samplesPerBucket')), n = Number(q.get('buckets'));
      const pairs: Array<[number, number]> = Array.from({ length: n }, (_, k) => {
        const s = first + k * spb;
        return s <= clickSample && clickSample < s + spb ? [-0.9, 0.9] : [0, 0];
      });
      return new Response(waveBytes({ samplesPerBucket: spb, firstSample: first, duration: 60 }, pairs));
    };
    const w = new VideoWaveform('/w', fetcher);
    await ready(w);
    let changes = 0;
    w.onChange(() => changes++);
    // 37.2 .. 37.3 s in 1000 columns: 4.8 samples a column, so one-sample tiles.
    const before = w.columns(37.2, 37.3, 1000)!;
    // Until the tile comes, the overview's 10 ms bucket stands in (480 samples wide).
    expect([...before.max].filter(v => v > 0.5).length).toBeGreaterThan(50);
    await new Promise(r => setTimeout(r, 200));
    const tileUrl = urls.find(u => u.includes('/window'))!;
    expect(tileUrl).toContain('samplesPerBucket=1&');
    expect(tileUrl).toContain(`buckets=${TILE_BUCKETS}`);
    expect(changes).toBeGreaterThan(0);
    const after = w.columns(37.2, 37.3, 1000)!;
    const loud = [...after.max].map((v, i) => v > 0.5 ? i : -1).filter(i => i >= 0);
    // Now the click is where it is to the column: (37.2512 - 37.2) / 0.0001 = column 512.
    expect(loud.length).toBeLessThanOrEqual(2);
    expect(Math.abs(loud[0] - 512)).toBeLessThanOrEqual(1);
    w.dispose();
  });
});

describe('buildLevels', () => {
  it('halves the overview until it is a few hundred buckets, keeping every peak', () => {
    const n = 5000;
    const min = new Int16Array(n), max = new Int16Array(n);
    max[4321] = 30000;
    min[17] = -20000;
    const levels = buildLevels({ samplesPerBucket: 480, firstSample: 0, min, max, length: n });
    expect(levels.map(l => l.samplesPerBucket)).toEqual([480, 960, 1920, 3840, 7680]);
    for (const l of levels) {
      expect(l.max[Math.floor(4321 * 480 / l.samplesPerBucket)]).toBe(30000);
      expect(l.min[Math.floor(17 * 480 / l.samplesPerBucket)]).toBe(-20000);
    }
  });
});

describe('waveReach', () => {
  it('draws decibels: full scale fills, -24 dB is half way, -48 dB and quieter is on the line, signs kept', () => {
    expect(waveReach(1)).toBeCloseTo(1);
    expect(waveReach(Math.pow(10, -24 / 20))).toBeCloseTo(0.5);
    expect(waveReach(-Math.pow(10, -24 / 20))).toBeCloseTo(-0.5);
    expect(waveReach(Math.pow(10, -60 / 20))).toBe(0);
    expect(waveReach(0)).toBe(0);
  });
});
