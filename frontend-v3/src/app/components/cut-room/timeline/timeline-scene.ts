// Ported from ContentStudio's editor (components/editor/timeline/timeline-scene.ts), adapted to
// the Cut Room: the storyline holding the open project's clips in play order, joins at its seams,
// and its connected clips in lanes above and below it.
//
// Everything one frame of the timeline needs, and nothing else.
//
// The shell builds this once per rAF tick (`buildScene()`); the renderer only reads it. No
// Angular, no DOM refs, no component methods.

import { JoinKind } from '../cut-room-model';
import { StorylineGeometry } from './timeline-metrics';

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
  /** The join into this clip, drawn at its left seam (a plain cut draws nothing); null for the first. */
  joinBefore: JoinKind | null;
  selected: boolean;
  /** The transition into this clip is selected (drawn with the orange border). */
  joinSelected: boolean;
  /** Being dragged along the timeline: drawn faint where it was. */
  lifted: boolean;
  /** Its lane (0: the storyline) and that lane's row. */
  lane: number;
  geo: StorylineGeometry;
  /** A clip below the storyline: sound only, drawn as Final Cut draws audio. */
  audioOnly: boolean;
}

export interface TimelineScene {
  /** The storyline's clips. */
  clips: SceneClip[];
  /** The connected clips, each in its lane's row. */
  connected: SceneClip[];
  /** Where the storyline ends (timeline seconds): a connected clip past it is drawn dimmed there (the export ends there). */
  storylineEnd: number;
  /** Where a drag would put a connected clip: its lane's row and its span (timeline seconds), or null. */
  ghost: { geo: StorylineGeometry; start: number; end: number } | null;
  scrollOffset: number;
  pxPerSec: number;
  playheadTime: number;
  /** The skimmer: where the pointer is over the timeline (timeline seconds), or null. */
  skimTime: number | null;
  /** Where the clip row sits (CSS px): see storylineGeometry. */
  lane: StorylineGeometry;
  /** What an empty lane says. */
  emptyText: string;
  /** Where a drag would drop (timeline seconds of the insertion seam), or null. */
  dropAt: number | null;
  /** A transition dragged from the browser: the seam it would land on (timeline seconds), and whether it fits there. */
  dropSeam: { time: number; ok: boolean } | null;
  /** The Blade under the pointer: where it would cut (timeline seconds), dim where it can't. */
  blade: { time: number; ok: boolean; geo?: StorylineGeometry } | null;
  /** The clip side being trimmed or under the pointer, drawn lit. */
  activeEdge: { clipId: string; side: 'in' | 'out' } | null;
  /** Where a trimmed edge has snapped to a word (timeline seconds): the snap line. Null: none. */
  snapAt: number | null;
  /** Zoomed in: each word's start in the clips (timeline seconds), with its text when there is room, in its clip's row. */
  wordMarks: Array<{ t: number; text: string | null; top: number; bottom: number }>;
}
