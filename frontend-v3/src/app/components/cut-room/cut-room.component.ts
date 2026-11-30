import {
  ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, NgZone, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild, inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { MuteSection, TimelineSection } from '../../models/video-editor.model';
import { VideoWaveform } from '../fcp-look/video-waveform';
import { formatHms } from '../../core/format';
import { getApiBase } from '../../core/runtime-url';
import { NotificationService } from '../../services/notification.service';
import { shownRows } from '../export-dialog/export-list';
import {
  CutFile, CutRoomState, EMPTY_CUT_ROOM, FileExportState, FinalFile, JOIN_LABEL, TimelineLayout,
  appendSections, breakStoriesOf, clipFromSection, clipOrder, deleteFile, editFile, fileExportState, fileOutput, finalize, insertClipAt,
  isKept, isOnTimeline, layoutTimeline, makeStory, markExported, newStoryId, pieceFileLinks, removeClips, storyOf,
} from './cut-room-model';
import { buildExportJobs } from './cut-room-export';
import { CutRoomService } from './cut-room.service';
import { WordSnapService, readyWords, snapUnavailableReason } from '../word-snap/word-snap.service';
import { SNAP_KEY, WordTimes } from '../word-snap/word-snap';
import { previewLookAt } from './preview-look';
import { clipIndexAt, loadPlayThrough, nextClipIndex, playStartTime, savePlayThrough } from './playback';
import { CutRoomEdit, CutTimelineComponent } from './timeline/cut-timeline.component';
import { ContextMenuAction, ContextMenuComponent } from '../video-player/context-menu/context-menu.component';

/** Seconds J jumps back, and ←/→ skip. */
const SKIP_SECONDS = 5;
/** L pressed again while playing: these speeds in turn. */
const L_RATES = [1, 2, 4];

/** One row of the Files list. */
export interface FileRow {
  file: FinalFile;
  /** What it exports as (its last finalized copy, also while it is being edited). */
  out: CutFile;
  /** Its number in Files, from 1. */
  n: number;
  exportState: FileExportState;
}

/**
 * The Cut Room: the video's highlights that are in neither place below (the bin), the timeline
 * where pieces are put together (loose clips and merged groups, in play order), a preview of the
 * piece under the playhead, and the finished Files with Export. Finalize moves pieces from the
 * timeline into Files; clicking a file brings it back to the timeline to edit, and finalizing it
 * again updates it in place. Everything it edits goes out through `edit`, so Scout records it for
 * undo and saves it; the view keeps only what is on screen (selection, playhead, the bin's search).
 */
@Component({
  selector: 'app-cut-room',
  standalone: true,
  imports: [CommonModule, CutTimelineComponent, ContextMenuComponent],
  templateUrl: './cut-room.component.html',
  styleUrls: ['./cut-room.component.scss'],
})
export class CutRoomComponent implements OnChanges, OnDestroy {
  private http = inject(HttpClient);
  private zone = inject(NgZone);
  private cdr = inject(ChangeDetectorRef);
  private notifications = inject(NotificationService);
  private cutRooms = inject(CutRoomService);
  private wordSnap = inject(WordSnapService);
  private readonly API_BASE = getApiBase();

  @Input() videoId: string | null = null;
  @Input() videoTitle = '';
  @Input() videoUrl: string | undefined;
  @Input() state: CutRoomState = EMPTY_CUT_ROOM;
  /** The Cut Room has loaded from the library (until then nothing can be edited). */
  @Input() ready = false;
  /** The source video's length. */
  @Input() duration = 0;
  /** The highlights, as Scout's side panel lists them (its order and filters). */
  @Input() highlights: TimelineSection[] = [];
  @Input() colorOf: (clipId: string, category: string) => string = () => '#6c757d';
  @Input() waveform: VideoWaveform | null = null;
  /** Scout's volume (1 = 100%, up to 10). */
  @Input() volume = 1;
  @Input() muteSections: MuteSection[] = [];

  @Output() edit = new EventEmitter<CutRoomEdit>();
  @Output() back = new EventEmitter<void>();

  @ViewChild(CutTimelineComponent) private timeline?: CutTimelineComponent;
  @ViewChild('preview') private previewRef?: ElementRef<HTMLVideoElement>;

  layout: TimelineLayout = layoutTimeline(EMPTY_CUT_ROOM);
  fileRows: FileRow[] = [];
  selected = new Set<string>();
  private anchorId: string | null = null;

  /** Timeline seconds. */
  playheadTime = 0;
  playing = false;
  private rateIndex = 0;
  /** The clip of the layout the preview is playing. */
  private piece = -1;
  private raf = 0;
  black = 0;
  /** Play through: playback runs on from clip to clip to the end of the timeline, not just the piece. */
  playThrough = loadPlayThrough();

  search = '';
  exporting = false;

  /** The timeline's right-click menu, where it opened and what it offers. */
  menu: { position: { x: number; y: number }; actions: ContextMenuAction[] } | null = null;
  /**
   * Set while the right-click that opened the menu is still being handled: the open menu hears
   * that same right-click on the document and would close itself (a right-click on another clip
   * while a menu is open opens the menu there instead).
   */
  private menuOpening = false;

  /** A drag from the bin: the highlight, the ghost's place, and where it would land. */
  binDrag: { section: TimelineSection; x: number; y: number; moved: boolean; x0: number; y0: number; gap: number | null; seam: number | null } | null = null;

  // Web Audio: the preview's volume can go past 100% like Scout's, and fades ramp it.
  private audio?: { ctx: AudioContext; gain: GainNode };

  readonly joinLabel = JOIN_LABEL;
  readonly formatHms = formatHms;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['state'] || changes['videoId']) {
      this.layout = layoutTimeline(this.state);
      this.fileRows = this.state.files.map((file, i) => ({ file, out: fileOutput(file), n: i + 1, exportState: fileExportState(this.state, file) }));
      // Clips no longer on the timeline (an undo, a drag off, Finalize) can't stay selected.
      if ([...this.selected].some(id => !isOnTimeline(this.state, id))) {
        this.selected = new Set([...this.selected].filter(id => isOnTimeline(this.state, id)));
      }
      if (this.playheadTime > this.layout.duration) this.playheadTime = this.layout.duration;
      if (this.playing) this.piece = clipIndexAt(this.layout, this.playheadTime);
      else this.showFrame();
    }
    if (changes['videoId'] && !changes['videoId'].firstChange) {
      this.pause();
      this.selected.clear();
      this.playheadTime = 0;
      this.search = '';
    }
    if (changes['volume']) this.applyLook();
  }

  ngOnDestroy(): void {
    this.pause();
    this.endBinDrag();
    void this.audio?.ctx.close().catch(() => undefined);
  }

  // Everything that changes this view from outside a template event (window pointer listeners,
  // the playback frame loop, an HTTP reply) marks it for check: the app shell is OnPush, so
  // otherwise the change would show only with the next click.

  // ── Bin: the highlights on neither the timeline nor in a file ─────────────
  get binRows(): TimelineSection[] {
    return shownRows(this.highlights, this.search, new Set()).filter(row => !isKept(this.state, row.id));
  }

  /** How many highlights are out of the bin (on the timeline or in a file). */
  get keptCount(): number {
    return this.highlights.filter(row => isKept(this.state, row.id)).length;
  }

  /** The + on a bin row: append it to the end of the timeline. */
  addToEnd(section: TimelineSection, ev: Event): void {
    ev.stopPropagation();
    this.insert(section, clipOrder(this.state).length);
  }

  /** The bin's Add all button: "Add all", or "Add all 4 shown" while a search narrows the bin. */
  get addAllLabel(): string {
    const n = this.binRows.length;
    return this.search.trim() ? `Add all ${n} shown` : 'Add all';
  }

  /**
   * Add all: every highlight the bin lists (what the search leaves showing, when there is one) to
   * the end of the timeline, in the bin's order, as one change (one ⌘Z takes them all back).
   */
  addAll(): void {
    const rows = this.binRows;
    if (!this.ready || !rows.length) return;
    const next = appendSections(this.state, rows, this.duration);
    if (next === this.state) return;
    this.edit.emit({ next, label: rows.length === 1 ? 'Add to the timeline' : `Add ${rows.length} highlights to the timeline` });
    this.selected = new Set(rows.map(r => r.id));
  }

  private insert(section: TimelineSection, gap: number): void {
    if (!this.ready || isKept(this.state, section.id)) return;
    this.edit.emit({ next: insertClipAt(this.state, clipFromSection(section, this.duration), gap), label: 'Add to the timeline' });
    this.selected = new Set([section.id]);
  }

  onBinPointerDown(section: TimelineSection, ev: PointerEvent): void {
    if (ev.button !== 0 || !this.ready || isKept(this.state, section.id)) return;
    if ((ev.target as HTMLElement).closest('button')) return;
    ev.preventDefault();
    this.binDrag = { section, x: ev.clientX, y: ev.clientY, x0: ev.clientX, y0: ev.clientY, moved: false, gap: null, seam: null };
    this.zone.runOutsideAngular(() => {
      window.addEventListener('pointermove', this.onBinMove);
      window.addEventListener('pointerup', this.onBinUp);
      window.addEventListener('pointercancel', this.onBinCancel);
    });
  }

  private readonly onBinMove = (ev: PointerEvent) => {
    const d = this.binDrag;
    if (!d) return;
    if (!d.moved && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) < 5) return;
    this.zone.run(() => {
      this.cdr.markForCheck();
      d.moved = true;
      d.x = ev.clientX;
      d.y = ev.clientY;
      const target = this.timeline?.dropTargetAt(ev.clientX, ev.clientY) ?? null;
      d.gap = target?.gap ?? null;
      d.seam = target?.seam ?? null;
    });
  };

  private readonly onBinUp = () => {
    const d = this.binDrag;
    this.zone.run(() => {
      this.cdr.markForCheck();
      this.endBinDrag();
      if (d?.moved && d.gap !== null) this.insert(d.section, d.gap);
    });
  };

  private readonly onBinCancel = () => this.zone.run(() => {
    this.cdr.markForCheck();
    this.endBinDrag();
  });

  /** Where the bin drag would land on the timeline, for its insertion seam. */
  get externalDropAt(): number | null {
    return this.binDrag?.moved ? this.binDrag.seam : null;
  }

  private endBinDrag(): void {
    this.binDrag = null;
    window.removeEventListener('pointermove', this.onBinMove);
    window.removeEventListener('pointerup', this.onBinUp);
    window.removeEventListener('pointercancel', this.onBinCancel);
  }

  // ── Selection and the timeline's tools ─────────────────────────────────────
  get selectedOnTimeline(): string[] {
    return clipOrder(this.state).filter(id => this.selected.has(id));
  }

  /** Two or more clips picked, and not already exactly one merged group. */
  get canMerge(): boolean {
    const ids = this.selectedOnTimeline;
    if (ids.length < 2) return false;
    const story = storyOf(this.state, ids[0]);
    return !story || story.clipIds.length !== ids.length || !ids.every(id => story.clipIds.includes(id));
  }

  get canUnmerge(): boolean {
    return this.selectedOnTimeline.some(id => !!storyOf(this.state, id));
  }

  onClipClick(e: { id: string; time: number; additive: boolean; range: boolean }): void {
    const order = clipOrder(this.state);
    if (e.range && this.anchorId && order.includes(this.anchorId)) {
      const [a, b] = [order.indexOf(this.anchorId), order.indexOf(e.id)].sort((x, y) => x - y);
      this.selected = new Set([...this.selected, ...order.slice(a, b + 1)]);
    } else if (e.additive) {
      const next = new Set(this.selected);
      if (next.has(e.id)) next.delete(e.id);
      else next.add(e.id);
      this.selected = next;
      this.anchorId = e.id;
    } else {
      this.selected = new Set([e.id]);
      this.anchorId = e.id;
    }
    this.seekTo(e.time);
  }

  /** A block in the ribbon (a merged group, or a clip back from a file): select the piece. */
  onPieceClick(index: number): void {
    const p = this.layout.pieces[index];
    if (!p) return;
    this.selected = new Set(p.piece.clips.map(c => c.sectionId));
    this.seekTo(p.start);
  }

  /** A marquee on the timeline: what it selects now (with what it added to, under ⌘ or Shift). */
  onMarqueeSelect(ids: string[]): void {
    this.selected = new Set(ids);
    // Shift-click ranges from a clip of this selection, not from one the marquee left out.
    if (ids.length && (!this.anchorId || !this.selected.has(this.anchorId))) this.anchorId = ids[0];
  }

  clearSelection(): void {
    this.selected = new Set();
  }

  merge(): void {
    const ids = this.selectedOnTimeline;
    if (!this.ready || !this.canMerge) return;
    this.edit.emit({ next: makeStory(this.state, ids, newStoryId()), label: `Merge ${ids.length} clips` });
  }

  unmerge(): void {
    if (!this.ready) return;
    const next = breakStoriesOf(this.state, this.selectedOnTimeline);
    if (next !== this.state) this.edit.emit({ next, label: 'Unmerge' });
  }

  removeSelected(): void {
    const ids = this.selectedOnTimeline;
    if (!this.ready || !ids.length) return;
    this.edit.emit({ next: removeClips(this.state, ids), label: ids.length === 1 ? 'Take off the timeline' : `Take ${ids.length} clips off the timeline` });
    this.selected = new Set();
  }

  // ── The timeline's right-click menu ───────────────────────────────────────
  /**
   * Right-click a clip: it is selected first if it wasn't (alone), then the menu acts on the
   * selection. On a ribbon block, its piece is selected; on empty timeline, the selection stays.
   */
  onTimelineContextMenu(e: { id: string | null; pieceIndex: number | null; x: number; y: number }): void {
    if (!this.ready) return;
    if (e.id && !this.selected.has(e.id)) {
      this.selected = new Set([e.id]);
      this.anchorId = e.id;
    } else if (e.pieceIndex !== null) {
      const p = this.layout.pieces[e.pieceIndex];
      if (p) this.selected = new Set(p.piece.clips.map(c => c.sectionId));
    }
    const n = this.selectedOnTimeline.length;
    if (!n && !this.layout.clips.length) return;
    const actions: ContextMenuAction[] = n
      ? [
          { id: 'merge', label: this.canMerge ? `Merge ${n} clips` : 'Merge', disabled: !this.canMerge },
          { id: 'unmerge', label: 'Unmerge', disabled: !this.canUnmerge },
          { id: 'd1', label: '', divider: true },
          { id: 'finalize', label: n === 1 ? 'Finalize' : `Finalize ${n} clips` },
          { id: 'd2', label: '', divider: true },
          { id: 'remove', label: n === 1 ? 'Remove from the timeline' : `Remove ${n} from the timeline` },
        ]
      : [{ id: 'finalize', label: 'Finalize all' }];
    this.menu = { position: { x: e.x, y: e.y }, actions };
    this.menuOpening = true;
    setTimeout(() => (this.menuOpening = false));
  }

  onMenuAction(id: string): void {
    this.menu = null;
    if (id === 'merge') this.merge();
    else if (id === 'unmerge') this.unmerge();
    else if (id === 'finalize') this.finalize();
    else if (id === 'remove') this.removeSelected();
  }

  closeMenu(): void {
    if (!this.menuOpening) this.menu = null;
  }

  /** What Finalize acts on: the selection when there is one, else everything on the timeline. */
  get finalizeLabel(): string {
    const n = this.selectedOnTimeline.length;
    return n ? `Finalize selected (${n})` : 'Finalize all';
  }

  /**
   * Finalize the pieces holding the selected clips (all of a merged group, when one of its clips
   * is selected), or everything on the timeline when nothing is selected: each merged group
   * becomes one file, each loose clip its own, and they leave the timeline for Files. A piece
   * back from a file updates that file in place.
   */
  finalize(): void {
    if (!this.ready || !this.layout.clips.length) return;
    const ids = this.selectedOnTimeline;
    const next = finalize(this.state, ids.length ? ids : null);
    if (next === this.state) return;
    this.edit.emit({ next, label: ids.length ? 'Finalize selected' : 'Finalize all' });
    this.selected = new Set();
  }

  /** The files being edited on the timeline, for the toolbar: "Editing File 3". */
  get editingNote(): string {
    const numbers = pieceFileLinks(this.state)
      .filter(l => l?.updates)
      .map(l => this.state.files.findIndex(f => f.id === l!.fileId) + 1);
    return numbers.length ? `Editing File ${numbers.join(', ')}` : '';
  }

  onTimelineEdit(e: CutRoomEdit): void {
    this.edit.emit(e);
  }

  // ── Files ─────────────────────────────────────────────────────────────────
  get totalLength(): number {
    return this.fileRows.reduce((t, r) => t + r.out.length, 0);
  }

  /** The files being edited on the timeline (Export uses their last finalized copy meanwhile). */
  get editingNumbers(): number[] {
    return this.fileRows.filter(r => r.file.editing).map(r => r.n);
  }

  /** The timeline piece under the playhead. */
  get focusedPieceIndex(): number {
    return this.layout.pieces.findIndex(f => this.playheadTime >= f.start && this.playheadTime < f.end);
  }

  fileSub(file: CutFile): string {
    if (file.kind === 'clip') return `clip · ${formatHms(file.clips[0]?.in ?? 0)} - ${formatHms(file.clips[0]?.out ?? 0)}`;
    const joins = [...new Set(file.joins.map(j => JOIN_LABEL[j].replace(' · 0.5s', '').toLowerCase()))].join(', ');
    return `merged · ${file.clips.length} clips · ${joins}`;
  }

  /**
   * Click a file: bring it back to the timeline (at the end) to edit it, selected and under the
   * playhead so Play plays it. One already being edited is found on the timeline.
   */
  onFileClick(row: FileRow): void {
    if (!this.ready) return;
    const next = row.file.editing ? this.state : editFile(this.state, row.file.id);
    if (next !== this.state) this.edit.emit({ next, label: `Edit File ${row.n}` });
    const ids = new Set(Object.entries(next.editing).filter(([, f]) => f === row.file.id).map(([clipId]) => clipId));
    const placed = layoutTimeline(next).clips.filter(p => ids.has(p.clip.sectionId));
    if (!placed.length) return;
    this.pause();
    this.selected = ids;
    this.anchorId = placed[0].clip.sectionId;
    const start = placed[0].start;
    const end = placed[placed.length - 1].end;
    // A new state lands with the next check, and ngOnChanges shows the frame there.
    if (next === this.state) this.seekTo(start);
    else this.playheadTime = start;
    setTimeout(() => this.timeline?.reveal(start, end));
  }

  /** Delete a file: its highlights go back to the bin (and off the timeline, if it is being edited). */
  onDeleteFile(row: FileRow, ev: Event): void {
    ev.stopPropagation();
    if (!this.ready) return;
    const next = deleteFile(this.state, row.file.id);
    if (next !== this.state) this.edit.emit({ next, label: `Delete File ${row.n}` });
  }

  exportNote(row: FileRow): string {
    if (row.file.editing) return 'Editing';
    if (row.exportState === 'changed') return 'Changed since export';
    if (row.exportState === 'exported') return 'Exported';
    return '';
  }

  /** One queue job per file, started at once; then each file is noted as exported as it is now. */
  async export(): Promise<void> {
    const libraryId = this.cutRooms.libraryOf(this.videoId);
    const files = this.state.files;
    if (!this.videoId || !libraryId || !files.length || this.exporting || !this.ready) return;
    this.exporting = true;
    const jobs = buildExportJobs(files.map(fileOutput), { videoId: this.videoId, libraryId, muteSections: this.muteSections });
    try {
      await firstValueFrom(this.http.post(`${this.API_BASE}/queue/jobs/bulk`, { jobs, paused: false }));
      const n = jobs.length;
      this.notifications.success('Export started', `${n} file${n === 1 ? '' : 's'} from the Cut Room queued.`, true);
      // Not an edit (nothing to undo): a record of what was exported, so a later change shows.
      this.edit.emit({ next: markExported(this.state, files), label: null });
    } catch (error) {
      console.error('Cut Room export failed to queue:', error);
      this.notifications.error('Export failed', 'The Cut Room could not queue its files.', true);
    } finally {
      this.exporting = false;
      this.cdr.markForCheck();
    }
  }

  // ── Preview ───────────────────────────────────────────────────────────────
  /** The timeline piece under the playhead (the last one when the playhead is at the end). */
  get focusedPiece(): CutFile | null {
    const i = this.focusedPieceIndex;
    return (i >= 0 ? this.layout.pieces[i] : this.layout.pieces[this.layout.pieces.length - 1])?.piece ?? null;
  }

  /** Where in the focused piece the playhead is, and how long it plays. */
  get fileClock(): string {
    const f = this.layout.pieces[this.focusedPieceIndex] ?? this.layout.pieces[this.layout.pieces.length - 1];
    if (!f) return `${formatHms(0)} / ${formatHms(0)}`;
    return `${formatHms(Math.min(this.playheadTime, f.end) - f.start)} / ${formatHms(f.end - f.start)}`;
  }

  seekTo(t: number): void {
    this.playheadTime = Math.max(0, Math.min(this.layout.duration, t));
    this.piece = clipIndexAt(this.layout, this.playheadTime);
    this.showFrame();
  }

  /** Put the preview on the source frame under the playhead. */
  private showFrame(): void {
    const video = this.previewRef?.nativeElement;
    const p = this.layout.clips[clipIndexAt(this.layout, this.playheadTime)];
    if (video && p) {
      const src = p.clip.in + Math.max(0, Math.min(p.end, this.playheadTime) - p.start);
      if (Math.abs(video.currentTime - src) > 0.04) video.currentTime = src;
    }
    this.applyLook();
  }

  togglePlay(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  /** Play the piece under the playhead to its end, or with Play through on, the timeline to its end. */
  play(rate = 1): void {
    const video = this.previewRef?.nativeElement;
    if (!video || !this.layout.clips.length) return;
    this.playheadTime = playStartTime(this.layout, this.playheadTime, this.playThrough);
    this.piece = clipIndexAt(this.layout, this.playheadTime);
    this.ensureAudio();
    void this.audio?.ctx.resume().catch(() => undefined);
    this.showFrame();
    video.playbackRate = rate;
    video.play().then(() => {
      this.playing = true;
      this.cdr.markForCheck();
      this.timeline?.refresh();
      this.zone.runOutsideAngular(() => { this.raf = requestAnimationFrame(this.tick); });
    }).catch(err => console.error('Cut Room preview could not play:', err));
  }

  pause(): void {
    this.playing = false;
    this.rateIndex = 0;
    cancelAnimationFrame(this.raf);
    this.previewRef?.nativeElement.pause();
  }

  /** P: Play through on or off (it applies at once, also while playing). Remembered for next time. */
  togglePlayThrough(): void {
    this.playThrough = !this.playThrough;
    savePlayThrough(this.playThrough);
  }

  /**
   * Follow the video: move the playhead with it, go on to the next clip when this one reaches its
   * out point (the next clip of its piece, or with Play through on, of the timeline), and stop at
   * the end of the piece (or of the timeline).
   */
  private readonly tick = () => {
    const video = this.previewRef?.nativeElement;
    const p = this.layout.clips[this.piece];
    if (!this.playing || !video || !p) return;
    const src = video.currentTime;
    this.zone.run(() => {
      this.cdr.markForCheck();
      if (src >= p.clip.out - 0.03 || video.ended) {
        const i = nextClipIndex(this.layout, this.piece, this.playThrough);
        const next = this.layout.clips[i];
        if (next) {
          this.piece = i;
          video.currentTime = next.clip.in;
          this.playheadTime = next.start;
          // A clip that ran to the end of the video stopped it: start it again from the next one.
          if (video.paused) video.play().catch(err => console.error('Cut Room preview could not go on:', err));
        } else {
          this.playheadTime = p.end;
          this.pause();
        }
      } else {
        this.playheadTime = Math.max(p.start, Math.min(p.end, p.start + (src - p.clip.in)));
      }
      this.applyLook();
      this.timeline?.refresh();
    });
    if (this.playing) this.raf = requestAnimationFrame(this.tick);
  };

  private applyLook(): void {
    const look = previewLookAt(this.layout, this.playheadTime);
    this.black = look.black;
    const level = Math.max(0, this.volume) * look.gain;
    if (this.audio) this.audio.gain.gain.value = level;
    else if (this.previewRef) this.previewRef.nativeElement.volume = Math.min(1, level);
  }

  /** Route the preview through a gain node, so it can be louder than 100% like Scout. */
  private ensureAudio(): void {
    const video = this.previewRef?.nativeElement;
    if (this.audio || !video) return;
    try {
      const ctx = new AudioContext();
      const gain = ctx.createGain();
      ctx.createMediaElementSource(video).connect(gain);
      gain.connect(ctx.destination);
      video.volume = 1;
      this.audio = { ctx, gain };
    } catch (error) {
      // The element still plays at up to 100% through its own volume.
      console.warn('Cut Room preview: no Web Audio, volume capped at 100%:', error);
    }
  }

  // ── Snap to words (N): trims land on the transcript's words; Scout shares the toggle ──
  private get videoWords() {
    return this.videoId ? this.wordSnap.wordsOf(this.videoId)() : null;
  }

  /** The video's words, when it has them. */
  get snapWords(): WordTimes | null {
    return readyWords(this.videoWords);
  }

  /** Why trims can't snap to words here (null: they can). */
  get snapUnavailable(): string | null {
    return snapUnavailableReason(this.videoWords);
  }

  get snapToWords(): boolean {
    return this.wordSnap.enabled();
  }

  toggleSnapToWords(): void {
    if (this.snapUnavailable) return;
    this.wordSnap.toggle();
  }

  // ── Keys (Scout hands them over while the Cut Room is open) ───────────────
  onKeydown(event: KeyboardEvent): void {
    // The right-click menu takes the keys while it is open (it closes itself on Escape).
    if (this.menu) {
      if (event.key === 'Escape') this.closeMenu();
      return;
    }
    const meta = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (meta && key === 'g') {
      event.preventDefault();
      if (event.shiftKey) this.unmerge();
      else this.merge();
    } else if (meta && event.key === 'Enter') {
      event.preventDefault();
      this.finalize();
    } else if (meta && (key === '=' || key === '+')) {
      event.preventDefault();
      this.timeline?.zoomBy(1.25);
    } else if (meta && key === '-') {
      event.preventDefault();
      this.timeline?.zoomBy(1 / 1.25);
    } else if (meta && key === '0') {
      event.preventDefault();
      this.timeline?.zoomToFit();
    } else if (meta && key === 'a') {
      event.preventDefault();
      this.selected = new Set(clipOrder(this.state));
    } else if (meta && key === 'e') {
      event.preventDefault();
      void this.export();
    } else if (meta) {
      return;
    } else if (event.code === 'Space') {
      event.preventDefault();
      this.togglePlay();
    } else if (key === 'p') {
      event.preventDefault();
      this.togglePlayThrough();
    } else if (key === SNAP_KEY && !event.altKey) {
      event.preventDefault();
      this.toggleSnapToWords();
    } else if (key === 'k') {
      event.preventDefault();
      this.pause();
    } else if (key === 'l') {
      event.preventDefault();
      if (this.playing) {
        this.rateIndex = Math.min(L_RATES.length - 1, this.rateIndex + 1);
        const video = this.previewRef?.nativeElement;
        if (video) video.playbackRate = L_RATES[this.rateIndex];
      } else {
        this.play();
      }
    } else if (key === 'j' || event.key === 'ArrowLeft') {
      event.preventDefault();
      this.skip(-SKIP_SECONDS);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.skip(SKIP_SECONDS);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      this.removeSelected();
    } else if (event.key === 'Escape') {
      this.clearSelection();
    }
  }

  private skip(seconds: number): void {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.seekTo(this.playheadTime + seconds);
    this.timeline?.refresh();
    if (wasPlaying) this.play();
  }
}
