// The Cut Room, as data: Final Cut-style projects. Pure functions over an immutable state, no
// Angular, no DOM. Every edit returns a new state (or the same object when nothing changed), so
// the store can diff, save and undo by reference.
//
// A Cut Room belongs to one video (it opens from Scout). It holds:
//   - projects, in the order the list shows them: each one becomes exactly one exported file, its
//     clips joined end to end (a cut between each two, unless the user put a fade or a
//     crossfade there);
//   - which project is open (the timeline shows that one);
//   - the other videos whose highlights it lists beside its own video's (imported sources);
//   - what each project held when it was last exported, to say whether it changed since.
//
// A highlight is never used up: adding it to a project puts a COPY of it there (the video it is
// from, its in/out, text and category), so the same highlight can be in many projects, or twice in
// one, and changing a project never changes another. A clip's in/out are SOURCE-video seconds of
// its own video, and may reach past its highlight's range into the footage around it.
//
// A project's clips are its PRIMARY STORYLINE (`clips`, end to end in play order). Its CONNECTED
// clips (`connected`) sit in lanes above (+1, +2, ...) and below (-1, -2, ...) it, exactly as Final
// Cut's connected clips do: each is attached to the storyline clip it starts over (its anchor) at
// `offset` seconds from that clip's start, so whatever moves, trims or deletes the anchor carries
// it along (deleting the anchor deletes it). Above: its picture covers the storyline's for its
// length (higher lanes cover lower) and its sound is mixed in. Below: its sound only. Two clips
// never overlap in one lane: the one placed later moves outward to the next free lane. A
// connected clip may hang past the storyline's end; the file ends with the storyline (the export
// cuts it off there).

/** How two clips meet in the joined file. */
export type JoinKind = 'fade' | 'cut' | 'crossfade';

/** The order the join menus list them, the default first. */
export const JOIN_KINDS: readonly JoinKind[] = ['cut', 'fade', 'crossfade'];
/**
 * What every new seam is, and what a seam stored with no join reads as: a plain cut, as in Final
 * Cut. A fade or crossfade is only ever there because the user put one there (the Transitions
 * browser, the seam's menu, Between clips); a stored 'fade' stays a fade.
 */
export const DEFAULT_JOIN: JoinKind = 'cut';

/** The transitions the Transitions browser offers (every join kind but a plain cut). */
export const TRANSITION_KINDS: readonly Exclude<JoinKind, 'cut'>[] = ['fade', 'crossfade'];

/** Length of a fade to black (each side) and of a crossfade's overlap, in seconds. */
export const JOIN_SECONDS = 0.5;

/** The shortest a clip can be trimmed to. Two crossfades on one clip need it to be at least 2 x 0.5 s. */
export const MIN_CLIP_SECONDS = 1;

export const JOIN_LABEL: Record<JoinKind, string> = {
  fade: 'Fade to black · 0.5s',
  cut: 'Cut',
  crossfade: 'Crossfade · 0.5s',
};

export const JOIN_NAME: Record<JoinKind, string> = { fade: 'Fade', cut: 'Cut', crossfade: 'Crossfade' };

/** The stored document's version: 4 has connected clips (a version 3 document reads as having none). */
export const CUT_ROOM_VERSION = 4;

/** What a new blank project is called (then "Untitled Project 2", ...). */
export const UNTITLED = 'Untitled Project';

/** The longest a project name made from a highlight's text gets (it names the exported file). */
const NAME_FROM_TEXT_MAX = 80;

/** One clip of a project: its own copy of a highlight, as trimmed here. */
export interface ProjectClip {
  /** Unique in its project (the same highlight can be in a project twice). */
  id: string;
  /** The video its footage is from. */
  videoId: string;
  /** The highlight it was made from (it may since have been deleted in Scout). */
  sectionId: string;
  /** Source seconds. */
  in: number;
  out: number;
  text: string;
  category: string;
  /** The highlight's own range when it was added: footage outside it is "added". */
  boxStart: number;
  boxEnd: number;
  /** The join into this clip from the one before; null on a project's first clip. */
  join: JoinKind | null;
  /** Its zoom and position in the picture (Transform); absent: fitted whole, centred. */
  framing?: ClipFraming;
}

/**
 * A clip's framing (Owen, 2026-12-13: a video that went to TikTok and back is "a tiny square inside
 * a larger square"; zoom in and move it up). `zoom` 1 is the picture fitted whole in the project's
 * frame; `x` and `y` move its centre by shares of the frame's width and height (negative: left,
 * up). The export places it by the same rule (backend story-filtergraph.ts framedBox).
 */
export interface ClipFraming {
  zoom: number;
  x: number;
  y: number;
}

/** The zoom a framing may have (the backend refuses outside it). */
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 10;

/** The shapes a project's file can have, with their width / height. */
export const PROJECT_SHAPES = [
  { id: '16:9', ratio: 16 / 9, label: '16:9 Widescreen' },
  { id: '9:16', ratio: 9 / 16, label: '9:16 Vertical (Shorts, TikTok)' },
  { id: '1:1', ratio: 1, label: '1:1 Square' },
  { id: '4:5', ratio: 4 / 5, label: '4:5 Portrait' },
] as const;
export type ProjectShape = (typeof PROJECT_SHAPES)[number]['id'];

/** A shape's width / height. */
export function shapeRatio(shape: ProjectShape): number {
  return PROJECT_SHAPES.find(s => s.id === shape)!.ratio;
}

/**
 * A connected clip: a clip in a lane above or below the storyline (Final Cut's), attached to the
 * storyline clip it starts over.
 */
export interface ConnectedClip extends Omit<ProjectClip, 'join'> {
  /** Above the storyline (+1, +2, ...: picture and sound) or below it (-1, -2, ...: sound only). Never 0. */
  lane: number;
  /** The storyline clip it is attached to (its connection point is at its own start). */
  anchorId: string;
  /** Seconds from the anchor's start on the timeline to its own start (0 .. the anchor's length). */
  offset: number;
}

export interface CutProject {
  id: string;
  /** What it is called (and its exported file): the user's name, or, until they give it one, its first clip's (see settleNames). */
  name: string;
  /** The user named it (Rename). False: its name follows its first storyline clip (no clips: "Untitled Project"). */
  named: boolean;
  /** The primary storyline, in play order. */
  clips: ProjectClip[];
  /** The connected clips, in the order they were placed (a later one gives way in a lane). */
  connected: ConnectedClip[];
  /** The Full video project: the whole video, first in the list, never deleted (see withFullVideo). */
  full?: true;
  /** Its file's shape; absent: the video's own. */
  shape?: ProjectShape;
}

export interface CutRoomState {
  version: 4;
  /** In the order the Projects list shows them. */
  projects: CutProject[];
  /** The project the timeline shows (one at a time), or null. */
  openProjectId: string | null;
  /** Other videos whose highlights are listed here, in the order they were imported. */
  sources: string[];
  /** What each project held when it was last exported (see `projectFingerprint`), by project id. */
  exported: Record<string, string>;
}

export const EMPTY_CUT_ROOM: CutRoomState = Object.freeze({ version: 4, projects: [], openProjectId: null, sources: [], exported: {} }) as CutRoomState;

/** A highlight as the Cut Room needs it (a Scout row fits), with the video it is from. */
export interface CutSource {
  id: string;
  startTime: number;
  endTime: number;
  description: string;
  category: string;
}

export interface SourcedHighlight extends CutSource {
  videoId: string;
}

/** Makes fresh ids (a fake in specs). */
export type NewId = (kind: 'project' | 'clip') => string;

