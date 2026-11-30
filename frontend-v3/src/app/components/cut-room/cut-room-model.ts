// The Cut Room, as data. Pure functions over an immutable state, no Angular, no DOM. Every edit
// returns a new state (or the same object when nothing changed), so the store can diff, save and
// undo by reference.
//
// A highlight is in exactly one of three places at a time:
//   - the bin (Highlights): not in the state at all;
//   - the timeline: the workbench, `clips` + `items`, in the play order the user chose (loose
//     clips, and merged groups, internally "stories");
//   - a file (Files): a finished piece, `files`, each holding its own copy of its clip or merged
//     group as it was finalized. That copy is what Export makes.
// Finalize moves pieces from the timeline into Files. Editing a file puts its piece back on the
// timeline (its clips tagged in `editing`) while the file keeps its last finalized copy for Export;
// finalizing it again updates that same file in place.
//
// A clip's in/out are SOURCE-video seconds (and may reach past the analysis box it came from into
// the footage around it); its place on the timeline is wherever the user put it.

/** How two clips of a merged group meet in the joined file. */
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

/** The stored document's version (1: timeline only; 2: timeline and Files). */
export const CUT_ROOM_VERSION = 2;

/**
 * One clip: a Scout row (analysis section or custom marker, by its id) and the stretch of the
 * source the user is keeping. `text`, `category`, `boxStart` and `boxEnd` are the row as it was
 * last seen, so a clip whose row was deleted still has a name and a colour.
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

/** Clips merged into one output file. `joinBefore[id]` is the join into clip `id` (never the first). */
export interface CutStory {
  id: string;
  name: string;
  clipIds: string[];
  joinBefore: Record<string, JoinKind>;
}

export type CutItem = { kind: 'clip'; clipId: string } | { kind: 'story'; story: CutStory };

/** A finished piece in Files. */
export interface FinalFile {
  /** Stable: the row keeps its id (and its place) through edits and re-finalizes. */
  id: string;
  /** What it holds, as last finalized: a loose clip or a merged group. */
  item: CutItem;
  /** Its own copies of its clips, as last finalized. */
  clips: Record<string, CutClip>;
  /**
   * Back on the timeline being edited: its clips there are tagged in `state.editing`. Until it is
   * finalized again, `item` and `clips` are what Export uses.
   */
  editing: boolean;
}

export interface CutRoomState {
  version: 2;
  /** Every clip on the timeline, by its row's id (a row is on the timeline at most once). */
  clips: Record<string, CutClip>;
  /** The timeline's play order: loose clips and merged groups. */
  items: CutItem[];
  /** Files, in their order. */
  files: FinalFile[];
  /** Timeline clips that came back from a file being edited: clip id -> file id. */
  editing: Record<string, string>;
  /** What each file held when it was last exported (see `fileFingerprint`), by file id. */
  exported: Record<string, string>;
}

export const EMPTY_CUT_ROOM: CutRoomState = Object.freeze({ version: 2, clips: {}, items: [], files: [], editing: {}, exported: {} }) as CutRoomState;

