import { sameExportInFlight } from './duplicate-export';

const story = (name: string) => ({ type: 'export-story', options: { name, pieces: [{ startTime: 1, endTime: 2 }], joins: [] } }) as any;
const queued = (status: string, tasks: any[], videoId = 'v1') => ({ id: `${status}-${tasks.length}`, status, videoId, tasks }) as any;

describe('sameExportInFlight', () => {
  it('finds the same export still queued or running', () => {
    const first = queued('pending', [story('A')]);
    expect(sameExportInFlight({ videoId: 'v1', tasks: [story('A')] }, [first])).toBe(first);
    const running = queued('processing', [story('A')]);
    expect(sameExportInFlight({ videoId: 'v1', tasks: [story('A')] }, [running])).toBe(running);
  });

  it('lets a re-export through once the first has finished, failed or been cancelled', () => {
    for (const status of ['completed', 'failed', 'cancelled', 'paused']) {
      expect(sameExportInFlight({ videoId: 'v1', tasks: [story('A')] }, [queued(status, [story('A')])])).toBeUndefined();
    }
  });

  it('a changed project, another video, or a non-export job is never a duplicate', () => {
    const first = queued('pending', [story('A')]);
    expect(sameExportInFlight({ videoId: 'v1', tasks: [story('B')] }, [first])).toBeUndefined();
    expect(sameExportInFlight({ videoId: 'v2', tasks: [story('A')] }, [first])).toBeUndefined();
    const download = { type: 'download', options: { url: 'u' } } as any;
    expect(sameExportInFlight({ videoId: 'v1', tasks: [download] }, [queued('pending', [download])])).toBeUndefined();
  });
});
