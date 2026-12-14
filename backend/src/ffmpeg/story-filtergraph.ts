/**
 * A Cut Room PROJECT as one ffmpeg run: its pieces (stretches of one or more
 * source videos, in play order) joined into one file with the joins chosen
 * between them. Pure: no Nest, no fs, no process. FfmpegService.renderStory
 * runs what this builds; the Cut Room shows storyDuration's number for the
 * project, so the two must agree.
 *
 * Joins (JOIN_SECONDS each):
 *   fade      - fade to black: the piece before fades its picture to black and
 *               its sound out over its last JOIN_SECONDS, the piece after fades
 *               both in over its first. No change in length.
 *   cut       - one piece straight after the other.
 *   crossfade - the two overlap by JOIN_SECONDS, picture (xfade) and sound
 *               (acrossfade) blending, so each crossfade makes the file
 *               JOIN_SECONDS shorter than its pieces laid end to end.
 * A story's first piece doesn't fade in and its last doesn't fade out: fades
 * are only where pieces meet.
 *
 * Each piece is its own input, seeked on the input side (`-ss start -t length
 * -i source`), so a piece two hours into a stream is reached by a seek, not by
 * decoding the two hours before it (which a trim filter over one input would).
 *
 * Pieces from more than one video: every piece is made to look like the first
 * source (its frame size, letterboxed or pillarboxed to fit, square pixels,
 * its frame rate) and to sound alike (48 kHz stereo), since the joins need
 * both sides the same. A piece from a video with no sound gets silence for
 * its length, so the file still has sound where the other pieces do.
 *
 * Connected clips (OVERLAYS, Final Cut's clips in lanes above and below the
 * primary storyline): each is its own seeked input too, placed at its own
 * time in the file (`at`, file seconds) after the storyline is joined.
 *   lane > 0  - its picture, fitted to the file's picture as a piece from
 *               another video is, covers the storyline's for its length
 *               (overlay, eof_action=pass: before and after it the storyline
 *               shows); higher lanes are laid on last, so they cover lower
 *               ones. Its sound is mixed in.
 *   lane < 0  - its sound only, mixed in (music, a second voice).
 * The mix is a plain sum at unity gain (amix normalize=0), as Final Cut mixes:
 * the storyline's level never drops because a lane clip starts or stops. A
 * connected clip that hangs past the storyline's end is cut off there: the
 * file is as long as the storyline (storyDuration). A connected clip from a
 * video with no sound adds nothing to the mix; when the storyline has no
 * sound but a connected clip does, the mix is laid over silence the length
 * of the file.
 *
 * Framing (the Cut Room's Transform; Owen, 2026-12-13: a video that went to
 * TikTok and back is "a tiny square inside a larger square", so zoom in and
 * move it up): a piece or connected clip with a FRAMING is scaled by its zoom
 * (1 = fitted whole in the file's picture, as without one) and its centre moved
 * by x and y (shares of the file's width and height), then cropped to the
 * picture; what it leaves uncovered is black (a connected clip: clear, so the
 * storyline shows there). A render with a SHAPE (width / height) makes a file
 * of that shape: its short side is the first source's short side. The Cut
 * Room's preview places the picture by the same rule (frameBox), so the file
 * looks as the preview did.
 */

export type StoryJoin = 'fade' | 'cut' | 'crossfade';

export const STORY_JOINS: readonly StoryJoin[] = ['fade', 'cut', 'crossfade'];

/** How long a fade or crossfade lasts, in seconds. */
export const JOIN_SECONDS = 0.5;

export interface StoryMute {
  /** Source seconds. */
  startSeconds: number;
  endSeconds: number;
}

export interface StoryPiece {
  /** Source seconds. */
  startTime: number;
  endTime: number;
  /** Which of the render's sources it is from (default 0). */
  source?: number;
  /** Parts of its source to silence, wherever they fall in it (source seconds). */
  muteSections?: StoryMute[];
  /** Its zoom and position in the picture (absent: fitted whole, centred). */
  framing?: StoryFraming;
}

/** A clip's zoom (1 = fitted whole) and the move of its centre (shares of the picture's width and height). */
export interface StoryFraming {
  zoom: number;
  x: number;
  y: number;
}

