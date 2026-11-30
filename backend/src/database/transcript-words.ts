/**
 * A TRANSCRIPT'S WORDS, AS STORED: one row per video in `transcript_words`,
 * holding every word of its transcript with its own start and end (seconds),
 * as one JSON list of `[start, end, text]`.
 *
 * They come from the same Crucible job as the transcript's SRT: the `asr`
 * job's aligned words, the ones the SRT's cues were cut from
 * (crucible/asr/crucible-transcript.ts), or a later `align` job over the SRT's
 * own text (source 'align'). So the words and the SRT always say the same
 * thing; saving a transcript any other way (an imported SRT, a copy made
 * before words were kept) removes the words with the old transcript
 * (DatabaseService.insertTranscript), never leaving words that no longer
 * match it.
 *
 * Neither aligner states a confidence per word, so none is stored.
 *
 * Every function takes the connection to use: the library a write goes to is
 * the caller's choice (the library the transcription started in), never
 * whichever library the shared connection has open when it lands.
 */
import type { Database } from 'better-sqlite3';

/** One word: its text as the transcript writes it (punctuation included) and where it is said. */
export interface TimedWord {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** Where a video's words came from: the transcription itself, or a later alignment of its text. */
export type WordSource = 'asr' | 'align';

export interface StoredWords {
  words: TimedWord[];
  source: WordSource;
  /** The Crucible model that placed them (the asr model, or the aligner). */
  model: string | null;
  createdAt: string;
}

/** Seconds kept to the millisecond: finer than any aligner places a word. */
function ms(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

/** Why `words` can't be stored, or null when they can: in time order, each a real span with text. */
export function wordsError(words: readonly TimedWord[]): string | null {
  let last = -Infinity;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!Number.isFinite(w.start) || !Number.isFinite(w.end) || w.start < 0 || w.end < w.start) return `word ${i} has no real span`;
    if (typeof w.text !== 'string' || w.text.trim() === '') return `word ${i} has no text`;
    if (w.start < last) return `word ${i} starts before the word before it`;
    last = w.start;
  }
  return null;
}

/** The video's words, or null when it has none. */
export function readTranscriptWords(db: Database, videoId: string): StoredWords | null {
  const row = db.prepare('SELECT words, source, model, created_at FROM transcript_words WHERE video_id = ?').get(videoId) as
    | { words: string; source: WordSource; model: string | null; created_at: string }
    | undefined;
  if (!row) return null;
  const list = JSON.parse(row.words) as Array<[number, number, string]>;
  return { words: list.map(([start, end, text]) => ({ start, end, text })), source: row.source, model: row.model, createdAt: row.created_at };
}

/**
 * Store the video's words, replacing any it had. No words is no row: a
 * transcript with no speech has nothing to snap to, the same as none.
 * Throws on words wordsError refuses, and when the video is not in this
 * library (the foreign key).
 */
export function writeTranscriptWords(db: Database, videoId: string, words: readonly TimedWord[], source: WordSource, model: string | null, now: Date = new Date()): void {
  const error = wordsError(words);
  if (error) throw new Error(`The words of ${videoId} can't be stored: ${error}`);
  if (words.length === 0) {
    deleteTranscriptWords(db, videoId);
    return;
  }
  const json = JSON.stringify(words.map((w) => [ms(w.start), ms(w.end), w.text.trim()]));
  db.prepare(
    `INSERT INTO transcript_words (video_id, words, source, model, word_count, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(video_id) DO UPDATE SET words = excluded.words, source = excluded.source, model = excluded.model,
       word_count = excluded.word_count, created_at = excluded.created_at`,
  ).run(videoId, json, source, model, words.length, now.toISOString());
}

export function deleteTranscriptWords(db: Database, videoId: string): void {
  db.prepare('DELETE FROM transcript_words WHERE video_id = ?').run(videoId);
}

/** The table, as Migration 35 makes it (also on a new library). */
export const TRANSCRIPT_WORDS_DDL = `
  CREATE TABLE transcript_words (
    video_id TEXT PRIMARY KEY,
    words TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('asr', 'align')),
    model TEXT,
    word_count INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
  );
`;

/** Create the table when the library has none. True when it was made. */
export function ensureTranscriptWordsTable(db: Database): boolean {
  const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'transcript_words'").get();
  if (exists) return false;
  db.exec(TRANSCRIPT_WORDS_DDL);
  return true;
}
