import { CutProject, ProjectClip, layoutProject, setJoins } from './cut-room-model';
import { previewLookAt } from './preview-look';

const clip = (id: string, start: number, end: number): ProjectClip =>
  ({ id, videoId: 'v', sectionId: id, in: start, out: end, text: id, category: 'hate', boxStart: start, boxEnd: end, join: null });

describe('Cut Room preview look', () => {
  // a (0-10), b (10-20) after a fade, c (20-30) after a cut.
  const project: CutProject = { id: 'p', name: 'P', named: true, clips: [clip('a', 0, 10), { ...clip('b', 100, 110), join: 'fade' }, { ...clip('c', 200, 210), join: 'cut' }], connected: [] };
  const layout = layoutProject(project);

  it('plays normally away from a join', () => {
    expect(previewLookAt(layout, 5)).toEqual({ black: 0, gain: 1 });
  });

  it('a fade to black goes fully black, silent, at the seam and back over 0.5 s each side', () => {
    expect(previewLookAt(layout, 9.75).black).toBeCloseTo(0.5, 5);
    expect(previewLookAt(layout, 10)).toEqual({ black: 1, gain: 0 });
    expect(previewLookAt(layout, 10.25).black).toBeCloseTo(0.5, 5);
    expect(previewLookAt(layout, 10.6)).toEqual({ black: 0, gain: 1 });
  });

  it('a cut is a cut, and a crossfade is a short dip', () => {
    expect(previewLookAt(layout, 19.9)).toEqual({ black: 0, gain: 1 });
    expect(previewLookAt(layout, 20.05)).toEqual({ black: 0, gain: 1 });
    const x = previewLookAt(layoutProject(setJoins(project, ['c'], 'crossfade')), 20);
    expect(x.black).toBeGreaterThan(0);
    expect(x.black).toBeLessThan(0.5);
  });

  it('the project\'s own ends never fade', () => {
    expect(previewLookAt(layout, 0)).toEqual({ black: 0, gain: 1 });
    expect(previewLookAt(layout, 29.9)).toEqual({ black: 0, gain: 1 });
  });
});
