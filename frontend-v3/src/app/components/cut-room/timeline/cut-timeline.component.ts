import {
  AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, NgZone, OnChanges, OnDestroy, ViewChild, inject, input, output,
} from '@angular/core';
import { formatHms, formatHmsHundredths } from '../../../core/format';
import {
  CutProject, PlacedClip, ProjectClip, TimelineLayout, layoutProject, moveClip, nearestSeam, removeClips, splitProblem, trimClip,
} from '../cut-room-model';
import { TimelineRenderer } from './timeline-renderer';
import { TimelineScene } from './timeline-scene';
import { VideoWaveform } from '../../fcp-look/video-waveform';
import {
  RULER_H, EDGE_GRAB_PX, JOIN_W, ZOOM_MAX, SEAM_DROP_PX, BLADE_SNAP_PX, StorylineGeometry, joinChipRect, onClips, storylineGeometry,
} from './timeline-metrics';
import { FollowCause, followScroll, followsAfter } from './follow';
import { isMultiPick } from './editor-math';
import { WORD_TEXT_MIN_PX_PER_SEC, WORD_TICKS_MIN_PX_PER_SEC, WordTimes, snapActive, snapEdge, wordsInView } from '../../word-snap/word-snap';
import { MarqueeBox, MarqueeDrag, MarqueeView, clipsInMarquee, marqueeAutoScroll, marqueeBox } from './marquee';

/** An edit of the open project from the timeline. `label` null: live (a trim in progress), not an undo step yet. */
export interface ProjectEdit {
  next: CutProject;
  label: string | null;
  /** The project the step undoes to, when it is not the current one (the end of a trim). */
  before?: CutProject;
}

/** The timeline's tools, as in Final Cut: Select (A) and Blade (B). */
export type TimelineTool = 'select' | 'blade';

/** Final Cut's Blade cursor: a razor blade over the cut line, its hot spot on the line. */
const BLADE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">'
  + '<path d="M12 2v20" stroke="#000" stroke-width="3"/><path d="M12 2v20" stroke="#fff" stroke-width="1"/>'
  + '<path d="M3 4h8v10H3z" fill="#e8e8ea" stroke="#000" stroke-width="1"/>'
  + '<path d="M5.5 7.5h3v3h-3z" fill="#555" stroke="none"/></svg>',
)}") 12 12, crosshair`;

/** How far (CSS px) a press moves before it is a drag rather than a click. */
const DRAG_THRESHOLD_PX = 4;
/** A clip dragged this far above or below the timeline comes out of the project. */
const REMOVE_MARGIN_PX = 36;

type Gesture =
  | { kind: 'scrub' }
  /** A press on a clip's side: a click (select the clip) until it moves, then a trim. */
  | { kind: 'trim'; id: string; side: 'in' | 'out'; x0: number; t0: number; before: CutProject; moved: boolean; additive: boolean; range: boolean }
  | { kind: 'press'; id: string; x0: number; y0: number; additive: boolean; range: boolean }
  /**
   * A clip dragged along the timeline (to reorder it), off it (to take it out), or onto a row of
   * the Projects list (`project`: to copy it, with the rest of the selection, to that project).
   */
  | { kind: 'move'; id: string; gap: number; remove: boolean; project: string | null }
  /**
   * A press on empty space: a click (clear the selection, move the playhead) until it moves, then
   * a marquee. `base` is the selection it adds to (with ⌘ or Shift), `picked` what it touches now
   * (null until the marquee first selects: a plain one that touches nothing still clears).
   */
  | { kind: 'marquee'; drag: MarqueeDrag; x0: number; y0: number; additive: boolean; dragging: boolean; base: string[]; picked: string[] | null }
  | { kind: 'scrollbar'; grabDx: number };

/**
 * The Cut Room's timeline: the open project's clips end to end, on a canvas in the style of
 * ContentStudio's editor (ruler, one clip lane, playhead), its zoom, scroll and scrollbar ported
 * from that editor's shell, and the Cut Room's gestures: drag a clip's side to trim it, drag a
 * clip along to reorder it (off the timeline to take it out of the project, onto another
 * project's row to copy it there), click a clip or a transition to select it (a click on empty
 * space or the ruler moves the playhead), drag across empty space to select the clips a marquee
 * touches, and with the Blade, click a clip to cut it in two. The view follows the playhead while
 * it plays until the user scrolls or zooms it (follow.ts). A project's clips can
 * come from several videos: each is drawn with its own video's waveform, and trims snap to its own
 * video's words and stop at that video's end.
 */
@Component({
  selector: 'app-cut-timeline',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './cut-timeline.component.html',
  styleUrls: ['./cut-timeline.component.scss'],
})
export class CutTimelineComponent implements AfterViewInit, OnChanges, OnDestroy {
  private zone = inject(NgZone);
  private cdr = inject(ChangeDetectorRef);