export const newId: NewId = kind => `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** A video's length (seconds; 0 when unknown), for holding trims to it. */
export type DurationOf = (videoId: string) => number;

// ── Reading ─────────────────────────────────────────────────────────────────

export function projectById(state: CutRoomState, id: string | null | undefined): CutProject | null {
  return (id && state.projects.find(p => p.id === id)) || null;
}

export function openProject(state: CutRoomState): CutProject | null {
  return projectById(state, state.openProjectId);
}

export function clipLength(clip: Pick<ProjectClip, 'in' | 'out'>): number {
  return Math.max(0, clip.out - clip.in);
}

/** The join into each clip after the first, in order (length = clips - 1). */
export function projectJoins(project: CutProject): JoinKind[] {
  return project.clips.slice(1).map(c => c.join ?? DEFAULT_JOIN);
}

/** Length of a joined file: the pieces end to end, less the overlap of each crossfade. */
export function joinedLength(lengths: readonly number[], joins: readonly JoinKind[]): number {
  const total = lengths.reduce((t, l) => t + l, 0);
  return total - JOIN_SECONDS * joins.filter(j => j === 'crossfade').length;
}

/** How long the project's file runs. */
export function projectLength(project: CutProject): number {
  return joinedLength(project.clips.map(clipLength), projectJoins(project));
}

/** Every clip of a project: the storyline's, then the connected ones. */
export function allClips(project: CutProject): Array<ProjectClip | ConnectedClip> {
  return [...project.clips, ...project.connected];
}

/** Whether a clip is a connected one (it has a lane). */
export function isConnected(clip: ProjectClip | ConnectedClip): clip is ConnectedClip {
  return 'lane' in clip;
}

/** The projects using a highlight (a clip of it, from its video, in any lane), in list order. */
export function projectsUsing(state: CutRoomState, videoId: string, sectionId: string): CutProject[] {
  return state.projects.filter(p => allClips(p).some(c => c.videoId === videoId && c.sectionId === sectionId));
}

/** Where a highlight is used, as its row says: "in Cold open", "in 3 projects", or null. */
export function usageLabel(state: CutRoomState, videoId: string, sectionId: string): string | null {
  const using = projectsUsing(state, videoId, sectionId);
  if (!using.length) return null;
  return using.length === 1 ? `in ${using[0].name}` : `in ${using.length} projects`;
}

// ── Layout: where each clip of the open project sits on the timeline ──────

export interface PlacedClip {
  clip: ProjectClip;
  /** Timeline seconds (play order, clips end to end). */
  start: number;
  end: number;
  /** Its place in the project; each clip is its own piece for playback (see playback.ts). */
  pieceIndex: number;
  /** The join into this clip, or null for the first. */
  joinBefore: JoinKind | null;
}

/** A connected clip where it sits: timeline seconds, and its lane. */
export interface PlacedConnected {
  clip: ConnectedClip;
  start: number;
  end: number;
  lane: number;
}

export interface TimelineLayout {
  /** The storyline. */
  clips: PlacedClip[];
  /** One per clip: where it starts and ends. */
  pieces: Array<{ start: number; end: number }>;
  /** The storyline's length: the project's (a connected clip hanging past it is cut off there). */
  duration: number;
  /** The connected clips, in the project's order. */
  connected: PlacedConnected[];
}

/** The storyline's clips end to end, from the clips alone. */
function layoutStoryline(clips: readonly ProjectClip[]): PlacedClip[] {
  const out: PlacedClip[] = [];
  let t = 0;
  clips.forEach((clip, i) => {
    const len = clipLength(clip);
    out.push({ clip, start: t, end: t + len, pieceIndex: i, joinBefore: i > 0 ? clip.join ?? DEFAULT_JOIN : null });
    t += len;
  });
  return out;
}

/**
 * The project's clips laid end to end in play order, and each connected clip at its anchor's start
 * plus its offset. A crossfade's overlap is not drawn (the clips sit side by side with the join
 * between them); projectLength is the exported length.
 */
export function layoutProject(project: CutProject | null): TimelineLayout {
  const clips = layoutStoryline(project?.clips ?? []);
  const starts = new Map(clips.map(p => [p.clip.id, p.start] as const));
  const connected: PlacedConnected[] = [];
  for (const c of project?.connected ?? []) {
    const at = starts.get(c.anchorId);
    if (at === undefined) continue;
    connected.push({ clip: c, start: at + c.offset, end: at + c.offset + clipLength(c), lane: c.lane });
  }
  const duration = clips.length ? clips[clips.length - 1].end : 0;
  return { clips, pieces: clips.map(c => ({ start: c.start, end: c.end })), duration, connected };
}

/** The connected clips playing at timeline time `t` (inside the storyline: none past its end). */
export function connectedAt(layout: TimelineLayout, t: number): PlacedConnected[] {
  if (t >= layout.duration) return [];
  return layout.connected.filter(p => t >= p.start && t < p.end);
}

// ── Scout's view of it ──────────────────────────────────────────────────────

/** The highlights of `videoId` used in any project (in any lane): Scout's ticks ("kept"). */
export function keptSectionIds(state: CutRoomState, videoId: string): Set<string> {
  const out = new Set<string>();
  // The Full video project is the whole video, not a highlight kept.
  for (const p of state.projects) if (!p.full) for (const c of allClips(p)) if (c.videoId === videoId) out.add(c.sectionId);
  return out;
}

/** Every clip of `videoId` in any project, as trimmed there (once per distinct range): Scout's outlines. */
export function keptSpans(state: CutRoomState, videoId: string): Array<{ id: string; startTime: number; endTime: number }> {
  const seen = new Set<string>();
  const out: Array<{ id: string; startTime: number; endTime: number }> = [];
  for (const p of state.projects) {
    // The Full video project would outline the whole video.
    if (p.full) continue;
    for (const c of allClips(p)) {
      const key = `${c.sectionId}|${c.in}|${c.out}`;
      if (c.videoId !== videoId || seen.has(key)) continue;
      seen.add(key);
      out.push({ id: c.sectionId, startTime: c.in, endTime: c.out });
    }
  }
  return out;
}

// ── Projects ────────────────────────────────────────────────────────────────

/** `base`, or "base 2", "base 3", ... whichever no project is called yet. */
export function uniqueName(state: CutRoomState, base: string, exceptId?: string): string {
  return freeName(base, new Set(state.projects.filter(p => p.id !== exceptId).map(p => p.name.toLowerCase())));
}

/** `base`, or "base 2", "base 3", ... whichever is not in `taken` (lower-cased names). */
function freeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

/** What a project the user has not named is called, before it is kept apart from the others: its first storyline clip's text. */
export function autoName(project: Pick<CutProject, 'clips'>): string {
  return project.clips.length ? nameFromText(project.clips[0].text) : UNTITLED;
}

/**
 * Every project the user has not named gets its name from its first storyline clip (autoName),
 * after every edit, as connected clips are settled (settleConnected). Names stay apart: the names
 * the user gave are taken first, then each automatic one, in list order, takes its own or the
 * first "<name> 2", "<name> 3", ... that is free, so the same projects always get the same names.
 * The same state when nothing changed.
 */
export function settleNames(state: CutRoomState): CutRoomState {
  const taken = new Set(state.projects.filter(p => p.named).map(p => p.name.toLowerCase()));
  let changed = false;
  const projects = state.projects.map(p => {
    if (p.named) return p;
    const name = freeName(autoName(p), taken);
    taken.add(name.toLowerCase());
    if (name === p.name) return p;
    changed = true;
    return { ...p, name };
  });
  return changed ? { ...state, projects } : state;
}

/**
 * Whether a project stored before projects knew they were named (no `named` yet) was named by the
 * user: not when it is called "Untitled Project" (or "Untitled Project 2", ...), or its first clip's
 * name (or that with a number after it, as uniqueName kept it apart), or nothing. Otherwise someone
 * typed it.
 */
export function legacyNamed(name: string, clips: ReadonlyArray<Pick<ProjectClip, 'text'>>): boolean {
  const clean = cleanName(name);
  if (!clean) return false;
  const followed = (base: string) => {
    const b = base.toLowerCase();
    const n = clean.toLowerCase();
    return n === b || (n.startsWith(`${b} `) && /^[2-9]\d*$|^1\d+$/.test(n.slice(b.length + 1)));
  };
  return !followed(UNTITLED) && !(clips.length && followed(nameFromText(clips[0].text)));
}

function cleanName(name: string): string {
  return name.replace(/\s+/g, ' ').trim();
}

/** A project name from a highlight's text: its words, cut at a word under NAME_FROM_TEXT_MAX. */
export function nameFromText(text: string): string {
  const clean = cleanName(text);
  if (clean.length <= NAME_FROM_TEXT_MAX) return clean || UNTITLED;
  const cut = clean.slice(0, NAME_FROM_TEXT_MAX + 1);
  const at = cut.lastIndexOf(' ');
  return (at > NAME_FROM_TEXT_MAX / 2 ? cut.slice(0, at) : cut.slice(0, NAME_FROM_TEXT_MAX)).replace(/[\s,;:.–—-]+$/, '');
}

/** Open a project (null: none). Not an edit: it is saved, but not an undo step. */
export function setOpenProject(state: CutRoomState, id: string | null): CutRoomState {
  const next = id && projectById(state, id) ? id : null;
  return next === state.openProjectId ? state : { ...state, openProjectId: next };
}

/**
 * A new blank project at the end of the list, opened. With a `name`, the user's (kept apart from
 * the other names given: an automatic one moves aside); without one it is named after its first clip (until then, "Untitled Project").
 */
export function createProject(state: CutRoomState, id: string, name?: string): CutRoomState {
  const given = cleanName(name ?? '');
  const project: CutProject = given
    ? { id, name: freeName(given, new Set(state.projects.filter(p => p.named).map(p => p.name.toLowerCase()))), named: true, clips: [], connected: [] }
    : { id, name: UNTITLED, named: false, clips: [], connected: [] };
  return settleNames({ ...state, projects: [...state.projects, project], openProjectId: id });
}

/**
 * The user names a project: it keeps that name whatever its clips do. An empty name gives it back
 * to its first clip (automatic again); the name it has already changes nothing.
 */
export function renameProject(state: CutRoomState, id: string, name: string): CutRoomState {
  const clean = cleanName(name);
  const project = projectById(state, id);
  if (!project) return state;
  if (!clean) return project.named ? replaceProject(state, { ...project, named: false }) : state;
  if (clean === project.name) return state;
  return replaceProject(state, { ...project, name: clean, named: true });
}

/**
 * Duplicate projects (Final Cut's snapshot): each copy, with its own clips, trims and joins, goes
 * right after its original as "<name> copy" (one named after its first clip is a copy of that:
 * "<name> 2"). The open project stays open.
 */
export function duplicateProjects(state: CutRoomState, ids: readonly string[], makeId: NewId = newId): CutRoomState {
  const picked = new Set(ids);
  if (!state.projects.some(p => picked.has(p.id))) return state;
  const projects: CutProject[] = [];
  const copies: CutProject[] = [];
  for (const p of state.projects) {
    projects.push(p);
    if (!picked.has(p.id)) continue;
    const ids = new Map(p.clips.map(c => [c.id, makeId('clip')] as const));
    // A copy of the Full video project is an ordinary project (its framing and shape go with it).
    const copy: CutProject = {
      id: makeId('project'),
      name: p.named ? uniqueName({ ...state, projects: [...state.projects, ...copies] }, `${p.name} copy`) : p.name,
      named: p.named,
      clips: p.clips.map(c => ({ ...c, id: ids.get(c.id)! })),
      connected: p.connected.map(c => ({ ...c, id: makeId('clip'), anchorId: ids.get(c.anchorId) ?? c.anchorId })),
      ...(p.shape ? { shape: p.shape } : {}),
    };
    copies.push(copy);
    projects.push(copy);
  }
  return settleNames({ ...state, projects });
}

/**
 * Delete projects. When the open one goes, the one after it in the list opens (else the one
 * before, else none). Their export records stay, so an undo brings them back as they were.
 */
export function deleteProjects(state: CutRoomState, ids: readonly string[]): CutRoomState {
  // The Full video project stays (Owen, 2026-12-13: it "cant be deleted").
  const gone = new Set(ids.filter(id => !projectById(state, id)?.full));
  if (!state.projects.some(p => gone.has(p.id))) return state;
  const projects = state.projects.filter(p => !gone.has(p.id));
  let openProjectId = state.openProjectId;
  if (openProjectId && gone.has(openProjectId)) {
    const at = state.projects.findIndex(p => p.id === openProjectId);
    const after = state.projects.slice(at + 1).find(p => !gone.has(p.id));
    const before = state.projects.slice(0, at).reverse().find(p => !gone.has(p.id));
    openProjectId = (after ?? before)?.id ?? null;
  }
  return settleNames({ ...state, projects, openProjectId });
}

/** The state with this project in place of the one with its id (and every name settled: settleNames). */
export function replaceProject(state: CutRoomState, project: CutProject): CutRoomState {
  const at = state.projects.findIndex(p => p.id === project.id);
  if (at < 0 || state.projects[at] === project) return state;
  const projects = [...state.projects];
  projects[at] = project;
  return settleNames({ ...state, projects });
}

// ── Clips ───────────────────────────────────────────────────────────────────

/** A clip for a highlight: its range (a point marker gets the minimum length), held to its video. */
export function clipFromHighlight(h: SourcedHighlight, duration: number, id: string): ProjectClip {
  const limit = duration > 0 ? duration : Number.POSITIVE_INFINITY;
  let start = Math.max(0, Math.min(h.startTime, h.endTime));
  let end = Math.min(limit, Math.max(h.startTime, h.endTime));
  if (end - start < MIN_CLIP_SECONDS) {
    end = Math.min(limit, start + MIN_CLIP_SECONDS);
    start = Math.max(0, end - MIN_CLIP_SECONDS);
  }
  return {
    id,
    videoId: h.videoId,
    sectionId: h.id,
    in: start,
    out: end,
    text: h.description,
    category: h.category,
    boxStart: h.startTime,
    boxEnd: h.endTime,
    join: null,
  };
}

/** The first clip has no join; every other has one (the default where it had none). */
function settleJoins(clips: ProjectClip[]): ProjectClip[] {
  let changed = false;
  const out = clips.map((c, i) => {
    const join = i === 0 ? null : c.join ?? DEFAULT_JOIN;
    if (join === c.join) return c;
    changed = true;
    return { ...c, join };
  });
  return changed ? out : clips;
}

/** The project with this storyline, its connected clips settled onto it (see settleConnected). */
function withClips(project: CutProject, clips: ProjectClip[]): CutProject {
  return settleConnected({ ...project, clips: settleJoins(clips) });
}

/**
 * Put clips into a project at the gap before position `gap` of its play order (0 = first,
 * clips.length or null = the end), in the order given.
 */
export function insertClips(project: CutProject, clips: readonly ProjectClip[], gap: number | null = null): CutProject {
  if (!clips.length) return project;
  const g = gap === null ? project.clips.length : Math.max(0, Math.min(project.clips.length, Math.round(gap)));
  return withClips(project, [...project.clips.slice(0, g), ...clips.map(c => ({ ...c, join: null })), ...project.clips.slice(g)]);
}

/**
 * Add highlights to the open project (at `gap`, else the end), in the order given, as one change.
 * With no project open, a new one (named after the first of them) is made and opened for them.
 */
export function addHighlights(
  state: CutRoomState,
  highlights: readonly SourcedHighlight[],
  durationOf: DurationOf,
  gap: number | null = null,
  makeId: NewId = newId,
): CutRoomState {
  if (!highlights.length) return state;
  let next = state;
  if (!openProject(next)) next = createProject(next, makeId('project'));
  const project = openProject(next)!;
  const clips = highlights.map(h => clipFromHighlight(h, durationOf(h.videoId), makeId('clip')));
  return replaceProject(next, insertClips(project, clips, gap));
}

/** One new project per highlight (named after its text, as its first clip), in the order given; the first opens. */
export function projectsFromEach(state: CutRoomState, highlights: readonly SourcedHighlight[], durationOf: DurationOf, makeId: NewId = newId): CutRoomState {
  if (!highlights.length) return state;
  let next = state;
  let first: string | null = null;
  for (const h of highlights) {
    const id = makeId('project');
    first = first ?? id;
    next = createProject(next, id);
    next = replaceProject(next, insertClips(openProject(next)!, [clipFromHighlight(h, durationOf(h.videoId), makeId('clip'))]));
  }
  return { ...next, openProjectId: first };
}

/** One new project of all these highlights, in the order given (named after the first, as its first clip); it opens. */
export function projectFromSelection(state: CutRoomState, highlights: readonly SourcedHighlight[], durationOf: DurationOf, makeId: NewId = newId): CutRoomState {
  if (!highlights.length) return state;
  const next = createProject(state, makeId('project'));
  const clips = highlights.map(h => clipFromHighlight(h, durationOf(h.videoId), makeId('clip')));
  return replaceProject(next, insertClips(openProject(next)!, clips));
}

/**
 * Take clips out of a project, storyline or connected (their highlights stay listed, as they
 * always do). A storyline clip takes its connected clips with it, as in Final Cut.
 */
export function removeClips(project: CutProject, clipIds: readonly string[]): CutProject {
  const gone = new Set(clipIds);
  if (!allClips(project).some(c => gone.has(c.id))) return project;
  const connected = project.connected.filter(c => !gone.has(c.id));
  if (!project.clips.some(c => gone.has(c.id))) return { ...project, connected };
  return withClips({ ...project, connected }, project.clips.filter(c => !gone.has(c.id)));
}

/** Take every clip of a highlight out of every project (Scout's untick). */
export function removeHighlightEverywhere(state: CutRoomState, videoId: string, sectionId: string): CutRoomState {
  let next = state;
  for (const p of state.projects) {
    const ids = allClips(p).filter(c => c.videoId === videoId && c.sectionId === sectionId).map(c => c.id);
    if (ids.length) next = replaceProject(next, removeClips(p, ids));
  }
  return next;
}

/**
 * Move a clip to the gap before position `gap` of the play order WITHOUT it (what the user sees
 * while dragging it). Its join (the one into it) goes with it.
 */
export function moveClip(project: CutProject, clipId: string, gap: number): CutProject {
  const from = project.clips.findIndex(c => c.id === clipId);
  if (from < 0) return project;
  const rest = project.clips.filter(c => c.id !== clipId);
  const g = Math.max(0, Math.min(rest.length, Math.round(gap)));
  if (g === from) return project;
  const moved = project.clips[from];
  return withClips(project, [...rest.slice(0, g), { ...moved, join: moved.join ?? DEFAULT_JOIN }, ...rest.slice(g)]);
}

/**
 * Move one side of a clip to source time `time`, held to its video (0..duration) and to the
 * minimum length. Later clips ripple by construction: the timeline lays clips end to end.
 */
export function trimClip(project: CutProject, clipId: string, side: 'in' | 'out', time: number, duration: number): CutProject {
  if (project.connected.some(c => c.id === clipId)) return trimConnected(project, clipId, side, time, duration);
  const at = project.clips.findIndex(c => c.id === clipId);
  const clip = project.clips[at];
  if (!clip || !Number.isFinite(time)) return project;
  const limit = duration > 0 ? duration : Number.POSITIVE_INFINITY;
  const next = side === 'in'
    ? { ...clip, in: Math.max(0, Math.min(time, clip.out - MIN_CLIP_SECONDS)) }
    : { ...clip, out: Math.min(limit, Math.max(time, clip.in + MIN_CLIP_SECONDS)) };
  if (next.in === clip.in && next.out === clip.out) return project;
  const clips = [...project.clips];
  clips[at] = next;
  return settleConnected({ ...project, clips });
}

/**
 * Why clip `at` of these clips can't take its joins (a crossfade takes JOIN_SECONDS off the clip
 * on each side it touches, as the export's own check does), or null when they fit.
 */
function joinsProblem(clips: readonly ProjectClip[], at: number): string | null {
  const clip = clips[at];
  if (!clip) return null;
  const overlaps = (at > 0 && clip.join === 'crossfade' ? 1 : 0) + (clips[at + 1]?.join === 'crossfade' ? 1 : 0);
  if (clipLength(clip) < overlaps * JOIN_SECONDS) {
    return `"${clip.text || 'This clip'}" is too short for ${overlaps > 1 ? 'two crossfades' : 'a crossfade'} (${JOIN_SECONDS}s each)`;
  }
  return null;
}

/**
 * Why the join into clip `clipId` can't be `kind`, or null when it can: there is no seam before
 * a project's first clip, and a crossfade must fit in the clips on both sides of it.
 */
export function joinProblem(project: CutProject, clipId: string, kind: JoinKind): string | null {
  const at = project.clips.findIndex(c => c.id === clipId);
  if (at < 0) return 'That clip is no longer in the project';
  if (at === 0) return 'A project\'s first clip has no join before it';
  const clips = [...project.clips];
  clips[at] = { ...clips[at], join: kind };
  return joinsProblem(clips, at - 1) ?? joinsProblem(clips, at);
}

/**
 * The seam nearest timeline time `t`, within `maxSeconds` of it: the clip it joins into (seams
 * are the starts of every clip but the first), or null.
 */
export function nearestSeam(layout: TimelineLayout, t: number, maxSeconds: number): PlacedClip | null {
  let best: PlacedClip | null = null;
  for (const p of layout.clips) {
    if (!p.joinBefore) continue;
    const d = Math.abs(p.start - t);
    if (d <= maxSeconds && (!best || d < Math.abs(best.start - t))) best = p;
  }
  return best;
}

/**
 * Why `clipId` can't be split at source time `time` (the Blade), or null when it can: the cut
 * must be inside the clip, leave both halves at least MIN_CLIP_SECONDS long, and leave the
 * crossfades on its outer seams room in the halves they now touch.
 */
export function splitProblem(project: CutProject, clipId: string, time: number): string | null {
  const clip = allClips(project).find(c => c.id === clipId);
  if (!clip) return 'That clip is no longer in the project';
  if (!Number.isFinite(time) || time <= clip.in || time >= clip.out) return 'Split inside the clip';
  if (time - clip.in < MIN_CLIP_SECONDS || clip.out - time < MIN_CLIP_SECONDS) {
    return `Both halves of a split need at least ${MIN_CLIP_SECONDS}s: move the blade further from the clip's ends`;
  }
  if (isConnected(clip)) return null;
  const split = splitClip(project, clipId, time, `${clipId}:split`);
  const at = split.clips.findIndex(c => c.id === clipId);
  return joinsProblem(split.clips, at) ?? joinsProblem(split.clips, at + 1);
}

