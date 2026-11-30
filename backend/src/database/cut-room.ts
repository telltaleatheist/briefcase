/**
 * THE CUT ROOM, AS STORED: a video's Cut Room is its projects (Final Cut
 * style: each one exports as one joined file) and the other videos whose
 * highlights it lists. Three tables (migration 36):
 *
 *   cut_room_projects  one row per project: the video whose Cut Room it is in,
 *                      its place in the list, its name, whether it is the one
 *                      open, the fingerprint of what it held when it was last
 *                      exported (the Cut Room's own record), and the file
 *                      that export made (written by the export job).
 *   cut_room_clips     a project's clips in play order: the video each is from
 *                      (any video in the library), the highlight it was made
 *                      from, its own copy of the trims, text and category, and
 *                      the join into it from the clip before.
 *   cut_room_sources   the other videos whose highlights a Cut Room lists.
 *
 * Scout's Cut Room (frontend-v3 components/cut-room) reads and writes it whole
 * on every change (debounced). A clip's source video has no foreign key: a
 * project keeps its clip when that video leaves the library, and export says
 * so then. A source in the list goes with its video.
 *
 * Every function takes the connection to use. The library a write goes to is
 * the caller's choice (the controller picks it by the library id the Cut Room
 * was loaded from), never whichever library the shared connection has open
 * when the write arrives.
 */
import type { Database } from 'better-sqlite3';

export const CUT_ROOM_VERSION = 3;
export const CUT_ROOM_JOINS: readonly string[] = ['fade', 'cut', 'crossfade'];

export interface StoredClip {
  id: string;
  videoId: string;
  sectionId: string;
  in: number;
  out: number;
  text: string;
  category: string;
  boxStart: number;
  boxEnd: number;
  /** The join into this clip from the one before; null on a project's first clip. */
  join: 'fade' | 'cut' | 'crossfade' | null;
}

export interface StoredProject {
  id: string;
  name: string;
  clips: StoredClip[];
  /** What it held when it was last exported (the Cut Room's fingerprint), or null. */
  exported: string | null;
  /** The file its last export made, once the export job has finished; read-only here. */
  exportedPath?: string | null;
}

export interface StoredCutRoomState {
  version: 3;
  projects: StoredProject[];
  openProjectId: string | null;
  sources: string[];
}

export interface StoredCutRoom {
  state: StoredCutRoomState;
  updatedAt: string;
}

/** The tables, as migration 36 makes them. */
export const CUT_ROOM_DDL = `
  CREATE TABLE IF NOT EXISTS cut_room_projects (
    id TEXT PRIMARY KEY,
    video_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    is_open INTEGER NOT NULL DEFAULT 0,
    exported_fingerprint TEXT,
    exported_path TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_cut_room_projects_video ON cut_room_projects(video_id, position);
  CREATE TABLE IF NOT EXISTS cut_room_clips (
    project_id TEXT NOT NULL,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    source_video_id TEXT NOT NULL,
    section_id TEXT NOT NULL,
    in_seconds REAL NOT NULL,
    out_seconds REAL NOT NULL,
    text TEXT NOT NULL,
    category TEXT NOT NULL,
    box_start REAL NOT NULL,
    box_end REAL NOT NULL,
    join_before TEXT,
    PRIMARY KEY (project_id, id),
    FOREIGN KEY (project_id) REFERENCES cut_room_projects(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS cut_room_sources (
    video_id TEXT NOT NULL,
    source_video_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (video_id, source_video_id),
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
    FOREIGN KEY (source_video_id) REFERENCES videos(id) ON DELETE CASCADE
  );
`;

/**
 * Migration 36: the old one-document `cut_rooms` table (migration 34) goes,
 * with what it held (it was only ever test data), and the project tables come
 * in. True when anything changed.
 */