  /** The open project (null: none open). */
  readonly project = input<CutProject | null>(null);
  /** A video's length (seconds): trims stop there. */
  readonly durationOf = input<(videoId: string) => number>(() => 0);
  /** A video's waveform (null: none yet). */
  readonly waveformOf = input<(videoId: string) => VideoWaveform | null>(() => null);
  /** A video's words with their times (null: none), and whether trims snap to them (N; ⌥ inverts). */
  readonly wordsOf = input<(videoId: string) => WordTimes | null>(() => null);
  readonly snapToWords = input(false);
  /** A clip's colour. */
  readonly colorOf = input<(clip: ProjectClip) => string>(() => '#6c757d');
  readonly selectedIds = input<ReadonlySet<string>>(new Set());
  /** Timeline seconds. */
  readonly playheadTime = input(0);
  readonly playing = input(false);
  /** A highlight being dragged over the timeline: where it would land, in timeline seconds. */
  readonly externalDropAt = input<number | null>(null);
  /** What the lane says with nothing in it. */
  readonly emptyText = input('');
  /** The active tool: Select, or the Blade (a click on a clip cuts it there). */
  readonly tool = input<TimelineTool>('select');
  /** The clip whose transition (the join into it) is selected, or null. */
  readonly selectedJoinId = input<string | null>(null);
  /** A transition dragged from the browser: the clip whose seam it would land on, and whether it fits. */
  readonly dropSeam = input<{ clipId: string; ok: boolean } | null>(null);

  readonly edit = output<ProjectEdit>();
  readonly seek = output<number>();
  /** A clip (or its side) was clicked, not dragged: select it. A click on a clip never moves the playhead. */
  readonly clipClick = output<{ id: string; additive: boolean; range: boolean }>();
  /** Right-click on the timeline: on a seam (`joinId`, the clip it joins into), a clip (`id`), or neither. The room opens its menu at the pointer. */
  readonly contextMenu = output<{ id: string | null; joinId: string | null; x: number; y: number }>();
  /** A click on a transition's chip: the clip it joins into. */
  readonly joinClick = output<string>();
  /** The Blade clicked a clip: cut it at source time `time`. */
  readonly blade = output<{ clipId: string; time: number }>();
  /**
   * The project row under a pointer (from the Projects list; null: none), for a clip dragged out
   * of the timeline onto it.
   */
  readonly projectAt = input<(clientX: number, clientY: number) => string | null>(() => null);
  /** The project row a dragged clip is over now (null: none), to light it. */
  readonly projectDragOver = output<string | null>();
  /** Clips dropped on another project's row: copy them to its end. */
  readonly copyToProject = output<{ projectId: string; clipIds: string[] }>();
  readonly emptyClick = output<void>();
  /** A marquee changed what is selected: the whole selection now, in play order. */
  readonly marqueeSelect = output<string[]>();

  @ViewChild('canvas') private canvasRef?: ElementRef<HTMLCanvasElement>;

  pxPerSec = 2;
  scrollOffset = 0;
  /** The project last zoomed to fit (a newly opened one is fitted once). */
  private fittedId: string | null = null;

  private layout: TimelineLayout = layoutProject(null);
  private readonly renderer = new TimelineRenderer(videoId => this.waveformOf()(videoId));
  /** The waveforms being drawn, each with the stop for its redraws. */
  private readonly watched = new Map<VideoWaveform, () => void>();
  private renderScheduled = false;
  private resizeObserver?: ResizeObserver;
  private gesture: Gesture | null = null;
  private hoverEdge: { clipId: string; side: 'in' | 'out' } | null = null;
  /** The Blade under the pointer: where a click would cut. */
  private hoverBlade: { clipId: string; time: number; sourceTime: number; ok: boolean } | null = null;
  /** Whether the view follows the playhead while it plays (see follow.ts). */
  private following = true;
  /** The trimmed edge that has snapped to a word, for the snap line. */
  private snappedEdge: { clipId: string; side: 'in' | 'out' } | null = null;

  /** The readout beside the pointer: a trim's new in/out and how far past the highlight it reaches. */
  readout: { text: string; x: number; y: number } | null = null;
  /** A drag's note when the clip would come out of the project. */
  dragNote: { text: string; x: number; y: number } | null = null;
  /** The marquee being dragged, drawn over the canvas (CSS px in the canvas). */
  marquee: MarqueeBox | null = null;
  /** The frame loop scrolling the view while a marquee is held past a side. */
  private autoScrollRaf = 0;
  cursor = 'default';

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  ngAfterViewInit(): void {
    const wrap = this.canvasRef?.nativeElement.parentElement;
    if (wrap) {
      this.resizeObserver = new ResizeObserver(() => {
        this.scrollOffset = this.clampScroll(this.scrollOffset);
        this.requestRender();
      });
      this.resizeObserver.observe(wrap);
    }
    this.fitIfReady();
    this.requestRender();
  }

  ngOnChanges(): void {
    this.layout = layoutProject(this.project());
    this.watchWaveforms();
    this.fitIfReady();
    this.followPlayhead();
    if (this.tool() !== 'blade') {
      this.hoverBlade = null;
      if (this.cursor === BLADE_CURSOR) this.cursor = 'default';
    }
    this.requestRender();
  }

  ngOnDestroy(): void {
    for (const stop of this.watched.values()) stop();
    this.watched.clear();
    this.resizeObserver?.disconnect();
    this.detachWindow();
    cancelAnimationFrame(this.autoScrollRaf);
  }

  /** Redraw as each clip's waveform arrives (and as deep zoom's detail does). */
  private watchWaveforms(): void {
    const waveOf = this.waveformOf();
    const now = new Set<VideoWaveform>();
    for (const c of this.project()?.clips ?? []) {
      const w = waveOf(c.videoId);
      if (w) now.add(w);
    }
    for (const [w, stop] of this.watched) {
      if (!now.has(w)) {
        stop();
        this.watched.delete(w);
      }
    }
    for (const w of now) {
      if (!this.watched.has(w)) this.watched.set(w, w.onChange(() => this.requestRender()));
    }
  }