/**
 * The Blade: cut a clip in two at source time `time`. The first half keeps the clip's id, its in
 * and the join into it; the second (id `newClipId`) runs from the cut to the clip's out, meets
 * the first with a plain cut, and keeps the join out of the clip into the next one. Both halves
 * keep the clip's video, highlight, text, category and highlight range. Unchanged when the split
 * can't be made (see splitProblem).
 */
export function splitClip(project: CutProject, clipId: string, time: number, newClipId: string): CutProject {
  const k = project.connected.findIndex(c => c.id === clipId);
  if (k >= 0) {
    // A connected clip: the second half starts where the cut is, in the same lane.
    const c = project.connected[k];
    if (!(time - c.in >= MIN_CLIP_SECONDS) || !(c.out - time >= MIN_CLIP_SECONDS)) return project;
    const halves: ConnectedClip[] = [{ ...c, out: time }, { ...c, id: newClipId, in: time, offset: c.offset + (time - c.in) }];
    return settleConnected({ ...project, connected: [...project.connected.slice(0, k), ...halves, ...project.connected.slice(k + 1)] });
  }
  const at = project.clips.findIndex(c => c.id === clipId);
  const clip = project.clips[at];
  if (!clip || !(time - clip.in >= MIN_CLIP_SECONDS) || !(clip.out - time >= MIN_CLIP_SECONDS)) return project;
  const first: ProjectClip = { ...clip, out: time };
  const second: ProjectClip = { ...clip, id: newClipId, in: time, join: 'cut' };
  // What was connected past the cut is now over the second half: settling attaches it there.
  return settleConnected({ ...project, clips: [...project.clips.slice(0, at), first, second, ...project.clips.slice(at + 1)] });
}

