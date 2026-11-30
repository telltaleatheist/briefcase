/**
 * ANALYSIS SNAPS TO WORDS: a passage the model quoted (passage-anchor.ts)
 * starts where its first word starts and ends where its last word ends,
 * measured on the video's own words (database/transcript-words.ts), not on
 * the subtitle cues around them, which run seconds long.
 *
 * Three steps, each with its constants below:
 *
 *   words   the transcript's sentences are matched word for word to the
 *           stored words (mapWordsToSentences). They are the same job's, so
 *           they line up one to one; a word that doesn't is left unmatched,
 *           and an edge on it keeps its sentence's cue time (the data there
 *           is), never a guess.
 *   audio   the start moves back to the quiet just before the first word: the
 *           latest point within START_LOOKBACK_S before it whose loudness is
 *           within QUIET_MARGIN of the quietest point there, and never before
 *           the previous word's end. The end moves forward into the silence
 *           after the last word the same way (the earliest such point within
 *           END_LOOKAHEAD_S), never past the next word's start. Two words with
 *           no gap between them leave the edge where it is.
 *   frame   when the frame rate is known, the edge lands on a frame boundary:
 *           a start on the boundary at or before it, an end on the one at or
 *           after it, unless that would cross into the neighbouring word, in
 *           which case the boundary on the other side.
 *
 * A video with no stored words is placed on cue times as before; nothing here
 * pretends otherwise (WordSnapper.hasWords).
 *
 * Pure, apart from reading the sound through the ReadEnvelope it is handed
 * (word-snap-audio.ts reads it from the waveform service).
 */
import type { RankedSentence } from './flag-windows';
import { anchorWords, type WordRef } from './passage-anchor';

/** One word with its times (database/transcript-words.ts' TimedWord). */
export interface SnapWord {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** How far before a first word the start may move back to find the quiet (seconds). */
export const START_LOOKBACK_S = 0.3;
/** How far after a last word the end may move on to find the silence (seconds). */
export const END_LOOKAHEAD_S = 0.3;
/** The loudness read around each point: the peak within ± half of this (seconds), so a zero crossing is not read as quiet. */
export const LOUDNESS_SPAN_S = 0.01;
/** Within this much of the quietest point (fraction of full scale, about -40 dBFS) still counts as quiet. */
export const QUIET_MARGIN = 0.01;
/** The resolution the sound is read at for the refinement (seconds; 2 ms). */
export const ENVELOPE_BUCKET_S = 0.002;
/** A sentence word is matched to a stored word at most this many words ahead of the last match. */
const MATCH_LOOKAHEAD_WORDS = 12;
/** ...and only when that word is said within this many seconds of its sentence's cue times. */
const MATCH_TIME_SLACK_S = 2;

/**
 * The sound's loudness on a grid: `peaks[k]` is the largest absolute sample
 * (0 to 1) in the bucket that starts at `start + k * bucketSeconds`.
 */
export interface Envelope {
  start: number;
  bucketSeconds: number;
  peaks: ArrayLike<number>;
}

/** The loudness of the video's sound from `from` to `to` (seconds), or null when it can't be read. */
export type ReadEnvelope = (from: number, to: number) => Promise<Envelope | null>;

// =============================================================================
// WORDS
// =============================================================================

/**
 * For each sentence, the stored word each of its words (anchorWords) is, or
 * -1. Walks both in order: a sentence word matches the first stored word
 * spelled the same within MATCH_LOOKAHEAD_WORDS of the last match and said
 * within MATCH_TIME_SLACK_S of the sentence's cue times. A stored word that
 * normalises to several words ("e.g." to "e", "g") stands for each of them.
 */
export function mapWordsToSentences(sentences: ReadonlyArray<Pick<RankedSentence, 'start' | 'end' | 'text'>>, words: readonly SnapWord[]): number[][] {
  const stream: Array<{ key: string; word: number }> = [];
  words.forEach((w, i) => {
    for (const key of anchorWords(w.text)) stream.push({ key, word: i });
  });
  let cursor = 0;
  return sentences.map((sentence) =>
    anchorWords(sentence.text).map((key) => {
      for (let j = cursor; j < stream.length && j < cursor + MATCH_LOOKAHEAD_WORDS; j++) {
        const w = words[stream[j].word];
        if (stream[j].key !== key) continue;
        if (w.end < sentence.start - MATCH_TIME_SLACK_S || w.start > sentence.end + MATCH_TIME_SLACK_S) continue;
        cursor = j + 1;
        return stream[j].word;
      }
      return -1;
    }),
  );
}

// =============================================================================
// AUDIO
// =============================================================================

/** The loudness at bucket k: the peak within LOUDNESS_SPAN_S around it. */
function loudness(env: Envelope, k: number): number {
  const half = Math.max(0, Math.round(LOUDNESS_SPAN_S / 2 / env.bucketSeconds));
  let peak = 0;
  for (let i = Math.max(0, k - half); i <= Math.min(env.peaks.length - 1, k + half); i++) peak = Math.max(peak, Math.abs(env.peaks[i]));
  return peak;
}

/** The buckets whose start lies in [from, to], quietest-relative: the ones within QUIET_MARGIN of the quietest. */
function quietBuckets(env: Envelope, from: number, to: number): number[] {
  const first = Math.max(0, Math.ceil((from - env.start) / env.bucketSeconds - 1e-9));
  const last = Math.min(env.peaks.length - 1, Math.floor((to - env.start) / env.bucketSeconds + 1e-9));
  if (last < first) return [];
  const levels: number[] = [];
  for (let k = first; k <= last; k++) levels.push(loudness(env, k));
  const quietest = Math.min(...levels);
  return levels.map((level, i) => (level <= quietest + QUIET_MARGIN ? first + i : -1)).filter((k) => k >= 0);
}

/**
 * A first word's start moved back to the quiet just before it: the latest
 * quiet point within START_LOOKBACK_S before `wordStart`, never before
 * `previousEnd` (the word before it). Unchanged when there is no room or no
 * sound to read.
 */
export function quietBefore(wordStart: number, previousEnd: number | null, env: Envelope | null): number {
  if (env === null) return wordStart;
  const from = Math.max(0, wordStart - START_LOOKBACK_S, previousEnd ?? -Infinity);
  if (from >= wordStart) return wordStart;
  const quiet = quietBuckets(env, from, wordStart);
  if (quiet.length === 0) return wordStart;
  return Math.min(wordStart, Math.max(from, env.start + quiet[quiet.length - 1] * env.bucketSeconds));
}

/**
 * A last word's end moved on into the silence after it: the earliest quiet
 * point within END_LOOKAHEAD_S after `wordEnd`, never past `nextStart` (the
 * word after it). Unchanged when there is no room or no sound to read.
 */
export function quietAfter(wordEnd: number, nextStart: number | null, env: Envelope | null): number {
  if (env === null) return wordEnd;
  const to = Math.min(wordEnd + END_LOOKAHEAD_S, nextStart ?? Infinity);
  if (to <= wordEnd) return wordEnd;
  const quiet = quietBuckets(env, wordEnd, to);
  if (quiet.length === 0) return wordEnd;
  return Math.max(wordEnd, Math.min(to, env.start + quiet[0] * env.bucketSeconds));
}

// =============================================================================
// FRAMES
// =============================================================================

/**
 * `t` on a frame boundary (frame k starts at k / fps): a start goes to the
 * boundary at or before it, an end to the one at or after it, unless that
 * crosses `limit` (the previous word's end for a start, the next word's start
 * for an end), when it takes the boundary on the other side. Unchanged with
 * no frame rate.
 */
export function landOnFrame(t: number, fps: number | null, side: 'start' | 'end', limit: number | null): number {
  if (fps === null || !(fps > 0)) return t;
  const frames = t * fps;
  const down = Math.floor(frames + 1e-6) / fps;
  const up = Math.ceil(frames - 1e-6) / fps;
  if (side === 'start') return limit !== null && down < limit - 1e-9 ? up : down;
  return limit !== null && up > limit + 1e-9 ? down : up;
}

// =============================================================================
// A PASSAGE
// =============================================================================

export interface WordSnapOptions {
  /** The video's frame rate, when known. */
  fps: number | null;
  /** The video's sound, when it can be read. */
  readEnvelope: ReadEnvelope | null;
}

/** A passage's edges on its words: a null edge is one with no word time (it keeps its cue time). */
export interface SnappedEdges {
  start: number | null;
  end: number | null;
}

/**
 * The words of one video's transcript, matched to the sentences an analysis
 * or an Ask answer reads, placing passages on them.
 */
export class WordSnapper {
  private readonly map: number[][];

