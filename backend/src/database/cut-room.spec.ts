import { afterEach, describe, expect, it } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { cutRoomStateError, migrateCutRoomConnected, migrateCutRoomFraming, migrateCutRoomNamed, migrateCutRoomProjects, type StoredCutRoomState } from './cut-room';

/** Needs a better-sqlite3 built for this Node (see ranker-migration.spec.ts). */
let Database: any = null;
try {
  Database = require('better-sqlite3');
  new Database(':memory:').close();
} catch {
  Database = null;
}
const suite = Database ? describe : describe.skip;

const clip = (id: string, videoId: string, at: number, join: 'fade' | 'cut' | 'crossfade' | null = null) => ({
  id, videoId, sectionId: `s-${id}`, in: at, out: at + 10, text: `Clip ${id}`, category: 'hate', boxStart: at, boxEnd: at + 10, join,
});

const connected = (id: string, videoId: string, at: number, anchorId: string, lane: number, offset: number) => {
  const { join: _join, ...rest } = clip(id, videoId, at);
  return { ...rest, anchorId, lane, offset };
};

/**
 * Two projects in v1's Cut Room, one with a clip from v2 and connected clips (B-roll above c1, music
 * below c3), and v2's highlights listed.
 */
const STATE: StoredCutRoomState = {
  version: 4,
  projects: [
    {
      id: 'p1', name: 'Cold open', named: true, clips: [clip('c1', 'v1', 100), clip('c2', 'v2', 50, 'crossfade'), clip('c3', 'v1', 300, 'cut')], exported: '["Cold open"]',
      connected: [connected('k1', 'v2', 10, 'c1', 1, 2.5), connected('k2', 'v1', 500, 'c3', -2, 0)],
    },
    { id: 'p2', name: 'Untitled Project', named: false, clips: [], exported: null, connected: [] },
  ],
  openProjectId: 'p1',
  sources: ['v2'],
};