/**
 * ⌘B, Final Cut's Blade at the playhead: the selected clips under the playhead (any lane), or
 * with none of them there, the storyline clip under it. Each with the source time to cut at.
 */
export function bladeTargets(layout: TimelineLayout, selected: ReadonlySet<string>, t: number): Array<{ id: string; time: number }> {
  const inside = (p: { start: number; end: number }) => t > p.start && t < p.end;
  const placed = [...layout.clips, ...layout.connected];
  const picked = placed.filter(p => selected.has(p.clip.id) && inside(p));
  const targets = picked.length ? picked : layout.clips.filter(inside);
  return targets.map(p => ({ id: p.clip.id, time: p.clip.in + (t - p.start) }));
}

// ── Copy, cut, paste, copy to another project ─────────────────────────────

/**
 * Clips copied out of a project (Cmd-C, Cmd-X, a drag onto another project), in play order, each
 * its own copy. A join between two copied clips that were next to each other is kept; the first
 * has none, and one whose neighbour before it was not copied meets the one before it with a cut.
 */
export function copyClips(project: CutProject, clipIds: Iterable<string>): ProjectClip[] {
  const ids = new Set(clipIds);
  const out: ProjectClip[] = [];
  project.clips.forEach((c, i) => {
    if (!ids.has(c.id)) return;
    const joinsPrev = out.length > 0 && i > 0 && ids.has(project.clips[i - 1].id);
    out.push({ ...c, join: !out.length ? null : joinsPrev ? c.join ?? DEFAULT_JOIN : 'cut' });
  });
  return out;
}