  /** Zoom to fit each project the first time it is shown with something in it. */
  private fitIfReady(): void {
    const id = this.project()?.id ?? null;
    if (!id || this.fittedId === id || !this.canvasRef || this.layout.duration <= 0) return;
    this.fittedId = id;
    this.fit();
  }

  // ── Coordinate mapping (ported) ───────────────────────────────────────────
  private get viewportWidth(): number {
    const c = this.canvasRef?.nativeElement;
    return c ? (c.clientWidth || 1) : 1;
  }
  private get viewportSec(): number {
    return this.viewportWidth / this.pxPerSec;
  }
  private timeToX(t: number): number {
    return (t - this.scrollOffset) * this.pxPerSec;
  }
  private xToTime(x: number): number {
    return this.scrollOffset + x / this.pxPerSec;
  }
  /** Where the clip row sits: the one geometry the renderer draws and every hit-test reads. */
  private get geo(): StorylineGeometry {
    return storylineGeometry(this.canvasRef?.nativeElement.clientHeight ?? 0);
  }
  /**
   * Over-scroll breathing room on the LEFT so the first clip isn't jammed against the edge:
   * a small pad before 0 (<= 2s, and <= 15% of the visible span).
   */
  private overscrollMargin(): number {
    return Math.min(2, 0.15 * this.viewportSec);
  }
  /**
   * The far end of the scroll range: far enough right that the END of the timeline sits at the
   * viewport CENTRE, and not one second further. One function owns this number because
   * clampScroll, the scrollbar thumb and the thumb drag all need it, and they must agree.
   */
  private maxScrollOffset(): number {
    return Math.max(0, this.layout.duration - this.viewportSec / 2);
  }
  private clampScroll(v: number): number {
    return Math.min(this.maxScrollOffset(), Math.max(-this.overscrollMargin(), v));
  }
  /**
   * Dynamic zoom floor: all the way out = the whole timeline shrunk to HALF the viewport width,
   * capped at 1 px/s so short timelines behave the same.
   */
  private get minZoom(): number {
    const dur = this.layout.duration;
    if (!(dur > 0)) return 1;
    return Math.min(1, this.viewportWidth / (2 * dur));
  }
  private clampZoom(v: number): number {
    return Math.min(ZOOM_MAX, Math.max(this.minZoom, v));
  }

  // ── Rendering (rAF-batched, ported) ───────────────────────────────────────
  private requestRender(): void {
    if (this.renderScheduled) return;
    this.renderScheduled = true;
    this.zone.runOutsideAngular(() => requestAnimationFrame(() => { this.renderScheduled = false; this.draw(); }));
  }

  private draw(): void {
    const c = this.canvasRef?.nativeElement;
    if (!c) return;
    this.renderer.draw(c, this.buildScene());
  }

  /** The snapped edge's place on the timeline: the clip's start for an in point, its end for an out point. */
  private snapLineTime(): number | null {
    const e = this.snappedEdge;
    if (!e) return null;
    const p = this.layout.clips.find(c => c.clip.id === e.clipId);
    return p ? (e.side === 'in' ? p.start : p.end) : null;
  }

  /** Zoomed in far enough: the words each clip in view plays (from its own video), at their places on the timeline. */
  private wordMarks(): Array<{ t: number; text: string | null }> {
    if (this.pxPerSec < WORD_TICKS_MIN_PX_PER_SEC) return [];
    const wordsOf = this.wordsOf();
    const showText = this.pxPerSec >= WORD_TEXT_MIN_PX_PER_SEC;
    const from = this.scrollOffset;
    const to = from + this.viewportSec;
    const marks: Array<{ t: number; text: string | null }> = [];
    for (const p of this.layout.clips) {
      if (p.end < from || p.start > to) continue;
      const words = wordsOf(p.clip.videoId);
      if (!words) continue;
      const [first, last] = wordsInView(words, p.clip.in, p.clip.out);
      for (let i = first; i < last; i++) {
        if (words.starts[i] < p.clip.in) continue;
        marks.push({ t: p.start + (words.starts[i] - p.clip.in), text: showText ? words.texts[i] : null });
      }
    }
    return marks;
  }

  private buildScene(): TimelineScene {
    const g = this.gesture;
    const lifted = g?.kind === 'move' ? g.id : null;
    const colorOf = this.colorOf();
    const selected = this.selectedIds();
    const selectedJoin = this.selectedJoinId();
    const dropSeam = this.dropSeam();
    const seamClip = dropSeam ? this.layout.clips.find(p => p.clip.id === dropSeam.clipId) : null;
    const blade = this.tool() === 'blade' && !g ? this.hoverBlade : null;
    return {
      clips: this.layout.clips.map(p => ({
        id: p.clip.id,
        videoId: p.clip.videoId,
        start: p.start,
        end: p.end,
        in: p.clip.in,
        out: p.clip.out,
        boxStart: p.clip.boxStart,
        boxEnd: p.clip.boxEnd,
        label: p.clip.text,
        color: colorOf(p.clip),
        joinBefore: p.joinBefore,
        selected: selected.has(p.clip.id),
        joinSelected: p.clip.id === selectedJoin,
        lifted: p.clip.id === lifted,
      })),
      scrollOffset: this.scrollOffset,
      pxPerSec: this.pxPerSec,
      playheadTime: this.playheadTime(),
      lane: this.geo,
      emptyText: this.emptyText(),
      dropAt: g?.kind === 'move' && !g.remove && g.project === null ? this.seamTime(g.gap, g.id) : this.externalDropAt(),
      dropSeam: seamClip && dropSeam ? { time: seamClip.start, ok: dropSeam.ok } : null,
      blade: blade ? { time: blade.time, ok: blade.ok } : null,
      activeEdge: g?.kind === 'trim' ? { clipId: g.id, side: g.side } : this.hoverEdge,
      snapAt: this.snapLineTime(),
      wordMarks: this.wordMarks(),
    };
  }

