import { buildExportJobs, mutesWithin } from './cut-room-export';
import { EMPTY_CUT_ROOM, appendClip, clipFromSection, piecesOf, makeStory, renameStory, setJoin, trimClip } from './cut-room-model';

const DUR = 10000;
const clip = (id: string, start: number, end: number, category = 'hate') =>
  clipFromSection({ id, startTime: start, endTime: end, description: `Text ${id}`, category }, DUR);

describe('Cut Room export jobs', () => {
  const state = (() => {
    let s = [clip('a', 100, 200), clip('b', 500, 560, 'conspiracy'), clip('c', 900, 960)].reduce(appendClip, EMPTY_CUT_ROOM);
    s = trimClip(s, 'a', 'in', 95, DUR);
    s = renameStory(makeStory(s, ['b', 'c'], 's1'), 's1', 'Voting machines');
    return setJoin(s, 'c', 'crossfade');
  })();

  it('one job per Files row, in order: a loose clip is export-clip with its trimmed range, a stream copy', () => {
    const jobs = buildExportJobs(piecesOf(state), { videoId: 'v1', libraryId: 'lib1', muteSections: [] });
    expect(jobs.length).toBe(2);
    expect(jobs[0].displayName).toBe('Text a');
    expect(jobs.every(j => j.libraryId === 'lib1' && j.videoId === 'v1')).toBeTrue();
    expect(jobs[0].tasks).toEqual([{
      type: 'export-clip',
      options: jasmine.objectContaining({ videoId: 'v1', startTime: 95, endTime: 200, title: 'Text a', category: 'hate', reEncode: false, muteSections: undefined }),
    }]);
  });

  it('a story is one export-story with its pieces and joins, named after the story', () => {
    const jobs = buildExportJobs(piecesOf(state), { videoId: 'v1', libraryId: 'lib1', muteSections: [] });
    expect(jobs[1].displayName).toBe('Voting machines');
    expect(jobs[1].tasks[0].type).toBe('export-story');
    expect(jobs[1].tasks[0].options).toEqual(jasmine.objectContaining({
      name: 'Voting machines',
      category: 'conspiracy',
      pieces: [{ startTime: 500, endTime: 560 }, { startTime: 900, endTime: 960 }],
      joins: ['crossfade'],
    }));
  });

  it('passes only the mute sections a file overlaps, and a muted loose clip re-encodes', () => {
    const mutes = [{ startSeconds: 150, endSeconds: 152 }, { startSeconds: 930, endSeconds: 931 }, { startSeconds: 3000, endSeconds: 3001 }];
    const jobs = buildExportJobs(piecesOf(state), { videoId: 'v1', libraryId: 'lib1', muteSections: mutes });
    expect(jobs[0].tasks[0].options).toEqual(jasmine.objectContaining({ reEncode: true, quality: 'medium', muteSections: [mutes[0]] }));
    expect(jobs[1].tasks[0].options['muteSections']).toEqual([mutes[1]]);
  });

  it('a mute touching a clip edge does not count as overlapping', () => {
    expect(mutesWithin([{ startSeconds: 200, endSeconds: 210 }], [{ in: 100, out: 200 }])).toEqual([]);
  });
});