/** The zoom a framing may have (the Cut Room holds its slider to the same). */
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 10;

/** A video the pieces are from, as probed. */
export interface StorySource {
  path: string;
  /** False for a source with no audio stream. */
  hasAudio: boolean;
  /**
   * The frame rate as ffprobe gives it ("30000/1001", "30"), when probed. The
   * first source's is every piece's: xfade needs both sides at the same
   * constant rate, and a recorded live stream is often variable.
   */
  fps?: string;
  /** The picture's size, when probed: the first source's is the file's. */
  width?: number;
  height?: number;
}

/** A connected clip: a stretch of a source placed at its own time in the file, in a lane. */
export interface StoryOverlay {
  /** Source seconds. */
  startTime: number;
  endTime: number;
  /** Which of the render's sources it is from (default 0). */
  source?: number;
  /** Where it starts in the file (file seconds, as storyDuration counts them). */
  at: number;
  /** Above the storyline (> 0: picture and sound; higher covers lower) or below it (< 0: sound only). Never 0. */
  lane: number;
  /** Parts of its source to silence (source seconds). */
  muteSections?: StoryMute[];
  /** Its zoom and position over the storyline (absent: fitted whole, covering it). */
  framing?: StoryFraming;
}

export interface StoryRender {
  /** The videos the pieces are from; the first sets the file's picture. */
  sources: StorySource[];
  outputPath: string;
  pieces: StoryPiece[];
  /** joins[i] is between pieces[i] and pieces[i + 1]. */
  joins: StoryJoin[];
  /** Connected clips, in any order (none: the storyline alone). */
  overlays?: StoryOverlay[];
  /** x264 CRF (18 / 23 / 28 for high / medium / low, as export-clip). */
  crf: number;
  /** The file's shape, width / height (absent: the first source's own). */
  shape?: number;
}

/** Sound every piece is set to when the pieces come from more than one video. */
const MIXED_AUDIO = { rate: 48000, layout: 'stereo' };

const pieceLength = (p: StoryPiece) => p.endTime - p.startTime;

/** How long the story's file is: its pieces end to end, less JOIN_SECONDS per crossfade. */
export function storyDuration(pieces: StoryPiece[], joins: StoryJoin[]): number {
  const total = pieces.reduce((sum, p) => sum + pieceLength(p), 0);
  return total - JOIN_SECONDS * joins.filter((j) => j === 'crossfade').length;
}

/** Why this project can't be rendered, or null when it can. */
export function storyProblem(pieces: StoryPiece[], joins: StoryJoin[]): string | null {
  if (!Array.isArray(pieces) || pieces.length < 1) return 'A project needs at least one clip';
  if (!Array.isArray(joins) || joins.length !== pieces.length - 1) {
    return `A project of ${pieces.length} pieces needs ${pieces.length - 1} joins, not ${Array.isArray(joins) ? joins.length : 'none'}`;
  }
  const bad = joins.find((j) => !STORY_JOINS.includes(j));
  if (bad !== undefined) return `Unknown join: ${String(bad)}`;
  for (const [i, p] of pieces.entries()) {
    if (!Number.isFinite(p?.startTime) || !Number.isFinite(p?.endTime) || p.startTime < 0 || pieceLength(p) <= 0) {
      return `Piece ${i + 1} has no length (${p?.startTime} - ${p?.endTime})`;
    }
    // A crossfade takes JOIN_SECONDS off the piece at each side it touches; a
    // piece shorter than that would be swallowed by its own transitions.
    const overlaps = (joins[i - 1] === 'crossfade' ? 1 : 0) + (joins[i] === 'crossfade' ? 1 : 0);
    if (pieceLength(p) < overlaps * JOIN_SECONDS) {
      return `Piece ${i + 1} is too short for its crossfade${overlaps > 1 ? 's' : ''}`;
    }
  }
  return null;
}

