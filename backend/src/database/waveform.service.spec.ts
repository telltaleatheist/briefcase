// The waveform against files with clicks at known times: each click must be drawn where the
// player plays it, in the overview (to the 10 ms bucket) and in a deep-zoom window (to the
// sample's millisecond), at the start, middle and end of the file, including a file whose sound
// starts after its picture and one whose streams start at 2 s. Runs ffmpeg; skipped without it.

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { WaveformService, WaveformSource, WaveformUnavailableError, waveformCacheDir } from './waveform.service';
import { OVERVIEW_SAMPLES_PER_BUCKET, WAVEFORM_HEADER_BYTES, WAVEFORM_RATE, decodeHeader } from './waveform-peaks';

function which(bin: string): string | null {
  try {
    return execFileSync('/bin/sh', ['-c', `command -v ${bin}`]).toString().trim() || null;
  } catch {
    return null;
  }
}

const FFMPEG = which('ffmpeg');
const FFPROBE = which('ffprobe');
const run = FFMPEG && FFPROBE && process.platform !== 'win32' ? describe : describe.skip;

const DURATION = 130;
const CLICKS = [0.5, 33.333, 64, 99.99, 129.2];
const BURST = 0.006;

/** Mono float32 at `rate`: silence with a 6 ms 1 kHz burst (amplitude 0.9) from exactly each click. */
function clickTrack(rate: number): Buffer {
  const samples = new Float32Array(Math.round(DURATION * rate));
  for (const t of CLICKS) {
    const s0 = Math.round(t * rate);
    for (let i = 0; i < Math.round(BURST * rate); i++) samples[s0 + i] = 0.9 * Math.sin(2 * Math.PI * 1000 * i / rate);
  }
  return Buffer.from(samples.buffer);
}

function ffmpeg(args: string[]): void {
  execFileSync(FFMPEG!, ['-v', 'error', '-y', ...args]);
}