export function migrateCutRoomProjects(db: Database): boolean {
  const has = (name: string) => !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  const hadOld = has('cut_rooms');
  const hasNew = has('cut_room_projects') && has('cut_room_clips') && has('cut_room_sources');
  if (!hadOld && hasNew) return false;
  db.transaction(() => {
    db.exec('DROP TABLE IF EXISTS cut_rooms');
    db.exec(CUT_ROOM_DDL);
  })();
  return true;
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isId = (v: unknown): v is string => isStr(v) && v.length > 0;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Why `state` can't be stored, or null when it can. */
export function cutRoomStateError(state: unknown): string | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return 'state must be an object';
  const s = state as Record<string, unknown>;
  if (s['version'] !== CUT_ROOM_VERSION) return `state.version must be ${CUT_ROOM_VERSION}`;
  if (!Array.isArray(s['projects'])) return 'state.projects must be a list';
  if (!Array.isArray(s['sources']) || !(s['sources'] as unknown[]).every(isId)) return 'state.sources must be a list of video ids';
  if (new Set(s['sources'] as string[]).size !== (s['sources'] as string[]).length) return 'state.sources lists a video twice';
  if (s['openProjectId'] !== null && !isId(s['openProjectId'])) return 'state.openProjectId must be a project id or null';
  const ids = new Set<string>();
  for (const [i, p] of (s['projects'] as unknown[]).entries()) {
    const project = p as Record<string, unknown> | null;
    if (!project || typeof project !== 'object') return `project ${i + 1} must be an object`;
    if (!isId(project['id'])) return `project ${i + 1} has no id`;
    if (ids.has(project['id'])) return `project ${project['id']} is listed twice`;
    ids.add(project['id']);
    if (!isStr(project['name']) || !project['name'].trim()) return `project ${project['id']} has no name`;
    if (project['exported'] !== null && project['exported'] !== undefined && !isStr(project['exported'])) {
      return `project ${project['id']}: exported must be a fingerprint or null`;
    }
    if (!Array.isArray(project['clips'])) return `project ${project['id']}: clips must be a list`;
    const clipIds = new Set<string>();
    for (const [k, c] of (project['clips'] as unknown[]).entries()) {
      const clip = c as Record<string, unknown> | null;
      const where = `project ${project['id']}, clip ${k + 1}`;
      if (!clip || typeof clip !== 'object') return `${where} must be an object`;
      if (!isId(clip['id']) || clipIds.has(clip['id'])) return `${where} has no id of its own`;
      clipIds.add(clip['id']);
      if (!isId(clip['videoId'])) return `${where} names no video`;
      if (!isStr(clip['sectionId'])) return `${where} names no highlight`;
      if (!isNum(clip['in']) || !isNum(clip['out']) || clip['in'] < 0 || clip['out'] <= clip['in']) return `${where} has no length`;
      if (!isNum(clip['boxStart']) || !isNum(clip['boxEnd'])) return `${where} has no highlight range`;
      if (!isStr(clip['text']) || !isStr(clip['category'])) return `${where} has no text or category`;
      const join = clip['join'];
      if (join !== null && join !== undefined && !CUT_ROOM_JOINS.includes(join as string)) return `${where} has an unknown join: ${String(join)}`;
    }
  }
  if (s['openProjectId'] !== null && !ids.has(s['openProjectId'] as string)) return 'state.openProjectId names no project here';
  return null;
}

interface ProjectRow {
  id: string;
  name: string;
  is_open: number;
  exported_fingerprint: string | null;
  exported_path: string | null;
  updated_at: string;
}

interface ClipRow {
  project_id: string;
  id: string;
  source_video_id: string;
  section_id: string;
  in_seconds: number;
  out_seconds: number;
  text: string;
  category: string;
  box_start: number;
  box_end: number;
  join_before: string | null;
}

