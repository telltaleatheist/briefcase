import { describe, expect, it } from '@jest/globals';
import {
  JOIN_SECONDS,
  buildStoryArgs,
  buildStoryFiltergraph,
  mutesInPiece,
  storyDuration,
  storyHasAudio,
  storyProblem,
  type StoryJoin,
  type StoryRender,
} from './story-filtergraph';

const P = (startTime: number, endTime: number) => ({ startTime, endTime });

const SOURCE = { path: '/v/stream.mp4', hasAudio: true, fps: '30000/1001', width: 1920, height: 1080 };

const render = (joins: StoryJoin[], over: Partial<StoryRender> = {}): StoryRender => ({
  sources: [SOURCE],
  outputPath: '/out/story.mp4',
  pieces: [P(100, 110), P(500, 520), P(200, 205)].slice(0, joins.length + 1),
  joins,
  crf: 23,
  ...over,
});

/** The render with one source changed. */
const withSource = (joins: StoryJoin[], source: Partial<typeof SOURCE>, over: Partial<StoryRender> = {}) =>
  render(joins, { sources: [{ ...SOURCE, ...source }], ...over });

describe('storyDuration: the length the Cut Room shows for a project', () => {
  it('cuts and fades lay the pieces end to end', () => {
    expect(storyDuration([P(0, 10), P(50, 70), P(5, 10)], ['cut', 'cut'])).toBe(35);
    expect(storyDuration([P(0, 10), P(50, 70), P(5, 10)], ['fade', 'fade'])).toBe(35);
  });

  it('each crossfade overlaps the pieces by JOIN_SECONDS', () => {
    expect(storyDuration([P(0, 10), P(50, 70)], ['crossfade'])).toBe(30 - JOIN_SECONDS);
    expect(storyDuration([P(0, 10), P(50, 70), P(5, 10)], ['crossfade', 'fade'])).toBe(34.5);
    expect(storyDuration([P(0, 10), P(50, 70), P(5, 10)], ['crossfade', 'crossfade'])).toBe(34);
  });
});

describe('storyProblem', () => {
  it('accepts a project of one or more pieces with a join between each', () => {
    expect(storyProblem([P(0, 1)], [])).toBeNull();
    expect(storyProblem([P(0, 1), P(5, 6)], ['crossfade'])).toBeNull();
    expect(storyProblem([P(0, 1), P(5, 6), P(9, 10)], ['crossfade', 'crossfade'])).toBeNull();
  });

  it('refuses what ffmpeg could not make into the file the Cut Room shows', () => {
    expect(storyProblem([], [])).toMatch(/at least one clip/);
    expect(storyProblem([P(0, 10)], ['cut'])).toMatch(/needs 0 joins, not 1/);
    expect(storyProblem([P(0, 10), P(20, 30)], [])).toMatch(/needs 1 joins, not 0/);
    expect(storyProblem([P(0, 10), P(20, 30)], ['wipe' as StoryJoin])).toBe('Unknown join: wipe');
    expect(storyProblem([P(0, 10), P(30, 30)], ['cut'])).toMatch(/Piece 2 has no length/);
    expect(storyProblem([P(-1, 10), P(20, 30)], ['cut'])).toMatch(/Piece 1 has no length/);
    // A piece crossfaded on both sides gives up JOIN_SECONDS to each.
    expect(storyProblem([P(0, 10), P(20, 20.8), P(40, 50)], ['crossfade', 'crossfade'])).toMatch(/Piece 2 is too short for its crossfades/);
    expect(storyProblem([P(0, 10), P(20, 20.8), P(40, 50)], ['crossfade', 'cut'])).toBeNull();
  });
});

describe('mutesInPiece: a mute in the piece\'s own time', () => {
  it('keeps the part of each mute inside the piece, measured from its start, in order', () => {
    const mutes = [
      { startSeconds: 95, endSeconds: 102 },   // runs into the start
      { startSeconds: 108, endSeconds: 120 },  // runs past the end
      { startSeconds: 104, endSeconds: 105 },  // inside
      { startSeconds: 0, endSeconds: 50 },     // elsewhere
    ];
    expect(mutesInPiece(P(100, 110), mutes)).toEqual([[0, 2], [4, 5], [8, 10]]);
    expect(mutesInPiece(P(100, 110))).toEqual([]);
  });
});

