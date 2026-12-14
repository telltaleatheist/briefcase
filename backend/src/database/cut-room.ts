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
 *   cut_room_connected (migration 37) a project's connected clips, Final
 *                      Cut's clips in lanes above and below the storyline:
 *                      each its own copy of a highlight like a clip, its lane
 *                      (> 0 above: picture and sound; < 0 below: sound only),
 *                      the storyline clip it is attached to and how far into
 *                      that clip it starts (seconds).
 *   cut_room_projects.named (migration 38) 1 when the user named the project,
 *                      0 when its name follows its first storyline clip, NULL
 *                      for a project last saved before migration 38 (or by an
 *                      older Cut Room): the Cut Room tells which from its name
 *                      when it reads it (legacyNamed in cut-room-model.ts).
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

/**
 * The document's version: 4 has connected clips. A version 3 document (an
 * older Cut Room, still open) is stored too, as having none. A project's
 * `named` (migration 38) is optional within version 4, not a version of its
 * own: an older Cut Room reading the document ignores it (a newer version
 * would read there as an empty Cut Room, and its next save would empty it).
 */
export const CUT_ROOM_VERSION = 4;
const VERSIONS_STORED: readonly unknown[] = [3, 4];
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
  /** Its zoom and position in the picture (migration 39); absent: fitted whole, centred. */
  framing?: StoredFraming;
}

/** A clip's zoom (1 = fitted whole) and the move of its centre (shares of the picture's width and height). */
export interface StoredFraming {
  zoom: number;
  x: number;
  y: number;
}

/** A connected clip: a clip in a lane, attached to a storyline clip. */
export interface StoredConnectedClip extends Omit<StoredClip, 'join'> {
  /** Non-zero: above the storyline (> 0) or below it (< 0). */
  lane: number;
  /** The storyline clip (of the same project) it is attached to. */
  anchorId: string;
  /** Seconds from that clip's start on the timeline to its own. */
  offset: number;
}

export interface StoredProject {
  id: string;
  name: string;
  /**
   * The user named it (true), or its name follows its first clip (false).
   * Absent: not known (saved before migration 38, or by an older Cut Room).
   */
  named?: boolean;
  /** The Full video project: the whole video, first in the list, never deleted (migration 39). */
  full?: boolean;
  /** Its file's shape, width / height (migration 39); absent: the video's own. */
  shape?: number;
  clips: StoredClip[];
  /** Absent in a version 3 document: none. */
  connected?: StoredConnectedClip[];
  /** What it held when it was last exported (the Cut Room's fingerprint), or null. */
  exported: string | null;
  /** The file its last export made, once the export job has finished; read-only here. */
  exportedPath?: string | null;
}

export interface StoredCutRoomState {
  version: 3 | 4;
  projects: StoredProject[];
  openProjectId: string | null;
  sources: string[];
}

export interface StoredCutRoom {
  state: StoredCutRoomState;
  updatedAt: string;
}

/** Migration 37's table: connected clips. */
export const CUT_ROOM_CONNECTED_DDL = `
  CREATE TABLE IF NOT EXISTS cut_room_connected (
    project_id TEXT NOT NULL,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    anchor_id TEXT NOT NULL,
    lane INTEGER NOT NULL,
    offset_seconds REAL NOT NULL,
    source_video_id TEXT NOT NULL,
    section_id TEXT NOT NULL,
    in_seconds REAL NOT NULL,
    out_seconds REAL NOT NULL,
    text TEXT NOT NULL,
    category TEXT NOT NULL,
    box_start REAL NOT NULL,
    box_end REAL NOT NULL,
    PRIMARY KEY (project_id, id),
    FOREIGN KEY (project_id) REFERENCES cut_room_projects(id) ON DELETE CASCADE
  );
`;

/**
 * Migration 37: connected clips get their table (after migration 36's). True
 * when it was made.
 */
