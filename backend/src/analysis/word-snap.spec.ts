import { describe, expect, it } from '@jest/globals';
import { WAVEFORM_HEADER_BYTES, encodeHeader } from '../database/waveform-peaks';
import { chatTranscript } from '../video-chat/chat-transcript';
import { placeMarker } from '../video-chat/add-marker-tool';
import { snapHighlights, type HighlightMarker } from './flag-highlights';
import { chunkWords, matchPassage } from './passage-anchor';
import { envelopeOf } from './word-snap-audio';
import {
  END_LOOKAHEAD_S,
  ENVELOPE_BUCKET_S,
  START_LOOKBACK_S,
  WordSnapper,
  landOnFrame,
  mapWordsToSentences,
  quietAfter,
  quietBefore,
  type Envelope,
  type SnapWord,
} from './word-snap';

/** Analysis and Ask place passages on the video's words: word times, then the quiet around them, then a frame. */

/** Two cues (sentences) of several seconds, and the words inside them with their own times. */
const SENTENCES = [
  { start: 10, end: 16, text: "Well, the vote was close. Nobody expected it!" },
  { start: 16, end: 22, text: "Then don't trust the e.g. polls." },
];
const WORDS: SnapWord[] = [
  { start: 10.42, end: 10.7, text: 'Well,' },
  { start: 10.8, end: 10.95, text: 'the' },
  { start: 10.95, end: 11.3, text: 'vote' },
  { start: 11.3, end: 11.5, text: 'was' },
  { start: 11.5, end: 12.1, text: 'close.' },
  { start: 12.9, end: 13.4, text: 'Nobody' },
  { start: 13.4, end: 13.9, text: 'expected' },
  { start: 13.9, end: 14.2, text: 'it!' },
  { start: 17.05, end: 17.3, text: 'Then' },
  { start: 17.3, end: 17.6, text: "don't" },
  { start: 17.6, end: 17.9, text: 'trust' },
  { start: 17.9, end: 18.0, text: 'the' },
  { start: 18.0, end: 18.4, text: 'e.g.' },
  { start: 18.4, end: 18.95, text: 'polls.' },
];

/** An envelope at ENVELOPE_BUCKET_S from `start` to `end`: silent (0.001) except where `loud` spans say (0.5). */
function envelope(start: number, end: number, loud: Array<[number, number]>): Envelope {
  const n = Math.round((end - start) / ENVELOPE_BUCKET_S);
  const peaks = Array.from({ length: n }, (_u, k) => {
    const t = start + k * ENVELOPE_BUCKET_S;
    return loud.some(([a, b]) => t >= a && t < b) ? 0.5 : 0.001;
  });
  return { start, bucketSeconds: ENVELOPE_BUCKET_S, peaks };
}

describe('mapWordsToSentences: the sentences\' words are the stored words, one to one', () => {
  it('matches every word, a word that normalises to two ("e.g.") standing for both', () => {
    const map = mapWordsToSentences(SENTENCES, WORDS);
    expect(map[0]).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(map[1]).toEqual([8, 9, 10, 11, 12, 12, 13]);
  });

  it('a word the stored words do not have is left unmatched, and the rest still line up', () => {
    const map = mapWordsToSentences([{ start: 10, end: 16, text: 'Well the BIG vote was close.' }], WORDS);
    expect(map[0]).toEqual([0, 1, -1, 2, 3, 4]);
  });

  it('never matches a word said far from its sentence', () => {
    expect(mapWordsToSentences([{ start: 100, end: 106, text: 'the vote' }], WORDS)[0]).toEqual([-1, -1]);
  });
});

