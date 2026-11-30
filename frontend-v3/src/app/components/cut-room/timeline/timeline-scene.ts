// Ported from ContentStudio's editor (components/editor/timeline/timeline-scene.ts), adapted to
// the Cut Room: one clip lane holding the open project's clips in play order, joins at its seams.
//
// Everything one frame of the timeline needs, and nothing else.
//
// The shell builds this once per rAF tick (`buildScene()`); the renderer only reads it. No
// Angular, no DOM refs, no component methods.

import { JoinKind } from '../cut-room-model';

/** One clip as drawn: where it sits on the timeline and what it shows. */
export interface SceneClip {
  id: string;
  /** The video its footage (and so its waveform) is from. */
  videoId: string;
  /** Timeline seconds. */
  start: number;
  end: number;
  /** Source seconds it plays, and the highlight's range it came from (footage outside it is "added"). */
  in: number;
  out: number;
  boxStart: number;
  boxEnd: number;
  label: string;
  /** The category's colour (#rrggbb), tinting the clip. */
  color: string;
  /** The join into this clip, drawn at its left seam; null for the first. */
  joinBefore: JoinKind | null;
  selected: boolean;
  /** Being dragged along the timeline: drawn faint where it was. */
  lifted: boolean;
}

export interface TimelineScene {
  clips: SceneClip[];
  scrollOffset: number;
  pxPerSec: number;
  playheadTime: number;
  /** The clip lane's top and height (CSS px). */
  laneTop: number;
  laneHeight: number;
  /** What an empty lane says. */
  emptyText: string;
  /** Where a drag would drop (timeline seconds of the insertion seam), or null. */
  dropAt: number | null;
  /** The clip side being trimmed or under the pointer, drawn lit. */
  activeEdge: { clipId: string; side: 'in' | 'out' } | null;
  /** Where a trimmed edge has snapped to a word (timeline seconds): the snap line. Null: none. */
  snapAt: number | null;
  /** Zoomed in: each word's start in the clips (timeline seconds), with its text when there is room. */
  wordMarks: Array<{ t: number; text: string | null }>;
}