describe('buildStoryArgs', () => {
  it('seeks each piece as its own input, so a piece hours in is not decoded from the start', () => {
    const args = buildStoryArgs(render(['cut', 'fade']));
    const inputs: string[][] = [];
    args.forEach((a, i) => { if (a === '-i') inputs.push(args.slice(i - 4, i + 2)); });
    expect(inputs).toEqual([
      ['-ss', '100.000', '-t', '10.000', '-i', '/v/stream.mp4'],
      ['-ss', '500.000', '-t', '20.000', '-i', '/v/stream.mp4'],
      ['-ss', '200.000', '-t', '5.000', '-i', '/v/stream.mp4'],
    ]);
    const graphAt = args.indexOf('-filter_complex');
    expect(args.slice(graphAt + 2)).toEqual([
      '-map', '[jv2]', '-map', '[ja2]',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-movflags', '+faststart', '/out/story.mp4',
    ]);
  });

  it('refuses a project storyProblem refuses, and a piece of a source it does not have', () => {
    expect(() => buildStoryArgs(render([], { pieces: [] }))).toThrow(/at least one clip/);
    expect(() => buildStoryArgs(render(['cut'], { pieces: [P(0, 10), { ...P(20, 30), source: 1 }] }))).toThrow(/Piece 2 names no source video/);
  });

  it('a one-clip project is its piece, re-encoded to exactly its length', () => {
    const args = buildStoryArgs(render([]));
    const graphAt = args.indexOf('-filter_complex');
    expect(args.slice(0, graphAt)).toEqual(['-y', '-ss', '100.000', '-t', '10.000', '-i', '/v/stream.mp4']);
    expect(args[graphAt + 1].split(';')).toEqual([
      '[0:v]setpts=PTS-STARTPTS,fps=30000/1001,trim=duration=10.000,setpts=PTS-STARTPTS,format=yuv420p,settb=AVTB[v0]',
      '[0:a]asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp,apad,atrim=duration=10.000,asetpts=PTS-STARTPTS[a0]',
    ]);
    expect(args.slice(graphAt + 2, graphAt + 6)).toEqual(['-map', '[v0]', '-map', '[a0]']);
  });

  it('a picture-only source maps no sound and encodes none', () => {
    const args = buildStoryArgs(withSource(['crossfade'], { hasAudio: false }));
    expect(args.filter((a) => a === '-map')).toHaveLength(1);
    expect(args).not.toContain('-c:a');
  });
});

describe('buildStoryFiltergraph', () => {
  const chains = (r: StoryRender) => buildStoryFiltergraph(r).graph.split(';');

  it('holds every piece to its length at the source frame rate, with one timebase for the joins', () => {
    const [v0, a0] = chains(render(['cut']));
    expect(v0).toBe('[0:v]setpts=PTS-STARTPTS,fps=30000/1001,trim=duration=10.000,setpts=PTS-STARTPTS,format=yuv420p,settb=AVTB[v0]');
    expect(a0).toBe('[0:a]asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp,apad,atrim=duration=10.000,asetpts=PTS-STARTPTS[a0]');
  });

  it('leaves the frame rate alone when it was not probed', () => {
    expect(chains(withSource(['cut'], { fps: undefined }))[0]).not.toContain('fps=');
  });

  it('cuts concatenate, two at a time, left to right', () => {
    const graph = chains(render(['cut', 'cut']));
    expect(graph.slice(-2)).toEqual([
      '[v0][a0][v1][a1]concat=n=2:v=1:a=1[jv1][ja1]',
      '[jv1][ja1][v2][a2]concat=n=2:v=1:a=1[jv2][ja2]',
    ]);
    expect(graph.join(';')).not.toMatch(/fade/);
  });

  it('a fade darkens and quiets the end of the piece before and the start of the piece after, and nothing else', () => {
    const graph = chains(render(['fade', 'cut']));
    expect(graph[0]).toContain(',fade=t=out:st=9.500:d=0.5,');
    expect(graph[1]).toContain(',afade=t=out:st=9.500:d=0.5[a0]');
    expect(graph[2]).toContain(',fade=t=in:st=0:d=0.5,settb');
    expect(graph[3]).toMatch(/afade=t=in:st=0:d=0\.5\[a1\]$/);
    // Piece 2 meets piece 3 with a cut, and the story's own ends never fade.
    expect(graph[0]).not.toContain('t=in');
    expect(graph[2]).not.toContain('t=out');
    expect(graph[4]).not.toContain('fade');
    expect(graph[5]).not.toContain('fade');
  });

  it('a crossfade overlaps at the length joined so far, and the next join counts the overlap', () => {
    const graph = chains(render(['crossfade', 'crossfade'], { pieces: [P(100, 110), P(500, 520), P(200, 205)] }));
    expect(graph.slice(-4)).toEqual([
      '[v0][v1]xfade=transition=fade:duration=0.5:offset=9.500[jv1]',
      '[a0][a1]acrossfade=d=0.5[ja1]',
      // 10 + 20 - 0.5 joined so far: the second crossfade starts 0.5 before that ends.
      '[jv1][v2]xfade=transition=fade:duration=0.5:offset=29.000[jv2]',
      '[ja1][a2]acrossfade=d=0.5[ja2]',
    ]);
  });

  it('mixes joins in one chain', () => {
    const { graph, video, audio } = buildStoryFiltergraph(render(['crossfade', 'fade']));
    expect(graph).toContain('[v0][v1]xfade=transition=fade:duration=0.5:offset=9.500[jv1]');
    expect(graph).toContain('[jv1][ja1][v2][a2]concat=n=2:v=1:a=1[jv2][ja2]');
    expect([video, audio]).toEqual(['jv2', 'ja2']);
  });

  it('silences the mutes inside each piece, in its own time', () => {
    const graph = chains(render(['cut'], {
      pieces: [
        { ...P(100, 110), muteSections: [{ startSeconds: 98, endSeconds: 101.5 }] },
        { ...P(500, 520), muteSections: [{ startSeconds: 515, endSeconds: 530 }] },
      ],
    }));
    expect(graph[1]).toContain(",volume=enable='between(t,0.000,1.500)':volume=0");
    expect(graph[3]).toContain(",volume=enable='between(t,15.000,20.000)':volume=0");
  });

  it('a picture-only source has no sound chain and concatenates picture only', () => {
    const { graph, audio } = buildStoryFiltergraph(withSource(['cut', 'crossfade'], { hasAudio: false }));
    expect(audio).toBeNull();
    expect(graph).not.toMatch(/:a\]|afade|acrossfade|asetpts/);
    expect(graph).toContain('[v0][v1]concat=n=2:v=1:a=0[jv1]');
    expect(graph).toContain('[jv1][v2]xfade=transition=fade:duration=0.5:offset=29.500[jv2]');
  });
});

