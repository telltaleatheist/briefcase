import { followScroll, followsAfter } from './follow';

describe('the timeline following the playhead', () => {
  it('stops when the user moves the view, and follows again on play or a seek', () => {
    expect(followsAfter('view')).toBeFalse();
    expect(followsAfter('play')).toBeTrue();
    expect(followsAfter('seek')).toBeTrue();
  });

  it('pages on only while following, when the playhead nears the right edge or is behind the view', () => {
    // A 100 s view from 0.
    expect(followScroll(true, 50, 0, 100)).toBeNull();
    expect(followScroll(true, 95, 0, 100)).toBe(85);
    expect(followScroll(true, 10, 40, 100)).toBe(0);
    // Not following: the view stays where the user put it, wherever the playhead is.
    expect(followScroll(false, 95, 0, 100)).toBeNull();
    expect(followScroll(false, 500, 0, 100)).toBeNull();
    expect(followScroll(true, 50, 0, 0)).toBeNull();
  });
});