/**
 * Put copied clips into a project at the gap before position `gap` of its play order (null: the
 * end), each with a new id. The first meets the clip before it with a cut; the joins between
 * them stay as they were copied; the clip after them keeps the join into it.
 */
export function pasteClips(project: CutProject, clips: readonly ProjectClip[], gap: number | null = null, makeId: NewId = newId): CutProject {
  return pasteStoryline(project, clips, gap, makeId).project;
}

/** pasteClips, saying each pasted clip's new id (by its copied id) and where the pasted run starts. */
function pasteStoryline(
  project: CutProject, clips: readonly ProjectClip[], gap: number | null, makeId: NewId,
): { project: CutProject; ids: Map<string, string>; gap: number } {
  const g = gap === null ? project.clips.length : Math.max(0, Math.min(project.clips.length, Math.round(gap)));
  const ids = new Map<string, string>();
  if (!clips.length) return { project, ids, gap: g };
  const pasted = clips.map((c, i) => {
    const id = makeId('clip');
    ids.set(c.id, id);
    return { ...c, id, join: i === 0 ? 'cut' as const : c.join ?? DEFAULT_JOIN };
  });
  return { project: withClips(project, [...project.clips.slice(0, g), ...pasted, ...project.clips.slice(g)]), ids, gap: g };
}

/**
 * What Cmd-C, Cmd-X and a drag onto another project take: storyline clips (copyClips) with every
 * clip connected to them (still attached: `anchorId` is the copied clip's id), and the selected
 * connected clips whose anchor stays behind ("loose": `anchorId` '', `offset` from the first
 * loose one's start, so they keep their spacing).
 */
export interface CopiedClips {
  clips: ProjectClip[];
  connected: ConnectedClip[];
}

export const NO_COPIED: CopiedClips = Object.freeze({ clips: [], connected: [] }) as CopiedClips;

export function copySelection(project: CutProject, clipIds: Iterable<string>): CopiedClips {
  const ids = new Set(clipIds);
  const clips = copyClips(project, ids);
  const copied = new Set(clips.map(c => c.id));
  const layout = layoutProject(project);
  const attached = project.connected.filter(c => copied.has(c.anchorId)).map(c => ({ ...c }));
  const loose = layout.connected.filter(p => ids.has(p.clip.id) && !copied.has(p.clip.anchorId));
  const from = Math.min(...loose.map(p => p.start));
  return {
    clips,
    connected: [
      ...attached,
      ...[...loose].sort((a, b) => a.start - b.start).map(p => ({ ...p.clip, anchorId: '', offset: p.start - from })),
    ],
  };
}

/** Whether there is anything copied. */
export function hasCopied(copied: CopiedClips): boolean {
  return copied.clips.length + copied.connected.length > 0;
}

/**
 * Put copied clips into a project, each with a new id: the storyline clips at `gap` (pasteClips),
 * with the clips connected to them still connected to them; the loose connected clips at timeline
 * time `at` in their lanes (keeping their spacing). Into a project with no storyline, the loose
 * ones go onto the storyline instead (there is nothing to connect them to). Also: the ids of the
 * pasted clips, in order.
 */
export function pasteCopied(
  project: CutProject, copied: CopiedClips, gap: number | null, at: number, makeId: NewId = newId,
): { project: CutProject; ids: string[] } {
  const story = pasteStoryline(project, copied.clips, gap, makeId);
  let next = story.project;
  const out = [...story.ids.values()];
  const attached = copied.connected.filter(c => story.ids.has(c.anchorId));
  const loose = copied.connected.filter(c => !story.ids.has(c.anchorId));
  if (attached.length) {
    const pasted = attached.map(c => ({ ...c, id: makeId('clip'), anchorId: story.ids.get(c.anchorId)! }));
    out.push(...pasted.map(c => c.id));
    next = settleConnected({ ...next, connected: [...next.connected, ...pasted] });
  }
  if (loose.length) {
    if (!next.clips.length) {
      const asClips = loose.map(c => storylineClip(c, makeId('clip')));
      out.push(...asClips.map(c => c.id));
      next = insertClips(next, asClips);
    } else {
      const placed = loose.map(c => ({ clip: { ...c, id: makeId('clip') }, start: at + c.offset }));
      out.push(...placed.map(p => p.clip.id));
      next = placeConnected(next, placed);
    }
  }
  return { project: next, ids: out };
}

/**
 * Where Cmd-V pastes, for a playhead at timeline time `t`: after the clip it is inside (a paste
 * never splits a clip), else at the seam nearest it (the start, a join, or the end).
 */
export function pasteGap(layout: TimelineLayout, t: number): number {
  const EPS = 1e-6;
  const inside = layout.clips.findIndex(p => t > p.start + EPS && t < p.end - EPS);
  if (inside >= 0) return inside + 1;
  let best = layout.clips.length;
  let bestD = Math.abs(layout.duration - t);
  layout.clips.forEach((p, i) => {
    const d = Math.abs(p.start - t);
    if (d < bestD) {
      best = i;
      bestD = d;
    }
  });
  return best;
}

/**
 * Copied clips into the open project at `gap` (Cmd-V). A clip from a video the Cut Room doesn't
 * list yet (copied in another video's Cut Room) lists that video as an imported source, as Import
 * from another video does.
 */
export function pasteIntoOpen(
  state: CutRoomState, copied: CopiedClips, gap: number | null, at: number, ownVideoId: string, makeId: NewId = newId,
): { state: CutRoomState; ids: string[] } {
  const project = openProject(state);
  if (!project || !hasCopied(copied)) return { state, ids: [] };
  const pasted = pasteCopied(project, copied, gap, at, makeId);
  let next = replaceProject(state, pasted.project);
  for (const c of [...copied.clips, ...copied.connected]) next = addSource(next, c.videoId, ownVideoId);
  return { state: next, ids: pasted.ids };
}

/**
 * Copy clips of the open project to the end of another project (a drag onto its row), with the
 * clips connected to them; loose connected clips go at the start of what was pasted (or of the
 * project, when only connected clips were). The open project stays as it is.
 */
export function copyToProject(state: CutRoomState, projectId: string, clipIds: readonly string[], makeId: NewId = newId): CutRoomState {
  const from = openProject(state);
  const to = projectById(state, projectId);
  if (!from || !to || to.id === from.id) return state;
  const copied = copySelection(from, clipIds);
  if (!hasCopied(copied)) return state;
  const at = copied.clips.length ? layoutProject(to).duration : 0;
  return replaceProject(state, pasteCopied(to, copied, null, at, makeId).project);
}

