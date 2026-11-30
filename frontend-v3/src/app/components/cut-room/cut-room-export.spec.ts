import { buildExportJobs, exportProblem, mutesWithin } from './cut-room-export';
import { CutProject, ProjectClip } from './cut-room-model';

const clip = (id: string, videoId: string, start: number, end: number, join: ProjectClip['join'] = null, category = 'hate'): ProjectClip =>
  ({ id, videoId, sectionId: `s-${id}`, in: start, out: end, text: `Text ${id}`, category, boxStart: start, boxEnd: end, join });

describe('Cut Room export jobs', () => {
  const cold: CutProject = { id: 'p1', name: 'Cold open', clips: [clip('a', 'v1', 95, 200), clip('b', 'v2', 500, 560, 'crossfade', 'conspiracy'), clip('c', 'v1', 900, 960, 'cut')] };
  const short: CutProject = { id: 'p2', name: 'Short', clips: [clip('d', 'v1', 10, 40, null, 'misinformation')] };
  const empty: CutProject = { id: 'p3', name: 'Empty', clips: [] };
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

  it('says why an empty project can\'t be exported', () => {
    expect(exportProblem(empty)).toContain('"Empty" is empty');
    expect(exportProblem(short)).toBeNull();
  });

  it('mutesWithin keeps only the mutes touching the clip', () => {
    expect(mutesWithin(mutes['v1'], { in: 155, out: 2005 })).toEqual(mutes['v1']);
    expect(mutesWithin(mutes['v1'], { in: 160, out: 2000 })).toEqual([]);
  });
});
