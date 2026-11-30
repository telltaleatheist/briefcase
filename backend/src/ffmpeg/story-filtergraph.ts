/**
 * A Cut Room STORY as one ffmpeg run: the pieces of a story (stretches of one
 * source video, in play order) joined into one file with the joins chosen
 * between them. Pure: no Nest, no fs, no process. FfmpegService.renderStory
 * runs what this builds; the Cut Room's Files list shows storyDuration's
 * number for the file, so the two must agree.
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
 */

export type StoryJoin = 'fade' | 'cut' | 'crossfade';

export const STORY_JOINS: readonly StoryJoin[] = ['fade', 'cut', 'crossfade'];

/** How long a fade or crossfade lasts, in seconds. */
export const JOIN_SECONDS = 0.5;

export interface StoryPiece {
  /** Source seconds. */
  startTime: number;
  endTime: number;
}

export interface StoryMute {
  /** Source seconds. */
  startSeconds: number;
  endSeconds: number;
}

export interface StoryRender {
  sourcePath: string;
  outputPath: string;
  pieces: StoryPiece[];
  /** joins[i] is between pieces[i] and pieces[i + 1]. */
  joins: StoryJoin[];
  /** Parts of the source to silence, wherever they fall in a piece. */
  muteSections?: StoryMute[];
  /** False for a source with no audio stream: the file is picture only. */
  hasAudio: boolean;
  /**
   * The source's frame rate as ffprobe gives it ("30000/1001", "30"), when
   * probed. Every piece is set to it: xfade needs both sides at the same
   * constant rate, and a recorded live stream is often variable.
   */
  fps?: string;
  /** x264 CRF (18 / 23 / 28 for high / medium / low, as export-clip). */
  crf: number;
}

const pieceLength = (p: StoryPiece) => p.endTime - p.startTime;

/** How long the story's file is: its pieces end to end, less JOIN_SECONDS per crossfade. */
export function storyDuration(pieces: StoryPiece[], joins: StoryJoin[]): number {
  const total = pieces.reduce((sum, p) => sum + pieceLength(p), 0);
  return total - JOIN_SECONDS * joins.filter((j) => j === 'crossfade').length;
}

/** Why this story can't be rendered, or null when it can. */
export function storyProblem(pieces: StoryPiece[], joins: StoryJoin[]): string | null {
  if (!Array.isArray(pieces) || pieces.length < 2) return 'A story needs at least two pieces';
  if (!Array.isArray(joins) || joins.length !== pieces.length - 1) {
    return `A story of ${pieces.length} pieces needs ${pieces.length - 1} joins, not ${Array.isArray(joins) ? joins.length : 'none'}`;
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

/** The -filter_complex graph, and the labels of its picture and sound outputs. */
export function buildStoryFiltergraph(render: StoryRender): { graph: string; video: string; audio: string | null } {
  const { pieces, joins, hasAudio, fps } = render;
  const chains: string[] = [];

  pieces.forEach((piece, i) => {
    const len = pieceLength(piece);
    const fadeIn = joins[i - 1] === 'fade';
    const fadeOut = joins[i] === 'fade';
    const fadeOutAt = sec(Math.max(0, len - JOIN_SECONDS));

    // Every piece is held to exactly its length (trim / apad+atrim): the
    // seek's -t is only as exact as the source's frames, the fps filter holds
    // a variable-rate source's last frame past it, and an xfade offset or the
    // Files list's length is only right when each piece is as long as it says.
    // settb last, so every link the joins meet has the same timebase (fps
    // leaves 1/fps, concat and xfade refuse to mix them).
    const v = ['setpts=PTS-STARTPTS'];
    if (fps) v.push(`fps=${fps}`);
    v.push(`trim=duration=${sec(len)}`, 'setpts=PTS-STARTPTS', 'format=yuv420p');
    if (fadeIn) v.push(`fade=t=in:st=0:d=${JOIN_SECONDS}`);
    if (fadeOut) v.push(`fade=t=out:st=${fadeOutAt}:d=${JOIN_SECONDS}`);
    v.push('settb=AVTB');
    chains.push(`[${i}:v]${v.join(',')}[v${i}]`);

    if (hasAudio) {
      // apad first: a piece whose sound runs out before its picture still
      // gives the joins a full length of (silent) sound to line up with.
      const a = ['asetpts=PTS-STARTPTS', 'aformat=sample_fmts=fltp', 'apad', `atrim=duration=${sec(len)}`, 'asetpts=PTS-STARTPTS'];
      const mutes = mutesInPiece(piece, render.muteSections);
      if (mutes.length > 0) {
        a.push(`volume=enable='${mutes.map(([x, y]) => `between(t,${sec(x)},${sec(y)})`).join('+')}':volume=0`);
      }
      if (fadeIn) a.push(`afade=t=in:st=0:d=${JOIN_SECONDS}`);
      if (fadeOut) a.push(`afade=t=out:st=${fadeOutAt}:d=${JOIN_SECONDS}`);
      chains.push(`[${i}:a]${a.join(',')}[a${i}]`);
    }
  });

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

/** The whole ffmpeg argument list for a story (without the binary). */
export function buildStoryArgs(render: StoryRender): string[] {
  const problem = storyProblem(render.pieces, render.joins);
  if (problem) throw new Error(problem);
  const args: string[] = ['-y'];
  for (const piece of render.pieces) {
    args.push('-ss', sec(piece.startTime), '-t', sec(pieceLength(piece)), '-i', render.sourcePath);
  }
  const { graph, video, audio } = buildStoryFiltergraph(render);
  args.push('-filter_complex', graph, '-map', `[${video}]`);
  if (audio) args.push('-map', `[${audio}]`);
  args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', String(render.crf), '-pix_fmt', 'yuv420p');
  if (audio) args.push('-c:a', 'aac');
  args.push('-movflags', '+faststart', render.outputPath);
  return args;
}
