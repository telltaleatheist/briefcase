import { EMPTY_CUT_ROOM, appendClip, clipFromSection, layoutTimeline, makeStory, setJoin } from './cut-room-model';
import { previewLookAt } from './preview-look';

const clip = (id: string, start: number, end: number) =>
  clipFromSection({ id, startTime: start, endTime: end, description: id, category: 'hate' }, 1000);

describe('Cut Room preview look', () => {
  // [a b] story with a fade (a: 0-10, b: 10-20), then loose c (20-30).
  const state = makeStory([clip('a', 0, 10), clip('b', 100, 110), clip('c', 200, 210)].reduce(appendClip, EMPTY_CUT_ROOM), ['a', 'b'], 's');
  const layout = layoutTimeline(state);

  it('plays normally away from a join', () => {
    expect(previewLookAt(layout, 5)).toEqual({ black: 0, gain: 1 });
  });

  it('a fade to black goes fully black, silent, at the seam and back over 0.5 s each side', () => {
    expect(previewLookAt(layout, 9.75).black).toBeCloseTo(0.5, 5);
    expect(previewLookAt(layout, 10)).toEqual({ black: 1, gain: 0 });
    expect(previewLookAt(layout, 10.25).black).toBeCloseTo(0.5, 5);
    expect(previewLookAt(layout, 10.6)).toEqual({ black: 0, gain: 1 });
  });

  it('two files never fade into each other', () => {
    expect(previewLookAt(layout, 19.9)).toEqual({ black: 0, gain: 1 });
    expect(previewLookAt(layout, 20.05)).toEqual({ black: 0, gain: 1 });
  });

  it('a cut is a cut, and a crossfade is a short dip', () => {
    expect(previewLookAt(layoutTimeline(setJoin(state, 'b', 'cut')), 10)).toEqual({ black: 0, gain: 1 });
    const x = previewLookAt(layoutTimeline(setJoin(state, 'b', 'crossfade')), 10);
    expect(x.black).toBeGreaterThan(0);
    expect(x.black).toBeLessThan(0.5);
  });
});