/** Set the join into each of these clips (a project's first clip has none: it is skipped). */
export function setJoins(project: CutProject, clipIds: readonly string[], kind: JoinKind): CutProject {
  const ids = new Set(clipIds);
  let changed = false;
  const clips = project.clips.map((c, i) => {
    if (i === 0 || !ids.has(c.id) || c.join === kind) return c;
    changed = true;
    return { ...c, join: kind };
  });
  return changed ? { ...project, clips } : project;
}

/**
 * The joins "Between clips" sets: between the selected clips that are next to each other, the
 * one into a lone selected clip, or (nothing selected) every join of the project. Clip ids whose
 * join it is.
 */
export function joinTargets(project: CutProject, selected: ReadonlySet<string>): string[] {
  const clips = project.clips;
  if (!selected.size) return clips.slice(1).map(c => c.id);
  const picked = clips.map((c, i) => ({ c, i })).filter(({ c }) => selected.has(c.id));
  if (picked.length === 1) return picked[0].i > 0 ? [picked[0].c.id] : [];
  const between = picked.filter(({ i }) => i > 0 && selected.has(clips[i - 1].id)).map(({ c }) => c.id);
  return between.length ? between : picked.filter(({ i }) => i > 0).map(({ c }) => c.id);
}

/** The kind every one of those joins is, or null when they differ (or there are none). */
export function commonJoin(project: CutProject, clipIds: readonly string[]): JoinKind | null {
  const kinds = new Set(project.clips.filter(c => clipIds.includes(c.id)).map(c => c.join ?? DEFAULT_JOIN));
  return kinds.size === 1 ? [...kinds][0] : null;
}

// ── Connected clips (lanes above and below the storyline) ─────────────────

/** Overlap closer than this (seconds) is no overlap: clips placed edge to edge share a lane. */
const LANE_EPS = 1e-6;

/** The latest a connected clip may start: inside the storyline, with a second of it to run over. */
function latestStart(storylineLength: number): number {
  return Math.max(0, storylineLength - MIN_CLIP_SECONDS);
}

/** The storyline clip timeline time `t` is over (held inside the storyline), and how far into it. */
function anchorAt(placed: readonly PlacedClip[], t: number): { anchorId: string; offset: number } | null {
  if (!placed.length) return null;
  const end = placed[placed.length - 1].end;
  const time = Math.max(0, Math.min(t, latestStart(end)));
  const p = placed.find(c => time < c.end) ?? placed[placed.length - 1];
  return { anchorId: p.clip.id, offset: Math.max(0, time - p.start) };
}

/** The next lane outward from `lane` (away from the storyline). */
function outward(lane: number): number {
  return lane > 0 ? lane + 1 : lane - 1;
}

/**
 * Connected clips after any change: Final Cut's rules, applied in the project's order.
 *   - One whose anchor is gone goes too (deleting a storyline clip deletes what is connected to it).
 *   - One whose start is no longer over its anchor (the anchor was trimmed or split under it) is
 *     attached to the storyline clip it now starts over, where it is (held inside the storyline).
 *   - No storyline: none.
 *   - Two in one lane may not overlap: the later one moves outward to the next lane it fits in.
 * The same project when nothing changed.
 */
export function settleConnected(project: CutProject): CutProject {
  if (!project.connected.length) return project;
  const placed = layoutStoryline(project.clips);
  const byId = new Map(placed.map(p => [p.clip.id, p] as const));
  const lanes = new Map<number, Array<[number, number]>>();
  const fits = (lane: number, a: number, b: number) =>
    !(lanes.get(lane) ?? []).some(([x, y]) => a < y - LANE_EPS && b > x + LANE_EPS);
  let changed = false;
  const out: ConnectedClip[] = [];
  for (const c of project.connected) {
    const anchor = byId.get(c.anchorId);
    if (!anchor || !Number.isInteger(c.lane) || c.lane === 0) {
      changed = true;
      continue;
    }
    let next = c;
    const anchorLength = anchor.end - anchor.start;
    if (!(c.offset >= 0) || c.offset >= anchorLength - LANE_EPS) {
      const to = anchorAt(placed, anchor.start + Math.max(0, c.offset))!;
      next = { ...next, ...to };
    }
    const start = byId.get(next.anchorId)!.start + next.offset;
    const end = start + clipLength(next);
    let lane = next.lane;
    while (!fits(lane, start, end)) lane = outward(lane);
    if (lane !== next.lane) next = { ...next, lane };
    if (next !== c) changed = true;
    const used = lanes.get(lane) ?? [];
    used.push([start, end]);
    lanes.set(lane, used);
    out.push(next);
  }
  return changed ? { ...project, connected: out } : project;
}

/**
 * Connected clips at timeline times (each `start`), in their lanes, after the project's own: each
 * attached to the storyline clip it starts over (a start past the storyline is held inside it),
 * and moved outward where its lane is taken. Unchanged with no storyline to connect to.
 */
export function placeConnected(project: CutProject, placed: ReadonlyArray<{ clip: ConnectedClip; start: number }>): CutProject {
  const story = layoutStoryline(project.clips);
  if (!story.length || !placed.length) return project;
  const added = placed.map(({ clip, start }) => ({ ...clip, ...anchorAt(story, start)! }));
  return settleConnected({ ...project, connected: [...project.connected, ...added] });
}

/** A connected clip as a storyline clip (no join yet: insertClips gives it one). */
function storylineClip(c: ConnectedClip, id: string = c.id): ProjectClip {
  const { lane: _lane, anchorId: _anchor, offset: _offset, ...rest } = c;
  return { ...rest, id, join: null };
}

/** A storyline clip as a connected clip in `lane` (its place is set when it is placed). */
function connectedClip(c: ProjectClip, lane: number, id: string = c.id): ConnectedClip {
  const { join: _join, ...rest } = c;
  return { ...rest, id, lane, anchorId: '', offset: 0 };
}

/**
 * Highlights dropped above or below the storyline (`lane`, non-zero) at timeline time `t`: connected
 * clips one after another from there, in the order given, as one change. With no project open, or
 * an empty storyline (nothing to connect to), they go onto the storyline instead (addHighlights).
 */
export function connectHighlights(
  state: CutRoomState, highlights: readonly SourcedHighlight[], durationOf: DurationOf, lane: number, t: number, makeId: NewId = newId,
): CutRoomState {
  const project = openProject(state);
  if (!highlights.length) return state;
  if (!project?.clips.length || !Number.isInteger(lane) || lane === 0) return addHighlights(state, highlights, durationOf, null, makeId);
  let start = t;
  const placed = highlights.map(h => {
    const clip = connectedClip(clipFromHighlight(h, durationOf(h.videoId), makeId('clip')), lane);
    const at = { clip, start };
    start += clipLength(clip);
    return at;
  });
  return replaceProject(state, placeConnected(project, placed));
}

/** Lanes counted without the storyline's row: +1 is 0, +2 is 1, -1 is -1, -2 is -2. */
export function laneStep(lane: number): number {
  return lane > 0 ? lane - 1 : lane;
}

/** The lane `steps` lanes from `lane`, stepping over the storyline (from +1 down one is -1). */
export function laneMove(lane: number, steps: number): number {
  const i = laneStep(lane) + Math.round(steps);
  return i >= 0 ? i + 1 : i;
}

/**
 * Move connected clips by `dt` seconds along the timeline and `dLanes` lanes (laneMove: up is
 * positive, stepping over the storyline, so a clip dragged from above to below becomes sound
 * only). They are placed again after the rest, so where one lands on another it is the moved one
 * that moves outward, as in Final Cut.
 */
export function moveConnected(project: CutProject, clipIds: readonly string[], dt: number, dLanes: number): CutProject {
  const ids = new Set(clipIds);
  const layout = layoutProject(project);
  const moving = layout.connected.filter(p => ids.has(p.clip.id));
  if (!moving.length || (!dt && !dLanes) || !Number.isFinite(dt) || !Number.isFinite(dLanes)) return project;
  const stay = { ...project, connected: project.connected.filter(c => !ids.has(c.id)) };
  return placeConnected(stay, moving.map(p => ({ clip: { ...p.clip, lane: laneMove(p.lane, dLanes) }, start: Math.max(0, p.start + dt) })));
}

