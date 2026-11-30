import { TimelineSection } from '../../../models/video-editor.model';
import { CLIP_LABEL_H } from '../../fcp-look/fcp-look';

/**
 * The bands over Scout's waveform, each drawn like the name bar along a Cut Room clip's top:
 * the analysis's highlights in one, the custom markers (made by hand, by dragging a highlight,
 * or applied from Ask) in the other.
 */
export type BandKind = 'highlights' | 'markers';

/** One row of a band: a Cut Room clip's label band. */
export const BAND_ROW_H = CLIP_LABEL_H;

/**
 * Which band a section goes in. The sections endpoint marks each row with where it is stored:
 * 'ai' for the analysis's sections, 'user' for custom markers (Ask's applied markers are custom
 * markers too). Anything not marked as a custom marker is the analysis's.
 */
export function bandOf(section: Pick<TimelineSection, 'source'>): BandKind {
  return section.source === 'user' ? 'markers' : 'highlights';
}

/** The sections split into the two bands, each in the order given. */
export function splitBands<T extends Pick<TimelineSection, 'source'>>(sections: readonly T[]): Record<BandKind, T[]> {
  const bands: Record<BandKind, T[]> = { highlights: [], markers: [] };
  for (const section of sections) bands[bandOf(section)].push(section);
  return bands;
}

/** A band's items placed in sub-rows so none covers another. */
export interface Stacking {
  /** Each item's sub-row, from 0 (the top). */
  rowOf: Map<string, number>;
  /** How many sub-rows the band needs (0 when it is empty). */
  rows: number;
}

/**
 * Stack overlapping items into sub-rows: each goes in the highest row that is free over its
 * whole span, so a band is only as tall as the most items that overlap at one moment. Items that
 * merely touch (one ends where the next starts) share a row. Rows are by video time, not by
 * screen width, so they stay put as the view scrolls and zooms. Earlier items take the higher
 * rows; of two that start together the longer goes first.
 */
export function stackRows(items: ReadonlyArray<{ id: string; startTime: number; endTime: number }>): Stacking {
  const order = [...items].sort((a, b) =>
    a.startTime - b.startTime || b.endTime - a.endTime || a.id.localeCompare(b.id));
  const rowEnds: number[] = [];
  const rowOf = new Map<string, number>();
  for (const item of order) {
    let row = rowEnds.findIndex(end => end <= item.startTime);
    if (row === -1) {
      row = rowEnds.length;
      rowEnds.push(item.endTime);
    } else {
      rowEnds[row] = item.endTime;
    }
    rowOf.set(item.id, row);
  }
  return { rowOf, rows: rowEnds.length };
}
