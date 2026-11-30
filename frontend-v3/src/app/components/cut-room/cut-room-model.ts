// The Cut Room's timeline, as data: the ordered list of what export will produce. Pure functions
// over an immutable state, no Angular, no DOM. Every edit returns a new state (or the same object
// when nothing changed), so the store can diff, save and undo by reference.
//
// The timeline is NOT source positions. It is the play order the user chose: loose clips, each
// exported on its own, and stories, each one joined file. A clip's in/out are SOURCE-video seconds
// (and may reach past the analysis box it came from into the footage around it); its place on the
// timeline is wherever the user put it.

/** How two clips of a story meet in the joined file. */
export type JoinKind = 'fade' | 'cut' | 'crossfade';

/** The order the join control cycles through, the default first. */
export const JOIN_KINDS: readonly JoinKind[] = ['fade', 'cut', 'crossfade'];
export const DEFAULT_JOIN: JoinKind = 'fade';

/** Length of a fade to black (each side) and of a crossfade's overlap, in seconds. */
export const JOIN_SECONDS = 0.5;

/** The shortest a clip can be trimmed to. Two crossfades on one clip need it to be at least 2 x 0.5 s. */
export const MIN_CLIP_SECONDS = 1;

export const JOIN_LABEL: Record<JoinKind, string> = {
  fade: 'Fade to black · 0.5s',
  cut: 'Cut',
  crossfade: 'Crossfade · 0.5s',
};

/**
 * One clip on the timeline: a Scout row (analysis section or custom marker, by its id) and the
 * stretch of the source the user is keeping. `text`, `category`, `boxStart` and `boxEnd` are the
 * row as it was last seen, so a clip whose row was deleted still has a name and a colour.
 */
export interface CutClip {
  sectionId: string;
  /** Source-video seconds. */
  in: number;
  out: number;
  text: string;
  category: string;
  /** The row's own range (the analysis box): footage outside it is "added". */
  boxStart: number;
  boxEnd: number;
}

/** Clips joined into one output file. `joinBefore[id]` is the join into clip `id` (never the first). */
export interface CutStory {
  id: string;
  name: string;
  clipIds: string[];
  joinBefore: Record<string, JoinKind>;
}

export type CutItem = { kind: 'clip'; clipId: string } | { kind: 'story'; story: CutStory };

export interface CutRoomState {
  version: 1;
  /** Every clip on the timeline, by its row's id (a row is on the timeline at most once). */
  clips: Record<string, CutClip>;
  /** Top-level play order: loose clips and stories. */
  items: CutItem[];
}

export const EMPTY_CUT_ROOM: CutRoomState = Object.freeze({ version: 1, clips: {}, items: [] }) as CutRoomState;