/** Why a framing can't be used, or null when it can (absent is fine). */
export function framingProblem(f: StoryFraming | undefined, what: string): string | null {
  if (f === undefined || f === null) return null;
  if (!Number.isFinite(f.zoom) || f.zoom < MIN_ZOOM || f.zoom > MAX_ZOOM) return `${what} has a zoom out of range (${String(f.zoom)})`;
  if (!Number.isFinite(f.x) || !Number.isFinite(f.y) || Math.abs(f.x) > 10 || Math.abs(f.y) > 10) return `${what} is moved out of range`;
  return null;
}

/** Why this render's shape or framings can't be used, or null. */
export function framingProblems(render: Pick<StoryRender, 'pieces' | 'overlays' | 'shape'>): string | null {
  return (
    shapeProblem(render.shape) ??
    render.pieces.map((p, i) => framingProblem(p.framing, `Clip ${i + 1}`)).find(Boolean) ??
    (render.overlays ?? []).map((o, i) => framingProblem(o.framing, `Connected clip ${i + 1}`)).find(Boolean) ??
    null
  );
}

/** Why a shape can't be used, or null (absent is fine). */
export function shapeProblem(shape: number | undefined): string | null {
  if (shape === undefined || shape === null) return null;
  return Number.isFinite(shape) && shape >= 0.2 && shape <= 5 ? null : `Unknown picture shape (${String(shape)})`;
}

/** A connected clip shorter than this in the file (once cut off at the storyline's end) is left out. */
export const MIN_OVERLAY_SECONDS = 0.05;

/**
 * Why these connected clips can't go over this storyline, or null when they
 * can: each needs a length, a place inside the file and a lane other than the
 * storyline's own (0).
 */
export function overlayProblem(overlays: StoryOverlay[] | undefined, pieces: StoryPiece[], joins: StoryJoin[]): string | null {
  if (overlays === undefined) return null;
  if (!Array.isArray(overlays)) return 'Connected clips must be a list';
  const total = storyDuration(pieces, joins);
  for (const [i, o] of overlays.entries()) {
    const where = `Connected clip ${i + 1}`;
    if (!Number.isFinite(o?.startTime) || !Number.isFinite(o?.endTime) || o.startTime < 0 || o.endTime <= o.startTime) {
      return `${where} has no length (${o?.startTime} - ${o?.endTime})`;
    }
    if (!Number.isFinite(o.at) || o.at < 0 || o.at >= total) return `${where} starts outside the project (${o.at}s of ${total}s)`;
    if (!Number.isInteger(o.lane) || o.lane === 0) return `${where} is in no lane (${String(o.lane)})`;
  }
  return null;
}

/** How long a connected clip runs in the file: its length, cut off at the storyline's end. */
export function overlayLength(o: StoryOverlay, total: number): number {
  return Math.min(o.endTime - o.startTime, total - o.at);
}

/**
 * The connected clips that make it into the file, in the order they are laid
 * on (lowest lane first, so a higher lane covers a lower one; within a lane,
 * as given): each with its length in the file.
 */
function placedOverlays(render: StoryRender): Array<{ overlay: StoryOverlay; length: number }> {
  const total = storyDuration(render.pieces, render.joins);
  return (render.overlays ?? [])
    .map((overlay, i) => ({ overlay, length: overlayLength(overlay, total), i }))
    .filter((o) => o.length >= MIN_OVERLAY_SECONDS)
    .sort((a, b) => a.overlay.lane - b.overlay.lane || a.i - b.i)
    .map(({ overlay, length }) => ({ overlay, length }));
}

/** Seconds as ffmpeg reads them: fixed decimals, never an exponent. */
const sec = (t: number) => (Math.round(t * 1000) / 1000).toFixed(3);

/** The mute ranges that fall inside a piece, in that piece's own time (0 = its start). */
export function mutesInPiece(piece: StoryPiece, mutes: StoryMute[] = []): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of mutes) {
    const a = Math.max(m.startSeconds, piece.startTime) - piece.startTime;
    const b = Math.min(m.endSeconds, piece.endTime) - piece.startTime;
    if (b > a) out.push([a, b]);
  }
  return out.sort((x, y) => x[0] - y[0]);
}

/** The source a piece is from (its index, held to the sources there are). */
function sourceOf(render: StoryRender, piece: StoryPiece): StorySource {
  return render.sources[piece.source ?? 0];
}