  // ── Zoom (ported) ─────────────────────────────────────────────────────────
  /** Fit, Cmd-0: the user's zoom, so the view stops following the playhead. */
  zoomToFit(): void {
    this.setFollow('view');
    this.fit();
  }

  private fit(): void {
    const dur = this.layout.duration;
    if (dur <= 0) return;
    // The whole timeline plus the same breathing room on both sides (at most 2 s each).
    const pad = Math.min(2, 0.15 * dur);
    this.pxPerSec = this.clampZoom(this.viewportWidth / (dur + 2 * pad));
    this.scrollOffset = this.clampScroll(-pad);
    this.requestRender();
  }

  /** ⌘+ / ⌘-: zoom about the playhead. */
  zoomBy(factor: number): void {
    this.setZoom(this.pxPerSec * factor, this.playheadTime(), this.timeToX(this.playheadTime()));
  }

  /**
   * Zoom slider position (0..1000) mapped LOGARITHMICALLY between minZoom (whole timeline
   * fits) and ZOOM_MAX — a linear px/s slider would waste almost the whole track on the
   * useless far-in end.
   */
  get zoomSliderPos(): number {
    const lo = this.minZoom, hi = ZOOM_MAX;
    if (!(hi > lo)) return 1000;
    const p = Math.log(this.pxPerSec / lo) / Math.log(hi / lo);
    return Math.round(1000 * Math.min(1, Math.max(0, p)));
  }

  onZoomSlider(value: number): void {
    // Slider zooms about the playhead (keeps it fixed on screen).
    const lo = this.minZoom, hi = ZOOM_MAX;
    const pps = hi > lo ? lo * Math.pow(hi / lo, Number(value) / 1000) : hi;
    this.setZoom(pps, this.playheadTime(), this.timeToX(this.playheadTime()));
  }

  /** Every zoom here is the user's (buttons, slider, Cmd+/-, pinch): the view stops following. */
  private setZoom(newPps: number, anchorTime: number, anchorCssX: number): void {
    this.setFollow('view');
    this.pxPerSec = this.clampZoom(newPps);
    // Keep anchorTime under anchorCssX: scrollOffset = anchorTime - anchorCssX/pxPerSec.
    this.scrollOffset = this.clampScroll(anchorTime - anchorCssX / this.pxPerSec);
    this.viewMoved();
  }

  // ── Wheel: pan / pinch-zoom (ported) ──────────────────────────────────────
  onWheel(ev: WheelEvent): void {
    ev.preventDefault();
    if (ev.ctrlKey || ev.metaKey) {
      // Pinch / ctrl-wheel → zoom about the cursor.
      const rect = this.canvasRef!.nativeElement.getBoundingClientRect();
      const cssX = ev.clientX - rect.left;
      const cursorTime = this.xToTime(cssX);
      const factor = Math.exp(-ev.deltaY * 0.0015);
      this.setZoom(this.pxPerSec * factor, cursorTime, cssX);
    } else {
      // Horizontal wheel pans; on a single lane the vertical wheel pans too.
      const delta = ev.deltaX || ev.deltaY;
      this.setFollow('view');
      this.scrollOffset = this.clampScroll(this.scrollOffset + delta / this.pxPerSec);
      this.viewMoved();
    }
  }

  /** The view zoomed or scrolled: a marquee being dragged keeps its corner on the footage and re-picks. */
  private viewMoved(): void {
    if (this.gesture?.kind === 'marquee' && this.gesture.dragging) this.trackMarquee(this.gesture);
    this.requestRender();
  }

  // ── Scrollbar (ported) ────────────────────────────────────────────────────
  get scrollbarThumb(): { left: number; width: number } {
    // The track stands for the SCROLLABLE EXTENT — the full travel of the viewport's left edge
    // (maxScrollOffset) plus the viewport itself — not for the timeline's duration.
    const maxScroll = this.maxScrollOffset();
    const extent = maxScroll + this.viewportSec;
    const width = Math.max(6, Math.min(100, (this.viewportSec / extent) * 100));
    const left = maxScroll <= 0 ? 0 : (Math.max(0, this.scrollOffset) / maxScroll) * (100 - width);
    return { left, width };
  }

