/**
 * THE CUT ROOM, AS STORED: one row per video in `cut_rooms`, holding the
 * video's Cut Room (the timeline order, each clip's in/out, the stories, their
 * names and joins) as one JSON document.
 *
 * The document belongs to Scout's Cut Room (frontend-v3 components/cut-room),
 * which reads and writes it whole on every change. The backend checks only
 * that it is a shape that code writes (an `items` list and a `clips` map: the
 * timeline; from version 2 also a `files` list: the finalized Files), so a
 * malformed body is refused instead of stored, and never looks inside it: a
 * merged file's pieces reach the backend again as an `export-story` task, not
 * through this row. Version 1 (timeline only) is still accepted: it is what
 * older saves hold, and an undone delete writes back what was stored.
 *
 * Every function takes the connection to use. The library a write goes to is
 * the caller's choice (the controller picks it by the library id the Cut Room
 * was loaded from), never whichever library the shared connection has open
 * when the write arrives.
 */
import type { Database } from 'better-sqlite3';

/** The versions the Cut Room has written: 1 (timeline only), 2 (timeline and Files). */
export const CUT_ROOM_VERSIONS: readonly number[] = [1, 2];

export interface StoredCutRoom {
  state: Record<string, unknown>;
  updatedAt: string;
}

/** Why `state` can't be stored, or null when it can. */
export function cutRoomStateError(state: unknown): string | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return 'state must be an object';
  const s = state as Record<string, unknown>;
  if (!CUT_ROOM_VERSIONS.includes(s['version'] as number)) return `state.version must be ${CUT_ROOM_VERSIONS.join(' or ')}`;
  if (!Array.isArray(s['items'])) return 'state.items must be a list';
  const clips = s['clips'];
  if (!clips || typeof clips !== 'object' || Array.isArray(clips)) return 'state.clips must be an object';
  if (s['version'] === 2 && !Array.isArray(s['files'])) return 'state.files must be a list';
  return null;
}

/** The video's Cut Room, or null when it has none. */
export function readCutRoom(db: Database, videoId: string): StoredCutRoom | null {
  const row = db.prepare('SELECT state, updated_at FROM cut_rooms WHERE video_id = ?').get(videoId) as
    | { state: string; updated_at: string }
    | undefined;
  if (!row) return null;
  return { state: JSON.parse(row.state), updatedAt: row.updated_at };
}

/** Nothing on the timeline and no files: the same as never opened. */
function isEmpty(state: Record<string, unknown>): boolean {
  return (state['items'] as unknown[]).length === 0 && !((state['files'] as unknown[] | undefined)?.length);
}

/**
 * Store the video's Cut Room. An empty one (nothing on the timeline, no files)
 * removes the row: a video whose Cut Room was emptied has none, the same as one
 * never opened.
 * Throws on a state cutRoomStateError refuses, and when the video is not in
 * this library (the foreign key).
 */
export function writeCutRoom(db: Database, videoId: string, state: unknown, now: Date = new Date()): string {
  const error = cutRoomStateError(state);
  if (error) throw new Error(error);
  const updatedAt = now.toISOString();
  if (isEmpty(state as Record<string, unknown>)) {
    db.prepare('DELETE FROM cut_rooms WHERE video_id = ?').run(videoId);
    return updatedAt;
  }
  db.prepare(
    `INSERT INTO cut_rooms (video_id, state, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(video_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
  ).run(videoId, JSON.stringify(state), updatedAt);
  return updatedAt;
}