/**
 * More than one video (among the pieces and the connected clips), or any
 * connected clip at all: everything is made alike (the first source's picture,
 * 48 kHz stereo) before it is joined, laid over or mixed.
 */
function isMixed(render: StoryRender): boolean {
  if (placedOverlays(render).length > 0) return true;
  return new Set(render.pieces.map((p) => p.source ?? 0)).size > 1;
}

/** The connected clips whose sound is mixed in (those whose video has any). */
function audibleOverlays(render: StoryRender): Array<{ overlay: StoryOverlay; length: number }> {
  return placedOverlays(render).filter(({ overlay }) => render.sources[overlay.source ?? 0]?.hasAudio);
}

/** The file has sound when the storyline or any connected clip does. */
export function fileHasAudio(render: StoryRender): boolean {
  return storyHasAudio(render) || audibleOverlays(render).length > 0;
}

/**
 * The inputs after the pieces' and their silences': one per connected clip
 * in the file (placedOverlays' order), then, when the storyline has no sound
 * but a connected clip does, the silence the mix is laid over.
 */
function overlayInputs(render: StoryRender): { first: number; base: number | null } {
  const first = render.pieces.length + silentInputs(render).size;
  const needsBase = !storyHasAudio(render) && audibleOverlays(render).length > 0;
  return { first, base: needsBase ? first + placedOverlays(render).length : null };
}

/** The file has sound when any piece's source does. */
export function storyHasAudio(render: StoryRender): boolean {
  return render.pieces.some((p) => sourceOf(render, p)?.hasAudio);
}

/**
 * The inputs after the pieces' own: one silence per piece whose source has
 * no sound, in a file that has sound. Piece index -> its silence's input.
 */
function silentInputs(render: StoryRender): Map<number, number> {
  const out = new Map<number, number>();
  if (!storyHasAudio(render)) return out;
  render.pieces.forEach((p, i) => {
    if (!sourceOf(render, p).hasAudio) out.set(i, render.pieces.length + out.size);
  });
  return out;
}

/** The -filter_complex graph, and the labels of its picture and sound outputs. */
export function buildStoryFiltergraph(render: StoryRender): { graph: string; video: string; audio: string | null } {
  const story = buildStorylineGraph(render);
  const overlays = placedOverlays(render);
  if (!overlays.length) return story;
  return layOverlays(render, story, overlays);
}

/** A framing that changes nothing (fitted whole, centred). */
const isPlain = (f: StoryFraming | undefined) => !f || (f.zoom === 1 && f.x === 0 && f.y === 0);

/** The file is framed: it has its own shape, or some clip is zoomed or moved. */
function isFramed(render: StoryRender): boolean {
  return render.shape !== undefined || render.pieces.some((p) => !isPlain(p.framing)) || (render.overlays ?? []).some((o) => !isPlain(o.framing));
}

/** The file's picture size: the first source's, or, with a shape, that shape on its short side. */
export function storyFrameSize(render: StoryRender): { w: number; h: number } | null {
  const first = render.sources[0];
  if (!first?.width || !first?.height) return null;
  if (render.shape === undefined) return { w: even(first.width), h: even(first.height) };
  const short = Math.min(first.width, first.height);
  return render.shape >= 1 ? { w: even(short * render.shape), h: even(short) } : { w: even(short), h: even(short / render.shape) };
}

/**
 * Where a picture of `source` size sits in a `frame`, by its framing: its scaled size and its top
 * left corner (which may be outside the frame). The Cut Room's frameBox is this rule in shares.
 */
export function framedBox(
  source: { w: number; h: number },
  frame: { w: number; h: number },
  framing: StoryFraming | undefined,
): { w: number; h: number; left: number; top: number } {
  const f = framing ?? { zoom: 1, x: 0, y: 0 };
  const scale = Math.min(frame.w / source.w, frame.h / source.h) * f.zoom;
  const w = source.w * scale;
  const h = source.h * scale;
  return { w, h, left: (frame.w - w) / 2 + f.x * frame.w, top: (frame.h - h) / 2 + f.y * frame.h };
}

