import { SNAP_THRESHOLD_PX, loadSnapToWords, saveSnapToWords, snapActive, snapEdge, wordTimesOf, wordsInView } from './word-snap';
import { readyWords, snapUnavailableReason } from './word-snap.service';

/** Snap to words: which boundary a dragged edge lands on, and when it doesn't. */
describe('word snap', () => {
  // "the vote was close" — a gap before "close", and "was" ends where "close" starts.
  const words = wordTimesOf([
    [10.0, 10.2, 'the'],
    [10.3, 10.7, 'vote'],
    [10.8, 11.0, 'was'],
    [11.0, 11.6, 'close'],
  ]);

  it('a start edge goes to the nearest word start, an end edge to the nearest word end', () => {
    // 100 px a second: 8 px is 0.08 s.
    expect(snapEdge(10.33, 'start', words, 100)).toEqual({ time: 10.3, snapped: true });
    expect(snapEdge(10.66, 'end', words, 100)).toEqual({ time: 10.7, snapped: true });
    // Near a word end, a start edge doesn't take it: only starts count for a start.
    expect(snapEdge(10.22, 'start', words, 100)).toEqual({ time: 10.22, snapped: false });
  });

  it('between two boundaries, the nearer wins', () => {
    expect(snapEdge(10.96, 'start', words, 1000, 100)).toEqual({ time: 11.0, snapped: true });
    expect(snapEdge(10.84, 'start', words, 1000, 100)).toEqual({ time: 10.8, snapped: true });
  });

  it('only within the threshold, in pixels at the current zoom', () => {
    // 0.07 s from 10.3: 7 px at 100 px/s snaps, 14 px at 200 px/s does not.
    expect(snapEdge(10.37, 'start', words, 100).snapped).toBe(true);
    expect(snapEdge(10.37, 'start', words, 200)).toEqual({ time: 10.37, snapped: false });
    expect(SNAP_THRESHOLD_PX).toBe(8);
    // Exactly on the threshold still snaps (0.25 s at 32 px/s is 8 px, exactly).
    expect(snapEdge(10.25, 'start', wordTimesOf([[10, 10.5, 'a']]), 32)).toEqual({ time: 10, snapped: true });
  });

  it('before the first word and after the last, the end ones', () => {
    expect(snapEdge(9.95, 'start', words, 100)).toEqual({ time: 10.0, snapped: true });
    expect(snapEdge(11.65, 'end', words, 100)).toEqual({ time: 11.6, snapped: true });
  });

  it('no words, or no layout: the edge stays where it is', () => {
    expect(snapEdge(10.31, 'start', null, 100)).toEqual({ time: 10.31, snapped: false });
    expect(snapEdge(10.31, 'start', wordTimesOf([]), 100)).toEqual({ time: 10.31, snapped: false });
    expect(snapEdge(10.31, 'start', words, 0)).toEqual({ time: 10.31, snapped: false });
  });

  it('⌥ held inverts the toggle for the drag', () => {
    expect(snapActive(true, false)).toBe(true);
    expect(snapActive(true, true)).toBe(false);
    expect(snapActive(false, false)).toBe(false);
    expect(snapActive(false, true)).toBe(true);
  });

  it('the words in a window, for marking them at deep zoom', () => {
    expect(wordsInView(words, 10.25, 10.85)).toEqual([1, 3]);
    expect(wordsInView(words, 10.1, 10.15)).toEqual([0, 1]);
    expect(wordsInView(words, 12, 13)).toEqual([4, 4]);
  });

  it('the toggle is remembered, off until turned on', () => {
    const key = 'briefcase-snap-to-words';
    const before = localStorage.getItem(key);
    try {
      localStorage.removeItem(key);
      expect(loadSnapToWords()).toBe(false);
      saveSnapToWords(true);
      expect(localStorage.getItem(key)).toBe('true');
      expect(loadSnapToWords()).toBe(true);
      saveSnapToWords(false);
      expect(loadSnapToWords()).toBe(false);
    } finally {
      if (before === null) localStorage.removeItem(key);
      else localStorage.setItem(key, before);
    }
  });

  it('says why snapping is not available, and how to get the words', () => {
    expect(snapUnavailableReason({ status: 'ready', words, fps: 25 })).toBeNull();
    expect(readyWords({ status: 'ready', words, fps: 25 })).toBe(words);
    expect(snapUnavailableReason({ status: 'none', hasTranscript: true, fps: null })).toContain('Align words');
    expect(snapUnavailableReason({ status: 'none', hasTranscript: false, fps: null })).toContain('no transcript');
    expect(readyWords({ status: 'none', hasTranscript: true, fps: null })).toBeNull();
    expect(snapUnavailableReason({ status: 'loading' })).toBeTruthy();
  });
});