  onScrollbarThumbDown(ev: MouseEvent): void {
    ev.preventDefault();
    ev.stopPropagation();
    const track = (ev.currentTarget as HTMLElement).parentElement!;
    const rect = track.getBoundingClientRect();
    const thumbLeftPx = (this.scrollbarThumb.left / 100) * rect.width;
    this.gesture = { kind: 'scrollbar', grabDx: (ev.clientX - rect.left) - thumbLeftPx };
    this.setFollow('view');
    this.scrollbarTrack = track;
    this.attachWindow();
  }
  private scrollbarTrack: HTMLElement | null = null;

  private setScrollFromScrollbar(clientX: number, grabDx: number): void {
    const rect = this.scrollbarTrack!.getBoundingClientRect();
    const thumbWpx = (this.scrollbarThumb.width / 100) * rect.width;
    const leftPx = (clientX - rect.left) - grabDx;
    const frac = rect.width - thumbWpx <= 0 ? 0 : Math.min(1, Math.max(0, leftPx / (rect.width - thumbWpx)));
    // Same range the clamp and the thumb geometry use, so a thumb dragged to the end of its
    // track lands exactly on the maximum scroll rather than stopping short of it.
    this.scrollOffset = this.clampScroll(frac * this.maxScrollOffset());
    this.requestRender();
  }

  /** The user moved the view (it stops following the playhead), or said "go to the playhead" (it follows again). */
  setFollow(cause: FollowCause): void {
    this.following = followsAfter(cause);
  }

  /**
   * Keep the playhead in view while playing (page on when it nears the right edge), unless the
   * user has scrolled or zoomed the view since playback or a seek (see follow.ts), or is in the
   * middle of a gesture on the timeline.
   */
  private followPlayhead(): void {
    if (!this.playing() || this.gesture) return;
    const to = followScroll(this.following, this.playheadTime(), this.scrollOffset, this.viewportSec);
    if (to !== null) this.scrollOffset = this.clampScroll(to);
  }