/** Even, allowing 0 (crop and pad offsets). */
const even0 = (n: number) => Math.max(0, Math.round(n / 2) * 2);

/**
 * The filters that frame one clip's picture in the file: scaled, cropped to what falls inside,
 * padded out to the frame (black, or clear for a connected clip over the storyline).
 */
function framePicture(render: StoryRender, source: StorySource, framing: StoryFraming | undefined, clear: boolean): string[] {
  const frame = storyFrameSize(render);
  const v: string[] = [];
  if (frame && source?.width && source?.height) {
    const box = framedBox({ w: source.width, h: source.height }, frame, framing);
    const sw = even(box.w);
    const sh = even(box.h);
    // The part of the scaled picture inside the frame (at least a sliver, so the chain stays valid).
    const cx = Math.min(even0(-box.left), sw - 2);
    const cy = Math.min(even0(-box.top), sh - 2);
    const px = Math.min(even0(box.left), frame.w - 2);
    const py = Math.min(even0(box.top), frame.h - 2);
    // Every term is even, so these are too.
    const cw = Math.max(2, Math.min(sw - cx, frame.w - px));
    const ch = Math.max(2, Math.min(sh - cy, frame.h - py));
    v.push(`scale=${sw}:${sh}`, 'setsar=1', `crop=${cw}:${ch}:${cx}:${cy}`);
    if (clear) v.push('format=yuva420p');
    v.push(`pad=${frame.w}:${frame.h}:${px}:${py}:color=${clear ? 'black@0' : 'black'}`);
  } else if (frame) {
    v.push(`scale=${frame.w}:${frame.h}:force_original_aspect_ratio=decrease`, `pad=${frame.w}:${frame.h}:(ow-iw)/2:(oh-ih)/2`, 'setsar=1');
  }
  const fps = render.sources[0]?.fps;
  if (fps) v.push(`fps=${fps}`);
  return v;
}

/** The picture chain for one clip: framed (framePicture) when the file is, else fitted (fitPicture). */
function pictureOf(render: StoryRender, clip: StoryPiece | StoryOverlay, clear: boolean): string[] {
  return isFramed(render) ? framePicture(render, render.sources[clip.source ?? 0], clip.framing, clear) : fitPicture(render);
}

/** The picture and sound chain every source's footage goes through to look and sound like the file. */
function fitPicture(render: StoryRender): string[] {
  const first = render.sources[0];
  const size = isMixed(render) && first?.width && first?.height ? { w: even(first.width), h: even(first.height) } : null;
  const v: string[] = [];
  if (size) {
    v.push(
      `scale=${size.w}:${size.h}:force_original_aspect_ratio=decrease`,
      `pad=${size.w}:${size.h}:(ow-iw)/2:(oh-ih)/2`,
      'setsar=1',
    );
  }
  if (first?.fps) v.push(`fps=${first.fps}`);
  return v;
}

/**
 * The connected clips over the joined storyline (`story`): each lane-above
 * clip's picture laid over it at its time, lowest lane first, and every
 * connected clip's sound delayed to its time and summed with the storyline's.
 */
