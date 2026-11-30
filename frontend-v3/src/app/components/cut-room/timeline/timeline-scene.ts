// Ported from ContentStudio's editor (components/editor/timeline/timeline-scene.ts), adapted to
// the Cut Room: one clip lane in play order, merged groups and files being edited in the ribbon,
// joins at a merged group's seams.
//
// Everything one frame of the timeline needs, and nothing else.
//
// The shell builds this once per rAF tick (`buildScene()`); the renderer only reads it. No
// Angular, no DOM refs, no component methods.

import { JoinKind } from '../cut-room-model';

/** One clip as drawn: where it sits on the timeline and what it shows. */
export interface SceneClip {
  id: string;
  /** Timeline seconds. */
  start: number;
  end: number;
  /** Source seconds it plays, and the analysis box it came from (footage outside it is "added"). */
  in: number;
  out: number;
  boxStart: number;
  boxEnd: number;
  label: string;
  /** The category's colour (#rrggbb), tinting the clip. */
  color: string;
  storyId: string | null;
  /** The join into this clip, drawn at its left seam; null for a loose clip or a story's first. */
  joinBefore: JoinKind | null;
  /** First clip of its piece (a loose clip, or a merged group): a gap opens before it. */
  startsPiece: boolean;
  selected: boolean;
  /** Being dragged along the timeline: drawn faint where it was. */
  lifted: boolean;
}

/** A block in the ribbon over a piece: a merged group (its name), or a piece back from a file. */
export interface SceneRibbon {
  /** The piece's index in the play order. */
  index: number;
  /** The merged group's id, or null for a loose clip. */
  storyId: string | null;
  label: string;
  start: number;
  end: number;
  /** The piece under the playhead. */
  focused: boolean;
  /** Back from a file being edited (a loose clip's block is drawn outlined). */
  editing: boolean;
}

export interface TimelineScene {
  clips: SceneClip[];
  ribbon: SceneRibbon[];
  scrollOffset: number;
  pxPerSec: number;
  playheadTime: number;
  /** The clip lane's top and height (CSS px). */
  laneTop: number;
  laneHeight: number;
  /** Where a drag would drop (timeline seconds of the insertion seam), or null. */
  dropAt: number | null;
  /** The clip side being trimmed or under the pointer, drawn lit. */
  activeEdge: { clipId: string; side: 'in' | 'out' } | null;
  /** The merged group whose name is being edited (its ribbon block is covered by the input). */
  renamingStoryId: string | null;
  /** Where a trimmed edge has snapped to a word (timeline seconds): the snap line. Null: none. */
  snapAt: number | null;
  /** Zoomed in: each word's start in the clips (timeline seconds), with its text when there is room. */
  wordMarks: Array<{ t: number; text: string | null }>;
}
