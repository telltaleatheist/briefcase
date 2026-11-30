import {
  AfterViewInit, ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, NgZone, OnChanges, OnDestroy, Output, ViewChild, inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { formatHms, formatHmsHundredths } from '../../../core/format';
import {
  CutRoomState, EMPTY_CUT_ROOM, JOIN_LABEL, PlacedClip, TimelineLayout, layoutTimeline, moveClip, nextJoin,
  pieceFileLinks, removeClips, renameStory, setJoin, trimClip,
} from '../cut-room-model';
import { TimelineRenderer } from './timeline-renderer';
import { SceneRibbon, TimelineScene } from './timeline-scene';
import { VideoWaveform } from '../../fcp-look/video-waveform';
import { RULER_H, RIBBON_H, LANE_PAD_TOP, CLIP_TRACK_H, EDGE_GRAB_PX, JOIN_W, JOIN_H, ZOOM_MAX } from './timeline-metrics';
import { CLIP_INSET_Y, CLIP_LABEL_H } from '../../fcp-look/fcp-look';
import { isMultiPick } from './editor-math';
import { WORD_TEXT_MIN_PX_PER_SEC, WORD_TICKS_MIN_PX_PER_SEC, WordTimes, snapActive, snapEdge, wordsInView } from '../../word-snap/word-snap';
import { MarqueeBox, MarqueeDrag, MarqueeView, clipsInMarquee, marqueeAutoScroll, marqueeBox } from './marquee';

/** An edit from the timeline. `label` null: live (a trim in progress), not an undo step yet. */
export interface CutRoomEdit {
  next: CutRoomState;
  label: string | null;
  /** The state the step undoes to, when it is not the current one (the end of a trim). */
  before?: CutRoomState;
}

/** How far (CSS px) a press moves before it is a drag rather than a click. */
const DRAG_THRESHOLD_PX = 4;
/** A clip dragged this far above or below the timeline goes back to the bin. */
const REMOVE_MARGIN_PX = 36;

type Gesture =
  | { kind: 'scrub' }
  | { kind: 'trim'; id: string; side: 'in' | 'out'; x0: number; t0: number; before: CutRoomState }
  | { kind: 'press'; id: string; x0: number; y0: number; time: number; additive: boolean; range: boolean }
  | { kind: 'move'; id: string; gap: number; remove: boolean }
  /**
   * A press on empty space: a click (clear the selection, move the playhead) until it moves, then
   * a marquee. `base` is the selection it adds to (with ⌘ or Shift), `picked` what it touches now
   * (null until the marquee first selects: a plain one that touches nothing still clears).
   */
  | { kind: 'marquee'; drag: MarqueeDrag; x0: number; y0: number; additive: boolean; dragging: boolean; base: string[]; picked: string[] | null }
  | { kind: 'scrollbar'; grabDx: number };

/**
 * The Cut Room's timeline: a canvas in the style of ContentStudio's editor (ruler, ribbon, one clip
 * lane, playhead), its zoom, scroll and scrollbar ported from that editor's shell, and the Cut
 * Room's gestures: drag a clip's side to trim it, drag a clip along to reorder it (or off the
 * timeline to send it back to the bin), click a join to change it, double-click a merged group's
 * name to rename it, drag across empty space to select the clips a marquee touches. The ribbon names each merged group, and each piece back from a file being
 * edited ("Editing File 3").
 */
@Component({
  selector: 'app-cut-timeline',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './cut-timeline.component.html',
  styleUrls: ['./cut-timeline.component.scss'],
})
export class CutTimelineComponent implements AfterViewInit, OnChanges, OnDestroy {
  private zone = inject(NgZone);
  private cdr = inject(ChangeDetectorRef);

  @Input() state: CutRoomState = EMPTY_CUT_ROOM;
  /** The source video's length: trims stop there. */
  @Input() duration = 0;
  @Input() waveform: VideoWaveform | null = null;
  /** A clip's category colour. */
  @Input() colorOf: (clipId: string, category: string) => string = () => '#6c757d';
  @Input() selectedIds: ReadonlySet<string> = new Set();
  /** Timeline seconds. */
  @Input() playheadTime = 0;
  @Input() playing = false;
  /** A drag from the bin is over the timeline: where it would land, in timeline seconds. */
  @Input() externalDropAt: number | null = null;
  /** The video's words with their times (null: none), and whether trims snap to them (N; ⌥ inverts). */
  @Input() words: WordTimes | null = null;
  @Input() snapToWords = false;

  @Output() edit = new EventEmitter<CutRoomEdit>();
  @Output() seek = new EventEmitter<number>();
  /** A clip was clicked (not dragged), at timeline time `time`. */
  @Output() clipClick = new EventEmitter<{ id: string; time: number; additive: boolean; range: boolean }>();
  /** A ribbon block was clicked: the piece at this index of the play order. */
  @Output() pieceClick = new EventEmitter<number>();
  /**
   * Right-click on the timeline: on a clip (`id`), on a ribbon block (`pieceIndex`), or on
   * neither. The room opens its menu at the pointer.
   */
  @Output() contextMenu = new EventEmitter<{ id: string | null; pieceIndex: number | null; x: number; y: number }>();
  @Output() emptyClick = new EventEmitter<void>();
  /** A marquee changed what is selected: the whole selection now, in play order. */
  @Output() marqueeSelect = new EventEmitter<string[]>();

  @ViewChild('canvas') private canvasRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('nameInput') private nameInputRef?: ElementRef<HTMLInputElement>;

  pxPerSec = 2;
  scrollOffset = 0;
  private fitted = false;

  private layout: TimelineLayout = layoutTimeline(EMPTY_CUT_ROOM);
  /** The ribbon's blocks, rebuilt with the layout. */
  private ribbon: Array<Omit<SceneRibbon, 'focused'>> = [];
  private readonly renderer = new TimelineRenderer(() => this.waveform);
  /** The waveform this timeline is drawn with, and the stop for its redraws. */
  private watched: VideoWaveform | null = null;
  private unwatch: (() => void) | null = null;
  private renderScheduled = false;
  private resizeObserver?: ResizeObserver;
  private gesture: Gesture | null = null;
  private hoverEdge: { clipId: string; side: 'in' | 'out' } | null = null;
  /** The trimmed edge that has snapped to a word, for the snap line. */
  private snappedEdge: { clipId: string; side: 'in' | 'out' } | null = null;

  /** The readout beside the pointer: a trim's new in/out and how far past the box it reaches. */
  readout: { text: string; x: number; y: number } | null = null;
  /** A drag's note when the clip would go back to the bin. */
  dragNote: { text: string; x: number; y: number } | null = null;
  /** The story being renamed, and where its name input sits (CSS px in the canvas). */
  renaming: { id: string; name: string; left: number; width: number } | null = null;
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
    this.layout = layoutTimeline(this.state);
    this.ribbon = this.buildRibbon();
    this.watchWaveform();
    this.fitIfReady();
    if (this.playing) this.followPlayhead();
    this.requestRender();
  }

  ngOnDestroy(): void {
    this.unwatch?.();
    this.resizeObserver?.disconnect();
    this.detachWindow();
    cancelAnimationFrame(this.autoScrollRaf);
  }

  /** Redraw as the waveform arrives (and as deep zoom's detail does). */
  private watchWaveform(): void {
    if (this.waveform === this.watched) return;
    this.unwatch?.();
    this.watched = this.waveform;
    this.unwatch = this.waveform?.onChange(() => this.requestRender()) ?? null;
  }

  /** Zoom to fit the first time there is something to fit. */
  private fitIfReady(): void {
    if (this.fitted || !this.canvasRef || this.layout.duration <= 0) return;
    this.fitted = true;
    this.zoomToFit();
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
  private get laneTop(): number {
    return RULER_H + RIBBON_H + LANE_PAD_TOP;
  }
  private get laneHeight(): number {
    const h = this.canvasRef?.nativeElement.clientHeight ?? 0;
    return Math.max(40, Math.min(CLIP_TRACK_H, h - this.laneTop - 6));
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

  /**
   * A block per merged group (its name) and per piece back from a file being edited: "Editing
   * File 3" for the piece finalizing will update it with, "From File 3" for one split off it.
   */
  private buildRibbon(): Array<Omit<SceneRibbon, 'focused'>> {
    const links = pieceFileLinks(this.state);
    const numberOf = (fileId: string) => this.state.files.findIndex(f => f.id === fileId) + 1;
    const out: Array<Omit<SceneRibbon, 'focused'>> = [];
    this.layout.pieces.forEach((p, index) => {
      const link = links[index];
      const storyId = p.piece.kind === 'story' ? p.piece.id : null;
      if (!storyId && !link) return;
      const tag = link ? `${link.updates ? 'Editing' : 'From'} File ${numberOf(link.fileId)}` : '';
      const label = storyId ? (tag ? `${tag} · ${p.piece.name}` : p.piece.name) : tag;
      out.push({ index, storyId, label, start: p.start, end: p.end, editing: !!link });
    });
    return out;
  }

  /** The snapped edge's place on the timeline: the clip's start for an in point, its end for an out point. */
  private snapLineTime(): number | null {
    const e = this.snappedEdge;
    if (!e) return null;
    const p = this.layout.clips.find(c => c.clip.sectionId === e.clipId);
    return p ? (e.side === 'in' ? p.start : p.end) : null;
  }

  /** Zoomed in far enough: the words each clip in view plays, at their places on the timeline. */
  private wordMarks(): Array<{ t: number; text: string | null }> {
    const words = this.words;
    if (!words || this.pxPerSec < WORD_TICKS_MIN_PX_PER_SEC) return [];
    const showText = this.pxPerSec >= WORD_TEXT_MIN_PX_PER_SEC;
    const from = this.scrollOffset;
    const to = from + this.viewportSec;
    const marks: Array<{ t: number; text: string | null }> = [];
    for (const p of this.layout.clips) {
      if (p.end < from || p.start > to) continue;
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
    const focusedPiece = this.layout.pieces.findIndex(f => this.playheadTime >= f.start && this.playheadTime < f.end);
    return {
      clips: this.layout.clips.map((p, i) => ({
        id: p.clip.sectionId,
        start: p.start,
        end: p.end,
        in: p.clip.in,
        out: p.clip.out,
        boxStart: p.clip.boxStart,
        boxEnd: p.clip.boxEnd,
        label: p.clip.text,
        color: this.colorOf(p.clip.sectionId, p.clip.category),
        storyId: p.storyId,
        joinBefore: p.joinBefore,
        startsPiece: i === 0 || this.layout.clips[i - 1].pieceIndex !== p.pieceIndex,
        selected: this.selectedIds.has(p.clip.sectionId),
        lifted: p.clip.sectionId === lifted,
      })),
      ribbon: this.ribbon.map(r => ({ ...r, focused: r.index === focusedPiece })),
      scrollOffset: this.scrollOffset,
      pxPerSec: this.pxPerSec,
      playheadTime: this.playheadTime,
      laneTop: this.laneTop,
      laneHeight: this.laneHeight,
      dropAt: g?.kind === 'move' && !g.remove ? this.seamTime(g.gap, g.id) : this.externalDropAt,
      activeEdge: g?.kind === 'trim' ? { clipId: g.id, side: g.side } : this.hoverEdge,
      renamingStoryId: this.renaming?.id ?? null,
      snapAt: this.snapLineTime(),
      wordMarks: this.wordMarks(),
    };
  }

  // ── Zoom (ported) ─────────────────────────────────────────────────────────
  zoomToFit(): void {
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
    this.setZoom(this.pxPerSec * factor, this.playheadTime, this.timeToX(this.playheadTime));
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
    this.setZoom(pps, this.playheadTime, this.timeToX(this.playheadTime));
  }

  private setZoom(newPps: number, anchorTime: number, anchorCssX: number): void {
    this.pxPerSec = this.clampZoom(newPps);
    // Keep anchorTime under anchorCssX: scrollOffset = anchorTime - anchorCssX/pxPerSec.
    this.scrollOffset = this.clampScroll(anchorTime - anchorCssX / this.pxPerSec);
    this.closeRename();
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
      this.scrollOffset = this.clampScroll(this.scrollOffset + delta / this.pxPerSec);
      this.closeRename();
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

  /** Keep the playhead in view while playing: page on when it nears the right edge. */
  private followPlayhead(): void {
    const x = this.timeToX(this.playheadTime);
    if (x > this.viewportWidth * 0.92 || x < 0) {
      this.scrollOffset = this.clampScroll(this.playheadTime - this.viewportSec * 0.1);
    }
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

  /** A clip's side within grabbing distance of x (the nearer one; never on a clip too thin to tell). */
  private edgeAt(x: number, y: number): { clip: PlacedClip; side: 'in' | 'out' } | null {
    if (!this.inLane(y)) return null;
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

  /** The join control under (x, y): the clip it joins into. */
  private joinAt(x: number, y: number): PlacedClip | null {
    const mid = this.laneTop + this.laneHeight / 2 + CLIP_LABEL_H / 2;
    if (Math.abs(y - mid) > JOIN_H / 2) return null;
    return this.layout.clips.find(p => p.joinBefore && Math.abs(this.timeToX(p.start) - x) <= JOIN_W / 2 + 1) ?? null;
  }

  private inLane(y: number): boolean {
    return y >= this.laneTop + CLIP_INSET_Y && y <= this.laneTop + this.laneHeight - CLIP_INSET_Y;
  }

  private ribbonAt(x: number, y: number): Omit<SceneRibbon, 'focused'> | null {
    if (y < RULER_H || y >= RULER_H + RIBBON_H) return null;
    const t = this.xToTime(x);
    return this.ribbon.find(r => t >= r.start && t < r.end) ?? null;
  }

  /**
   * Where a clip dropped at x lands: the gap in the play order (without `excludeId`, the clip
   * being moved), the nearer side of the clip under the pointer.
   */
  gapAtX(x: number, excludeId?: string): number {
    const t = this.xToTime(x);
    const placed = this.layout.clips.filter(p => p.clip.sectionId !== excludeId);
    const i = placed.findIndex(p => t < (p.start + p.end) / 2);
    return i < 0 ? placed.length : i;
  }

  /** The seam a gap is drawn at (timeline seconds, in the layout as it is now). */
  private seamTime(gap: number, excludeId?: string): number {
    const placed = this.layout.clips.filter(p => p.clip.sectionId !== excludeId);
    if (!placed.length) return 0;
    return gap < placed.length ? placed[gap].start : placed[placed.length - 1].end;
  }

  /** For a drag from the bin: the gap under a pointer, or null when it isn't over the timeline. */
  dropTargetAt(clientX: number, clientY: number): { gap: number; seam: number } | null {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top - 10 || clientY > rect.bottom + 10) return null;
    const gap = this.gapAtX(clientX - rect.left);
    return { gap, seam: this.seamTime(gap) };
  }

  // ── Gestures ──────────────────────────────────────────────────────────────
  onPointerDown(ev: PointerEvent): void {
    if (ev.button !== 0) return;
    this.closeRename();
    const { x, y } = this.local(ev);

    if (y < RULER_H) {
      this.gesture = { kind: 'scrub' };
      this.seek.emit(Math.max(0, Math.min(this.layout.duration, this.xToTime(x))));
      this.attachWindow();
      return;
    }
    const block = this.ribbonAt(x, y);
    if (block) {
      this.pieceClick.emit(block.index);
      return;
    }
    const join = this.joinAt(x, y);
    if (join && join.joinBefore) {
      const next = setJoin(this.state, join.clip.sectionId, nextJoin(join.joinBefore));
      this.edit.emit({ next, label: `Join: ${JOIN_LABEL[nextJoin(join.joinBefore)]}` });
      return;
    }
    const edge = this.edgeAt(x, y);
    if (edge) {
      ev.preventDefault();
      const c = edge.clip.clip;
      this.gesture = { kind: 'trim', id: c.sectionId, side: edge.side, x0: ev.clientX, t0: edge.side === 'in' ? c.in : c.out, before: this.state };
      this.showTrimReadout(ev);
      this.attachWindow();
      this.requestRender();
      return;
    }
    const clip = this.inLane(y) ? this.clipAtX(x) : null;
    if (clip) {
      ev.preventDefault();
      this.gesture = { kind: 'press', id: clip.clip.sectionId, x0: ev.clientX, y0: ev.clientY, time: this.xToTime(x), additive: isMultiPick(ev), range: ev.shiftKey };
      this.attachWindow();
      return;
    }
    // Empty space: a click, or the start of a marquee.
    ev.preventDefault();
    const additive = isMultiPick(ev) || ev.shiftKey;
    this.gesture = {
      kind: 'marquee', drag: { anchorTime: this.xToTime(x), anchorY: y, x, y }, x0: ev.clientX, y0: ev.clientY,
      additive, dragging: false, base: additive ? [...this.selectedIds] : [], picked: null,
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
    this.closeRename();
    const { x, y } = this.local(ev);
    const block = this.ribbonAt(x, y);
    const clip = !block && this.inLane(y) ? this.clipAtX(x) : null;
    this.contextMenu.emit({ id: clip?.clip.sectionId ?? null, pieceIndex: block?.index ?? null, x: ev.clientX, y: ev.clientY });
  }

  /** Hover: the cursor says what a press would do, and a side under the pointer lights up. */
  onCanvasHover(ev: PointerEvent): void {
    if (this.gesture) return;
    const { x, y } = this.local(ev);
    const edge = this.edgeAt(x, y);
    const nextEdge = edge ? { clipId: edge.clip.clip.sectionId, side: edge.side } : null;
    if (nextEdge?.clipId !== this.hoverEdge?.clipId || nextEdge?.side !== this.hoverEdge?.side) {
      this.hoverEdge = nextEdge;
      this.requestRender();
    }
    this.cursor = y < RULER_H ? 'text'
      : edge ? 'ew-resize'
      : this.joinAt(x, y) || this.ribbonAt(x, y) ? 'pointer'
      : this.inLane(y) && this.clipAtX(x) ? 'grab'
      : 'default';
  }

  onCanvasLeave(): void {
    if (this.hoverEdge && !this.gesture) {
      this.hoverEdge = null;
      this.requestRender();
    }
  }

  private readonly onWindowMove = (ev: PointerEvent | MouseEvent) => {
    const g = this.gesture;
    if (!g) return;
    this.zone.run(() => {
      // These listeners are not template events, and the app shell is OnPush: say what changed.
      this.cdr.markForCheck();
      if (g.kind === 'scrub') {
        const { x } = this.local(ev);
        this.seek.emit(Math.max(0, Math.min(this.layout.duration, this.xToTime(x))));
      } else if (g.kind === 'scrollbar') {
        this.setScrollFromScrollbar(ev.clientX, g.grabDx);
      } else if (g.kind === 'trim') {
        let time = g.t0 + (ev.clientX - g.x0) / this.pxPerSec;
        // Snap to words: an in point onto a word's start, an out point onto a word's end.
        this.snappedEdge = null;
        if (this.words && snapActive(this.snapToWords, ev.altKey)) {
          const snap = snapEdge(time, g.side === 'in' ? 'start' : 'end', this.words, this.pxPerSec);
          time = snap.time;
          if (snap.snapped) this.snappedEdge = { clipId: g.id, side: g.side };
        }
        const next = trimClip(g.before, g.id, g.side, time, this.duration);
        this.edit.emit({ next, label: null });
        this.requestRender();
        // The readout reads the trim just made: the state input catches up only on the next check.
        this.showTrimReadout(ev, next);
      } else if (g.kind === 'press') {
        if (Math.hypot(ev.clientX - g.x0, ev.clientY - g.y0) < DRAG_THRESHOLD_PX) return;
        this.gesture = { kind: 'move', id: g.id, gap: 0, remove: false };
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

  private readonly onWindowUp = (ev: PointerEvent | MouseEvent) => {
    const g = this.gesture;
    this.gesture = null;
    this.snappedEdge = null;
    this.detachWindow();
    this.zone.run(() => {
      this.cdr.markForCheck();
      this.readout = null;
      this.dragNote = null;
      if (!g) return;
      if (g.kind === 'trim') {
        const now = this.state;
        if (now !== g.before) this.edit.emit({ next: now, label: g.side === 'in' ? 'Trim start' : 'Trim end', before: g.before });
      } else if (g.kind === 'press') {
        this.clipClick.emit({ id: g.id, time: g.time, additive: g.additive, range: g.range });
      } else if (g.kind === 'move') {
        this.cursor = 'grab';
        if (g.remove) this.edit.emit({ next: removeClips(this.state, [g.id]), label: 'Take off the timeline' });
        else this.edit.emit({ next: moveClip(this.state, g.id, g.gap), label: 'Move clip' });
      } else if (g.kind === 'marquee') {
        this.marquee = null;
        cancelAnimationFrame(this.autoScrollRaf);
        this.autoScrollRaf = 0;
        if (!g.dragging) {
          // A click on empty space moves the playhead there; without ⌘ or Shift it also clears the selection.
          if (!g.additive) this.emptyClick.emit();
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
    const clips = this.layout.clips.map(p => ({ id: p.clip.sectionId, start: p.start, end: p.end }));
    const touched = clipsInMarquee(clips, g.drag, view, this.laneTop + CLIP_INSET_Y, this.laneTop + this.laneHeight - CLIP_INSET_Y);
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
    g.remove = ev.clientY < rect.top - REMOVE_MARGIN_PX || ev.clientY > rect.bottom + REMOVE_MARGIN_PX;
    g.gap = this.gapAtX(ev.clientX - rect.left, g.id);
    this.dragNote = g.remove ? { text: 'Release to take it off the timeline', x: ev.clientX, y: ev.clientY } : null;
    this.requestRender();
  }

  private showTrimReadout(ev: PointerEvent | MouseEvent, state: CutRoomState = this.state): void {
    const g = this.gesture;
    if (g?.kind !== 'trim') return;
    const c = state.clips[g.id];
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

  // ── Renaming a story in place ─────────────────────────────────────────────
  onDoubleClick(ev: MouseEvent): void {
    const { x, y } = this.local(ev);
    const block = this.ribbonAt(x, y);
    if (block?.storyId) this.startRename(block.storyId);
  }

  /** Put the name input over a story's ribbon block (scrolled into view if need be). */
  startRename(storyId: string): void {
    const f = this.layout.pieces.find(f => f.piece.id === storyId && f.piece.kind === 'story');
    if (!f) return;
    if (this.timeToX(f.start) < 0 || this.timeToX(f.start) > this.viewportWidth - 40) {
      this.scrollOffset = this.clampScroll(f.start - this.overscrollMargin());
    }
    const left = Math.max(0, this.timeToX(f.start));
    const width = Math.max(140, Math.min(this.viewportWidth - left, this.timeToX(f.end) - left));
    this.renaming = { id: storyId, name: f.piece.name, left, width };
    this.requestRender();
    setTimeout(() => {
      const input = this.nameInputRef?.nativeElement;
      input?.focus();
      input?.select();
    });
  }

  onRenameKeydown(ev: KeyboardEvent): void {
    ev.stopPropagation();
    if (ev.key === 'Enter') {
      ev.preventDefault();
      this.commitRename((ev.target as HTMLInputElement).value);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      this.closeRename();
    }
  }

  /** Enter and the blur that follows both land here; only the first one counts. */
  commitRename(value: string): void {
    const r = this.renaming;
    if (!r) return;
    this.renaming = null;
    const next = renameStory(this.state, r.id, value);
    if (next !== this.state) this.edit.emit({ next, label: 'Rename merged clips' });
    this.requestRender();
  }

  private closeRename(): void {
    if (!this.renaming) return;
    this.renaming = null;
    this.requestRender();
  }

  /** Scroll so timeline seconds start..end are in view (as much of them as fits, from the start). */
  reveal(start: number, end: number): void {
    const margin = this.overscrollMargin();
    if (this.timeToX(start) >= 0 && this.timeToX(end) <= this.viewportWidth) return;
    this.scrollOffset = this.clampScroll(start - margin);
    this.closeRename();
    this.requestRender();
  }

  /** Repaint (the room's playhead moved during playback without an input change). */
  refresh(): void {
    if (this.playing) this.followPlayhead();
    this.requestRender();
  }
}