function layOverlays(
  render: StoryRender,
  story: { graph: string; video: string; audio: string | null },
  overlays: Array<{ overlay: StoryOverlay; length: number }>,
): { graph: string; video: string; audio: string | null } {
  const chains = [story.graph];
  const { first, base } = overlayInputs(render);
  let video = story.video;
  const mix: string[] = [];
  if (story.audio) mix.push(story.audio);
  else if (base !== null) {
    chains.push(`[${base}:a]aformat=sample_fmts=fltp:sample_rates=${MIXED_AUDIO.rate}:channel_layouts=${MIXED_AUDIO.layout},asetpts=PTS-STARTPTS[obase]`);
    mix.push('obase');
  }

  overlays.forEach(({ overlay, length }, k) => {
    const input = first + k;
    const at = sec(overlay.at);
    if (overlay.lane > 0) {
      // Fitted like a piece, held to its length, then moved to its time in the file.
      // A framed one keeps its clear surround (yuva), so the storyline shows where it does not reach.
      const framed = isFramed(render);
      const v = ['setpts=PTS-STARTPTS', ...pictureOf(render, overlay, true), `trim=duration=${sec(length)}`, `setpts=PTS-STARTPTS+${at}/TB`, framed ? 'format=yuva420p' : 'format=yuv420p', 'settb=AVTB'];
      chains.push(`[${input}:v]${v.join(',')}[ov${k}]`);
      chains.push(`[${video}][ov${k}]overlay=eof_action=pass:repeatlast=0[ob${k}]`);
      video = `ob${k}`;
    }
    if (render.sources[overlay.source ?? 0]?.hasAudio) {
      const a = [
        'asetpts=PTS-STARTPTS',
        `aformat=sample_fmts=fltp:sample_rates=${MIXED_AUDIO.rate}:channel_layouts=${MIXED_AUDIO.layout}`,
        'apad',
        `atrim=duration=${sec(length)}`,
        'asetpts=PTS-STARTPTS',
      ];
      const mutes = mutesInPiece(overlay, overlay.muteSections);
      if (mutes.length > 0) {
        a.push(`volume=enable='${mutes.map(([x, y]) => `between(t,${sec(x)},${sec(y)})`).join('+')}':volume=0`);
      }
      a.push(`adelay=delays=${Math.round(overlay.at * 1000)}:all=1`);
      chains.push(`[${input}:a]${a.join(',')}[oa${k}]`);
      mix.push(`oa${k}`);
    }
  });

  if (mix.length <= 1) return { graph: chains.join(';'), video, audio: mix[0] ?? null };
  // The storyline's length (its sound, or the silence under the mix) is the file's; unity gain.
  chains.push(`${mix.map((m) => `[${m}]`).join('')}amix=inputs=${mix.length}:duration=first:dropout_transition=0:normalize=0[omix]`);
  return { graph: chains.join(';'), video, audio: 'omix' };
}

/** The storyline alone: its pieces with their joins. */
function buildStorylineGraph(render: StoryRender): { graph: string; video: string; audio: string | null } {
  const { pieces, joins } = render;
  const hasAudio = storyHasAudio(render);
  const mixed = isMixed(render);
  const silences = silentInputs(render);
  const chains: string[] = [];

  pieces.forEach((piece, i) => {
    const len = pieceLength(piece);
    const fadeIn = joins[i - 1] === 'fade';
    const fadeOut = joins[i] === 'fade';
    const fadeOutAt = sec(Math.max(0, len - JOIN_SECONDS));

    // Every piece is held to exactly its length (trim / apad+atrim): the
    // seek's -t is only as exact as the source's frames, the fps filter holds
    // a variable-rate source's last frame past it, and an xfade offset or the
    // Cut Room's length is only right when each piece is as long as it says.
    // settb last, so every link the joins meet has the same timebase (fps
    // leaves 1/fps, concat and xfade refuse to mix them).
    const v = ['setpts=PTS-STARTPTS', ...pictureOf(render, piece, false)];
    v.push(`trim=duration=${sec(len)}`, 'setpts=PTS-STARTPTS', 'format=yuv420p');
    if (fadeIn) v.push(`fade=t=in:st=0:d=${JOIN_SECONDS}`);
    if (fadeOut) v.push(`fade=t=out:st=${fadeOutAt}:d=${JOIN_SECONDS}`);
    v.push('settb=AVTB');
    chains.push(`[${i}:v]${v.join(',')}[v${i}]`);

    if (hasAudio) {
      // apad first: a piece whose sound runs out before its picture still
      // gives the joins a full length of (silent) sound to line up with.
      const format = mixed
        ? `aformat=sample_fmts=fltp:sample_rates=${MIXED_AUDIO.rate}:channel_layouts=${MIXED_AUDIO.layout}`
        : 'aformat=sample_fmts=fltp';
      const a = ['asetpts=PTS-STARTPTS', format, 'apad', `atrim=duration=${sec(len)}`, 'asetpts=PTS-STARTPTS'];
      const mutes = mutesInPiece(piece, piece.muteSections);
      if (mutes.length > 0) {
        a.push(`volume=enable='${mutes.map(([x, y]) => `between(t,${sec(x)},${sec(y)})`).join('+')}':volume=0`);
      }
      if (fadeIn) a.push(`afade=t=in:st=0:d=${JOIN_SECONDS}`);
      if (fadeOut) a.push(`afade=t=out:st=${fadeOutAt}:d=${JOIN_SECONDS}`);
      const input = silences.has(i) ? `${silences.get(i)}:a` : `${i}:a`;
      chains.push(`[${input}]${a.join(',')}[a${i}]`);
    }
  });

  // One piece: it is the file.
  if (pieces.length === 1) return { graph: chains.join(';'), video: 'v0', audio: hasAudio ? 'a0' : null };

  // Join left to right: what is joined so far (accV/accA, accLength seconds
  // long) with the next piece.
  let accV = 'v0';
  let accA = hasAudio ? 'a0' : null;
  let accLength = pieceLength(pieces[0]);
  for (let i = 1; i < pieces.length; i++) {
    const outV = `jv${i}`;
    const outA = `ja${i}`;
    if (joins[i - 1] === 'crossfade') {
      chains.push(`[${accV}][v${i}]xfade=transition=fade:duration=${JOIN_SECONDS}:offset=${sec(accLength - JOIN_SECONDS)}[${outV}]`);
      if (hasAudio) chains.push(`[${accA}][a${i}]acrossfade=d=${JOIN_SECONDS}[${outA}]`);
      accLength += pieceLength(pieces[i]) - JOIN_SECONDS;
    } else if (hasAudio) {
      chains.push(`[${accV}][${accA}][v${i}][a${i}]concat=n=2:v=1:a=1[${outV}][${outA}]`);
      accLength += pieceLength(pieces[i]);
    } else {
      chains.push(`[${accV}][v${i}]concat=n=2:v=1:a=0[${outV}]`);
      accLength += pieceLength(pieces[i]);
    }
    accV = outV;
    accA = hasAudio ? outA : null;
  }

  return { graph: chains.join(';'), video: accV, audio: accA };
}