describe('a project of clips from more than one video', () => {
  const OTHER = { path: '/v/other.mov', hasAudio: true, fps: '25', width: 1280, height: 720 };
  const mixed = (joins: StoryJoin[], other: Partial<typeof OTHER> = {}): StoryRender =>
    render(joins, { sources: [SOURCE, { ...OTHER, ...other }], pieces: [P(100, 110), { ...P(40, 60), source: 1 }, P(200, 205)].slice(0, joins.length + 1) });

  it('reads each piece from its own video', () => {
    const args = buildStoryArgs(mixed(['cut', 'cut']));
    expect(args.filter((_, i) => args[i - 1] === '-i')).toEqual(['/v/stream.mp4', '/v/other.mov', '/v/stream.mp4']);
  });

  it('fits every piece to the first video\'s size and frame rate, and its sound to 48 kHz stereo', () => {
    const [v0, a0, v1, a1] = buildStoryFiltergraph(mixed(['crossfade'])).graph.split(';');
    for (const [v, i] of [[v0, 0], [v1, 1]] as const) {
      expect(v).toBe(`[${i}:v]setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30000/1001,` +
        `trim=duration=${i ? '20.000' : '10.000'},setpts=PTS-STARTPTS,format=yuv420p,settb=AVTB[v${i}]`);
    }
    expect(a0).toContain('aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo');
    expect(a1).toContain('aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo');
  });

  it('gives a piece from a video with no sound silence for its length, so the file has sound throughout', () => {
    const r = mixed(['cut', 'fade'], { hasAudio: false });
    expect(storyHasAudio(r)).toBe(true);
    const args = buildStoryArgs(r);
    const at = args.indexOf('anullsrc=r=48000:cl=stereo');
    expect(args.slice(at - 5, at + 1)).toEqual(['-f', 'lavfi', '-t', '20.000', '-i', 'anullsrc=r=48000:cl=stereo']);
    const graph = buildStoryFiltergraph(r).graph;
    // Inputs 0-2 are the pieces; 3 is piece 2's silence.
    expect(graph).toContain('[3:a]asetpts=PTS-STARTPTS');
    expect(graph).not.toContain('[1:a]');
    expect(graph).toContain('[jv1][ja1][v2][a2]concat=n=2:v=1:a=1[jv2][ja2]');
  });

  it('has no sound only when none of its videos has any', () => {
    const r = render(['cut'], { sources: [{ ...SOURCE, hasAudio: false }, { ...OTHER, hasAudio: false }], pieces: [P(0, 5), { ...P(0, 5), source: 1 }] });
    expect(storyHasAudio(r)).toBe(false);
    expect(buildStoryArgs(r)).not.toContain('anullsrc=r=48000:cl=stereo');
  });

  it('runs as long as the Cut Room says, whichever videos the pieces are from', () => {
    expect(storyDuration(mixed(['crossfade', 'cut']).pieces, ['crossfade', 'cut'])).toBe(34.5);
  });
});