/**
 * Move one side of a connected clip to source time `time`, held to its video, the minimum length
 * and the clips beside it in its lane (a trim never runs over one). Trimming its start moves where
 * it starts on the timeline (its end stays put), as in Final Cut.
 */
export function trimConnected(project: CutProject, clipId: string, side: 'in' | 'out', time: number, duration: number): CutProject {
  const layout = layoutProject(project);
  const p = layout.connected.find(c => c.clip.id === clipId);
  if (!p || !Number.isFinite(time)) return project;
  const c = p.clip;
  const others = layout.connected.filter(o => o.lane === p.lane && o.clip.id !== clipId);
  const limit = duration > 0 ? duration : Number.POSITIVE_INFINITY;
  let next: ConnectedClip;
  if (side === 'in') {
    const before = Math.max(0, ...others.filter(o => o.end <= p.start + LANE_EPS).map(o => o.end));
    // The furthest left the start may go (the clip before, the timeline's start, the footage's), and right.
    const lo = Math.max(c.in - (p.start - before), 0);
    const hi = Math.min(c.out - MIN_CLIP_SECONDS, c.in + (Math.max(latestStart(layout.duration), p.start) - p.start));
    const nextIn = Math.max(lo, Math.min(hi, time));
    if (nextIn === c.in || !(hi >= lo)) return project;
    next = { ...c, in: nextIn };
    const start = p.start + (nextIn - c.in);
    const to = anchorAt(layout.clips, start)!;
    next = { ...next, ...to };
  } else {
    const after = Math.min(Number.POSITIVE_INFINITY, ...others.filter(o => o.start >= p.end - LANE_EPS).map(o => o.start));
    const hi = Math.min(limit, c.in + (after - p.start));
    const nextOut = Math.min(hi, Math.max(time, c.in + MIN_CLIP_SECONDS));
    if (nextOut === c.out) return project;
    next = { ...c, out: nextOut };
  }
  return settleConnected({ ...project, connected: project.connected.map(k => (k.id === clipId ? next : k)) });
}

/**
 * Final Cut's lift from storyline: take a storyline clip out (the storyline closes the gap) and
 * connect it in `lane` where it was dropped, at `start`, timeline time as the timeline showed
 * before the lift (a time after the clip moves left with the storyline; one inside it is where
 * the gap closed). The clips connected to it go with it, keeping their places on it. Unchanged
 * for the storyline's only clip (there would be nothing left to connect it to).
 */
export function liftClip(project: CutProject, clipId: string, lane: number, start: number): CutProject {
  const before = layoutProject(project);
  const p = before.clips.find(c => c.clip.id === clipId);
  if (!p || before.clips.length < 2 || !Number.isInteger(lane) || lane === 0) return project;
  const len = p.end - p.start;
  const at = start < p.start ? start : start >= p.end ? start - len : p.start;
  const riders = project.connected.filter(c => c.anchorId === clipId);
  const rest = withClips({ ...project, connected: project.connected.filter(c => c.anchorId !== clipId) }, project.clips.filter(c => c.id !== clipId));
  return placeConnected(rest, [
    { clip: connectedClip(p.clip, lane), start: at },
    ...riders.map(c => ({ clip: c, start: at + c.offset })),
  ]);
}

/**
 * A connected clip dragged down onto the storyline: inserted there at the gap before position
 * `gap` of the play order (the nearest seam, as a storyline clip dragged there goes), meeting the
 * clip before it with a cut. The storyline after it moves right, its connected clips with it.
 */
export function lowerClip(project: CutProject, clipId: string, gap: number): CutProject {
  const c = project.connected.find(k => k.id === clipId);
  if (!c) return project;
  return insertClips({ ...project, connected: project.connected.filter(k => k.id !== clipId) }, [storylineClip(c)], gap);
}

/** The project's clips in the order selection ranges go: the storyline's, then the connected ones by start and lane. */
export function clipOrder(project: CutProject | null): string[] {
  if (!project) return [];
  const layout = layoutProject(project);
  const connected = [...layout.connected].sort((a, b) => a.start - b.start || b.lane - a.lane);
  return [...layout.clips.map(p => p.clip.id), ...connected.map(p => p.clip.id)];
}

// ── Imported sources ────────────────────────────────────────────────────────

/** List another video's highlights here too (the Cut Room's own video is always listed). */
export function addSource(state: CutRoomState, videoId: string, ownVideoId: string): CutRoomState {
  if (!videoId || videoId === ownVideoId || state.sources.includes(videoId)) return state;
  return { ...state, sources: [...state.sources, videoId] };
}

/** Stop listing a video's highlights. Projects keep the clips they made of them. */
export function removeSource(state: CutRoomState, videoId: string): CutRoomState {
  return state.sources.includes(videoId) ? { ...state, sources: state.sources.filter(s => s !== videoId) } : state;
}

/** Every video a project clip or the list draws on, other than the Cut Room's own. */
export function videosUsed(state: CutRoomState, ownVideoId: string): string[] {
  const out = new Set(state.sources);
  for (const p of state.projects) for (const c of allClips(p)) out.add(c.videoId);
  out.delete(ownVideoId);
  return [...out];
}

// ── Export state ────────────────────────────────────────────────────────────

/** What a project exports as, as a string: equal strings, the same file. */
export function projectFingerprint(project: CutProject): string {
  // A clip's framing is in its entry only when it has one, and the shape only when set, so a
  // project with neither keeps the fingerprint it had before there were any.
  const framed = (c: ProjectClip | ConnectedClip, entry: unknown[]) => (c.framing ? [...entry, [c.framing.zoom, c.framing.x, c.framing.y]] : entry);
  const base: unknown[] = [project.name, projectJoins(project), project.clips.map(c => framed(c, [c.videoId, c.in, c.out]))];
  const connected = project.connected.length
    ? [layoutProject(project).connected.map(p => framed(p.clip, [p.clip.videoId, p.clip.in, p.clip.out, p.lane, Math.round(p.start * 1000) / 1000]))]
    : [];
  const shape = project.shape ? [{ shape: project.shape }] : [];
  return JSON.stringify([...base, ...connected, ...shape]);
}

export type ProjectExportState = 'new' | 'exported' | 'changed';

/** Never exported, exported as it is now, or changed since its last export. */
export function projectExportState(state: CutRoomState, project: CutProject): ProjectExportState {
  const at = state.exported[project.id];
  return at === undefined ? 'new' : at === projectFingerprint(project) ? 'exported' : 'changed';
}

/** Note that these projects were exported as they are now. */
export function markExported(state: CutRoomState, projects: readonly CutProject[]): CutRoomState {
  const exported = { ...state.exported };
  for (const p of projects) exported[p.id] = projectFingerprint(p);
  return { ...state, exported };
}

/**
 * `target` (an undo or redo step) with `current`'s export record: exporting is not an edit, and
 * stepping back through edits must not forget what was exported.
 */
export function withExportsOf(target: CutRoomState, current: CutRoomState): CutRoomState {
  return target.exported === current.exported ? target : { ...target, exported: current.exported };
}

// ── Stored form (GET / PUT /database/videos/:id/cut-room) ──────────────────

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
  join: JoinKind | null;
  framing?: ClipFraming;
}

export interface StoredConnectedClip extends Omit<StoredClip, 'join'> {
  lane: number;
  anchorId: string;
  offset: number;
}

export interface StoredCutRoom {
  version: 4;
  /** `named` is absent on a project stored before it was kept (legacyNamed tells). */
  projects: Array<{
    id: string; name: string; named?: boolean; full?: boolean; shape?: number;
    clips: StoredClip[]; connected: StoredConnectedClip[]; exported: string | null;
  }>;
  openProjectId: string | null;
  sources: string[];
}

