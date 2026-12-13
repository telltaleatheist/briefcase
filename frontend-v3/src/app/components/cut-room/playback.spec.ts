import { CutProject, ProjectClip, layoutProject } from './cut-room-model';
import { carryPlayhead, clipIndexAt, loadPlayThrough, nextClipIndex, playStartTime, savePlayThrough } from './playback';

const clip = (id: string, start: number, end: number): ProjectClip =>
  ({ id, videoId: 'v', sectionId: id, in: start, out: end, text: id, category: 'hate', boxStart: start, boxEnd: end, join: 'fade' });

describe('Cut Room playback', () => {
  // A project of four clips: a (0-10), b (10-20), c (20-30), d (30-40).
  const project: CutProject = { id: 'p', name: 'P', named: true, clips: [clip('a', 0, 10), clip('b', 100, 110), clip('c', 200, 210), clip('d', 300, 310)], connected: [] };
  const layout = layoutProject(project);
  const ids = (from: number, playThrough: boolean) => {
    const out = [layout.clips[from].clip.id];
    for (let i = nextClipIndex(layout, from, playThrough); i >= 0; i = nextClipIndex(layout, i, playThrough)) out.push(layout.clips[i].clip.id);
    return out;
  };

  it('finds the clip under the playhead, the last one at the very end', () => {
    expect(clipIndexAt(layout, 0)).toBe(0);
    expect(clipIndexAt(layout, 10)).toBe(1);
    expect(clipIndexAt(layout, 39.9)).toBe(3);
    expect(clipIndexAt(layout, 40)).toBe(3);
    expect(clipIndexAt(layoutProject(null), 0)).toBe(-1);
  });

  it('with Play through off, the clip under the playhead plays alone', () => {
    expect(ids(0, false)).toEqual(['a']);
    expect(ids(2, false)).toEqual(['c']);
  });

  it('with Play through on, on through the joins to the end of the project', () => {
    expect(ids(0, true)).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(2, true)).toEqual(['c', 'd']);
    expect(nextClipIndex(layout, 3, true)).toBe(-1);
  });

  describe('where Play starts', () => {
    it('at the playhead, wherever it is', () => {
      expect(playStartTime(layout, 4, false)).toBe(4);
      expect(playStartTime(layout, 4, true)).toBe(4);
      expect(playStartTime(layout, 25, true)).toBe(25);
    });

    it('off: at the end of a clip, from that clip\'s start', () => {
      expect(playStartTime(layout, 29.99, false)).toBe(20);
      expect(playStartTime(layout, 40, false)).toBe(30);
    });

    it('on: only the end of the project goes back, to its start', () => {
      expect(playStartTime(layout, 29.99, true)).toBe(29.99);
      expect(playStartTime(layout, 40, true)).toBe(0);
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

  describe('carrying the playhead across a trim', () => {
    // b trimmed at its start by 4 s (104-110): c and d now sit 4 s earlier.
    const trimmed = layoutProject({ ...project, clips: project.clips.map(c => (c.id === 'b' ? { ...c, in: 104 } : c)) });

    it('keeps the same moment: the same clip, the same source second, where it now sits', () => {
      expect(carryPlayhead(layout, trimmed, 25)).toEqual({ time: 21, index: 2, cut: false });
      expect(carryPlayhead(layout, trimmed, 17)).toEqual({ time: 13, index: 1, cut: false });
      expect(carryPlayhead(layout, trimmed, 5)).toEqual({ time: 5, index: 0, cut: false });
    });

    it('a moment trimmed away goes to the nearest of what is left of its clip', () => {
      expect(carryPlayhead(layout, trimmed, 12)).toEqual({ time: 10, index: 1, cut: true });
      const shortened = layoutProject({ ...project, clips: project.clips.map(c => (c.id === 'b' ? { ...c, out: 105 } : c)) });
      expect(carryPlayhead(layout, shortened, 18)).toEqual({ time: 15, index: 1, cut: true });
    });

    it('null when the clip is gone', () => {
      const without = layoutProject({ ...project, clips: project.clips.filter(c => c.id !== 'c') });
      expect(carryPlayhead(layout, without, 25)).toBeNull();
    });
  });
});
