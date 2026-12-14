import { buildExportJobs, exportOverlays, exportProblem, mutesWithin } from './cut-room-export';
import { ConnectedClip, CutProject, ProjectClip } from './cut-room-model';

const clip = (id: string, videoId: string, start: number, end: number, join: ProjectClip['join'] = null, category = 'hate'): ProjectClip =>
  ({ id, videoId, sectionId: `s-${id}`, in: start, out: end, text: `Text ${id}`, category, boxStart: start, boxEnd: end, join });

describe('Cut Room export jobs', () => {
  const cold: CutProject = { id: 'p1', name: 'Cold open', named: true, clips: [clip('a', 'v1', 95, 200), clip('b', 'v2', 500, 560, 'crossfade', 'conspiracy'), clip('c', 'v1', 900, 960, 'cut')], connected: [] };
  const short: CutProject = { id: 'p2', name: 'Short', named: true, clips: [clip('d', 'v1', 10, 40, null, 'misinformation')], connected: [] };
  const empty: CutProject = { id: 'p3', name: 'Empty', named: true, clips: [], connected: [] };
  const mutes: Record<string, Array<{ startSeconds: number; endSeconds: number }>> = {
    v1: [{ startSeconds: 150, endSeconds: 160 }, { startSeconds: 2000, endSeconds: 2010 }],
    v2: [{ startSeconds: 550, endSeconds: 600 }],
  };
  const ctx = { videoId: 'v1', libraryId: 'lib1', mutesOf: (id: string) => mutes[id] ?? [] };

  it('one export-story job per project, in order, imported as a clip of the Cut Room\'s video, empty ones left out', () => {
    const jobs = buildExportJobs([cold, empty, short], ctx);
    expect(jobs.map(j => j.displayName)).toEqual(['Cold open', 'Short']);
    expect(jobs.every(j => j.libraryId === 'lib1' && j.videoId === 'v1' && j.tasks.length === 1 && j.tasks[0].type === 'export-story')).toBeTrue();
  });

  it('each clip is a piece of its own video, with that video\'s mutes, and the joins between them', () => {
    const [job] = buildExportJobs([cold], ctx);
    expect(job.tasks[0].options).toEqual({
      videoId: 'v1',
      projectId: 'p1',
      name: 'Cold open',
      category: 'hate',
      pieces: [
        { videoId: 'v1', startTime: 95, endTime: 200, muteSections: [{ startSeconds: 150, endSeconds: 160 }] },
        { videoId: 'v2', startTime: 500, endTime: 560, muteSections: [{ startSeconds: 550, endSeconds: 600 }] },
        { videoId: 'v1', startTime: 900, endTime: 960 },
      ],
      joins: ['crossfade', 'cut'],
      quality: 'medium',
    });
  });

  it('a one-clip project is one piece and no joins', () => {
    const [job] = buildExportJobs([short], ctx);
    expect(job.tasks[0].options['pieces']).toEqual([{ videoId: 'v1', startTime: 10, endTime: 40 }]);
    expect(job.tasks[0].options['joins']).toEqual([]);
  });

  it('keeping the earlier export is asked for only when chosen', () => {
    const keep = buildExportJobs([short], { ...ctx, keepPrevious: true });
    expect((keep[0].tasks[0].options as { keepPrevious?: boolean }).keepPrevious).toBe(true);
    expect('keepPrevious' in buildExportJobs([short], ctx)[0].tasks[0].options).toBe(false);
  });

  it('sends each clip\'s framing, the project\'s shape, and replace-the-video only for the project chosen', () => {
    const framed: CutProject = { ...short, shape: '9:16', clips: [{ ...short.clips[0], framing: { zoom: 2.4, x: 0, y: -0.18 } }] };
    const [job] = buildExportJobs([framed], { ...ctx, replaceSourceProjectId: 'p2' });
    const opts = job.tasks[0].options as Record<string, unknown>;
    expect(opts['pieces']).toEqual([{ videoId: 'v1', startTime: 10, endTime: 40, framing: { zoom: 2.4, x: 0, y: -0.18 } }]);
    expect(opts['shape']).toBeCloseTo(9 / 16);
    expect(opts['replaceSource']).toBe(true);
    const other = buildExportJobs([cold], { ...ctx, replaceSourceProjectId: 'p2' })[0].tasks[0].options;
    expect('replaceSource' in other || 'shape' in other).toBe(false);
  });

  it('says why an empty project can\'t be exported', () => {
    expect(exportProblem(empty)).toContain('"Empty" is empty');
    expect(exportProblem(short)).toBeNull();
  });

  it('mutesWithin keeps only the mutes touching the clip', () => {
    expect(mutesWithin(mutes['v1'], { in: 155, out: 2005 })).toEqual(mutes['v1']);
    expect(mutesWithin(mutes['v1'], { in: 160, out: 2000 })).toEqual([]);
  });

  describe('connected clips', () => {
    const lane = (id: string, videoId: string, start: number, end: number, anchorId: string, l: number, offset: number): ConnectedClip =>
      ({ id, videoId, sectionId: `s-${id}`, in: start, out: end, text: `Text ${id}`, category: 'hate', boxStart: start, boxEnd: end, lane: l, anchorId, offset });
    // a: 0-105, b: 105-165 (crossfade into it: 0.5 s earlier in the file), c: 165-225.
    const withLanes: CutProject = {
      ...cold,
      connected: [lane('k1', 'v2', 10, 20, 'a', 1, 5), lane('k2', 'v1', 140, 300, 'b', -1, 2), lane('k3', 'v2', 0, 100, 'c', 2, 30)],
    };

    it('start where their anchors start in the file, less the crossfades before, with their mutes', () => {
      expect(exportOverlays(withLanes, ctx.mutesOf)).toEqual([
        { videoId: 'v2', startTime: 10, endTime: 20, at: 5, lane: 1 },
        { videoId: 'v1', startTime: 140, endTime: 300, at: 106.5, lane: -1, muteSections: [{ startSeconds: 150, endSeconds: 160 }] },
        // Hangs past the end: the export cuts it off there.
        { videoId: 'v2', startTime: 0, endTime: 100, at: 194.5, lane: 2 },
      ]);
    });

    it('go with the job as overlays; a project without any sends none', () => {
      const [job] = buildExportJobs([withLanes], ctx);
      expect((job.tasks[0].options['overlays'] as unknown[]).length).toBe(3);
      expect('overlays' in buildExportJobs([cold], ctx)[0].tasks[0].options).toBeFalse();
    });
  });
});