describe('cutRoomStateError: only the shape the Cut Room writes is stored', () => {
  it('refuses a framing or shape it could not export', () => {
    const withClip = (c: object, over: object = {}) => ({ ...STATE, projects: [{ ...STATE.projects[1], clips: [c], ...over }], openProjectId: null });
    expect(cutRoomStateError(withClip({ ...clip('a', 'v1', 0), framing: { zoom: 0, x: 0, y: 0 } }))).toContain('framing');
    expect(cutRoomStateError(withClip({ ...clip('a', 'v1', 0), framing: { zoom: 2 } }))).toContain('framing');
    expect(cutRoomStateError(withClip(clip('a', 'v1', 0), { shape: 0 }))).toContain('shape');
    expect(cutRoomStateError(withClip(clip('a', 'v1', 0), { full: 'yes' }))).toContain('full');
    expect(cutRoomStateError(withClip({ ...clip('a', 'v1', 0), framing: { zoom: 2, x: 0, y: -0.2 } }, { shape: 1, full: true }))).toBeNull();
  });

  it('accepts its projects, the open one and its sources', () => {
    expect(cutRoomStateError(STATE)).toBeNull();
    expect(cutRoomStateError({ version: 4, projects: [], openProjectId: null, sources: [] })).toBeNull();
    // A version 3 Cut Room (one still open in an older window) is stored as having no connected clips.
    expect(cutRoomStateError({ version: 3, projects: [{ id: 'p', name: 'P', clips: [clip('c', 'v1', 0)], exported: null }], openProjectId: null, sources: [] })).toBeNull();
  });

  it('refuses a connected clip in no lane, attached to no clip of its project, or with no place on it', () => {
    const bad = (c: object) => ({ ...STATE, projects: [{ ...STATE.projects[0], connected: [{ ...connected('k1', 'v2', 10, 'c1', 1, 2), ...c }] }, STATE.projects[1]] });
    const where = 'project p1, connected clip 1';
    expect(cutRoomStateError(bad({}))).toBeNull();
    expect(cutRoomStateError(bad({ lane: 0 }))).toBe(`${where} is in no lane (a lane is a whole number other than 0)`);
    expect(cutRoomStateError(bad({ lane: 1.5 }))).toMatch(/is in no lane/);
    expect(cutRoomStateError(bad({ lane: '1' }))).toMatch(/is in no lane/);
    expect(cutRoomStateError(bad({ anchorId: 'nope' }))).toBe(`${where} is attached to no clip of the project`);
    expect(cutRoomStateError(bad({ anchorId: 'k1' }))).toBe(`${where} is attached to no clip of the project`);
    expect(cutRoomStateError(bad({ offset: -1 }))).toBe(`${where} has no place on its clip`);
    expect(cutRoomStateError(bad({ offset: Number.NaN }))).toBe(`${where} has no place on its clip`);
    expect(cutRoomStateError(bad({ offset: Infinity }))).toBe(`${where} has no place on its clip`);
    expect(cutRoomStateError(bad({ in: 5, out: 5 }))).toBe(`${where} has no length`);
    expect(cutRoomStateError(bad({ out: Infinity }))).toBe(`${where} has no length`);
    expect(cutRoomStateError(bad({ videoId: '' }))).toBe(`${where} names no video`);
    // Its id is its own among the project's clips and connected clips.
    expect(cutRoomStateError(bad({ id: 'c2' }))).toBe(`${where} has no id of its own`);
    expect(cutRoomStateError({ ...STATE, projects: [{ ...STATE.projects[0], connected: {} }] })).toBe('project p1: connected must be a list');
  });

  it('refuses the old Cut Room and anything malformed, saying what is wrong', () => {
    expect(cutRoomStateError(null)).toBe('state must be an object');
    expect(cutRoomStateError([])).toBe('state must be an object');
    expect(cutRoomStateError({ version: 2, clips: {}, items: [], files: [] })).toBe('state.version must be 4');
    expect(cutRoomStateError({ ...STATE, projects: {} })).toBe('state.projects must be a list');
    expect(cutRoomStateError({ ...STATE, sources: ['v2', 'v2'] })).toBe('state.sources lists a video twice');
    expect(cutRoomStateError({ ...STATE, sources: [''] })).toBe('state.sources must be a list of video ids');
    expect(cutRoomStateError({ ...STATE, openProjectId: 'nope' })).toBe('state.openProjectId names no project here');
    expect(cutRoomStateError({ ...STATE, projects: [STATE.projects[0], STATE.projects[0]] })).toBe('project p1 is listed twice');
    expect(cutRoomStateError({ ...STATE, projects: [{ ...STATE.projects[1], name: '  ' }] , openProjectId: null })).toBe('project p2 has no name');
    const bad = (c: object) => ({ ...STATE, projects: [{ ...STATE.projects[0], clips: [{ ...clip('c1', 'v1', 0), ...c }] }] });
    expect(cutRoomStateError(bad({ out: 0 }))).toBe('project p1, clip 1 has no length');
    expect(cutRoomStateError(bad({ videoId: '' }))).toBe('project p1, clip 1 names no video');
    expect(cutRoomStateError(bad({ join: 'wipe' }))).toBe('project p1, clip 1 has an unknown join: wipe');
  });

  it('takes named as true or false, or not given (an older Cut Room), and nothing else', () => {
    const withNamed = (named: unknown) => ({ ...STATE, projects: [{ ...STATE.projects[0], named }, STATE.projects[1]] });
    expect(cutRoomStateError(withNamed(false))).toBeNull();
    expect(cutRoomStateError(withNamed(undefined))).toBeNull();
    expect(cutRoomStateError(withNamed(1))).toBe('project p1: named must be true or false');
    expect(cutRoomStateError(withNamed(null))).toBe('project p1: named must be true or false');
  });
});