/** A frame size libx264 takes (even). */
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The whole ffmpeg argument list for a project (without the binary). */
export function buildStoryArgs(render: StoryRender): string[] {
  const problem = storyProblem(render.pieces, render.joins) ?? overlayProblem(render.overlays, render.pieces, render.joins) ?? framingProblems(render);
  if (problem) throw new Error(problem);
  if (!render.sources.length) throw new Error('A project needs the video its clips are from');
  render.pieces.forEach((p, i) => {
    if (!sourceOf(render, p)) throw new Error(`Piece ${i + 1} names no source video`);
  });
  (render.overlays ?? []).forEach((o, i) => {
    if (!render.sources[o.source ?? 0]) throw new Error(`Connected clip ${i + 1} names no source video`);
  });
  const args: string[] = ['-y'];
  for (const piece of render.pieces) {
    args.push('-ss', sec(piece.startTime), '-t', sec(pieceLength(piece)), '-i', sourceOf(render, piece).path);
  }
  const silences = silentInputs(render);
  for (const i of silences.keys()) {
    args.push('-f', 'lavfi', '-t', sec(pieceLength(render.pieces[i])), '-i', `anullsrc=r=${MIXED_AUDIO.rate}:cl=${MIXED_AUDIO.layout}`);
  }
  for (const { overlay, length } of placedOverlays(render)) {
    args.push('-ss', sec(overlay.startTime), '-t', sec(length), '-i', render.sources[overlay.source ?? 0].path);
  }
  if (overlayInputs(render).base !== null) {
    const total = storyDuration(render.pieces, render.joins);
    args.push('-f', 'lavfi', '-t', sec(total), '-i', `anullsrc=r=${MIXED_AUDIO.rate}:cl=${MIXED_AUDIO.layout}`);
  }
  const { graph, video, audio } = buildStoryFiltergraph(render);
  args.push('-filter_complex', graph, '-map', `[${video}]`);
  if (audio) args.push('-map', `[${audio}]`);
  args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', String(render.crf), '-pix_fmt', 'yuv420p');
  if (audio) args.push('-c:a', 'aac');
  args.push('-movflags', '+faststart', render.outputPath);
  return args;
}