/** The video's Cut Room, or null when it has none (no projects and no sources). */
export function readCutRoom(db: Database, videoId: string): StoredCutRoom | null {
  const projects = db
    .prepare('SELECT id, name, is_open, exported_fingerprint, exported_path, updated_at FROM cut_room_projects WHERE video_id = ? ORDER BY position')
    .all(videoId) as ProjectRow[];
  const sources = (db
    .prepare('SELECT source_video_id FROM cut_room_sources WHERE video_id = ? ORDER BY position')
    .all(videoId) as Array<{ source_video_id: string }>).map((r) => r.source_video_id);
  if (!projects.length && !sources.length) return null;
  const clips = db
    .prepare(
      `SELECT c.* FROM cut_room_clips c JOIN cut_room_projects p ON p.id = c.project_id
       WHERE p.video_id = ? ORDER BY c.project_id, c.position`,
    )
    .all(videoId) as ClipRow[];
  const byProject = new Map<string, StoredClip[]>();
  for (const c of clips) {
    const list = byProject.get(c.project_id) ?? [];
    list.push({
      id: c.id,
      videoId: c.source_video_id,
      sectionId: c.section_id,
      in: c.in_seconds,
      out: c.out_seconds,
      text: c.text,
      category: c.category,
      boxStart: c.box_start,
      boxEnd: c.box_end,
      join: (c.join_before as StoredClip['join']) ?? null,
    });
    byProject.set(c.project_id, list);
  }
  const updatedAt = projects.reduce((latest, p) => (p.updated_at > latest ? p.updated_at : latest), '');
  return {
    state: {
      version: 3,
      projects: projects.map((p) => ({
        id: p.id,
        name: p.name,
        clips: byProject.get(p.id) ?? [],
        exported: p.exported_fingerprint,
        exportedPath: p.exported_path,
      })),
      openProjectId: projects.find((p) => p.is_open)?.id ?? null,
      sources,
    },
    updatedAt: updatedAt || new Date(0).toISOString(),
  };
}

/**
 * Store the video's Cut Room, replacing what was there, in one transaction.
 * A project keeps the file its last export made (`exported_path` is the
 * export job's to write). No projects and no sources removes it all: the same
 * as a Cut Room never opened.
 * Throws on a state cutRoomStateError refuses, when the video is not in this
 * library, and when a source is not (the foreign keys).
 */
export function writeCutRoom(db: Database, videoId: string, state: unknown, now: Date = new Date()): string {
  const error = cutRoomStateError(state);
  if (error) throw new Error(error);
  const s = state as StoredCutRoomState;
  const updatedAt = now.toISOString();
  const upsertProject = db.prepare(
    `INSERT INTO cut_room_projects (id, video_id, position, name, is_open, exported_fingerprint, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET video_id = excluded.video_id, position = excluded.position, name = excluded.name,
       is_open = excluded.is_open, exported_fingerprint = excluded.exported_fingerprint, updated_at = excluded.updated_at`,
  );
  const insertClip = db.prepare(
    `INSERT INTO cut_room_clips (project_id, id, position, source_video_id, section_id, in_seconds, out_seconds,
       text, category, box_start, box_end, join_before)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertSource = db.prepare('INSERT INTO cut_room_sources (video_id, source_video_id, position) VALUES (?, ?, ?)');
  db.transaction(() => {
    const keep = new Set(s.projects.map((p) => p.id));
    const existing = db.prepare('SELECT id FROM cut_room_projects WHERE video_id = ?').all(videoId) as Array<{ id: string }>;
    const drop = db.prepare('DELETE FROM cut_room_projects WHERE id = ?');
    for (const { id } of existing) if (!keep.has(id)) drop.run(id);
    const clearClips = db.prepare('DELETE FROM cut_room_clips WHERE project_id = ?');
    s.projects.forEach((p, position) => {
      upsertProject.run(p.id, videoId, position, p.name.trim(), p.id === s.openProjectId ? 1 : 0, p.exported ?? null, updatedAt);
      clearClips.run(p.id);
      p.clips.forEach((c, k) => {
        insertClip.run(p.id, c.id, k, c.videoId, c.sectionId, c.in, c.out, c.text, c.category, c.boxStart, c.boxEnd, k === 0 ? null : (c.join ?? 'fade'));
      });
    });
    db.prepare('DELETE FROM cut_room_sources WHERE video_id = ?').run(videoId);
    s.sources.forEach((source, position) => insertSource.run(videoId, source, position));
  })();
  return updatedAt;
}

/**
 * Note the file a project's export made (the export job, when it has
 * finished). False when the project is gone (deleted while it exported).
 */
export function recordCutRoomExport(db: Database, projectId: string, filePath: string): boolean {
  return db.prepare('UPDATE cut_room_projects SET exported_path = ? WHERE id = ?').run(filePath, projectId).changes > 0;
}

/** The file a project's last export made, or null (never exported, or not finished yet). */
export function readCutRoomExport(db: Database, projectId: string): string | null {
  const row = db.prepare('SELECT exported_path FROM cut_room_projects WHERE id = ?').get(projectId) as { exported_path: string | null } | undefined;
  return row?.exported_path ?? null;
}
