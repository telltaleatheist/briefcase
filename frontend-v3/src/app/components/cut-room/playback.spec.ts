import { EMPTY_CUT_ROOM, appendClip, clipFromSection, layoutTimeline, makeStory } from './cut-room-model';
import { clipIndexAt, loadPlayThrough, nextClipIndex, playStartTime, savePlayThrough } from './playback';

const clip = (id: string, start: number, end: number) =>
  clipFromSection({ id, startTime: start, endTime: end, description: id, category: 'hate' }, 1000);

describe('Cut Room playback', () => {
  // Loose a (0-10), merged [b c] (10-20, 20-30), merged [d e] (30-40, 40-50), loose f (50-60).
  const clips = [clip('a', 0, 10), clip('b', 100, 110), clip('c', 200, 210), clip('d', 300, 310), clip('e', 400, 410), clip('f', 500, 510)];
  const state = makeStory(makeStory(clips.reduce(appendClip, EMPTY_CUT_ROOM), ['b', 'c'], 's1'), ['d', 'e'], 's2');
  const layout = layoutTimeline(state);
  const ids = (from: number, playThrough: boolean) => {
    const out = [layout.clips[from].clip.sectionId];
    for (let i = nextClipIndex(layout, from, playThrough); i >= 0; i = nextClipIndex(layout, i, playThrough)) out.push(layout.clips[i].clip.sectionId);
    return out;
  };

  it('finds the clip under the playhead, the last one at the very end', () => {
    expect(clipIndexAt(layout, 0)).toBe(0);
    expect(clipIndexAt(layout, 10)).toBe(1);
    expect(clipIndexAt(layout, 59.9)).toBe(5);
    expect(clipIndexAt(layout, 60)).toBe(5);
    expect(clipIndexAt(layoutTimeline(EMPTY_CUT_ROOM), 0)).toBe(-1);
  });

  describe('with Play through off', () => {
    it('a loose clip plays alone', () => {
      expect(ids(0, false)).toEqual(['a']);
      expect(ids(5, false)).toEqual(['f']);
    });

    it('a merged group plays to its end through its joins, and stops there', () => {
      expect(ids(1, false)).toEqual(['b', 'c']);
      expect(ids(3, false)).toEqual(['d', 'e']);
    });
  });

  describe('with Play through on', () => {
    it('runs on in timeline order, across loose clips and merged groups, to the end of the timeline', () => {
      expect(ids(0, true)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    });

    it('from the middle of a merged group, on into what follows it', () => {
      expect(ids(2, true)).toEqual(['c', 'd', 'e', 'f']);
    });

    it('stops after the last clip', () => {
      expect(nextClipIndex(layout, 5, true)).toBe(-1);
    });
  });

  describe('where Play starts', () => {
    it('at the playhead, wherever it is on the timeline', () => {
      expect(playStartTime(layout, 4, false)).toBe(4);
      expect(playStartTime(layout, 4, true)).toBe(4);
      expect(playStartTime(layout, 25, true)).toBe(25);
    });

    it('off: at the end of a piece, from that piece\'s start', () => {
      expect(playStartTime(layout, 29.99, false)).toBe(10);
      expect(playStartTime(layout, 60, false)).toBe(50);
    });

    it('on: only the end of the timeline goes back, to its start', () => {
      expect(playStartTime(layout, 29.99, true)).toBe(29.99);
      expect(playStartTime(layout, 60, true)).toBe(0);
    });
  });

  describe('the toggle', () => {
    afterEach(() => localStorage.removeItem('briefcase-cut-room-play-through'));

    it('is off until it is turned on, and remembered', () => {
      localStorage.removeItem('briefcase-cut-room-play-through');
      expect(loadPlayThrough()).toBe(false);
      savePlayThrough(true);
      expect(loadPlayThrough()).toBe(true);
      savePlayThrough(false);
      expect(loadPlayThrough()).toBe(false);
    });
  });
});