export function migrateCutRoomConnected(db: Database): boolean {
  if (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cut_room_connected'").get()) return false;
  db.exec(CUT_ROOM_CONNECTED_DDL);
  return true;
}

/**
 * Migration 38: a project notes whether the user named it (`named`; NULL for
 * the projects already there, which the Cut Room tells apart by their names
 * when it reads them). True when the column was added.
 */
export function migrateCutRoomNamed(db: Database): boolean {
  const columns = db.prepare('PRAGMA table_info(cut_room_projects)').all() as Array<{ name: string }>;
  if (columns.some((c) => c.name === 'named')) return false;
  db.exec('ALTER TABLE cut_room_projects ADD COLUMN named INTEGER');
  return true;
}

/**
 * Migration 39: the Cut Room's framing (a clip's zoom and position, as JSON in
 * `framing`), a project's file shape (`shape`) and the Full video project
 * (`full`). NULL for what is already there: fitted whole, the video's own
 * shape, an ordinary project. True when anything was added.
 */
export function migrateCutRoomFraming(db: Database): boolean {
  const has = (table: string, column: string) =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
  const adds: string[] = [];
  if (!has('cut_room_projects', 'full')) adds.push('ALTER TABLE cut_room_projects ADD COLUMN full INTEGER');
  if (!has('cut_room_projects', 'shape')) adds.push('ALTER TABLE cut_room_projects ADD COLUMN shape REAL');
  if (!has('cut_room_clips', 'framing')) adds.push('ALTER TABLE cut_room_clips ADD COLUMN framing TEXT');
  if (!has('cut_room_connected', 'framing')) adds.push('ALTER TABLE cut_room_connected ADD COLUMN framing TEXT');
  if (!adds.length) return false;
  db.transaction(() => adds.forEach((sql) => db.exec(sql)))();
  return true;
}

/** `{ framing }` for a clip that has one, else nothing. */
const withFraming = (text: string | null | undefined) => {
  const framing = readFraming(text);
  return framing ? { framing } : {};
};

/** A framing as stored (JSON), or undefined when there is none or it is unreadable. */
function readFraming(text: string | null | undefined): StoredFraming | undefined {
  if (!text) return undefined;
  try {
    const f = JSON.parse(text);
    return framingError(f, '') === null ? { zoom: f.zoom, x: f.x, y: f.y } : undefined;
  } catch {
    return undefined;
  }
}

/** What is wrong with a framing, or null (absent is fine). */
function framingError(f: unknown, where: string): string | null {
  if (f === undefined || f === null) return null;
  const v = f as Record<string, unknown>;
  if (typeof f !== 'object' || !isNum(v['zoom']) || !isNum(v['x']) || !isNum(v['y'])) return `${where} has an unreadable framing`;
  if (v['zoom'] < 0.1 || v['zoom'] > 10 || Math.abs(v['x']) > 10 || Math.abs(v['y']) > 10) return `${where} has a framing out of range`;
  return null;
}

const framingText = (f: StoredFraming | undefined) => (f ? JSON.stringify({ zoom: f.zoom, x: f.x, y: f.y }) : null);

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

/** What is wrong with a clip's (or a connected clip's) own fields, or null. */
function clipShapeError(clip: Record<string, unknown> | null, where: string): string | null {
  if (!clip || typeof clip !== 'object') return `${where} must be an object`;
  if (!isId(clip['id'])) return `${where} has no id of its own`;
  if (!isId(clip['videoId'])) return `${where} names no video`;
  if (!isStr(clip['sectionId'])) return `${where} names no highlight`;
  if (!isNum(clip['in']) || !isNum(clip['out']) || clip['in'] < 0 || clip['out'] <= clip['in']) return `${where} has no length`;
  if (!isNum(clip['boxStart']) || !isNum(clip['boxEnd'])) return `${where} has no highlight range`;
  if (!isStr(clip['text']) || !isStr(clip['category'])) return `${where} has no text or category`;
  return framingError(clip['framing'], where);
}

/** Why `state` can't be stored, or null when it can. */
export function cutRoomStateError(state: unknown): string | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return 'state must be an object';
  const s = state as Record<string, unknown>;
  if (!VERSIONS_STORED.includes(s['version'])) return `state.version must be ${CUT_ROOM_VERSION}`;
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
    if (project['named'] !== undefined && typeof project['named'] !== 'boolean') return `project ${project['id']}: named must be true or false`;
    if (project['full'] !== undefined && typeof project['full'] !== 'boolean') return `project ${project['id']}: full must be true or false`;
    if (project['shape'] !== undefined && (!isNum(project['shape']) || project['shape'] < 0.2 || project['shape'] > 5)) {
      return `project ${project['id']} has an unknown shape`;
    }
    if (project['exported'] !== null && project['exported'] !== undefined && !isStr(project['exported'])) {
      return `project ${project['id']}: exported must be a fingerprint or null`;
    }
    if (!Array.isArray(project['clips'])) return `project ${project['id']}: clips must be a list`;
    const clipIds = new Set<string>();
    for (const [k, c] of (project['clips'] as unknown[]).entries()) {
      const clip = c as Record<string, unknown> | null;
      const where = `project ${project['id']}, clip ${k + 1}`;
      const error = clipShapeError(clip, where);
      if (error) return error;
      if (clipIds.has(clip!['id'] as string)) return `${where} has no id of its own`;
      clipIds.add(clip!['id'] as string);
      const join = clip!['join'];
      if (join !== null && join !== undefined && !CUT_ROOM_JOINS.includes(join as string)) return `${where} has an unknown join: ${String(join)}`;
    }
    const connected = project['connected'];
    if (connected === undefined) continue;
    if (!Array.isArray(connected)) return `project ${project['id']}: connected must be a list`;
    for (const [k, c] of (connected as unknown[]).entries()) {
      const clip = c as Record<string, unknown> | null;
      const where = `project ${project['id']}, connected clip ${k + 1}`;
      const error = clipShapeError(clip, where);
      if (error) return error;
      if (clipIds.has(clip!['id'] as string)) return `${where} has no id of its own`;
      clipIds.add(clip!['id'] as string);
      if (!Number.isInteger(clip!['lane']) || clip!['lane'] === 0) return `${where} is in no lane (a lane is a whole number other than 0)`;
      if (!isId(clip!['anchorId']) || !(project['clips'] as Array<{ id: unknown }>).some((s) => s && s.id === clip!['anchorId'])) {
        return `${where} is attached to no clip of the project`;
      }
      if (!isNum(clip!['offset']) || clip!['offset'] < 0) return `${where} has no place on its clip`;
    }
  }
  if (s['openProjectId'] !== null && !ids.has(s['openProjectId'] as string)) return 'state.openProjectId names no project here';
  return null;
}

