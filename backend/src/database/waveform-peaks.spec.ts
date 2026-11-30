import {
  OVERVIEW_SAMPLES_PER_BUCKET, PeakBucketer, WAVEFORM_RATE, decodeHeader, encodeHeader, playerStart, windowRequestError,
} from './waveform-peaks';

/** Float samples as the little-endian bytes ffmpeg pipes. */
function bytesOf(samples: number[]): Buffer {
  const b = Buffer.alloc(samples.length * 4);
  samples.forEach((v, i) => b.writeFloatLE(v, i * 4));
  return b;
}

function pairsOf(bytes: Buffer): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < bytes.length; i += 4) out.push([bytes.readInt16LE(i), bytes.readInt16LE(i + 2)]);
  return out;
}

describe('PeakBucketer', () => {
  it('takes the min and max of each whole bucket of samples, wherever the chunks split them', () => {
    const samples = [0.1, -0.5, 0.25, 1, -1, 0, 0.5, 0.5, -0.25, 0.75];
    const whole = bytesOf(samples);
    const b = new PeakBucketer(3);
    // Chunks cut mid-float, at odd offsets.
    for (const [a, z] of [[0, 5], [5, 6], [6, 19], [19, 40]]) b.push(whole.subarray(a, z));
    b.finish();
    const pairs = pairsOf(b.drain());
    const q = (v: number) => Math.round(v * 32767);
    expect(pairs).toEqual([
      [q(-0.5), q(0.25)],   // samples 0..2
      [q(-1), q(1)],        // 3..5
      [q(-0.25), q(0.5)],   // 6..8
      [q(0.75), q(0.75)],   // 9: the partial last bucket, closed by finish()
    ]);
    expect(b.buckets).toBe(4);
  });

  it('drops the pre-roll it is told to skip, and stops at the bucket count asked for', () => {
    const samples = Array.from({ length: 20 }, (_, i) => i / 100);
    const b = new PeakBucketer(4, 5, 2);
    b.push(bytesOf(samples));
    b.finish();
    const pairs = pairsOf(b.drain());
    const q = (v: number) => Math.round(v * 32767);
    // Samples 5..8 and 9..12; nothing after, and no partial bucket from the rest.
    expect(pairs).toEqual([[q(0.05), q(0.08)], [q(0.09), q(0.12)]]);
    expect(b.full).toBe(true);
  });

  it('hands over what it has made as it goes, nothing twice', () => {
    const b = new PeakBucketer(2);
    b.push(bytesOf([0.5, 0.5, 0.25]));
    expect(pairsOf(b.drain())).toHaveLength(1);
    b.push(bytesOf([0.25, 0.1, 0.1]));
    b.finish();
    expect(pairsOf(b.drain())).toHaveLength(2);
    expect(b.drain().length).toBe(0);
  });

  it('clips past full scale instead of wrapping', () => {
    const b = new PeakBucketer(2);
    b.push(bytesOf([1.7, -3]));
    b.finish();
    expect(pairsOf(b.drain())).toEqual([[-32767, 32767]]);
  });
});

describe('the waveform header', () => {
  it('round-trips the grid it describes', () => {
    const h = { rate: WAVEFORM_RATE, samplesPerBucket: OVERVIEW_SAMPLES_PER_BUCKET, start: 1.976009, firstSample: 123456789, duration: 4559.77 };
    expect(decodeHeader(encodeHeader(h))).toEqual(h);
  });
});

describe('playerStart', () => {
  it('keeps a positive container start (Chromium plays it where it is) and puts a negative one at 0', () => {
    expect(playerStart(2)).toBe(2);
    expect(playerStart(0)).toBe(0);
    expect(playerStart(-0.021333)).toBe(0);
    expect(playerStart(NaN)).toBe(0);
  });
});

describe('windowRequestError', () => {
  it('accepts a whole-sample window and refuses anything vague or too big', () => {
    expect(windowRequestError(48000, 4, 4096)).toBeNull();
    expect(windowRequestError(1.5, 4, 10)).toMatch(/start/);
    expect(windowRequestError(0, 0, 10)).toMatch(/samplesPerBucket/);
    expect(windowRequestError(0, 481, 10)).toMatch(/samplesPerBucket/);
    expect(windowRequestError(0, 4, 0)).toMatch(/buckets/);
    expect(windowRequestError(0, 480, 16384)).toMatch(/at most/);
  });
});