run('WaveformService (ffmpeg)', () => {
  const savedHome = process.env.HOME;
  let dir: string;
  let service: WaveformService;
  const files: Record<string, { path: string; offset: number }> = {};

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcwf-spec-'));
    // A throwaway HOME: ffmpeg found as an installed component, the cache in its Library.
    process.env.HOME = dir;
    process.env.XDG_CACHE_HOME = path.join(dir, '.cache');
    const comp = path.join(dir, 'Library', 'Application Support', 'briefcase', 'components');
    const tools = path.join(comp, 'ffmpeg-tools');
    fs.mkdirSync(tools, { recursive: true });
    fs.symlinkSync(FFMPEG!, path.join(tools, 'ffmpeg'));
    fs.symlinkSync(FFPROBE!, path.join(tools, 'ffprobe'));
    fs.writeFileSync(path.join(comp, 'installed.json'),
      JSON.stringify({ components: { 'ffmpeg-tools': { dir: tools, entry: 'ffmpeg', kind: 'binary' } } }));
    if (process.platform === 'linux') {
      // runtime-paths reads ~/.config on Linux.
      fs.mkdirSync(path.join(dir, '.config'), { recursive: true });
      fs.symlinkSync(path.join(dir, 'Library', 'Application Support', 'briefcase'), path.join(dir, '.config', 'briefcase'));
    }

    const raw48 = path.join(dir, 'clicks48.f32');
    const raw44 = path.join(dir, 'clicks44.f32');
    fs.writeFileSync(raw48, clickTrack(48000));
    fs.writeFileSync(raw44, clickTrack(44100));
    const picture = ['-f', 'lavfi', '-i', `color=c=black:s=64x36:r=30:d=${DURATION + 1}`];
    const enc = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k'];

    // Sound and picture from 0, 48 kHz.
    files.plain = { path: path.join(dir, 'plain.mp4'), offset: 0 };
    ffmpeg(['-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', raw48, ...picture, '-shortest', ...enc, files.plain.path]);

    // 44.1 kHz sound starting 0.5 s after the picture.
    const late = path.join(dir, 'late-src.mp4');
    ffmpeg([...picture, '-f', 'f32le', '-ar', '44100', '-ac', '1', '-i', raw44, '-map', '0:v', '-map', '1:a', ...enc, late]);
    files.late = { path: path.join(dir, 'late.mp4'), offset: 0.5 };
    ffmpeg(['-i', late, '-itsoffset', '0.5', '-i', late, '-map', '0:v', '-map', '1:a', '-c', 'copy', files.late.path]);

    // Both streams starting at 2 s: Chromium shows currentTime 2 at the first frame.
    files.shifted = { path: path.join(dir, 'shifted.mp4'), offset: 2 };
    ffmpeg(['-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', raw48, ...picture, '-shortest', ...enc, '-output_ts_offset', '2', files.shifted.path]);

    files.silent = { path: path.join(dir, 'silent.mp4'), offset: 0 };
    ffmpeg([...picture, '-t', '2', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', files.silent.path]);

    service = new WaveformService();
  }, 120_000);

  afterAll(() => {
    process.env.HOME = savedHome;
    delete process.env.XDG_CACHE_HOME;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function readOverview(source: WaveformSource): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const parts: Buffer[] = [];
      service.readOverview(source, {
        data: b => parts.push(b),
        end: () => resolve(Buffer.concat(parts)),
        fail: reject,
      });
    });
  }

  /** Peak magnitude per bucket, and the grid's numbers. */
  function parse(bytes: Buffer) {
    const header = decodeHeader(bytes);
    const n = (bytes.length - WAVEFORM_HEADER_BYTES) / 4;
    const peak = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const o = WAVEFORM_HEADER_BYTES + k * 4;
      peak[k] = Math.max(Math.abs(bytes.readInt16LE(o)), Math.abs(bytes.readInt16LE(o + 2))) / 32767;
    }
    const timeOf = (k: number) => header.start + (header.firstSample + k * header.samplesPerBucket) / header.rate;
    return { header, peak, timeOf };
  }

  for (const name of ['plain', 'late', 'shifted']) {
    it(`draws every click of the ${name} file in the overview bucket that holds its true time`, async () => {
      const { path: file, offset } = files[name];
      const source = await service.describe(file);
      const { header, peak, timeOf } = parse(await readOverview(source));
      expect(header.rate).toBe(WAVEFORM_RATE);
      expect(header.samplesPerBucket).toBe(OVERVIEW_SAMPLES_PER_BUCKET);
      for (const click of CLICKS) {
        const truth = click + offset;
        // The loudest bucket within 2 s of where the click plays.
        let best = -1;
        for (let k = 0; k < peak.length; k++) {
          const t = timeOf(k);
          if (Math.abs(t - truth) <= 2 && (best < 0 || peak[k] > peak[best])) best = k;
        }
        expect(peak[best]).toBeGreaterThan(0.5);
        // Its bucket holds the click's start, or is the next one (the burst lasts 6 ms).
        const bucketOfTruth = Math.floor((truth - header.start) * header.rate / header.samplesPerBucket);
        expect([bucketOfTruth, bucketOfTruth + 1]).toContain(best);
        expect(timeOf(best)).toBeGreaterThan(truth - 0.0101);
        expect(timeOf(best)).toBeLessThan(truth + BURST);
      }
      // Covers the whole sound, to where it ends on the player's clock.
      expect(Math.abs(timeOf(peak.length) - (DURATION + offset))).toBeLessThan(0.1);
    }, 60_000);

    it(`finds where each click of the ${name} file starts to the millisecond in a one-sample window`, async () => {
      const { path: file, offset } = files[name];
      const source = await service.describe(file);
      for (const click of CLICKS) {
        const truth = click + offset;
        const first = Math.max(0, Math.round((truth - 0.05 - source.start) * WAVEFORM_RATE));
        const { peak, timeOf } = parse(await service.window(source, first, 1, Math.round(0.1 * WAVEFORM_RATE)));
        const onset = peak.findIndex(v => v > 0.1);
        expect(onset).toBeGreaterThanOrEqual(0);
        expect(Math.abs(timeOf(onset) - truth)).toBeLessThan(0.002);
      }
    }, 60_000);
  }

  it('keeps a finished overview on disk, and the next reader gets the same bytes from it', async () => {
    const source = await service.describe(files.plain.path);
    const cached = service.cachedOverview(source);
    expect(cached).not.toBeNull();
    expect(path.dirname(cached!)).toBe(waveformCacheDir());
    expect(fs.readFileSync(cached!).equals(await readOverview(source))).toBe(true);
  }, 60_000);

  it('says plainly that a video without sound has no waveform', async () => {
    await expect(service.describe(files.silent.path)).rejects.toThrow(WaveformUnavailableError);
    await expect(service.describe(files.silent.path)).rejects.toThrow('This video has no sound.');
  });
});