/** The part of a Scout row the Cut Room needs (a TimelineSection fits). */
export interface CutSource {
  id: string;
  startTime: number;
  endTime: number;
  description: string;
  category: string;
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** Every clip id in play order, stories flattened. */
export function clipOrder(state: CutRoomState): string[] {
  return state.items.flatMap(it => (it.kind === 'clip' ? [it.clipId] : it.story.clipIds));
}

export function isOnTimeline(state: CutRoomState, id: string): boolean {
  return !!state.clips[id];
}

/** Index of the top-level item holding clip `id`, or -1. */
export function topIndexOf(state: CutRoomState, id: string): number {
  return state.items.findIndex(it => (it.kind === 'clip' ? it.clipId === id : it.story.clipIds.includes(id)));
}

export function storyOf(state: CutRoomState, id: string): CutStory | undefined {
  for (const it of state.items) if (it.kind === 'story' && it.story.clipIds.includes(id)) return it.story;
  return undefined;
}

export function clipLength(clip: Pick<CutClip, 'in' | 'out'>): number {
  return Math.max(0, clip.out - clip.in);
}

/** Length of a joined file: the pieces end to end, less the overlap of each crossfade. */
export function joinedLength(lengths: readonly number[], joins: readonly JoinKind[]): number {
  const total = lengths.reduce((t, l) => t + l, 0);
  return total - JOIN_SECONDS * joins.filter(j => j === 'crossfade').length;
}

/** The join into each clip of a story after the first, in order (length = clips - 1). */
export function storyJoins(story: CutStory): JoinKind[] {
  return story.clipIds.slice(1).map(id => story.joinBefore[id] ?? DEFAULT_JOIN);
}

// ── Files: exactly what export produces ─────────────────────────────────────

export interface CutFile {
  kind: 'clip' | 'story';
  /** The clip's id for a loose clip, the story's id for a story. */
  id: string;
  /** The output's name: a story's name, a loose clip's text. */
  name: string;
  clips: CutClip[];
  /** Joins between consecutive clips (empty for a loose clip). */
  joins: JoinKind[];
  /** Seconds the output file runs. */
  length: number;
}

/** One file per top-level item: a story is one joined file, a loose clip is its own file. */
export function filesOf(state: CutRoomState): CutFile[] {
  const files: CutFile[] = [];
  for (const it of state.items) {
    if (it.kind === 'clip') {
      const clip = state.clips[it.clipId];
      if (!clip) continue;
      files.push({ kind: 'clip', id: it.clipId, name: clip.text, clips: [clip], joins: [], length: clipLength(clip) });
    } else {
      const clips = it.story.clipIds.map(id => state.clips[id]).filter((c): c is CutClip => !!c);
      const joins = storyJoins(it.story);
      files.push({ kind: 'story', id: it.story.id, name: it.story.name, clips, joins, length: joinedLength(clips.map(clipLength), joins) });
    }
  }
  return files;
}

// ── Layout: where each clip sits on the timeline ────────────────────────────

export interface PlacedClip {
  clip: CutClip;
  /** Timeline seconds (play order, clips end to end). */
  start: number;
  end: number;
  fileIndex: number;
  storyId: string | null;
  /** Position inside its story (0 for a loose clip). */
  indexInStory: number;
  /** The join into this clip, or null for a loose clip or a story's first clip. */
  joinBefore: JoinKind | null;
}

export interface PlacedFile {
  file: CutFile;
  start: number;
  end: number;
}

export interface TimelineLayout {
  clips: PlacedClip[];
  files: PlacedFile[];
  duration: number;
}

/**
 * Clips laid end to end in play order. A crossfade's overlap is not drawn (the clips sit side by
 * side with the join between them); the Files list carries the exported length.
 */
export function layoutTimeline(state: CutRoomState): TimelineLayout {
  const clips: PlacedClip[] = [];
  const files: PlacedFile[] = [];
  let t = 0;
  filesOf(state).forEach((file, fileIndex) => {
    const fileStart = t;
    const story = file.kind === 'story' ? file.id : null;
    file.clips.forEach((clip, i) => {
      const len = clipLength(clip);
      clips.push({ clip, start: t, end: t + len, fileIndex, storyId: story, indexInStory: i, joinBefore: i > 0 ? file.joins[i - 1] : null });
      t += len;
    });
    files.push({ file, start: fileStart, end: t });
  });
  return { clips, files, duration: t };
}

/** The placed clip under timeline time `t` (the last one at the very end), or null when empty. */
export function placedAt(layout: TimelineLayout, t: number): PlacedClip | null {
  if (!layout.clips.length) return null;
  for (const p of layout.clips) if (t < p.end) return p;
  return layout.clips[layout.clips.length - 1];
}

// ── Scout's view of it ──────────────────────────────────────────────────────

/** Each kept clip's trimmed source range, for Scout's timeline outline. */
export function keptSpans(state: CutRoomState): Array<{ id: string; startTime: number; endTime: number }> {
  return clipOrder(state).map(id => state.clips[id]).filter(Boolean)
    .map(c => ({ id: c.sectionId, startTime: c.in, endTime: c.out }));
}

/** Total of the kept clips' lengths (what Scout's tray shows). */
export function keptLength(state: CutRoomState): number {
  return Object.values(state.clips).reduce((t, c) => t + clipLength(c), 0);
}

// ── Editing ─────────────────────────────────────────────────────────────────

/** A clip for a Scout row, its in/out the row's range (a point marker gets the minimum length). */
export function clipFromSection(section: CutSource, duration: number): CutClip {
  const limit = duration > 0 ? duration : Number.POSITIVE_INFINITY;
  let start = Math.max(0, Math.min(section.startTime, section.endTime));
  let end = Math.min(limit, Math.max(section.startTime, section.endTime));
  if (end - start < MIN_CLIP_SECONDS) {
    end = Math.min(limit, start + MIN_CLIP_SECONDS);
    start = Math.max(0, end - MIN_CLIP_SECONDS);
  }
  return {
    sectionId: section.id,
    in: start,
    out: end,
    text: section.description,
    category: section.category,
    boxStart: section.startTime,
    boxEnd: section.endTime,
  };
}

/** Put a clip at the end of the timeline (a no-op when its row is already on it). */
export function appendClip(state: CutRoomState, clip: CutClip): CutRoomState {
  if (state.clips[clip.sectionId]) return state;
  return {
    ...state,
    clips: { ...state.clips, [clip.sectionId]: clip },
    items: [...state.items, { kind: 'clip', clipId: clip.sectionId }],
  };
}

/** A story's join map holding only the joins its clips use (every clip but the first). */
function tidyJoins(clipIds: string[], joinBefore: Record<string, JoinKind>): Record<string, JoinKind> {
  const out: Record<string, JoinKind> = {};
  for (const id of clipIds.slice(1)) out[id] = joinBefore[id] ?? DEFAULT_JOIN;
  return out;
}

/** Take clip ids out of the play order; a story left with one clip becomes that loose clip. */
function withoutInOrder(items: CutItem[], ids: ReadonlySet<string>): CutItem[] {
  const out: CutItem[] = [];
  for (const it of items) {
    if (it.kind === 'clip') {
      if (!ids.has(it.clipId)) out.push(it);
      continue;
    }
    const left = it.story.clipIds.filter(id => !ids.has(id));
    if (left.length === it.story.clipIds.length) out.push(it);
    else if (left.length === 1) out.push({ kind: 'clip', clipId: left[0] });
    else if (left.length > 1) out.push({ kind: 'story', story: { ...it.story, clipIds: left, joinBefore: tidyJoins(left, it.story.joinBefore) } });
  }
  return out;
}

/** Take clips off the timeline (back to the bin). Their trims go with them. */
export function removeClips(state: CutRoomState, ids: readonly string[]): CutRoomState {
  const gone = new Set(ids.filter(id => state.clips[id]));
  if (!gone.size) return state;
  const clips = { ...state.clips };
  gone.forEach(id => delete clips[id]);
  return { ...state, clips, items: withoutInOrder(state.items, gone) };
}

/**
 * Put `clip` (not on the timeline) into the gap before position `gap` of the play order
 * (0 = first, order.length = the end). A gap between two clips of the same story puts it in that
 * story, with the default join into it; any other gap makes it a loose clip there.
 */
export function insertClipAt(state: CutRoomState, clip: CutClip, gap: number): CutRoomState {
  if (state.clips[clip.sectionId]) return state;
  const order = clipOrder(state);
  const g = Math.max(0, Math.min(order.length, Math.round(gap)));
  const prev = order[g - 1];
  const next = order[g];
  const clips = { ...state.clips, [clip.sectionId]: clip };
  const prevStory = prev ? storyOf(state, prev) : undefined;
  if (prevStory && next && prevStory.clipIds.includes(next)) {
    const at = prevStory.clipIds.indexOf(next);
    const clipIds = [...prevStory.clipIds.slice(0, at), clip.sectionId, ...prevStory.clipIds.slice(at)];
    const story: CutStory = { ...prevStory, clipIds, joinBefore: tidyJoins(clipIds, prevStory.joinBefore) };
    return { ...state, clips, items: state.items.map(it => (it.kind === 'story' && it.story.id === story.id ? { kind: 'story', story } : it)) };
  }
  const top = next ? topIndexOf(state, next) : state.items.length;
  const items = [...state.items];
  items.splice(top, 0, { kind: 'clip', clipId: clip.sectionId });
  return { ...state, clips, items };
}

/**
 * Move a clip on the timeline to the gap before position `gap` of the play order WITHOUT it
 * (what the user sees while dragging it). Its trims and its story membership follow the same
 * rule as a new clip: dropped between two clips of a story, it is in that story.
 */
export function moveClip(state: CutRoomState, id: string, gap: number): CutRoomState {
  const clip = state.clips[id];
  if (!clip) return state;
  // Dropped back where it was: nothing changes (and a two-clip story is not undone by taking one
  // of its clips out and putting it back).
  if (Math.round(gap) === clipOrder(state).indexOf(id)) return state;
  return insertClipAt(removeClips(state, [id]), clip, gap);
}

/**
 * Join the given clips into one story, in their play order, pulled next to each other at the
 * place of the first. Joins they already had into each other are kept; the rest are the default.
 * The story takes the name of the first clip's story, else the first clip's text.
 */
export function makeStory(state: CutRoomState, ids: readonly string[], storyId: string): CutRoomState {
  const order = clipOrder(state);
  const picked = [...new Set(ids)].filter(id => state.clips[id]).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  if (picked.length < 2) return state;
  const existing = storyOf(state, picked[0]);
  if (existing && existing.clipIds.length === picked.length && existing.clipIds.every((id, i) => id === picked[i])) return state;

  const joinBefore: Record<string, JoinKind> = {};
  for (const it of state.items) if (it.kind === 'story') Object.assign(joinBefore, it.story.joinBefore);
  const name = existing?.name || state.clips[picked[0]].text;

  // Where it goes: the first clip's place. Items before the first picked clip's item hold no
  // picked clip, so that index survives the removal; if the first clip's story keeps clips that
  // played before it, the new story goes after what is left of that story.
  const firstTop = topIndexOf(state, picked[0]);
  const firstItem = state.items[firstTop];
  const keepsEarlier = firstItem.kind === 'story' && firstItem.story.clipIds.indexOf(picked[0]) > 0;
  const items = withoutInOrder(state.items, new Set(picked));
  const at = Math.min(items.length, keepsEarlier ? firstTop + 1 : firstTop);
  items.splice(at, 0, { kind: 'story', story: { id: storyId, name, clipIds: picked, joinBefore: tidyJoins(picked, joinBefore) } });
  return { ...state, items };
}

/** Split a story back into loose clips, in place. */
export function breakStory(state: CutRoomState, storyId: string): CutRoomState {
  const at = state.items.findIndex(it => it.kind === 'story' && it.story.id === storyId);
  if (at < 0) return state;
  const story = (state.items[at] as { kind: 'story'; story: CutStory }).story;
  const items = [...state.items];
  items.splice(at, 1, ...story.clipIds.map(clipId => ({ kind: 'clip' as const, clipId })));
  return { ...state, items };
}

/** Break every story that holds one of `ids`. */
export function breakStoriesOf(state: CutRoomState, ids: readonly string[]): CutRoomState {
  const stories = new Set(ids.map(id => storyOf(state, id)?.id).filter((s): s is string => !!s));
  let next = state;
  stories.forEach(s => (next = breakStory(next, s)));
  return next;
}

function updateStory(state: CutRoomState, storyId: string, change: (s: CutStory) => CutStory): CutRoomState {
  let changed = false;
  const items = state.items.map(it => {
    if (it.kind !== 'story' || it.story.id !== storyId) return it;
    const story = change(it.story);
    if (story === it.story) return it;
    changed = true;
    return { kind: 'story' as const, story };
  });
  return changed ? { ...state, items } : state;
}

export function renameStory(state: CutRoomState, storyId: string, name: string): CutRoomState {
  const clean = name.replace(/\s+/g, ' ').trim();
  if (!clean) return state;
  return updateStory(state, storyId, s => (s.name === clean ? s : { ...s, name: clean }));
}

/** Set the join into clip `clipId` of its story. */
export function setJoin(state: CutRoomState, clipId: string, kind: JoinKind): CutRoomState {
  const story = storyOf(state, clipId);
  if (!story || story.clipIds[0] === clipId) return state;
  return updateStory(state, story.id, s => (s.joinBefore[clipId] === kind ? s : { ...s, joinBefore: { ...s.joinBefore, [clipId]: kind } }));
}

export function nextJoin(kind: JoinKind): JoinKind {
  return JOIN_KINDS[(JOIN_KINDS.indexOf(kind) + 1) % JOIN_KINDS.length];
}

/**
 * Move one side of a clip to source time `time`, held to the video (0..duration) and to the
 * minimum length. Later clips ripple by construction: the timeline lays clips end to end.
 */
export function trimClip(state: CutRoomState, id: string, side: 'in' | 'out', time: number, duration: number): CutRoomState {
  const clip = state.clips[id];
  if (!clip || !Number.isFinite(time)) return state;
  const limit = duration > 0 ? duration : Number.POSITIVE_INFINITY;
  const next = side === 'in'
    ? { ...clip, in: Math.max(0, Math.min(time, clip.out - MIN_CLIP_SECONDS)) }
    : { ...clip, out: Math.min(limit, Math.max(time, clip.in + MIN_CLIP_SECONDS)) };
  if (next.in === clip.in && next.out === clip.out) return state;
  return { ...state, clips: { ...state.clips, [id]: next } };
}

/**
 * Bring the clips' copies of their rows up to date (renamed, re-filed, edges dragged in Scout).
 * A clip still at its row's old range follows the row's new range; a trimmed clip keeps its trim.
 * Rows that are gone leave their clips as they were. Returns `state` itself when nothing changed.
 */
export function syncWithSections(state: CutRoomState, sections: readonly CutSource[]): CutRoomState {
  const byId = new Map(sections.map(s => [s.id, s]));
  let clips: Record<string, CutClip> | null = null;
  for (const clip of Object.values(state.clips)) {
    const row = byId.get(clip.sectionId);
    if (!row) continue;
    const untrimmed = clip.in === clip.boxStart && clip.out === clip.boxEnd;
    const moved = row.startTime !== clip.boxStart || row.endTime !== clip.boxEnd;
    if (row.description === clip.text && row.category === clip.category && !moved) continue;
    const next: CutClip = { ...clip, text: row.description, category: row.category, boxStart: row.startTime, boxEnd: row.endTime };
    if (untrimmed && moved && row.endTime - row.startTime >= MIN_CLIP_SECONDS) {
      next.in = row.startTime;
      next.out = row.endTime;
    }
    clips = clips ?? { ...state.clips };
    clips[clip.sectionId] = next;
  }
  return clips ? { ...state, clips } : state;
}

// ── Stored form ─────────────────────────────────────────────────────────────

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

/**
 * The stored Cut Room, checked: anything malformed is dropped rather than trusted (a clip with no
 * times, an item naming a clip that isn't there, a story id seen twice), and a story left with one
 * clip becomes a loose clip. Null or garbage reads as an empty Cut Room.
 */
export function parseCutRoomState(raw: unknown): CutRoomState {
  const obj = raw as { version?: unknown; clips?: unknown; items?: unknown } | null;
  if (!obj || typeof obj !== 'object' || obj.version !== 1 || !Array.isArray(obj.items) || !obj.clips || typeof obj.clips !== 'object') {
    return EMPTY_CUT_ROOM;
  }
  const clips: Record<string, CutClip> = {};
  for (const [id, c] of Object.entries(obj.clips as Record<string, any>)) {
    if (!c || !isNum(c.in) || !isNum(c.out) || c.out <= c.in) continue;
    clips[id] = {
      sectionId: id,
      in: c.in,
      out: c.out,
      text: isStr(c.text) ? c.text : '',
      category: isStr(c.category) ? c.category : '',
      boxStart: isNum(c.boxStart) ? c.boxStart : c.in,
      boxEnd: isNum(c.boxEnd) ? c.boxEnd : c.out,
    };
  }
  const used = new Set<string>();
  const storyIds = new Set<string>();
  const take = (id: unknown): id is string => isStr(id) && !!clips[id] && !used.has(id) && (used.add(id), true);
  const items: CutItem[] = [];
  for (const it of obj.items as any[]) {
    if (it?.kind === 'clip') {
      if (take(it.clipId)) items.push({ kind: 'clip', clipId: it.clipId });
    } else if (it?.kind === 'story' && it.story && isStr(it.story.id) && !storyIds.has(it.story.id) && Array.isArray(it.story.clipIds)) {
      const ids = (it.story.clipIds as unknown[]).filter(take) as string[];
      if (ids.length === 1) items.push({ kind: 'clip', clipId: ids[0] });
      if (ids.length < 2) continue;
      storyIds.add(it.story.id);
      const joins: Record<string, JoinKind> = {};
      const stored = (it.story.joinBefore ?? {}) as Record<string, unknown>;
      for (const id of ids.slice(1)) joins[id] = JOIN_KINDS.includes(stored[id] as JoinKind) ? (stored[id] as JoinKind) : DEFAULT_JOIN;
      items.push({ kind: 'story', story: { id: it.story.id, name: isStr(it.story.name) && it.story.name.trim() ? it.story.name : clips[ids[0]].text, clipIds: ids, joinBefore: joins } });
    }
  }
  // Clips no item plays are not on the timeline.
  for (const id of Object.keys(clips)) if (!used.has(id)) delete clips[id];
  return { version: 1, clips, items };
}

/** A fresh story id. */
export function newStoryId(): string {
  return `story-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