/** The Cut Room as the backend stores it. */
export function toStored(state: CutRoomState): StoredCutRoom {
  return {
    version: 4,
    projects: state.projects.map(p => ({
      id: p.id,
      name: p.name,
      named: p.named,
      ...(p.full ? { full: true } : {}),
      ...(p.shape ? { shape: shapeRatio(p.shape) } : {}),
      clips: p.clips.map(c => ({ ...c })),
      connected: p.connected.map(c => ({ ...c })),
      exported: state.exported[p.id] ?? null,
    })),
    openProjectId: projectById(state, state.openProjectId)?.id ?? null,
    sources: [...state.sources],
  };
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

function parseClip(raw: any): ProjectClip | null {
  if (!raw || !isStr(raw.id) || !raw.id || !isStr(raw.videoId) || !raw.videoId || !isNum(raw.in) || !isNum(raw.out) || raw.out <= raw.in) return null;
  return {
    id: raw.id,
    videoId: raw.videoId,
    sectionId: isStr(raw.sectionId) ? raw.sectionId : '',
    in: raw.in,
    out: raw.out,
    text: isStr(raw.text) ? raw.text : '',
    category: isStr(raw.category) ? raw.category : '',
    boxStart: isNum(raw.boxStart) ? raw.boxStart : raw.in,
    boxEnd: isNum(raw.boxEnd) ? raw.boxEnd : raw.out,
    join: JOIN_KINDS.includes(raw.join) ? raw.join : null,
    ...(parseFraming(raw.framing) ?? {}),
  };
}

/** `{ framing }` from a stored one that is usable, else null (a plain one is left out). */
function parseFraming(raw: any): { framing: ClipFraming } | null {
  if (!raw || !isNum(raw.zoom) || !isNum(raw.x) || !isNum(raw.y)) return null;
  const framing = { zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, raw.zoom)), x: raw.x, y: raw.y };
  return isPlainFraming(framing) ? null : { framing };
}

/** The shape stored as width / height, as one of PROJECT_SHAPES (the nearest), or undefined. */
function parseShape(raw: unknown): ProjectShape | undefined {
  if (!isNum(raw) || raw <= 0) return undefined;
  const near = PROJECT_SHAPES.find(s => Math.abs(s.ratio - raw) < 0.01);
  return near?.id;
}

function parseConnected(raw: any, anchors: ReadonlySet<string>): ConnectedClip | null {
  const clip = parseClip(raw);
  if (!clip || !Number.isInteger(raw.lane) || raw.lane === 0 || !isStr(raw.anchorId) || !anchors.has(raw.anchorId)) return null;
  const { join: _join, ...rest } = clip;
  return { ...rest, lane: raw.lane, anchorId: raw.anchorId, offset: isNum(raw.offset) && raw.offset >= 0 ? raw.offset : 0 };
}

/**
 * The stored Cut Room, checked: anything malformed is dropped rather than trusted (a clip with no
 * times, a project or clip id seen twice, a project with no name gets one). Null, garbage or an
 * older version reads as an empty Cut Room.
 */
export function parseCutRoomState(raw: unknown): CutRoomState {
  const obj = raw as { version?: unknown; projects?: unknown; openProjectId?: unknown; sources?: unknown } | null;
  // Version 3 is version 4 with no connected clips.
  if (!obj || typeof obj !== 'object' || (obj.version !== CUT_ROOM_VERSION && obj.version !== 3) || !Array.isArray(obj.projects)) return EMPTY_CUT_ROOM;
  const projects: CutProject[] = [];
  const exported: Record<string, string> = {};
  const ids = new Set<string>();
  for (const p of obj.projects as any[]) {
    if (!p || !isStr(p.id) || !p.id || ids.has(p.id)) continue;
    ids.add(p.id);
    const clipIds = new Set<string>();
    const clips: ProjectClip[] = [];
    for (const c of Array.isArray(p.clips) ? p.clips : []) {
      const clip = parseClip(c);
      if (!clip || clipIds.has(clip.id)) continue;
      clipIds.add(clip.id);
      clips.push(clip);
    }
    const connected: ConnectedClip[] = [];
    for (const c of Array.isArray(p.connected) ? p.connected : []) {
      const clip = parseConnected(c, clipIds);
      if (!clip || clipIds.has(clip.id) || connected.some(k => k.id === clip.id)) continue;
      connected.push(clip);
    }
    const name = isStr(p.name) && cleanName(p.name) ? cleanName(p.name) : UNTITLED;
    // A project stored before `named` was: named by the user unless its name is one the Cut Room gave it.
    const named = typeof p.named === 'boolean' ? p.named : legacyNamed(isStr(p.name) ? p.name : '', clips);
    const shape = parseShape(p.shape);
    projects.push(settleConnected({
      id: p.id, name, named, clips: settleJoins(clips), connected,
      ...(p.full === true ? { full: true as const } : {}),
      ...(shape ? { shape } : {}),
    }));
    if (isStr(p.exported)) exported[p.id] = p.exported;
  }
  const sources = Array.isArray(obj.sources) ? [...new Set((obj.sources as unknown[]).filter((s): s is string => isStr(s) && !!s))] : [];
  const open = isStr(obj.openProjectId) && ids.has(obj.openProjectId) ? obj.openProjectId : null;
  return settleNames({ version: 4, projects, openProjectId: open, sources, exported });
}

// ── Framing, shape and the Full video project ───────────────────────────────

/** A framing that changes nothing (fitted whole, centred). */
export function isPlainFraming(f: ClipFraming | undefined | null): boolean {
  return !f || (f.zoom === 1 && f.x === 0 && f.y === 0);
}

/** These clips (storyline or connected) with this framing; a plain one (or null) takes it off. */
export function setFraming(project: CutProject, clipIds: readonly string[], framing: ClipFraming | null): CutProject {
  const ids = new Set(clipIds);
  const plain = isPlainFraming(framing);
  const apply = <T extends ProjectClip | ConnectedClip>(c: T): T => {
    if (!ids.has(c.id)) return c;
    const { framing: _old, ...rest } = c;
    return (plain ? rest : { ...rest, framing: { ...framing! } }) as T;
  };
  return { ...project, clips: project.clips.map(apply), connected: project.connected.map(apply) };
}

/** The project with this file shape; null: the video's own. */
export function setShape(project: CutProject, shape: ProjectShape | null): CutProject {
  if ((project.shape ?? null) === shape) return project;
  const { shape: _old, ...rest } = project;
  return shape ? { ...rest, shape } : rest;
}

/** The Full video project's id in every Cut Room (one per video's Cut Room, so a fixed id is enough). */
export const FULL_VIDEO_ID = 'full-video';

/**
 * The state with its Full video project (Owen, 2026-12-13: "the main video itself shows as the
 * first project and cant be deleted"): the whole of `videoId` as one clip, named `name` (the
 * video's title: it names the file a copy is exported as), first in the list. One there already is
 * kept as it is (moved first if it is not), so its trims and framing stay. Nothing to do for a
 * video of no known length.
 */
export function withFullVideo(state: CutRoomState, videoId: string, duration: number, name: string): CutRoomState {
  const at = state.projects.findIndex(p => p.full);
  if (at === 0) return state;
  if (at > 0) return { ...state, projects: [state.projects[at], ...state.projects.filter((_, i) => i !== at)] };
  if (!(duration > 0)) return state;
  const clip: ProjectClip = {
    id: `${FULL_VIDEO_ID}-clip`, videoId, sectionId: '', in: 0, out: duration, text: '', category: '', boxStart: 0, boxEnd: duration, join: null,
  };
  const project: CutProject = {
    id: FULL_VIDEO_ID, name: freeName(cleanName(name) || 'Full video', new Set(state.projects.filter(p => p.named).map(p => p.name.toLowerCase()))),
    named: true, clips: [clip], connected: [], full: true,
  };
  return settleNames({ ...state, projects: [project, ...state.projects] });
}

/**
 * Whether exporting this project can replace the video file itself: the Full video project, still
 * the whole video in one clip, so every time in its transcript, analysis and highlights still
 * points at the same moment. (Its framing, shape, mutes and connected clips change no times.)
 */
export function canReplaceSource(project: CutProject, videoId: string, duration: number): boolean {
  const only = project.clips[0];
  return !!project.full && project.clips.length === 1 && only.videoId === videoId && only.in <= 0.05 && duration > 0 && Math.abs(only.out - duration) <= 0.25;
}