describe('anchor to word times', () => {
  it('a quoted passage starts at its first word\'s start and ends at its last word\'s end, not the cues\'', async () => {
    const hit = matchPassage(chunkWords(SENTENCES), 'the vote was close', 'nobody expected it')!;
    expect(hit).toMatchObject({ from: 0, to: 0, first: { sentence: 0, word: 1 }, last: { sentence: 0, word: 7 } });
    const snapper = new WordSnapper(SENTENCES, WORDS, { fps: null, readEnvelope: null });
    expect(await snapper.place(hit.first, hit.last)).toEqual({ start: 10.8, end: 14.2 });
  });

  it('a sentence\'s last word (`word: -1`, a padded edge) is its last stored word', async () => {
    const snapper = new WordSnapper(SENTENCES, WORDS, { fps: null, readEnvelope: null });
    expect(await snapper.place({ sentence: 0, word: 0 }, { sentence: 1, word: -1 })).toEqual({ start: 10.42, end: 18.95 });
  });

  it('an edge whose word has no time is null (it keeps its cue time); a video with no words has none', async () => {
    const snapper = new WordSnapper([{ start: 10, end: 16, text: 'Well the BIG vote was close.' }], WORDS, { fps: null, readEnvelope: null });
    expect(await snapper.place({ sentence: 0, word: 2 }, { sentence: 0, word: 5 })).toEqual({ start: null, end: 12.1 });
    expect(new WordSnapper(SENTENCES, [], { fps: null, readEnvelope: null }).hasWords).toBe(false);
  });

  it('flags: snapHighlights moves each snapped edge and keeps cue times where words are missing', async () => {
    const marker: HighlightMarker = {
      from: 0, to: 1, first: { sentence: 0, word: 5 }, last: { sentence: 1, word: -1 }, start: 10, end: 22, title: 't', category: 'c', why: '',
    };
    const [snapped] = await snapHighlights([marker], new WordSnapper(SENTENCES, WORDS, { fps: null, readEnvelope: null }));
    expect([snapped.start, snapped.end]).toEqual([12.9, 18.95]);
    const [kept] = await snapHighlights([marker], new WordSnapper(SENTENCES, [], { fps: null, readEnvelope: null }));
    expect([kept.start, kept.end]).toEqual([10, 22]);
  });

  it('Ask: add_marker lands on the quoted words when the video has them, on the sentences when not', async () => {
    const request = { title: 'T', firstWords: 'nobody expected it', lastWords: 'trust the e.g. polls', note: null, set: null };
    const withWords = chatTranscript(SENTENCES, { snapper: (s) => new WordSnapper(s, WORDS, { fps: null, readEnvelope: null }) });
    expect(await placeMarker(withWords, request)).toMatchObject({ startSeconds: 12.9, endSeconds: 18.95 });
    expect(await placeMarker(chatTranscript(SENTENCES), request)).toMatchObject({ startSeconds: 10, endSeconds: 22 });
  });
});