suite('cut room projects in the library database', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function library(videos: string[] = ['v1', 'v2', 'v3']) {
    const { DatabaseService } = await import('./database.service');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefcase-cut-room-'));
    dirs.push(dir);
    const svc = new DatabaseService({ setLibraryPath: () => undefined, deleteThumbnail: () => undefined } as any);
    const dbPath = path.join(dir, 'library.db');
    svc.initializeDatabase(dbPath);
    for (const id of videos) {
      svc.insertVideo({ id, filename: `${id}.mp4`, fileHash: `hash-${id}`, currentPath: path.join(dir, `${id}.mp4`) });
    }
    return { svc, dbPath, db: (svc as any).db };
  }

  const tables = (db: any) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'cut_room%' ORDER BY name").all().map((r: any) => r.name);

  it('migrations 36 to 38: a new library has the project tables, the connected clips\', named, and no cut_rooms', async () => {
    const { svc, db } = await library();
    expect(tables(db)).toEqual(['cut_room_clips', 'cut_room_connected', 'cut_room_projects', 'cut_room_sources']);
    expect(migrateCutRoomConnected(db)).toBe(false);
    expect(migrateCutRoomNamed(db)).toBe(false);
    expect(migrateCutRoomFraming(db)).toBe(false);
    expect(svc.getCutRoom('v1')).toBeNull();
  });

  it('migration 39: an older library gains framing, shape and full, and what is there reads as before', async () => {
    const { svc, dbPath, db } = await library();
    // A library from before migration 39, with a project in it.
    db.exec('DROP TABLE cut_room_connected; DROP TABLE cut_room_clips; DROP TABLE cut_room_projects; DROP TABLE cut_room_sources;');
    migrateCutRoomProjects(db);
    migrateCutRoomConnected(db);
    migrateCutRoomNamed(db);
    db.prepare("INSERT INTO cut_room_projects (id, video_id, position, name, named, is_open, updated_at) VALUES ('old', 'v1', 0, 'Cold open', 1, 1, 'x')").run();
    db.prepare("INSERT INTO cut_room_clips (project_id, id, position, source_video_id, section_id, in_seconds, out_seconds, text, category, box_start, box_end) VALUES ('old', 'c', 0, 'v1', 's', 0, 10, 't', 'k', 0, 10)").run();
    expect(migrateCutRoomFraming(db)).toBe(true);
    expect(migrateCutRoomFraming(db)).toBe(false);
    const read = svc.getCutRoom('v1')!.state.projects[0];
    expect(read.name).toBe('Cold open');
    expect('full' in read || 'shape' in read || 'framing' in read.clips[0]).toBe(false);
    // And it saves with them from then on.
    svc.saveCutRoomAt(dbPath, 'v1', { ...STATE, projects: [{ ...read, shape: 1 }], openProjectId: null, sources: [] });
    expect(svc.getCutRoom('v1')!.state.projects[0].shape).toBe(1);
  });

  it('keeps the Full video project, a project\'s shape and each clip\'s framing', async () => {
    const { svc, dbPath } = await library();
    const framed = { ...clip('f1', 'v1', 0), framing: { zoom: 2.4, x: 0, y: -0.18 } };
    const lane = { ...connected('k9', 'v2', 5, 'f1', 1, 1), framing: { zoom: 0.4, x: 0.3, y: 0.3 } };
    const state: StoredCutRoomState = {
      version: 4,
      projects: [
        { id: 'full', name: 'The video', named: true, full: true, shape: 9 / 16, clips: [framed], connected: [lane], exported: null },
        ...STATE.projects,
      ],
      openProjectId: 'full',
      sources: ['v2'],
    };
    svc.saveCutRoomAt(dbPath, 'v1', state);
    const read = svc.getCutRoom('v1')!.state;
    expect(read.projects[0]).toEqual({ ...state.projects[0], exportedPath: null });
    // The others are as they were: no full, no shape, no framing.
    expect(read.projects[1]).toEqual({ ...STATE.projects[0], exportedPath: null });
  });

  it('migration 36: an old library loses cut_rooms and what it held, and gains the project tables', async () => {
    const { db } = await library();
    db.exec('DROP TABLE cut_room_connected; DROP TABLE cut_room_clips; DROP TABLE cut_room_projects; DROP TABLE cut_room_sources;');
    db.exec("CREATE TABLE cut_rooms (video_id TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at TEXT NOT NULL)");
    db.prepare('INSERT INTO cut_rooms VALUES (?, ?, ?)').run('v1', '{"version":2}', 'x');
    expect(migrateCutRoomProjects(db)).toBe(true);
    expect(tables(db)).toEqual(['cut_room_clips', 'cut_room_projects', 'cut_room_sources']);
    expect(migrateCutRoomProjects(db)).toBe(false);
    expect(migrateCutRoomConnected(db)).toBe(true);
    expect(tables(db)).toEqual(['cut_room_clips', 'cut_room_connected', 'cut_room_projects', 'cut_room_sources']);
    expect(migrateCutRoomNamed(db)).toBe(true);
    expect(migrateCutRoomNamed(db)).toBe(false);
  });

  it('migration 38: projects already there read with named left out, for the Cut Room to tell from the name', async () => {
    const { svc, dbPath, db } = await library();
    // A library from before migration 38, with a project in it.
    db.exec('DROP TABLE cut_room_connected; DROP TABLE cut_room_clips; DROP TABLE cut_room_projects; DROP TABLE cut_room_sources;');
    expect(migrateCutRoomProjects(db)).toBe(true);
    expect(migrateCutRoomConnected(db)).toBe(true);
    db.prepare("INSERT INTO cut_room_projects (id, video_id, position, name, is_open, updated_at) VALUES ('old', 'v1', 0, 'Clip c', 1, 'x')").run();
    expect(migrateCutRoomNamed(db)).toBe(true);
    migrateCutRoomFraming(db);
    const read = svc.getCutRoom('v1')!.state;
    expect(read.projects[0].name).toBe('Clip c');
    expect('named' in read.projects[0]).toBe(false);
    // Saved again by the Cut Room, it is known from then on.
    svc.saveCutRoomAt(dbPath, 'v1', { ...read, projects: [{ ...read.projects[0], named: false }] });
    expect(svc.getCutRoom('v1')!.state.projects[0].named).toBe(false);
    // A save by an older Cut Room (no named) makes it not known again.
    svc.saveCutRoomAt(dbPath, 'v1', { ...read, projects: [{ id: 'old', name: 'Clip c', clips: [], exported: null }] });
    expect('named' in svc.getCutRoom('v1')!.state.projects[0]).toBe(false);
  });

  it('a version 3 Cut Room is stored, and reads back as version 4 with no connected clips', async () => {
    const { svc, dbPath } = await library();
    svc.saveCutRoomAt(dbPath, 'v1', { version: 3, projects: [{ id: 'p', name: 'P', clips: [clip('c', 'v1', 0)], exported: null }], openProjectId: 'p', sources: [] });
    const read = svc.getCutRoom('v1')!.state;
    expect(read.version).toBe(4);
    expect(read.projects[0].connected).toEqual([]);
  });

  it('connected clips go with their project, and leave when a save drops them', async () => {
    const { svc, dbPath, db } = await library();
    svc.saveCutRoomAt(dbPath, 'v1', STATE);
    expect(db.prepare('SELECT COUNT(*) AS n FROM cut_room_connected').get().n).toBe(2);
    svc.saveCutRoomAt(dbPath, 'v1', { ...STATE, projects: [{ ...STATE.projects[0], connected: [STATE.projects[0].connected![1]] }] });
    expect(svc.getCutRoom('v1')!.state.projects[0].connected).toEqual([STATE.projects[0].connected![1]]);
    svc.saveCutRoomAt(dbPath, 'v1', { ...STATE, projects: [STATE.projects[1]], openProjectId: null });
    expect(db.prepare('SELECT COUNT(*) AS n FROM cut_room_connected').get().n).toBe(0);
  });

  it('saves and reads back the projects in order, their clips with each join, the open one and the sources', async () => {
    const { svc, dbPath } = await library();
    const at = svc.saveCutRoomAt(dbPath, 'v1', STATE);
    const read = svc.getCutRoom('v1')!;
    expect(read.updatedAt).toBe(at);
    expect(read.state).toEqual({
      ...STATE,
      projects: STATE.projects.map((p) => ({ ...p, exportedPath: null })),
    });
    expect(svc.getCutRoom('v2')).toBeNull();
  });

  it('a second save replaces the first: a project gone is deleted with its clips, a renamed one keeps its export', async () => {
    const { svc, dbPath, db } = await library();
    svc.saveCutRoomAt(dbPath, 'v1', STATE);
    expect(svc.recordCutRoomExportAt(dbPath, 'p1', '/clips/Cold open.mp4')).toBe(true);
    const next: StoredCutRoomState = {
      ...STATE,
      projects: [{ ...STATE.projects[0], name: 'Opening', clips: [STATE.projects[0].clips[1]], connected: [] }],
      sources: [],
    };
    svc.saveCutRoomAt(dbPath, 'v1', next);
    const read = svc.getCutRoom('v1')!.state;
    expect(read.projects.map((p) => p.name)).toEqual(['Opening']);
    // The first clip of a project has no join, whatever it had where it was.
    expect(read.projects[0].clips).toEqual([{ ...STATE.projects[0].clips[1], join: null }]);
    expect(read.projects[0].exportedPath).toBe('/clips/Cold open.mp4');
    expect(read.sources).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM cut_room_clips').get().n).toBe(1);
    expect(svc.getCutRoomExportAt(dbPath, 'p1')).toBe('/clips/Cold open.mp4');
    expect(svc.recordCutRoomExportAt(dbPath, 'p2', '/x.mp4')).toBe(false);
  });

  it('no projects and no sources: nothing is stored', async () => {
    const { svc, dbPath } = await library();
    svc.saveCutRoomAt(dbPath, 'v1', STATE);
    svc.saveCutRoomAt(dbPath, 'v1', { version: 4, projects: [], openProjectId: null, sources: [] });
    expect(svc.getCutRoom('v1')).toBeNull();
  });

  it('refuses a malformed state, a video that is not in the library, and a source that is not', async () => {
    const { svc, dbPath } = await library();
    expect(() => svc.saveCutRoomAt(dbPath, 'v1', { version: 4 })).toThrow('state.projects must be a list');
    expect(() => svc.saveCutRoomAt(dbPath, 'nope', STATE)).toThrow(/FOREIGN KEY/);
    expect(() => svc.saveCutRoomAt(dbPath, 'v1', { ...STATE, sources: ['gone'] })).toThrow(/FOREIGN KEY/);
    // Nothing of the refused save was kept.
    expect(svc.getCutRoom('v1')).toBeNull();
  });

  it('goes with its video; a source that leaves the library leaves the list, but projects keep its clips', async () => {
    const { svc, dbPath, db } = await library();
    svc.saveCutRoomAt(dbPath, 'v1', STATE);
    svc.deleteVideo('v2');
    const read = svc.getCutRoom('v1')!.state;
    expect(read.sources).toEqual([]);
    expect(read.projects[0].clips.map((c) => c.videoId)).toEqual(['v1', 'v2', 'v1']);
    svc.deleteVideo('v1');
    expect(db.prepare('SELECT COUNT(*) AS n FROM cut_room_projects').get().n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM cut_room_clips').get().n).toBe(0);
  });

  it('a save for another library lands in that library, not the open one', async () => {
    const a = await library(['va']);
    const b = await library(['vb']);
    const state: StoredCutRoomState = { version: 4, projects: [{ id: 'pa', name: 'A', clips: [clip('c', 'va', 0)], exported: null, connected: [] }], openProjectId: 'pa', sources: [] };
    // b's service now has b open; a's file is closed to it.
    b.svc.saveCutRoomAt(a.dbPath, 'va', state);
    expect(b.svc.getCutRoom('va')).toBeNull();
    a.svc.initializeDatabase(a.dbPath);
    expect(a.svc.getCutRoom('va')?.state.projects[0].name).toBe('A');
  });
});