  // ── Hit-testing ───────────────────────────────────────────────────────────
  private local(ev: { clientX: number; clientY: number }): { x: number; y: number } {
    const rect = this.canvasRef!.nativeElement.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  private clipAtX(x: number): PlacedClip | null {
    const t = this.xToTime(x);
    return this.layout.clips.find(p => t >= p.start && t < p.end) ?? null;
  }

  /**
   * The clip under canvas (x, y), or null. Every press, hover, menu and the Blade find clips
   * through this, so a row of clips added later (connected clips) is one more case here.
   */
  private clipAt(x: number, y: number): PlacedClip | null {
    return onClips(this.geo, y) ? this.clipAtX(x) : null;
  }

  /** A clip's side within grabbing distance of x (the nearer one; never on a clip too thin to tell). */
  private edgeAt(x: number, y: number): { clip: PlacedClip; side: 'in' | 'out' } | null {
    if (!onClips(this.geo, y)) return null;
    let best: { clip: PlacedClip; side: 'in' | 'out'; d: number } | null = null;
    for (const p of this.layout.clips) {
      const x0 = this.timeToX(p.start), x1 = this.timeToX(p.end);
      if (x1 - x0 < EDGE_GRAB_PX * 3) continue;
      for (const [side, ex] of [['in', x0], ['out', x1]] as const) {
        // Inside the clip only, so two touching clips split the seam between them.
        const d = side === 'in' ? x - ex : ex - x;
        if (d >= -1 && d <= EDGE_GRAB_PX && (!best || d < best.d)) best = { clip: p, side, d };
      }
    }
    return best;
  }

  /** A transition's chip under (x, y), as drawn (joinChipRect): the clip it joins into. A plain cut has no chip. */
  private joinAt(x: number, y: number): PlacedClip | null {
    const geo = this.geo;
    const clips = this.layout.clips;
    for (let i = 1; i < clips.length; i++) {
      const p = clips[i];
      if (!p.joinBefore) continue;
      const before = clips[i - 1];
      const r = joinChipRect(geo, p.joinBefore, this.timeToX(p.start), this.pxPerSec,
        (before.end - before.start) * this.pxPerSec, (p.end - p.start) * this.pxPerSec);
      if (r && x >= r.x - 1 && x <= r.x + r.w + 1 && y >= r.y - 1 && y <= r.y + r.h + 1) return p;
    }
    return null;
  }

  /** The seam under (x, y) for a right-click: a transition's chip, or a plain cut within half a chip of it. */
  private seamAt(x: number, y: number): PlacedClip | null {
    const chip = this.joinAt(x, y);
    if (chip) return chip;
    if (!onClips(this.geo, y)) return null;
    return this.layout.clips.find(p => p.joinBefore && Math.abs(this.timeToX(p.start) - x) <= JOIN_W / 2) ?? null;
  }

  /**
   * The Blade at canvas (x, y): the clip under it and the time it would cut at (the playhead's,
   * when the pointer is within BLADE_SNAP_PX of it on that clip), and whether it can.
   */
  private bladeAt(x: number, y: number): { clipId: string; time: number; sourceTime: number; ok: boolean } | null {
    const p = this.clipAt(x, y);
    const project = this.project();
    if (!p || !project) return null;
    let t = this.xToTime(x);
    const ph = this.playheadTime();
    if (Math.abs(this.timeToX(ph) - x) <= BLADE_SNAP_PX && ph > p.start && ph < p.end) t = ph;
    const sourceTime = p.clip.in + (t - p.start);
    return { clipId: p.clip.id, time: t, sourceTime, ok: !splitProblem(project, p.clip.id, sourceTime) };
  }

  /**
   * Where a clip dropped at x lands: the gap in the play order (without `excludeId`, the clip
   * being moved), the nearer side of the clip under the pointer.
   */
  gapAtX(x: number, excludeId?: string): number {
    const t = this.xToTime(x);
    const placed = this.layout.clips.filter(p => p.clip.id !== excludeId);
    const i = placed.findIndex(p => t < (p.start + p.end) / 2);
    return i < 0 ? placed.length : i;
  }

  /** The seam a gap is drawn at (timeline seconds, in the layout as it is now). */
  private seamTime(gap: number, excludeId?: string): number {
    const placed = this.layout.clips.filter(p => p.clip.id !== excludeId);
    if (!placed.length) return 0;
    return gap < placed.length ? placed[gap].start : placed[placed.length - 1].end;
  }

  /** The pointer in canvas px, or null when it isn't over the timeline (with a little slack above and below). */
  private overCanvas(clientX: number, clientY: number): { x: number; y: number } | null {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top - 10 || clientY > rect.bottom + 10) return null;
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  /** For a highlight dragged from the list: the gap under a pointer, or null when it isn't over the timeline. */
  dropTargetAt(clientX: number, clientY: number): { gap: number; seam: number } | null {
    const at = this.overCanvas(clientX, clientY);
    if (!at) return null;
    const gap = this.gapAtX(at.x);
    return { gap, seam: this.seamTime(gap) };
  }

  /**
   * For a transition dragged from the browser: the seam it would land on (the clip it joins
   * into), the nearest one within SEAM_DROP_PX of the pointer, or null.
   */
  seamTargetAt(clientX: number, clientY: number): string | null {
    const at = this.overCanvas(clientX, clientY);
    if (!at) return null;
    return nearestSeam(this.layout, this.xToTime(at.x), SEAM_DROP_PX / this.pxPerSec)?.clip.id ?? null;
  }

  // ── Gestures ──────────────────────────────────────────────────────────────
  onPointerDown(ev: PointerEvent): void {
    if (ev.button !== 0) return;
    const { x, y } = this.local(ev);
    const project = this.project();

    if (y < RULER_H) {
      this.gesture = { kind: 'scrub' };
      this.setFollow('seek');
      this.seek.emit(Math.max(0, Math.min(this.layout.duration, this.xToTime(x))));
      this.attachWindow();
      return;
    }
    if (project && this.tool() === 'blade') {
      const blade = this.bladeAt(x, y);
      if (blade) {
        ev.preventDefault();
        this.blade.emit({ clipId: blade.clipId, time: blade.sourceTime });
        this.hoverBlade = null;
        this.requestRender();
        return;
      }
    }
    const join = project ? this.joinAt(x, y) : null;
    if (project && join) {
      ev.preventDefault();
      this.joinClick.emit(join.clip.id);
      return;
    }
    const edge = project ? this.edgeAt(x, y) : null;
    if (project && edge) {
      ev.preventDefault();
      const c = edge.clip.clip;
      this.gesture = {
        kind: 'trim', id: c.id, side: edge.side, x0: ev.clientX, t0: edge.side === 'in' ? c.in : c.out, before: project,
        moved: false, additive: isMultiPick(ev), range: ev.shiftKey,
      };
      this.attachWindow();
      this.requestRender();
      return;
    }
    const clip = this.clipAt(x, y);
    if (clip) {
      ev.preventDefault();
      this.gesture = { kind: 'press', id: clip.clip.id, x0: ev.clientX, y0: ev.clientY, additive: isMultiPick(ev), range: ev.shiftKey };
      this.attachWindow();
      return;
    }
    // Empty space: a click, or the start of a marquee.
    ev.preventDefault();
    const additive = isMultiPick(ev) || ev.shiftKey;
    this.gesture = {
      kind: 'marquee', drag: { anchorTime: this.xToTime(x), anchorY: y, x, y }, x0: ev.clientX, y0: ev.clientY,
      additive, dragging: false, base: additive ? [...this.selectedIds()] : [], picked: null,
    };
    this.attachWindow();
  }

  /**
   * Right-click: what is under the pointer, for the room's menu. A press that has not become a
   * drag yet is dropped (on a Mac, Ctrl-click is a right-click: it must not also toggle the clip).
   */
  onContextMenu(ev: MouseEvent): void {
    ev.preventDefault();
    if (this.gesture?.kind === 'press' || (this.gesture?.kind === 'marquee' && !this.gesture.dragging)) {
      this.gesture = null;
      this.detachWindow();
    } else if (this.gesture) {
      return;
    }
    const { x, y } = this.local(ev);
    const seam = this.seamAt(x, y);
    const clip = seam ? null : this.clipAt(x, y);
    this.contextMenu.emit({ id: clip?.clip.id ?? null, joinId: seam?.clip.id ?? null, x: ev.clientX, y: ev.clientY });
  }

  /** Hover: the cursor says what a press would do, and a side under the pointer lights up. */
  onCanvasHover(ev: PointerEvent): void {
    if (this.gesture) return;
    const { x, y } = this.local(ev);
    if (this.tool() === 'blade') {
      const blade = y < RULER_H ? null : this.bladeAt(x, y);
      const was = this.hoverBlade;
      if (blade?.time !== was?.time || blade?.ok !== was?.ok) {
        this.hoverBlade = blade;
        this.requestRender();
      }
      if (this.hoverEdge) {
        this.hoverEdge = null;
        this.requestRender();
      }
      this.cursor = y < RULER_H ? 'text' : BLADE_CURSOR;
      return;
    }
    const edge = this.edgeAt(x, y);
    const nextEdge = edge ? { clipId: edge.clip.clip.id, side: edge.side } : null;
    if (nextEdge?.clipId !== this.hoverEdge?.clipId || nextEdge?.side !== this.hoverEdge?.side) {
      this.hoverEdge = nextEdge;
      this.requestRender();
    }
    this.cursor = y < RULER_H ? 'text'
      : edge ? 'ew-resize'
      : this.joinAt(x, y) ? 'pointer'
      : this.clipAt(x, y) ? 'grab'
      : 'default';
  }

  onCanvasLeave(): void {
    if ((this.hoverEdge || this.hoverBlade) && !this.gesture) {
      this.hoverEdge = null;
      this.hoverBlade = null;
      this.requestRender();
    }
  }

  private readonly onWindowMove = (ev: PointerEvent | MouseEvent) => {
    const g = this.gesture;
    if (!g) return;
    this.zone.run(() => {
      // These listeners are not template events, and the timeline is OnPush: say what changed.
      this.cdr.markForCheck();
      if (g.kind === 'scrub') {
        const { x } = this.local(ev);
        this.seek.emit(Math.max(0, Math.min(this.layout.duration, this.xToTime(x))));
      } else if (g.kind === 'scrollbar') {
        this.setScrollFromScrollbar(ev.clientX, g.grabDx);
      } else if (g.kind === 'trim') {
        const clip = g.before.clips.find(c => c.id === g.id);
        if (!clip) return;
        if (!g.moved && Math.abs(ev.clientX - g.x0) < DRAG_THRESHOLD_PX) return;
        g.moved = true;
        let time = g.t0 + (ev.clientX - g.x0) / this.pxPerSec;
        // Snap to words (the clip's own video's): an in point onto a word's start, an out point onto a word's end.
        this.snappedEdge = null;
        const words = this.wordsOf()(clip.videoId);
        if (words && snapActive(this.snapToWords(), ev.altKey)) {
          const snap = snapEdge(time, g.side === 'in' ? 'start' : 'end', words, this.pxPerSec);
          time = snap.time;
          if (snap.snapped) this.snappedEdge = { clipId: g.id, side: g.side };
        }
        const next = trimClip(g.before, g.id, g.side, time, this.durationOf()(clip.videoId));
        this.edit.emit({ next, label: null });
        this.requestRender();
        // The readout reads the trim just made: the project input catches up only on the next check.
        this.showTrimReadout(ev, next);
      } else if (g.kind === 'press') {
        if (Math.hypot(ev.clientX - g.x0, ev.clientY - g.y0) < DRAG_THRESHOLD_PX) return;
        this.gesture = { kind: 'move', id: g.id, gap: 0, remove: false, project: null };
        this.cursor = 'grabbing';
        this.trackMove(ev);
      } else if (g.kind === 'move') {
        this.trackMove(ev);
      } else if (g.kind === 'marquee') {
        if (!g.dragging && Math.hypot(ev.clientX - g.x0, ev.clientY - g.y0) < DRAG_THRESHOLD_PX) return;
        g.dragging = true;
        const { x, y } = this.local(ev);
        g.drag.x = x;
        g.drag.y = y;
        this.trackMarquee(g);
        if (marqueeAutoScroll(g.drag, this.marqueeView()) && !this.autoScrollRaf) {
          this.zone.runOutsideAngular(() => { this.autoScrollRaf = requestAnimationFrame(this.autoScroll); });
        }
      }
    });
  };

  private readonly onWindowUp = () => {
    const g = this.gesture;
    this.gesture = null;
    this.snappedEdge = null;
    this.detachWindow();
    this.zone.run(() => {
      this.cdr.markForCheck();
      this.readout = null;
      this.dragNote = null;
      if (!g) return;
      const project = this.project();
      if (g.kind === 'trim') {
        if (!g.moved) this.clipClick.emit({ id: g.id, additive: g.additive, range: g.range });
        else if (project && project !== g.before) this.edit.emit({ next: project, label: g.side === 'in' ? 'Trim start' : 'Trim end', before: g.before });
      } else if (g.kind === 'press') {
        this.clipClick.emit({ id: g.id, additive: g.additive, range: g.range });
      } else if (g.kind === 'move') {
        this.cursor = 'grab';
        this.projectDragOver.emit(null);
        if (!project) return;
        if (g.project !== null) {
          // Onto a project row: a copy there (onto the open project's own row: nothing), never a removal.
          if (g.project !== project.id) this.copyToProject.emit({ projectId: g.project, clipIds: this.draggedIds(g.id) });
        } else if (g.remove) this.edit.emit({ next: removeClips(project, [g.id]), label: 'Remove clip' });
        else {
          const next = moveClip(project, g.id, g.gap);
          if (next !== project) this.edit.emit({ next, label: 'Move clip' });
        }
      } else if (g.kind === 'marquee') {
        this.marquee = null;
        cancelAnimationFrame(this.autoScrollRaf);
        this.autoScrollRaf = 0;
        if (!g.dragging) {
          // A click on empty space moves the playhead there; without ⌘ or Shift it also clears the selection.
          if (!g.additive) this.emptyClick.emit();
          this.setFollow('seek');
          this.seek.emit(Math.max(0, Math.min(this.layout.duration, g.drag.anchorTime)));
        }
      }
      this.requestRender();
    });
  };

  private marqueeView(): MarqueeView {
    return { scrollOffset: this.scrollOffset, pxPerSec: this.pxPerSec, viewportWidth: this.viewportWidth };
  }

  /** Redraw the marquee, and select what it touches now (said only when that changes). */
  private trackMarquee(g: Extract<Gesture, { kind: 'marquee' }>): void {
    const view = this.marqueeView();
    this.marquee = marqueeBox(g.drag, view);
    const clips = this.layout.clips.map(p => ({ id: p.clip.id, start: p.start, end: p.end }));
    const geo = this.geo;
    const touched = clipsInMarquee(clips, g.drag, view, geo.clipTop, geo.clipBottom);
    const was = g.picked;
    if (was && touched.length === was.length && touched.every((id, i) => id === was[i])) return;
    g.picked = touched;
    const pick = new Set([...g.base, ...touched]);
    this.marqueeSelect.emit(clips.map(c => c.id).filter(id => pick.has(id)));
  }

  /** While a marquee is held past a side of the canvas, scroll that way and take in what comes into view. */
  private readonly autoScroll = () => {
    this.autoScrollRaf = 0;
    const g = this.gesture;
    if (g?.kind !== 'marquee' || !g.dragging) return;
    const before = this.scrollOffset;
    this.scrollOffset = this.clampScroll(this.scrollOffset + marqueeAutoScroll(g.drag, this.marqueeView()));
    if (this.scrollOffset === before) return;
    this.setFollow('view');
    this.zone.run(() => {
      this.cdr.markForCheck();
      this.trackMarquee(g);
    });
    this.requestRender();
    this.autoScrollRaf = requestAnimationFrame(this.autoScroll);
  };

  private trackMove(ev: PointerEvent | MouseEvent): void {
    const g = this.gesture;
    if (g?.kind !== 'move') return;
    const rect = this.canvasRef!.nativeElement.getBoundingClientRect();
    const over = this.projectAt()(ev.clientX, ev.clientY);
    if (over !== g.project) this.projectDragOver.emit(over);
    g.project = over;
    g.remove = over === null && (ev.clientY < rect.top - REMOVE_MARGIN_PX || ev.clientY > rect.bottom + REMOVE_MARGIN_PX);
    g.gap = this.gapAtX(ev.clientX - rect.left, g.id);
    const n = this.draggedIds(g.id).length;
    const what = n === 1 ? 'it' : `these ${n} clips`;
    this.dragNote = over !== null
      ? { text: over === this.project()?.id ? 'Already in this project' : `Release to copy ${what} to that project`, x: ev.clientX, y: ev.clientY }
      : g.remove ? { text: 'Release to take it out of the project', x: ev.clientX, y: ev.clientY } : null;
    this.requestRender();
  }

  /** The clips a drag of `id` carries to another project: the selection when `id` is in it (in play order), else it alone. */
  private draggedIds(id: string): string[] {
    const sel = this.selectedIds();
    if (!sel.has(id)) return [id];
    return (this.project()?.clips ?? []).filter(c => sel.has(c.id)).map(c => c.id);
  }

  private showTrimReadout(ev: PointerEvent | MouseEvent, project: CutProject): void {
    const g = this.gesture;
    if (g?.kind !== 'trim') return;
    const c = project.clips.find(k => k.id === g.id);
    if (!c) return;
    const delta = g.side === 'in' ? c.boxStart - c.in : c.out - c.boxEnd;
    const sign = delta >= 0 ? '+' : '-';
    // Both rounded alike, so the time and the change agree: to the hundredth once zoomed in far
    // enough that a hundredth is a pixel, else to the second.
    const fine = this.pxPerSec >= 100;
    const fmt = (t: number) => fine ? formatHmsHundredths(t) : formatHms(Math.round(t));
    this.readout = {
      text: `${g.side === 'in' ? 'In' : 'Out'} ${fmt(g.side === 'in' ? c.in : c.out)} · ${sign}${fmt(Math.abs(delta))}`,
      x: ev.clientX,
      y: ev.clientY,
    };
  }

  private attachWindow(): void {
    this.zone.runOutsideAngular(() => {
      window.addEventListener('pointermove', this.onWindowMove);
      window.addEventListener('pointerup', this.onWindowUp);
      window.addEventListener('pointercancel', this.onWindowUp);
    });
  }

  private detachWindow(): void {
    window.removeEventListener('pointermove', this.onWindowMove);
    window.removeEventListener('pointerup', this.onWindowUp);
    window.removeEventListener('pointercancel', this.onWindowUp);
  }

  /** Scroll so timeline seconds start..end are in view (as much of them as fits, from the start). */
  reveal(start: number, end: number): void {
    const margin = this.overscrollMargin();
    if (this.timeToX(start) >= 0 && this.timeToX(end) <= this.viewportWidth) return;
    this.scrollOffset = this.clampScroll(start - margin);
    this.requestRender();
  }

  /** Repaint (the room's playhead moved during playback without an input change). */
  refresh(): void {
    this.followPlayhead();
    this.requestRender();
  }
}