describe('audio refinement on synthetic sound', () => {
  it('a start with a quiet gap before it moves back into the quiet, as late as the quiet lasts', () => {
    // Previous word sounds until 12.10; "Nobody" is heard from 12.85, though the aligner says 12.90.
    const env = envelope(12.5, 13.2, [[12.5, 12.1 + 0.4], [12.85, 13.2]]);
    const start = quietBefore(12.9, 12.1, env);
    expect(start).toBeLessThan(12.85);
    expect(start).toBeGreaterThanOrEqual(12.9 - START_LOOKBACK_S - 1e-9);
    // Within the quiet: nothing loud from there to the onset's own guard band.
    expect(start).toBeGreaterThan(12.6);
  });

  it('an end with a quiet gap after it moves on into the silence, as soon as it falls quiet', () => {
    // "it!" ends at 14.20 by the aligner, its tail rings to 14.26, then silence.
    const env = envelope(14.0, 14.6, [[14.0, 14.26]]);
    const end = quietAfter(14.2, 17.05, env);
    expect(end).toBeGreaterThan(14.26);
    expect(end).toBeLessThanOrEqual(14.2 + END_LOOKAHEAD_S + 1e-9);
    expect(end).toBeLessThan(14.3);
  });

  it('adjacent words with no gap are never crossed: the edge stays where the words meet', () => {
    const env = envelope(13.0, 14.0, [[13.0, 14.0]]);
    expect(quietBefore(13.4, 13.4, env)).toBe(13.4);
    expect(quietAfter(13.9, 13.9, env)).toBe(13.9);
  });

  it('a tiny gap is all the room there is: never before the previous word\'s end or past the next word\'s start', () => {
    const env = envelope(13.0, 14.5, [[13.0, 13.38], [13.45, 14.5]]);
    const start = quietBefore(13.45, 13.38, env);
    expect(start).toBeGreaterThanOrEqual(13.38);
    expect(start).toBeLessThanOrEqual(13.45);
    expect(quietAfter(13.38, 13.45, env)).toBeLessThanOrEqual(13.45);
  });

  it('no sound to read: the word\'s own time', () => {
    expect(quietBefore(12.9, 12.1, null)).toBe(12.9);
    expect(quietAfter(14.2, 17.05, null)).toBe(14.2);
  });

  it('the snapper reads the sound around each edge and refines both', async () => {
    const reads: Array<[number, number]> = [];
    const sound = envelope(0, 30, [[10.42, 12.1], [12.85, 14.26], [17.05, 18.95]]);
    const snapper = new WordSnapper(SENTENCES, WORDS, {
      fps: null,
      readEnvelope: async (from, to) => {
        reads.push([from, to]);
        return sound;
      },
    });
    const edges = await snapper.place({ sentence: 0, word: 5 }, { sentence: 0, word: 7 });
    expect(edges.start!).toBeLessThan(12.85);
    expect(edges.end!).toBeGreaterThan(14.26);
    expect(reads).toHaveLength(2);
  });

  it('reads the waveform window format (header, then min/max Int16 pairs) as absolute peaks on its grid', () => {
    const header = encodeHeader({ rate: 48000, samplesPerBucket: 96, start: 1.5, firstSample: 4800, duration: 60 });
    const pairs = Buffer.alloc(8);
    pairs.writeInt16LE(-16384, 0);
    pairs.writeInt16LE(100, 2);
    pairs.writeInt16LE(-10, 4);
    pairs.writeInt16LE(32767, 6);
    const env = envelopeOf(Buffer.concat([header, pairs]));
    expect(env.start).toBeCloseTo(1.6, 9);
    expect(env.bucketSeconds).toBeCloseTo(0.002, 9);
    expect(Array.from(env.peaks)).toEqual([0.5, 32767 / 32768].map((x) => Math.fround(x)));
    expect(header.length).toBe(WAVEFORM_HEADER_BYTES);
  });
});

describe('frame landing', () => {
  it('a start goes to the frame at or before it, an end to the frame at or after it', () => {
    expect(landOnFrame(12.81, 25, 'start', null)).toBeCloseTo(12.8, 9);
    expect(landOnFrame(14.21, 25, 'end', null)).toBeCloseTo(14.24, 9);
    expect(landOnFrame(12.8, 25, 'start', null)).toBeCloseTo(12.8, 9); // already on one
    expect(landOnFrame(10, 30000 / 1001, 'start', null) * (30000 / 1001)).toBeCloseTo(299, 6);
  });

  it('never across the neighbouring word: then the boundary on the other side', () => {
    // Previous word ends at 12.79; the frame before 12.81 (12.80) is after it: fine.
    expect(landOnFrame(12.81, 25, 'start', 12.79)).toBeCloseTo(12.8, 9);
    // Previous word ends at 12.805; 12.80 would cut into it, so 12.84.
    expect(landOnFrame(12.81, 25, 'start', 12.805)).toBeCloseTo(12.84, 9);
    // Next word starts at 14.22; 14.24 would cut into it, so 14.20.
    expect(landOnFrame(14.21, 25, 'end', 14.22)).toBeCloseTo(14.2, 9);
  });

  it('no frame rate: unchanged; and the snapper puts both edges on frames', async () => {
    expect(landOnFrame(12.813, null, 'start', null)).toBe(12.813);
    const snapper = new WordSnapper(SENTENCES, WORDS, { fps: 25, readEnvelope: null });
    const edges = await snapper.place({ sentence: 0, word: 1 }, { sentence: 0, word: 4 });
    expect(edges.start! * 25).toBeCloseTo(Math.round(edges.start! * 25), 6);
    expect(edges.end! * 25).toBeCloseTo(Math.round(edges.end! * 25), 6);
    expect(edges).toEqual({ start: expect.closeTo(10.8, 6), end: expect.closeTo(12.12, 6) });
  });
});