/** The part of a Scout row the Cut Room needs (a TimelineSection fits). */
export interface CutSource {
  id: string;
  startTime: number;
  endTime: number;
  description: string;
  category: string;
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** The clip ids an item plays, in order. */
export function itemClipIds(item: CutItem): string[] {
  return item.kind === 'clip' ? [item.clipId] : item.story.clipIds;
}

/** Every timeline clip id in play order, merged groups flattened. */
export function clipOrder(state: CutRoomState): string[] {
  return state.items.flatMap(itemClipIds);
}

export function isOnTimeline(state: CutRoomState, id: string): boolean {
  return !!state.clips[id];
}

/** The finished file holding clip `id` (not one being edited: its clips are on the timeline). */
export function fileHolding(state: CutRoomState, id: string): FinalFile | undefined {
  return state.files.find(f => !f.editing && !!f.clips[id]);
}

/** On the timeline or in a file: everywhere but the bin. */
export function isKept(state: CutRoomState, id: string): boolean {
  return isOnTimeline(state, id) || !!fileHolding(state, id);
}

/** Index of the top-level timeline item holding clip `id`, or -1. */
export function topIndexOf(state: CutRoomState, id: string): number {
  return state.items.findIndex(it => itemClipIds(it).includes(id));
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

/** The join into each clip of a merged group after the first, in order (length = clips - 1). */
export function storyJoins(story: CutStory): JoinKind[] {
  return story.clipIds.slice(1).map(id => story.joinBefore[id] ?? DEFAULT_JOIN);
}

// ── Outputs: exactly what one piece exports as ──────────────────────────────

export interface CutFile {
  kind: 'clip' | 'story';
  /** On the timeline: the clip's id for a loose clip, the group's id for a merged group. In Files: the file's id. */
  id: string;
  /** The output's name: a merged group's name, a loose clip's text. */
  name: string;
  clips: CutClip[];
  /** Joins between consecutive clips (empty for a loose clip). */
  joins: JoinKind[];
  /** Seconds the output file runs. */
  length: number;
}

/** The output of one item: a merged group is one joined file, a loose clip its own file. */
function outputOf(item: CutItem, clips: Record<string, CutClip>): CutFile | null {
  if (item.kind === 'clip') {
    const clip = clips[item.clipId];
    return clip ? { kind: 'clip', id: item.clipId, name: clip.text, clips: [clip], joins: [], length: clipLength(clip) } : null;
  }
  const picked = item.story.clipIds.map(id => clips[id]).filter((c): c is CutClip => !!c);
  const joins = storyJoins(item.story);
  return { kind: 'story', id: item.story.id, name: item.story.name, clips: picked, joins, length: joinedLength(picked.map(clipLength), joins) };
}

/** One output per top-level timeline item, in play order: what finalizing it would make. */
export function piecesOf(state: CutRoomState): CutFile[] {
  return state.items.map(it => outputOf(it, state.clips)).filter((f): f is CutFile => !!f);
}

/** What a file exports as (its last finalized copy, also while it is being edited). */
export function fileOutput(file: FinalFile): CutFile {
  const out = outputOf(file.item, file.clips);
  return out ? { ...out, id: file.id } : { kind: 'clip', id: file.id, name: '', clips: [], joins: [], length: 0 };
}

// ── Layout: where each clip sits on the timeline ────────────────────────────

export interface PlacedClip {
  clip: CutClip;
  /** Timeline seconds (play order, clips end to end). */
  start: number;
  end: number;
  /** The top-level item (piece) it belongs to. */
  pieceIndex: number;
  storyId: string | null;
  /** Position inside its merged group (0 for a loose clip). */
  indexInStory: number;
  /** The join into this clip, or null for a loose clip or a group's first clip. */
  joinBefore: JoinKind | null;
}

export interface PlacedPiece {
  piece: CutFile;
  start: number;
  end: number;
}

export interface TimelineLayout {
  clips: PlacedClip[];
  pieces: PlacedPiece[];
  duration: number;
}

/**
 * Clips laid end to end in play order. A crossfade's overlap is not drawn (the clips sit side by
 * side with the join between them); the Files list carries the exported length.
 */
export function layoutTimeline(state: CutRoomState): TimelineLayout {
  const clips: PlacedClip[] = [];
  const pieces: PlacedPiece[] = [];
  let t = 0;
  piecesOf(state).forEach((piece, pieceIndex) => {
    const pieceStart = t;
    const story = piece.kind === 'story' ? piece.id : null;
    piece.clips.forEach((clip, i) => {
      const len = clipLength(clip);
      clips.push({ clip, start: t, end: t + len, pieceIndex, storyId: story, indexInStory: i, joinBefore: i > 0 ? piece.joins[i - 1] : null });
      t += len;
    });
    pieces.push({ piece, start: pieceStart, end: t });
  });
  return { clips, pieces, duration: t };
}

/** The placed clip under timeline time `t` (the last one at the very end), or null when empty. */
export function placedAt(layout: TimelineLayout, t: number): PlacedClip | null {
  if (!layout.clips.length) return null;
  for (const p of layout.clips) if (t < p.end) return p;
  return layout.clips[layout.clips.length - 1];
}

// ── Scout's view of it ──────────────────────────────────────────────────────

/** Every kept clip's trimmed source range (timeline, then files), for Scout's ticks and outlines. */
export function keptSpans(state: CutRoomState): Array<{ id: string; startTime: number; endTime: number }> {
  const timeline = clipOrder(state).map(id => state.clips[id]).filter(Boolean);
  const filed = state.files.filter(f => !f.editing).flatMap(f => itemClipIds(f.item).map(id => f.clips[id]).filter(Boolean));
  return [...timeline, ...filed].map(c => ({ id: c.sectionId, startTime: c.in, endTime: c.out }));
}

/** Total of the kept clips' lengths (what Scout's tray shows). */
export function keptLength(state: CutRoomState): number {
  return keptSpans(state).reduce((t, s) => t + Math.max(0, s.endTime - s.startTime), 0);
}

// ── Editing the timeline ────────────────────────────────────────────────────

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

/** Put a clip at the end of the timeline (a no-op when its row is already on it or in a file). */
export function appendClip(state: CutRoomState, clip: CutClip): CutRoomState {
  if (isKept(state, clip.sectionId)) return state;
  return {
    ...state,
    clips: { ...state.clips, [clip.sectionId]: clip },
    items: [...state.items, { kind: 'clip', clipId: clip.sectionId }],
  };
}

/**
 * Put clips for these rows at the end of the timeline, in the order given, as one change (the
 * bin's Add all). Rows already on the timeline or in a file are skipped.
 */
export function appendSections(state: CutRoomState, sections: readonly CutSource[], duration: number): CutRoomState {
  return sections.reduce((s, section) => appendClip(s, clipFromSection(section, duration)), state);
}

/** A merged group's join map holding only the joins its clips use (every clip but the first). */
function tidyJoins(clipIds: string[], joinBefore: Record<string, JoinKind>): Record<string, JoinKind> {
  const out: Record<string, JoinKind> = {};
  for (const id of clipIds.slice(1)) out[id] = joinBefore[id] ?? DEFAULT_JOIN;
  return out;
}

/** Take clip ids out of a play order; a merged group left with one clip becomes that loose clip. */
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

/**
 * Tie up after clips leave the timeline or files change: drop editing tags of clips no longer on
 * the timeline or of files no longer being edited, and a file being edited once none of its clips
 * are left on the timeline goes back to how it was last finalized.
 */
function settle(state: CutRoomState): CutRoomState {
  const editingFiles = new Set(state.files.filter(f => f.editing).map(f => f.id));
  let editing = state.editing;
  for (const [clipId, fileId] of Object.entries(state.editing)) {
    if (state.clips[clipId] && editingFiles.has(fileId)) continue;
    if (editing === state.editing) editing = { ...state.editing };
    delete editing[clipId];
  }
  // A file being edited with none of its clips left on the timeline stops being edited and stays
  // in Files as it was last finalized: taking it off the timeline means done with it, not delete
  // it (only its x in Files deletes it). A clip of it that has since gone into another file, or
  // is still on the timeline untagged, stays there instead: a highlight is in one place.
  const tagged = new Set(Object.values(editing));
  let files = state.files;
  if (state.files.some(f => f.editing && !tagged.has(f.id))) {
    const elsewhere = new Set(Object.keys(state.clips));
    for (const f of state.files) if (!f.editing || tagged.has(f.id)) itemClipIds(f.item).forEach(id => elsewhere.add(id));
    files = [];
    for (const f of state.files) {
      if (!f.editing || tagged.has(f.id)) {
        files.push(f);
        continue;
      }
      const [item] = withoutInOrder([f.item], elsewhere);
      if (!item) continue;
      const clips = { ...f.clips };
      for (const id of Object.keys(clips)) if (elsewhere.has(id)) delete clips[id];
      files.push({ ...f, item, clips, editing: false });
      itemClipIds(item).forEach(id => elsewhere.add(id));
    }
  }
  return editing === state.editing && files === state.files ? state : { ...state, editing, files };
}

/** Take clips off the timeline (back to the bin). Their trims go with them. */
export function removeClips(state: CutRoomState, ids: readonly string[]): CutRoomState {
  const gone = new Set(ids.filter(id => state.clips[id]));
  if (!gone.size) return state;
  const clips = { ...state.clips };
  gone.forEach(id => delete clips[id]);
  return settle({ ...state, clips, items: withoutInOrder(state.items, gone) });
}

/**
 * Send rows back to the bin from wherever they are: off the timeline, or out of their file (a
 * merged file left with one clip becomes that clip's file; a file left with none is gone).
 */
export function returnToBin(state: CutRoomState, ids: readonly string[]): CutRoomState {
  let next = removeClips(state, ids);
  const gone = new Set(ids);
  if (!next.files.some(f => !f.editing && itemClipIds(f.item).some(id => gone.has(id)))) return next;
  const files: FinalFile[] = [];
  for (const f of next.files) {
    if (f.editing || !itemClipIds(f.item).some(id => gone.has(id))) {
      files.push(f);
      continue;
    }
    const [item] = withoutInOrder([f.item], gone);
    if (!item) continue;
    const clips = { ...f.clips };
    gone.forEach(id => delete clips[id]);
    files.push({ ...f, item, clips });
  }
  next = { ...next, files };
  return settle(next);
}

/**
 * Put `clip` (not kept anywhere) into the gap before position `gap` of the play order
 * (0 = first, order.length = the end). A gap between two clips of the same merged group puts it in
 * that group, with the default join into it; any other gap makes it a loose clip there.
 */
export function insertClipAt(state: CutRoomState, clip: CutClip, gap: number): CutRoomState {
  if (isKept(state, clip.sectionId)) return state;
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
 * (what the user sees while dragging it). Its trims, its editing tag and its group membership
 * follow the same rule as a new clip: dropped between two clips of a merged group, it is in it.
 */
export function moveClip(state: CutRoomState, id: string, gap: number): CutRoomState {
  const clip = state.clips[id];
  if (!clip) return state;
  // Dropped back where it was: nothing changes (and a two-clip group is not undone by taking one
  // of its clips out and putting it back).
  if (Math.round(gap) === clipOrder(state).indexOf(id)) return state;
  // Lifted straight out (not removeClips: moving is not leaving, so the clip keeps its editing
  // tag, and a file being edited is not dropped while its only clip is in the air).
  const clips = { ...state.clips };
  delete clips[id];
  return insertClipAt({ ...state, clips, items: withoutInOrder(state.items, new Set([id])) }, clip, gap);
}

/**
 * Merge the given clips into one group, in their play order, pulled next to each other at the
 * place of the first. Joins they already had into each other are kept; the rest are the default.
 * The group takes the name of the first merged group among them (so a clip merged into a group
 * keeps the group's name, wherever it is dropped), else the first clip's text.
 */
export function makeStory(state: CutRoomState, ids: readonly string[], storyId: string): CutRoomState {
  const order = clipOrder(state);
  const picked = [...new Set(ids)].filter(id => state.clips[id]).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  if (picked.length < 2) return state;
  const existing = storyOf(state, picked[0]);
  if (existing && existing.clipIds.length === picked.length && existing.clipIds.every((id, i) => id === picked[i])) return state;

  const joinBefore: Record<string, JoinKind> = {};
  for (const it of state.items) if (it.kind === 'story') Object.assign(joinBefore, it.story.joinBefore);
  const named = picked.map(id => storyOf(state, id)).find(Boolean);
  const name = named?.name || state.clips[picked[0]].text;

  // Where it goes: the first clip's place. Items before the first picked clip's item hold no
  // picked clip, so that index survives the removal; if the first clip's group keeps clips that
  // played before it, the new group goes after what is left of that group.
  const firstTop = topIndexOf(state, picked[0]);
  const firstItem = state.items[firstTop];
  const keepsEarlier = firstItem.kind === 'story' && firstItem.story.clipIds.indexOf(picked[0]) > 0;
  const items = withoutInOrder(state.items, new Set(picked));
  const at = Math.min(items.length, keepsEarlier ? firstTop + 1 : firstTop);
  items.splice(at, 0, { kind: 'story', story: { id: storyId, name, clipIds: picked, joinBefore: tidyJoins(picked, joinBefore) } });
  return { ...state, items };
}

/** Split a merged group back into loose clips, in place. */
export function breakStory(state: CutRoomState, storyId: string): CutRoomState {
  const at = state.items.findIndex(it => it.kind === 'story' && it.story.id === storyId);
  if (at < 0) return state;
  const story = (state.items[at] as { kind: 'story'; story: CutStory }).story;
  const items = [...state.items];
  items.splice(at, 1, ...story.clipIds.map(clipId => ({ kind: 'clip' as const, clipId })));
  return { ...state, items };
}

/** Unmerge every group that holds one of `ids`. */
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

/** Set the join into clip `clipId` of its merged group. */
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

// ── Files: finalize, edit again, delete ─────────────────────────────────────

/**
 * For each top-level timeline item, the file it came back from (if any of its clips did) and
 * whether finalizing it updates that file. The first item in play order holding a file's clips
 * updates it; later ones (the file was unmerged, or split up) become new files placed after it.
 */
export function pieceFileLinks(state: CutRoomState): Array<{ fileId: string; updates: boolean } | null> {
  const claimed = new Set<string>();
  return state.items.map(it => {
    const fileIds = [...new Set(itemClipIds(it).map(id => state.editing[id]).filter((f): f is string => !!f))];
    if (!fileIds.length) return null;
    const free = fileIds.find(f => !claimed.has(f));
    if (free) {
      claimed.add(free);
      return { fileId: free, updates: true };
    }
    return { fileId: fileIds[0], updates: false };
  });
}

/**
 * Finalize timeline pieces into Files: each merged group becomes one file and each loose clip its
 * own, and they leave the timeline. `ids` picks the pieces holding any of those clips (a selected
 * clip of a merged group takes the whole group); null finalizes everything on the timeline.
 *
 * A piece back from a file being edited updates that file in place (same row, same id); a piece
 * split off a file being edited lands right after it; anything else is added at the end, in play
 * order. `newId` names each new file.
 */
export function finalize(state: CutRoomState, ids: readonly string[] | null, newId: () => string = newFileId): CutRoomState {
  const pick = ids ? new Set(ids) : null;
  const links = pieceFileLinks(state);
  const picked = state.items.map((it, i) => ({ it, link: links[i] })).filter(({ it }) => !pick || itemClipIds(it).some(id => pick.has(id)));
  if (!picked.length) return state;

  const files = [...state.files];
  /** Per file being edited, the last file placed for it (itself, then the pieces split off it). */
  const lastFor = new Map<string, string>();
  const gone = new Set<string>();
  for (const { it, link } of picked) {
    const clipIds = itemClipIds(it);
    clipIds.forEach(id => gone.add(id));
    const content = { item: it, clips: Object.fromEntries(clipIds.map(id => [id, state.clips[id]])), editing: false };
    if (link?.updates) {
      const at = files.findIndex(f => f.id === link.fileId);
      files[at] = { ...files[at], ...content };
      lastFor.set(link.fileId, link.fileId);
    } else if (link) {
      const file: FinalFile = { id: newId(), ...content };
      const anchor = lastFor.get(link.fileId) ?? link.fileId;
      files.splice(files.findIndex(f => f.id === anchor) + 1, 0, file);
      lastFor.set(link.fileId, file.id);
    } else {
      files.push({ id: newId(), ...content });
    }
  }
  const clips = { ...state.clips };
  gone.forEach(id => delete clips[id]);
  return settle({ ...state, clips, items: withoutInOrder(state.items, gone), files });
}

/**
 * Send a file back to the timeline to edit it: its clip or merged group, with its trims, joins and
 * name, at the end of the timeline. The file keeps its row (marked as being edited) and its last
 * finalized copy, which Export uses until it is finalized again.
 */
export function editFile(state: CutRoomState, fileId: string): CutRoomState {
  const file = state.files.find(f => f.id === fileId);
  if (!file || file.editing) return state;
  const ids = itemClipIds(file.item);
  if (ids.some(id => state.clips[id])) return state; // can't happen: a row is in one place
  const editing = { ...state.editing };
  ids.forEach(id => (editing[id] = file.id));
  return {
    ...state,
    clips: { ...state.clips, ...file.clips },
    items: [...state.items, file.item],
    files: state.files.map(f => (f === file ? { ...f, editing: true } : f)),
    editing,
  };
}

/** Delete a file: its clips go back to the bin (from the timeline too, when it is being edited). */
export function deleteFile(state: CutRoomState, fileId: string): CutRoomState {
  const file = state.files.find(f => f.id === fileId);
  if (!file) return state;
  const tagged = Object.entries(state.editing).filter(([, f]) => f === fileId).map(([clipId]) => clipId);
  const next = removeClips({ ...state, files: state.files.filter(f => f !== file) }, tagged);
  return settle(next);
}

/** What a file exports as, as a string: equal strings, the same output. */
export function fileFingerprint(file: FinalFile): string {
  const out = fileOutput(file);
  return JSON.stringify([out.name, out.joins, out.clips.map(c => [c.in, c.out])]);
}

export type FileExportState = 'new' | 'exported' | 'changed';

/** Never exported, exported as it is now, or changed since its last export. */
export function fileExportState(state: CutRoomState, file: FinalFile): FileExportState {
  const at = state.exported[file.id];
  return at === undefined ? 'new' : at === fileFingerprint(file) ? 'exported' : 'changed';
}

/** Note that these files were exported as they are now. */
export function markExported(state: CutRoomState, files: readonly FinalFile[]): CutRoomState {
  const exported = { ...state.exported };
  for (const f of files) exported[f.id] = fileFingerprint(f);
  return { ...state, exported };
}

/**
 * `target` (an undo or redo step) with `current`'s export record: exporting is not an edit, and
 * stepping back through edits must not forget what was exported.
 */
export function withExportsOf(target: CutRoomState, current: CutRoomState): CutRoomState {
  return target.exported === current.exported ? target : { ...target, exported: current.exported };
}

// ── Keeping up with Scout ───────────────────────────────────────────────────

function syncClips(clips: Record<string, CutClip>, byId: ReadonlyMap<string, CutSource>): Record<string, CutClip> | null {
  let out: Record<string, CutClip> | null = null;
  for (const clip of Object.values(clips)) {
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
    out = out ?? { ...clips };
    out[clip.sectionId] = next;
  }
  return out;
}

/**
 * Bring the clips' copies of their rows up to date (renamed, re-filed, edges dragged in Scout), on
 * the timeline and in files. A clip still at its row's old range follows the row's new range; a
 * trimmed clip keeps its trim. Rows that are gone leave their clips as they were. Returns `state`
 * itself when nothing changed.
 */
export function syncWithSections(state: CutRoomState, sections: readonly CutSource[]): CutRoomState {
  const byId = new Map(sections.map(s => [s.id, s]));
  const clips = syncClips(state.clips, byId);
  let filesChanged = false;
  const files = state.files.map(f => {
    const synced = syncClips(f.clips, byId);
    if (!synced) return f;
    filesChanged = true;
    return { ...f, clips: synced };
  });
  if (!clips && !filesChanged) return state;
  return { ...state, clips: clips ?? state.clips, files: filesChanged ? files : state.files };
}

// ── Stored form ─────────────────────────────────────────────────────────────

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

function parseClips(raw: unknown): Record<string, CutClip> {
  const clips: Record<string, CutClip> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clips;
  for (const [id, c] of Object.entries(raw as Record<string, any>)) {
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
  return clips;
}

/**
 * Items read against `clips`, each clip taken once (`used` is shared, so one list can't reuse a
 * clip another took). A merged group left with one clip becomes a loose clip; one with none is
 * dropped, as is a group id seen before.
 */
function parseItems(raw: unknown[], clips: Record<string, CutClip>, used: Set<string>, storyIds: Set<string>): CutItem[] {
  const take = (id: unknown): id is string => isStr(id) && !!clips[id] && !used.has(id) && (used.add(id), true);
  const items: CutItem[] = [];
  for (const it of raw as any[]) {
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
  return items;
}

/**
 * The stored Cut Room, checked: anything malformed is dropped rather than trusted (a clip with no
 * times, an item naming a clip that isn't there, a clip in two places, an id seen twice), and a
 * merged group left with one clip becomes a loose clip. A version 1 document (timeline only) reads
 * as that timeline with no files. Null or garbage reads as an empty Cut Room.
 */
export function parseCutRoomState(raw: unknown): CutRoomState {
  const obj = raw as { version?: unknown; clips?: unknown; items?: unknown; files?: unknown; editing?: unknown; exported?: unknown } | null;
  if (!obj || typeof obj !== 'object' || (obj.version !== 1 && obj.version !== 2) || !Array.isArray(obj.items)
    || !obj.clips || typeof obj.clips !== 'object') {
    return EMPTY_CUT_ROOM;
  }
  const clips = parseClips(obj.clips);
  const used = new Set<string>();
  const storyIds = new Set<string>();
  const items = parseItems(obj.items, clips, used, storyIds);
  // Clips no item plays are not on the timeline.
  for (const id of Object.keys(clips)) if (!used.has(id)) delete clips[id];

  const files: FinalFile[] = [];
  const fileIds = new Set<string>();
  const rawFiles = obj.version === 2 && Array.isArray(obj.files) ? obj.files : [];
  for (const f of rawFiles as any[]) {
    if (!f || !isStr(f.id) || fileIds.has(f.id) || !f.item) continue;
    const editing = f.editing === true;
    const own = parseClips(f.clips);
    // A finished file's clips are in no other place; a file being edited keeps a copy of clips
    // that are on the timeline, so it is checked on its own.
    const [item] = parseItems([f.item], own, editing ? new Set() : used, editing ? new Set() : storyIds);
    if (!item) continue;
    const keep = new Set(itemClipIds(item));
    for (const id of Object.keys(own)) if (!keep.has(id)) delete own[id];
    fileIds.add(f.id);
    files.push({ id: f.id, item, clips: own, editing });
  }

  const editing: Record<string, string> = {};
  const rawEditing = obj.version === 2 && obj.editing && typeof obj.editing === 'object' ? obj.editing as Record<string, unknown> : {};
  for (const [clipId, fileId] of Object.entries(rawEditing)) if (isStr(fileId)) editing[clipId] = fileId;
  const exported: Record<string, string> = {};
  const rawExported = obj.version === 2 && obj.exported && typeof obj.exported === 'object' ? obj.exported as Record<string, unknown> : {};
  for (const [fileId, at] of Object.entries(rawExported)) if (isStr(at) && fileIds.has(fileId)) exported[fileId] = at;

  return settle({ version: 2, clips, items, files, editing, exported });
}

/** A fresh merged group id. */
export function newStoryId(): string {
  return `story-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A fresh file id. */
export function newFileId(): string {
  return `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
