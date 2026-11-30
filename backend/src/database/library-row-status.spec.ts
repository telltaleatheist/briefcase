import { afterEach, describe, expect, it } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readLibraryRowStatus, withRowStatus } from './library-row-status';

/** Needs a better-sqlite3 built for this Node (see ranker-migration.spec.ts). */
let Database: any = null;
try {
  Database = require('better-sqlite3');
  new Database(':memory:').close();
} catch {
  Database = null;
}
const suite = Database ? describe : describe.skip;

suite('library row status: highlight counts and timed words for the whole list', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  async function library() {
    const { DatabaseService } = await import('./database.service');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefcase-row-status-'));
    const svc = new DatabaseService({ setLibraryPath: () => undefined } as any);
    svc.initializeDatabase(path.join(dir, 'library.db'));
    for (const id of ['v1', 'v2', 'v3']) {
      svc.insertVideo({ id, filename: `${id}.mp4`, fileHash: `hash-${id}`, currentPath: path.join(dir, `${id}.mp4`) });
    }
    const db = (svc as any).db;
    const section = db.prepare(
      `INSERT INTO analysis_sections (id, video_id, start_seconds, end_seconds, category, source, verdict)
       VALUES (?, ?, 0, 10, 'hate', 'ai', ?)`,
    );
    section.run('a', 'v1', 'flag');
    section.run('b', 'v1', null); // legacy row: reads as a flag
    section.run('c', 'v1', 'skip'); // rejected: not a highlight
    section.run('d', 'v2', 'candidate');
    const words = db.prepare(
      `INSERT INTO transcript_words (video_id, words, source, model, word_count, created_at) VALUES (?, '[]', 'asr', 'm', ?, '2026-11-30')`,
    );
    words.run('v1', 120);
    words.run('v2', 0);
    return { svc, db };
  }

  it('counts the confirmed highlights and knows which videos have timed words', async () => {
    const { svc, db } = await library();
    const status = readLibraryRowStatus(db);
    const rows = withRowStatus([{ id: 'v1' }, { id: 'v2' }, { id: 'v3' }], status);
    expect(rows).toEqual([
      { id: 'v1', highlight_count: 2, has_words: 1 },
      { id: 'v2', highlight_count: 0, has_words: 0 },
      { id: 'v3', highlight_count: 0, has_words: 0 },
    ]);
    svc.closeDatabase?.();
  });
});