  constructor(
    private readonly sentences: ReadonlyArray<Pick<RankedSentence, 'start' | 'end' | 'text'>>,
    private readonly words: readonly SnapWord[],
    private readonly options: WordSnapOptions,
  ) {
    this.map = mapWordsToSentences(sentences, words);
  }

  /** The video has words with times; without them every edge keeps its cue time. */
  get hasWords(): boolean {
    return this.words.length > 0;
  }

  /** The stored word a sentence word is (`word: -1` is its last), or -1. */
  wordOf(ref: WordRef): number {
    const row = this.map[ref.sentence];
    if (!row || row.length === 0) return -1;
    return row[ref.word < 0 ? row.length - 1 : ref.word] ?? -1;
  }

  /**
   * Where a passage from `first` to `last` starts and ends: the first word's
   * start moved back to the quiet before it, the last word's end moved on into
   * the silence after it, each on a frame boundary. Null for an edge whose
   * word has no time; both null when the words would end before they start.
   */
  async place(first: WordRef, last: WordRef): Promise<SnappedEdges> {
    const a = this.wordOf(first);
    const b = this.wordOf(last);
    if (a >= 0 && b >= 0 && this.words[b].end <= this.words[a].start) return { start: null, end: null };
    const [start, end] = await Promise.all([a >= 0 ? this.startAt(a) : null, b >= 0 ? this.endAt(b) : null]);
    if (start !== null && end !== null && end <= start) return { start: null, end: null };
    return { start, end };
  }

  private async startAt(i: number): Promise<number> {
    const word = this.words[i];
    const previousEnd = i > 0 ? this.words[i - 1].end : null;
    const env = await this.read(word.start - START_LOOKBACK_S - LOUDNESS_SPAN_S, word.start + LOUDNESS_SPAN_S);
    return landOnFrame(quietBefore(word.start, previousEnd, env), this.options.fps, 'start', previousEnd);
  }

  private async endAt(i: number): Promise<number> {
    const word = this.words[i];
    const nextStart = i + 1 < this.words.length ? this.words[i + 1].start : null;
    const env = await this.read(word.end - LOUDNESS_SPAN_S, word.end + END_LOOKAHEAD_S + LOUDNESS_SPAN_S);
    return landOnFrame(quietAfter(word.end, nextStart, env), this.options.fps, 'end', nextStart);
  }

  private async read(from: number, to: number): Promise<Envelope | null> {
    if (this.options.readEnvelope === null) return null;
    return this.options.readEnvelope(Math.max(0, from), to);
  }
}