interface ProjectRow {
  id: string;
  name: string;
  named: number | null;
  full: number | null;
  shape: number | null;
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
  framing: string | null;
}

interface ConnectedRow extends Omit<ClipRow, 'join_before'> {
  anchor_id: string;
  lane: number;
  offset_seconds: number;
}

/** The video's Cut Room, or null when it has none (no projects and no sources). */
export function readCutRoom(db: Database, videoId: string): StoredCutRoom | null {
  const projects = db
    .prepare('SELECT id, name, named, full, shape, is_open, exported_fingerprint, exported_path, updated_at FROM cut_room_projects WHERE video_id = ? ORDER BY position')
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
      ...withFraming(c.framing),
    });
    byProject.set(c.project_id, list);
  }
  const connectedRows = db
    .prepare(
      `SELECT c.* FROM cut_room_connected c JOIN cut_room_projects p ON p.id = c.project_id
       WHERE p.video_id = ? ORDER BY c.project_id, c.position`,
    )
    .all(videoId) as ConnectedRow[];
  const connectedByProject = new Map<string, StoredConnectedClip[]>();
  for (const c of connectedRows) {
    const list = connectedByProject.get(c.project_id) ?? [];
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
      lane: c.lane,
      anchorId: c.anchor_id,
      offset: c.offset_seconds,
      ...withFraming(c.framing),
    });
    connectedByProject.set(c.project_id, list);
  }
  const updatedAt = projects.reduce((latest, p) => (p.updated_at > latest ? p.updated_at : latest), '');
  return {
    state: {
      version: 4,
      projects: projects.map((p) => ({
        id: p.id,
        name: p.name,
        // Not known (NULL): left out, for the Cut Room to tell from the name.
        ...(p.named === null ? {} : { named: p.named === 1 }),
        ...(p.full === 1 ? { full: true } : {}),
        ...(p.shape === null ? {} : { shape: p.shape }),
        clips: byProject.get(p.id) ?? [],
        connected: connectedByProject.get(p.id) ?? [],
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
    `INSERT INTO cut_room_projects (id, video_id, position, name, named, full, shape, is_open, exported_fingerprint, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET video_id = excluded.video_id, position = excluded.position, name = excluded.name,
       named = excluded.named, full = excluded.full, shape = excluded.shape, is_open = excluded.is_open,
       exported_fingerprint = excluded.exported_fingerprint, updated_at = excluded.updated_at`,
  );
  const insertClip = db.prepare(
    `INSERT INTO cut_room_clips (project_id, id, position, source_video_id, section_id, in_seconds, out_seconds,
       text, category, box_start, box_end, join_before, framing)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertConnected = db.prepare(
    `INSERT INTO cut_room_connected (project_id, id, position, anchor_id, lane, offset_seconds, source_video_id, section_id,
       in_seconds, out_seconds, text, category, box_start, box_end, framing)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertSource = db.prepare('INSERT INTO cut_room_sources (video_id, source_video_id, position) VALUES (?, ?, ?)');
  db.transaction(() => {
    const keep = new Set(s.projects.map((p) => p.id));
    const existing = db.prepare('SELECT id FROM cut_room_projects WHERE video_id = ?').all(videoId) as Array<{ id: string }>;
    const drop = db.prepare('DELETE FROM cut_room_projects WHERE id = ?');
    for (const { id } of existing) if (!keep.has(id)) drop.run(id);
    const clearClips = db.prepare('DELETE FROM cut_room_clips WHERE project_id = ?');
    const clearConnected = db.prepare('DELETE FROM cut_room_connected WHERE project_id = ?');
    s.projects.forEach((p, position) => {
      const named = p.named === undefined ? null : p.named ? 1 : 0;
      upsertProject.run(p.id, videoId, position, p.name.trim(), named, p.full ? 1 : null, p.shape ?? null, p.id === s.openProjectId ? 1 : 0, p.exported ?? null, updatedAt);
      clearClips.run(p.id);
      p.clips.forEach((c, k) => {
        insertClip.run(p.id, c.id, k, c.videoId, c.sectionId, c.in, c.out, c.text, c.category, c.boxStart, c.boxEnd, k === 0 ? null : (c.join ?? 'cut'), framingText(c.framing));
      });
      clearConnected.run(p.id);
      (p.connected ?? []).forEach((c, k) => {
        insertConnected.run(p.id, c.id, k, c.anchorId, c.lane, c.offset, c.videoId, c.sectionId, c.in, c.out, c.text, c.category, c.boxStart, c.boxEnd, framingText(c.framing));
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
