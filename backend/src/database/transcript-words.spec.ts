import { afterEach, describe, expect, it } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { wordsError } from './transcript-words';

/** Needs a better-sqlite3 built for this Node (see ranker-migration.spec.ts). */
let Database: any = null;
try {
  Database = require('better-sqlite3');
  new Database(':memory:').close();
} catch {
  Database = null;
}
const suite = Database ? describe : describe.skip;

const WORDS = [
  { start: 1.0004, end: 1.31, text: 'Hello' },
  { start: 1.4, end: 1.9, text: "don't." },
  { start: 2.5, end: 2.5, text: 'Go' },
];
const SRT = '1\n00:00:01,000 --> 00:00:02,500\nHello don\'t. Go\n\n';

describe('wordsError: only words in order, each a real span with text, are stored', () => {
  it('accepts words in time order (a zero-length word is a real span)', () => {
    expect(wordsError(WORDS)).toBeNull();
    expect(wordsError([])).toBeNull();
  });

  it('refuses anything else, saying which word', () => {
    expect(wordsError([{ start: 2, end: 1, text: 'x' }])).toBe('word 0 has no real span');
    expect(wordsError([{ start: Number.NaN, end: 1, text: 'x' }])).toBe('word 0 has no real span');
    expect(wordsError([{ start: 0, end: 1, text: ' ' }])).toBe('word 0 has no text');
    expect(wordsError([{ start: 2, end: 3, text: 'b' }, { start: 1, end: 2, text: 'a' }])).toBe('word 1 starts before the word before it');
  });
});

suite('transcript words in the library database', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function library(videos: string[] = ['v1', 'v2']) {
    const { DatabaseService } = await import('./database.service');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefcase-words-'));
    dirs.push(dir);
    const svc = new DatabaseService({ setLibraryPath: () => undefined, deleteThumbnail: () => undefined } as any);
    const dbPath = path.join(dir, 'library.db');
    svc.initializeDatabase(dbPath);
    for (const id of videos) {
      svc.insertVideo({ id, filename: `${id}.mp4`, fileHash: `hash-${id}`, currentPath: path.join(dir, `${id}.mp4`) });
    }
    return { svc, dbPath, dir };
  }

  it('a new library has the table, and a video has no words until a transcript brings them', async () => {
    const { svc } = await library();
    expect(svc.getTranscriptWords('v1')).toBeNull();
  });

  it('a transcript saved with its words reads them back, to the millisecond, with where they came from', async () => {
    const { svc } = await library();
    svc.insertTranscript({ videoId: 'v1', plainText: "Hello don't. Go", srtFormat: SRT, words: { words: WORDS, source: 'asr', model: 'qwen3-asr-1.7b' } });
    const stored = svc.getTranscriptWords('v1')!;
    expect(stored.words).toEqual([{ start: 1, end: 1.31, text: 'Hello' }, { start: 1.4, end: 1.9, text: "don't." }, { start: 2.5, end: 2.5, text: 'Go' }]);
    expect(stored).toMatchObject({ source: 'asr', model: 'qwen3-asr-1.7b' });
    expect(svc.getTranscriptWords('v2')).toBeNull();
  });

  it('a transcript saved without words takes the old words away: words never outlive their transcript', async () => {
    const { svc } = await library();
    svc.insertTranscript({ videoId: 'v1', plainText: 'x', srtFormat: SRT, words: { words: WORDS, source: 'asr', model: 'm' } });
    svc.insertTranscript({ videoId: 'v1', plainText: 'imported', srtFormat: SRT });
    expect(svc.getTranscriptWords('v1')).toBeNull();
  });

  it('words aligned later are kept beside the transcript, and refused for a video with none', async () => {
    const { svc, dbPath } = await library();
    expect(() => svc.saveTranscriptWordsAt(dbPath, 'v1', WORDS, 'align', 'qwen3-aligner')).toThrow(/no transcript/);
    svc.insertTranscript({ videoId: 'v1', plainText: 'x', srtFormat: SRT });
    svc.saveTranscriptWordsAt(dbPath, 'v1', WORDS, 'align', 'qwen3-aligner');
    expect(svc.getTranscriptWords('v1')).toMatchObject({ source: 'align', model: 'qwen3-aligner' });
  });

  it('a save names its library: words land there even after another library is opened', async () => {
    const a = await library(['v1']);
    const b = await library(['v9']);
    // b's service now has b open; the transcription started in a.
    a.svc.initializeDatabase(b.dbPath);
    a.svc.insertTranscript({ videoId: 'v1', plainText: 'x', srtFormat: SRT, words: { words: WORDS, source: 'asr', model: 'm' }, dbPath: a.dbPath });
    a.svc.initializeDatabase(a.dbPath);
    expect(a.svc.getTranscriptWords('v1')!.words.length).toBe(3);
  });

  it('the words go with their video', async () => {
    const { svc } = await library();
    svc.insertTranscript({ videoId: 'v1', plainText: 'x', srtFormat: SRT, words: { words: WORDS, source: 'asr', model: 'm' } });
    svc.getDatabase().prepare('DELETE FROM videos WHERE id = ?').run('v1');
    expect(svc.getDatabase().prepare('SELECT COUNT(*) AS n FROM transcript_words').get()).toEqual({ n: 0 });
  });

  it('migration: a library made before the table gets it on open, with its transcripts untouched', async () => {
    const { svc, dbPath } = await library();
    svc.insertTranscript({ videoId: 'v1', plainText: 'x', srtFormat: SRT });
    svc.getDatabase().exec('DROP TABLE transcript_words');
    svc.closeDatabase();
    svc.initializeDatabase(dbPath);
    expect(svc.getTranscript('v1')?.plain_text).toBe('x');
    expect(svc.getTranscriptWords('v1')).toBeNull();
    const cols = (svc.getDatabase().prepare('PRAGMA table_info(transcript_words)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(['video_id', 'words', 'source', 'model', 'word_count', 'created_at']);
  });
});
