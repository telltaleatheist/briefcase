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
}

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

export interface StoryRender {
  /** The videos the pieces are from; the first sets the file's picture. */
  sources: StorySource[];
  outputPath: string;
  pieces: StoryPiece[];
  /** joins[i] is between pieces[i] and pieces[i + 1]. */
  joins: StoryJoin[];
  /** x264 CRF (18 / 23 / 28 for high / medium / low, as export-clip). */
  crf: number;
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

/** More than one video: the pieces are made alike before they are joined. */
function isMixed(render: StoryRender): boolean {
  return new Set(render.pieces.map((p) => p.source ?? 0)).size > 1;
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
  const { pieces, joins } = render;
  const hasAudio = storyHasAudio(render);
  const mixed = isMixed(render);
  const first = render.sources[0];
  const fps = first?.fps;
  const size = mixed && first?.width && first?.height ? { w: even(first.width), h: even(first.height) } : null;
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
    const v = ['setpts=PTS-STARTPTS'];
    if (size) {
      v.push(
        `scale=${size.w}:${size.h}:force_original_aspect_ratio=decrease`,
        `pad=${size.w}:${size.h}:(ow-iw)/2:(oh-ih)/2`,
        'setsar=1',
      );
    }
    if (fps) v.push(`fps=${fps}`);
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
  const problem = storyProblem(render.pieces, render.joins);
  if (problem) throw new Error(problem);
  if (!render.sources.length) throw new Error('A project needs the video its clips are from');
  render.pieces.forEach((p, i) => {
    if (!sourceOf(render, p)) throw new Error(`Piece ${i + 1} names no source video`);
  });
  const args: string[] = ['-y'];
  for (const piece of render.pieces) {
    args.push('-ss', sec(piece.startTime), '-t', sec(pieceLength(piece)), '-i', sourceOf(render, piece).path);
  }
  const silences = silentInputs(render);
  for (const i of silences.keys()) {
    args.push('-f', 'lavfi', '-t', sec(pieceLength(render.pieces[i])), '-i', `anullsrc=r=${MIXED_AUDIO.rate}:cl=${MIXED_AUDIO.layout}`);
  }
  const { graph, video, audio } = buildStoryFiltergraph(render);
  args.push('-filter_complex', graph, '-map', `[${video}]`);
  if (audio) args.push('-map', `[${audio}]`);
  args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', String(render.crf), '-pix_fmt', 'yuv420p');
  if (audio) args.push('-c:a', 'aac');
  args.push('-movflags', '+faststart', render.outputPath);
  return args;
}
