import { TimelineSection } from '../../../models/video-editor.model';
import { bandOf, splitBands, stackRows } from './timeline-bands';

const section = (id: string, startTime: number, endTime: number, source: 'ai' | 'user'): TimelineSection => ({
  id, startTime, endTime, source, category: source === 'ai' ? 'hate' : 'custom', description: id, color: '#dc2626',
});

describe('timeline bands', () => {
  describe('which band a section goes in', () => {
    it("the analysis's sections are highlights, custom markers are markers", () => {
      expect(bandOf({ source: 'ai' })).toBe('highlights');
      expect(bandOf({ source: 'user' })).toBe('markers');
    });

    it('goes by where the row is stored, not by its category', () => {
      // A marker Ask applied is a custom marker filed under 'custom'; a hand-made one under
      // 'marker', or under a flag category the user picked. An AI row could be any category.
      const markerUnderFlagCategory = { ...section('m', 0, 5, 'user'), category: 'hate' };
      const aiUnderCustom = { ...section('a', 0, 5, 'ai'), category: 'custom' };
      expect(bandOf(markerUnderFlagCategory)).toBe('markers');
      expect(bandOf(aiUnderCustom)).toBe('highlights');
    });

    it('splits a mixed list, keeping each band in the order given', () => {
      const list = [section('a1', 0, 5, 'ai'), section('m1', 1, 2, 'user'), section('a2', 6, 9, 'ai'), section('m2', 3, 4, 'user')];
      const bands = splitBands(list);
      expect(bands.highlights.map(s => s.id)).toEqual(['a1', 'a2']);
      expect(bands.markers.map(s => s.id)).toEqual(['m1', 'm2']);
    });

    it('an empty list gives two empty bands', () => {
      expect(splitBands([])).toEqual({ highlights: [], markers: [] });
    });
  });

  describe('stacking overlaps into sub-rows', () => {
    const rows = (items: Array<[string, number, number]>) => {
      const s = stackRows(items.map(([id, startTime, endTime]) => ({ id, startTime, endTime })));
      return { rows: s.rows, of: Object.fromEntries([...s.rowOf]) };
    };

    it('items apart from each other share the top row', () => {
      expect(rows([['a', 0, 10], ['b', 20, 30], ['c', 40, 50]])).toEqual({ rows: 1, of: { a: 0, b: 0, c: 0 } });
    });

    it('items that only touch share a row', () => {
      expect(rows([['a', 0, 10], ['b', 10, 20]])).toEqual({ rows: 1, of: { a: 0, b: 0 } });
    });

    it('an overlapping item drops to the next row', () => {
      expect(rows([['a', 10, 22], ['b', 15, 30]])).toEqual({ rows: 2, of: { a: 0, b: 1 } });
    });

    it('a later item goes back up to the first row that is free again', () => {
      // a 10-22 and b 15-30 overlap; c 25-40 overlaps b but not a, so it takes a's row.
      expect(rows([['a', 10, 22], ['b', 15, 30], ['c', 25, 40]])).toEqual({ rows: 2, of: { a: 0, b: 1, c: 0 } });
    });

    it('is as tall as the most items overlapping at one moment', () => {
      expect(rows([['a', 0, 100], ['b', 10, 20], ['c', 15, 25], ['d', 30, 40]]).rows).toBe(3);
    });

    it('does not depend on the order it is given', () => {
      const forward = rows([['a', 10, 22], ['b', 15, 30], ['c', 25, 40]]);
      const backward = rows([['c', 25, 40], ['b', 15, 30], ['a', 10, 22]]);
      expect(backward).toEqual(forward);
    });

    it('of two that start together, the longer takes the higher row', () => {
      expect(rows([['short', 5, 8], ['long', 5, 50]]).of).toEqual({ long: 0, short: 1 });
    });

    it('an empty band has no rows', () => {
      expect(rows([])).toEqual({ rows: 0, of: {} });
    });
  });
});
