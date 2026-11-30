import { afterEach, describe, expect, it } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readProcessHistory } from './process-history';

/** Needs a better-sqlite3 built for this Node (see ranker-migration.spec.ts). */
let Database: any = null;
try {
  Database = require('better-sqlite3');
  new Database(':memory:').close();
} catch {
  Database = null;
}
const suite = Database ? describe : describe.skip;

suite('process history: what has been done to one video', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  async function library() {
    const { DatabaseService } = await import('./database.service');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefcase-process-history-'));
    const svc = new DatabaseService({ setLibraryPath: () => undefined } as any);
    svc.initializeDatabase(path.join(dir, 'library.db'));
    svc.insertVideo({
      id: 'v1', filename: 'v1.mp4', fileHash: 'h1', currentPath: path.join(dir, 'v1.mp4'),
      downloadDate: '2026-11-28T10:00:00.000Z', sourceUrl: 'https://www.youtube.com/watch?v=abc',
    });
    svc.insertVideo({ id: 'v2', filename: 'v2.mp4', fileHash: 'h2', currentPath: path.join(dir, 'v2.mp4') });
    const db = (svc as any).db;
    db.prepare(`UPDATE videos SET audio_normalized = 1 WHERE id = 'v1'`).run();
    db.prepare(
      `INSERT INTO transcripts (video_id, plain_text, whisper_model, language, transcribed_at) VALUES ('v1', 'hi', 'qwen3-asr', 'en', '2026-11-29T09:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO transcript_words (video_id, words, source, model, word_count, created_at) VALUES ('v1', '[]', 'align', 'aligner-1', 812, '2026-11-29T09:30:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO analyses (video_id, ai_analysis, ai_model, ai_provider, analyzed_at) VALUES ('v1', '{}', 'qwen3.5-27b', 'local', '2026-11-29T10:00:00.000Z')`,
    ).run();
    const section = db.prepare(
      `INSERT INTO analysis_sections (id, video_id, start_seconds, end_seconds, category, source, verdict) VALUES (?, 'v1', 0, 10, 'hate', 'ai', ?)`,
    );
    section.run('a', 'flag');
    section.run('b', null); // a legacy row reads as a highlight
    section.run('c', 'skip'); // rejected: not one
    return { svc, db };
  }

  it('says when it was transcribed, aligned and analyzed, by which models, with its highlights', async () => {
    const { svc, db } = await library();
    expect(readProcessHistory(db, 'v1')).toEqual({
      source: { kind: 'downloaded', at: '2026-11-28T10:00:00.000Z', url: 'https://www.youtube.com/watch?v=abc' },
      transcribed: { at: '2026-11-29T09:00:00.000Z', model: 'qwen3-asr', language: 'en' },
      words: { at: '2026-11-29T09:30:00.000Z', source: 'align', model: 'aligner-1', count: 812 },
      analyzed: { at: '2026-11-29T10:00:00.000Z', model: 'qwen3.5-27b', provider: 'local', highlights: 2 },
      audioNormalized: true,
      aspectRatioFixed: false,
    });
    svc.closeDatabase?.();
  });

  it('an imported video with nothing done has only its source', async () => {
    const { svc, db } = await library();
    const history = readProcessHistory(db, 'v2')!;
    expect(history.source.kind).toBe('imported');
    expect(history.transcribed).toBeNull();
    expect(history.words).toBeNull();
    expect(history.analyzed).toBeNull();
    expect(history.audioNormalized).toBe(false);
    svc.closeDatabase?.();
  });

  it('knows no history for a video the library does not have', async () => {
    const { svc, db } = await library();
    expect(readProcessHistory(db, 'nope')).toBeNull();
    svc.closeDatabase?.();
  });
});
