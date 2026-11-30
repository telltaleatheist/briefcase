import { afterEach, describe, expect, it } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { cutRoomStateError } from './cut-room';

/** Needs a better-sqlite3 built for this Node (see ranker-migration.spec.ts). */
let Database: any = null;
try {
  Database = require('better-sqlite3');
  new Database(':memory:').close();
} catch {
  Database = null;
}
const suite = Database ? describe : describe.skip;

const STATE = {
  version: 1,
  clips: { s1: { sectionId: 's1', in: 172, out: 299, text: 'Voting machines', category: 'conspiracy', boxStart: 176, boxEnd: 299 } },
  items: [{ kind: 'clip', clipId: 's1' }],
};

/** Version 2: the timeline emptied by Finalize, the clip now in Files. */
const FILED = {
  version: 2,
  clips: {},
  items: [],
  files: [{ id: 'f1', item: { kind: 'clip', clipId: 's1' }, clips: STATE.clips, editing: false }],
  editing: {},
  exported: {},
};

describe('cutRoomStateError: only the shapes the Cut Room writes are stored', () => {
  it('accepts a version 1 document with items and clips', () => {
    expect(cutRoomStateError(STATE)).toBeNull();
    expect(cutRoomStateError({ version: 1, clips: {}, items: [] })).toBeNull();
  });

  it('accepts a version 2 document, which also lists its files', () => {
    expect(cutRoomStateError(FILED)).toBeNull();
    expect(cutRoomStateError({ ...FILED, files: undefined })).toBe('state.files must be a list');
  });

  it('refuses anything else, saying what is wrong', () => {
    expect(cutRoomStateError(null)).toBe('state must be an object');
    expect(cutRoomStateError([])).toBe('state must be an object');
    expect(cutRoomStateError('x')).toBe('state must be an object');
    expect(cutRoomStateError({ ...STATE, version: 3 })).toBe('state.version must be 1 or 2');
    expect(cutRoomStateError({ version: 1, clips: {} })).toBe('state.items must be a list');
    expect(cutRoomStateError({ version: 1, items: [], clips: [] })).toBe('state.clips must be an object');
    expect(cutRoomStateError({ version: 1, items: [] })).toBe('state.clips must be an object');
  });
});

suite('cut rooms in the library database', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function library(videos: string[] = ['v1', 'v2']) {
    const { DatabaseService } = await import('./database.service');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefcase-cut-room-'));
    dirs.push(dir);
    const svc = new DatabaseService({ setLibraryPath: () => undefined, deleteThumbnail: () => undefined } as any);
    const dbPath = path.join(dir, 'library.db');
    svc.initializeDatabase(dbPath);
    for (const id of videos) {
      svc.insertVideo({ id, filename: `${id}.mp4`, fileHash: `hash-${id}`, currentPath: path.join(dir, `${id}.mp4`) });
    }
    return { svc, dbPath };
  }

  it('a new library has the table, and a video has no Cut Room until one is saved', async () => {
    const { svc } = await library();
    expect(svc.getCutRoom('v1')).toBeNull();
  });

  it('saves, reads back exactly, and a second save replaces the first', async () => {
    const { svc, dbPath } = await library();
    const at = svc.saveCutRoomAt(dbPath, 'v1', STATE);
    expect(svc.getCutRoom('v1')).toEqual({ state: STATE, updatedAt: at });
    const next = { ...STATE, items: [...STATE.items, { kind: 'clip', clipId: 's2' }] };
    svc.saveCutRoomAt(dbPath, 'v1', next);
    expect(svc.getCutRoom('v1')?.state).toEqual(next);
    expect(svc.getCutRoom('v2')).toBeNull();
  });

  it('an emptied timeline removes the row', async () => {
    const { svc, dbPath } = await library();
    svc.saveCutRoomAt(dbPath, 'v1', STATE);
    svc.saveCutRoomAt(dbPath, 'v1', { version: 1, clips: {}, items: [] });
    expect(svc.getCutRoom('v1')).toBeNull();
  });

  it('a timeline emptied into Files keeps the row; with no files either, it goes', async () => {
    const { svc, dbPath } = await library();
    svc.saveCutRoomAt(dbPath, 'v1', FILED);
    expect(svc.getCutRoom('v1')?.state).toEqual(FILED);
    svc.saveCutRoomAt(dbPath, 'v1', { ...FILED, files: [] });
    expect(svc.getCutRoom('v1')).toBeNull();
  });

  it('refuses a malformed state and a video that is not in the library', async () => {
    const { svc, dbPath } = await library();
    expect(() => svc.saveCutRoomAt(dbPath, 'v1', { version: 1 })).toThrow('state.items must be a list');
    expect(() => svc.saveCutRoomAt(dbPath, 'nope', STATE)).toThrow(/FOREIGN KEY/);
  });

  it('goes with its video', async () => {
    const { svc, dbPath } = await library();
    svc.saveCutRoomAt(dbPath, 'v1', STATE);
    svc.deleteVideo('v1');
    const db = (svc as any).db;
    expect(db.prepare('SELECT COUNT(*) AS n FROM cut_rooms').get().n).toBe(0);
  });

  it('a save for another library lands in that library, not the open one', async () => {
    const a = await library(['va']);
    const b = await library(['vb']);
    // b's service now has b open; a's file is closed to it.
    b.svc.saveCutRoomAt(a.dbPath, 'va', STATE);
    expect(b.svc.getCutRoom('va')).toBeNull();
    a.svc.initializeDatabase(a.dbPath);
    expect(a.svc.getCutRoom('va')?.state).toEqual(STATE);
  });
});
