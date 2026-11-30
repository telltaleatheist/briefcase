import { describe, expect, it } from '@jest/globals';
import {
  JOIN_SECONDS,
  buildStoryArgs,
  buildStoryFiltergraph,
  mutesInPiece,
  storyDuration,
  storyProblem,
  type StoryJoin,
  type StoryRender,
} from './story-filtergraph';

const P = (startTime: number, endTime: number) => ({ startTime, endTime });

const render = (joins: StoryJoin[], over: Partial<StoryRender> = {}): StoryRender => ({
  sourcePath: '/v/stream.mp4',
  outputPath: '/out/story.mp4',
  pieces: [P(100, 110), P(500, 520), P(200, 205)].slice(0, joins.length + 1),
  joins,
  hasAudio: true,
  fps: '30000/1001',
  crf: 23,
  ...over,
});

describe('storyDuration: the length the Files list shows', () => {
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
  it('accepts a story of two or more pieces with a join between each', () => {
    expect(storyProblem([P(0, 1), P(5, 6)], ['crossfade'])).toBeNull();
    expect(storyProblem([P(0, 1), P(5, 6), P(9, 10)], ['crossfade', 'crossfade'])).toBeNull();
  });

  it('refuses what ffmpeg could not make into the file the Cut Room shows', () => {
    expect(storyProblem([P(0, 10)], [])).toMatch(/at least two pieces/);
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

  it('refuses a story storyProblem refuses', () => {
    expect(() => buildStoryArgs(render([], { pieces: [P(0, 10)] }))).toThrow(/at least two pieces/);
  });

  it('a picture-only source maps no sound and encodes none', () => {
    const args = buildStoryArgs(render(['crossfade'], { hasAudio: false }));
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
    expect(chains(render(['cut'], { fps: undefined }))[0]).not.toContain('fps=');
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
    const graph = chains(render(['cut'], { muteSections: [{ startSeconds: 98, endSeconds: 101.5 }, { startSeconds: 515, endSeconds: 530 }] }));
    expect(graph[1]).toContain(",volume=enable='between(t,0.000,1.500)':volume=0");
    expect(graph[3]).toContain(",volume=enable='between(t,15.000,20.000)':volume=0");
  });

  it('a picture-only source has no sound chain and concatenates picture only', () => {
    const { graph, audio } = buildStoryFiltergraph(render(['cut', 'crossfade'], { hasAudio: false }));
    expect(audio).toBeNull();
    expect(graph).not.toMatch(/:a\]|afade|acrossfade|asetpts/);
    expect(graph).toContain('[v0][v1]concat=n=2:v=1:a=0[jv1]');
    expect(graph).toContain('[jv1][v2]xfade=transition=fade:duration=0.5:offset=29.500[jv2]');
  });
});
