import { Component, signal, computed, effect, untracked, ViewChild, ElementRef, OnInit, OnDestroy, inject, HostListener, NgZone } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Router, ActivatedRoute } from '@angular/router';
import { firstValueFrom, timer, Subscription } from 'rxjs';
import { ExportDialogComponent, ExportDialogData } from '../export-dialog/export-dialog.component';
import { NavigationService } from '../../services/navigation.service';
import { LibraryService } from '../../services/library.service';
import { WebsocketService } from '../../services/websocket.service';
import { TourService } from '../../services/tour.service';
import {
  VideoEditorState,
  VideoClip,
  VideoMetadata,
  EditorSettings,
  TimelineSection,
  TimelineChapter,
  CategoryFilter,
  ZoomState,
  AnalysisData,
  TimelineSelection,
  CustomMarker,
  MuteSection,
  EditorTab,
  createEditorTab,
  getDefaultPlayerVolume,
  setDefaultPlayerVolume
} from '../../models/video-editor.model';
import {
  FlagFilter,
  FLAG_FILTERS,
  loadFlagFilter,
  passesFlagFilter,
  saveFlagFilter,
} from '../../models/flag-filter';
import { TranscriptionSegment } from '../../models/video-info.model';
import { ChatMarker } from '../../models/video-chat.model';

// Sub-components
import { MediaDisplayComponent } from './media-display/media-display.component';
import { SidebarWindow } from './sidebar-window';
import { AnalysisPanelComponent } from './analysis-panel/analysis-panel.component';
import { TimelineRulerComponent } from './timeline/timeline-ruler/timeline-ruler.component';
import { TimelinePlayheadComponent } from './timeline/timeline-playhead/timeline-playhead.component';
import { TimelineTrackComponent } from './timeline/timeline-track/timeline-track.component';
import { MuteResizeEvent } from './timeline/timeline-mute-layer/timeline-mute-layer.component';
import { SectionResizeEvent } from './timeline/timeline-band/timeline-band.component';
import { EditorHistory, EditorRowIds, EditorRows, idsOfRows } from './editor-history';
import { TimelineZoomBarComponent } from './timeline/timeline-zoom-bar/timeline-zoom-bar.component';
import { TimelineWaveformComponent } from './timeline/timeline-waveform/timeline-waveform.component';
import { maxZoomLevel } from './timeline/visible-span';
import { ContextMenuComponent, ContextMenuAction, ContextMenuPosition } from './context-menu/context-menu.component';
import { MarkerDialogComponent, MarkerDialogData } from './marker-dialog/marker-dialog.component';
import { KeyboardShortcutsDialogComponent } from './keyboard-shortcuts-dialog/keyboard-shortcuts-dialog.component';
import { TabBarComponent } from './tab-bar/tab-bar.component';
import { ScoutTitlebarComponent } from './scout-titlebar/scout-titlebar.component';
import { ScoutTransportComponent } from './transport/scout-transport.component';
import { BorderAspect, adjacentStart, fasterSpeed, slowerSpeed } from './transport/transport';
import { TimelineToolbarComponent } from './timeline/timeline-toolbar/timeline-toolbar.component';
import { offsetAbout, wheelPanSeconds, wheelZoomFactor, ZOOM_STEP, zoomLevelAt, zoomSliderPos } from './timeline/zoom-slider';
import { UiIconComponent } from '../../ui';
import { getApiBase } from '../../core/runtime-url';
import { CrucibleReadinessService } from '../../services/crucible-readiness.service';
import { PipelinePresetsService } from '../../core/stores/pipeline-presets.service';
import { splitAiModelValue } from '../../models/ai-model-value';
import { leafChapters, storyStarts } from './analysis-panel/chapter-outline';
import { inSidePanelOrder } from './analysis-panel/side-panel-order';
import { CutRoomComponent, CutRoomEdit } from '../cut-room/cut-room.component';
import { FCP_AUDIO } from '../fcp-look/fcp-look';
import { VideoWaveform } from '../fcp-look/video-waveform';
import { CutRoomService } from '../cut-room/cut-room.service';
import { WordSnapService, readyWords, snapUnavailableReason } from '../word-snap/word-snap.service';
import { SNAP_KEY, SnapSide, snapActive, snapEdge } from '../word-snap/word-snap';
import { CutRoomState, addHighlights, keptSectionIds, keptSpans, openProject, removeHighlightEverywhere, setOpenProject, withExportsOf } from '../cut-room/cut-room-model';

// Tool types for editor
export enum EditorTool {
  CURSOR = 'cursor',
  HIGHLIGHT = 'highlight'
}

/**
 * Bright colors for categories the table doesn't know: a marker set, a
 * highlights pass, a user's own category. Never the default gray, which
 * disappears against the waveform, and none repeats a flag category's color.
 * Handed out per video in name order (colorSets), so the sets on one timeline
 * all differ.
 */
// The same 500/600 weight as the flag colors above, in the hues they don't use.
/**
 * A text field, where keys (Cmd+Z included) belong to the field, not the
 * editor. Checked by tag rather than instanceof: the popped-out sidebar's
 * elements come from another window, whose HTMLInputElement is another class.
 * Range sliders, checkboxes and selects keep focus after a click but are not
 * text entry, so shortcuts still work after using them.
 */
const TEXT_INPUT_TYPES = new Set([
  'text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date',
  'datetime-local', 'month', 'week', 'time'
]);
function isTextEntry(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  return tag === 'INPUT' && TEXT_INPUT_TYPES.has((el as HTMLInputElement).type);
}

/**
 * A highlight drag shorter than this, in screen pixels, is a click: it seeks,
 * and makes no marker (a hand on the mouse jitters a pixel or two).
 */
const MIN_HIGHLIGHT_DRAG_PX = 5;
/** How far a press on the timeline moves (px) before it is a scrub, not a click. */
const SCRUB_START_PX = 3;

/** What a marker made by dragging a highlight says and is filed under, until it is renamed. */
const DRAG_MARKER_TEXT = 'New marker';
const DRAG_MARKER_CATEGORY = 'marker';

function sameSelection(a: TimelineSelection | null, b: TimelineSelection | null): boolean {
  if (!a || !b) return a === b;
  return a.startTime === b.startTime && a.endTime === b.endTime;
}

const SET_COLORS = ['#3b82f6', '#10b981', '#14b8a6', '#0ea5e9', '#6366f1', '#22c55e', '#0891b2', '#2563eb'];

function isKnownCategory(category: string | null | undefined): boolean {
  return !!CATEGORY_COLORS[(category ?? '').toLowerCase()];
}

/** Colors the sections of categories the table doesn't know, distinct per video. */
function colorSets<T extends { category: string; color: string }>(sections: T[]): T[] {
  const unknown = [...new Set(sections.map(s => s.category).filter(c => c && c !== 'unknown' && !isKnownCategory(c)))]
    .sort((a, b) => a.localeCompare(b));
  const colorOf = new Map(unknown.map((c, i) => [c, SET_COLORS[i % SET_COLORS.length]] as const));
  return sections.map(s => colorOf.has(s.category) ? { ...s, color: colorOf.get(s.category)! } : s);
}

// Category colors for different analysis types
const CATEGORY_COLORS: Record<string, string> = {
  'shocking': '#f59e0b',          // Amber
  'political-violence': '#b91c1c', // Dark Red
  'hate': '#dc2626',              // Red
  'violence': '#ef4444',          // Red
  'extremism': '#f97316',         // Orange
  'misinformation': '#eab308',    // Yellow
  'conspiracy': '#a855f7',        // Purple
  'christian-nationalism': '#ec4899', // Pink
  'false-prophecy': '#8b5cf6',    // Violet
  // Legacy categories
  'hate speech': '#dc2626',
  'harmful content': '#f97316',
  'political': '#0d6efd',
  'educational': '#198754',
  'entertainment': '#6610f2',
  'news': '#0dcaf0',
  'false prophecy': '#8b5cf6',
  'prophecy': '#8b5cf6',
  'spiritual': '#20c997',
  'testimony': '#0dcaf0',
  'teaching': '#198754',
  'worship': '#6610f2',
  'prayer': '#ec4899',
  'christian nationalism': '#ec4899',
  'nationalism': '#ec4899',
  'political violence': '#b91c1c',
  'rhetoric': '#fd7e14',
  'propaganda': '#ffc107',
  'fear-mongering': '#e83e8c',
  'apocalyptic': '#6f42c1',
  'end times': '#6f42c1',
  'biblical': '#0d6efd',
  'scripture': '#0dcaf0',
  'sermon': '#198754',
  'commentary': '#17a2b8',
  'interview': '#6610f2',
  'discussion': '#20c997',
  'introduction': '#adb5bd',
  'conclusion': '#adb5bd',
  'music': '#e83e8c',
  'advertisement': '#ffc107',
  'promotion': '#fd7e14',
  'default': '#6c757d'
};

@Component({
  selector: 'app-video-player',
  standalone: true,
  imports: [
    CommonModule,
    MediaDisplayComponent,
    AnalysisPanelComponent,
    TimelineRulerComponent,
    TimelinePlayheadComponent,
    TimelineTrackComponent,
    TimelineZoomBarComponent,
    TimelineWaveformComponent,
    ContextMenuComponent,
    MarkerDialogComponent,
    ExportDialogComponent,
    KeyboardShortcutsDialogComponent,
    TabBarComponent,
    CutRoomComponent,
    ScoutTitlebarComponent,
    ScoutTransportComponent,
    TimelineToolbarComponent,
    UiIconComponent
  ],
  templateUrl: './video-player.component.html',
  styleUrls: ['./video-player.component.scss']
})
export class VideoPlayerComponent implements OnInit, OnDestroy {
  // Expose Math for template use
  Math = Math;

  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private navService = inject(NavigationService);
  private libraryService = inject(LibraryService);
  private http = inject(HttpClient);
  private tourService = inject(TourService);
  private websocketService = inject(WebsocketService);
  private readiness = inject(CrucibleReadinessService);
  private pipelinePresets = inject(PipelinePresetsService);
  private zone = inject(NgZone);
  private cutRooms = inject(CutRoomService);
  private wordSnap = inject(WordSnapService);

  private readonly API_BASE = getApiBase();
  private readonly MAX_TABS = 15;

  // Tab management
  tabs = signal<EditorTab[]>([]);
  activeTabId = signal<string | null>(null);
  currentGroupNumber = signal<number | null>(null);
  private isRestoringTab = false; // Flag to ignore time updates during tab restore
  private pendingSeekTime: number | null = null; // Time to seek to after video loads
  private restoreTabTimeout?: ReturnType<typeof setTimeout>; // Fallback to clear isRestoringTab if the video never reports a duration (e.g. media error)
  private errorReloads: number[] = []; // when onVideoError last reloaded the video (at most 3 in a minute)

  // Computed active tab - derives current state from tabs array
  activeTab = computed(() => {
    const tabId = this.activeTabId();
    if (!tabId) return null;
    return this.tabs().find(t => t.id === tabId) || null;
  });

  @ViewChild(MediaDisplayComponent) videoPlayer?: MediaDisplayComponent;
  @ViewChild('videoPlayerArea', { static: false }) videoPlayerArea?: ElementRef<HTMLDivElement>;
  @ViewChild('analysisSidebar') private analysisSidebar?: ElementRef<HTMLDivElement>;
  @ViewChild(CutRoomComponent) private cutRoomView?: CutRoomComponent;

  // Keyboard shortcuts
  @HostListener('document:keydown', ['$event'])
  handleKeyboardEvent(event: KeyboardEvent) {
    // Typing in a text field: its keys (and its own Cmd+Z) belong to it.
    if (isTextEntry(event.target)) {
      return;
    }

    // Cmd+Z undo, Cmd+Shift+Z redo (Ctrl on Windows, where Ctrl+Y redoes too).
    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'z' || (key === 'y' && event.ctrlKey && !event.metaKey)) {
        event.preventDefault();
        if (key === 'y' || event.shiftKey) {
          this.redo();
        } else {
          this.undo();
        }
        return;
      }
    }

    // The Cut Room covers Scout: its keys are the Cut Room's (undo and redo above are shared).
    if (this.cutRoomOpen()) {
      this.cutRoomView?.onKeydown(event);
      return;
    }

    // Delete, Backspace or Cmd+X: remove the selected marker (clicked on the
    // timeline or in the list) from this video's highlights, as the list's own
    // delete button does. The video is untouched, and Cmd+Z brings it back.
    const cut = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'x';
    if (event.key === 'Delete' || event.key === 'Backspace' || cut) {
      const selected = this.editorState().selectedSection;
      if (selected && this.sections().some(section => section.id === selected.id)) {
        event.preventDefault();
        this.editorState.update(state => ({ ...state, selectedSection: undefined }));
        void this.onMarkerDelete(selected.id);
      }
      return;
    }

    if (event.code === 'Space') {
      event.preventDefault();
      this.togglePlayPause();
    }

    // Arrow keys to seek
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.skipBackward(5);
    }

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.skipForward(5);
    }

    // Fullscreen with F key
    if ((event.key === 'f' || event.key === 'F') && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      this.toggleFullscreen();
    }

    // Zoom in/out with Cmd+Plus/Minus (or Ctrl on Windows)
    // Cmd+E for export dialog
    // Tab shortcuts
    if (event.metaKey || event.ctrlKey) {
      if (event.key === '=' || event.key === '+') {
        event.preventDefault();
        this.zoomIn();
      } else if (event.key === '-') {
        event.preventDefault();
        this.zoomOut();
      } else if (event.key === '0') {
        event.preventDefault();
        this.resetZoom();
      } else if (event.key === 'e' || event.key === 'E') {
        event.preventDefault();
        console.log('Cmd+E pressed, opening export dialog');
        this.openExportDialog();
      } else if (event.key === 'w' || event.key === 'W') {
        // Cmd+W: Close current tab
        event.preventDefault();
        const tabId = this.activeTabId();
        if (tabId) {
          this.closeTab(tabId);
        }
      } else if (event.shiftKey && event.key === '[') {
        // Cmd+Shift+[: Previous tab
        event.preventDefault();
        this.switchToPreviousTab();
      } else if (event.shiftKey && event.key === ']') {
        // Cmd+Shift+]: Next tab
        event.preventDefault();
        this.switchToNextTab();
      } else if (event.key >= '1' && event.key <= '9') {
        // Cmd+1-9: Switch to tab by number
        event.preventDefault();
        const tabIndex = parseInt(event.key) - 1;
        const tabs = this.tabs();
        if (tabIndex < tabs.length) {
          this.switchTab(tabs[tabIndex].id);
        }
      }
    }

    // L to increase speed (and start playing if stopped)
    if ((event.key === 'l' || event.key === 'L') && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      this.increasePlaybackSpeed();
    }

    // J to decrease speed
    if ((event.key === 'j' || event.key === 'J') && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      this.decreasePlaybackSpeed();
    }

    // N: Snap to words on or off
    if (event.key.toLowerCase() === SNAP_KEY && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      this.toggleSnapToWords();
    }

    // A for cursor tool
    if ((event.key === 'a' || event.key === 'A') && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      this.setTool(EditorTool.CURSOR);
    }

    // R for highlight/range tool
    if ((event.key === 'r' || event.key === 'R') && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      this.setTool(EditorTool.HIGHLIGHT);
    }

    // M for marker at playhead, Shift+M for marker on selection
    if ((event.key === 'm' || event.key === 'M') && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      if (event.shiftKey && this.highlightSelection()) {
        // Shift+M: Add marker for current selection
        const selection = this.highlightSelection()!;
        this.openMarkerDialog(selection.startTime, selection.endTime);
      } else {
        // M: Add marker at playhead
        this.addMarker();
      }
    }

    // U for mute selection (Shift+U)
    if ((event.key === 'u' || event.key === 'U') && event.shiftKey) {
      event.preventDefault();
      if (this.highlightSelection()) {
        this.addMuteSection();
      }
    }

    // Escape to close dialogs
    if (event.key === 'Escape') {
      if (this.showKeyboardShortcuts()) {
        this.showKeyboardShortcuts.set(false);
      }
      if (this.showContextMenu$()) {
        this.showContextMenu$.set(false);
      }
      if (this.showMarkerDialog()) {
        this.showMarkerDialog.set(false);
      }
    }

    // ? to show keyboard shortcuts (Shift+/)
    if (event.key === '?' || (event.shiftKey && event.code === 'Slash')) {
      event.preventDefault();
      this.showKeyboardShortcuts.update(v => !v);
    }
  }

  // Bound wheel handler for proper cleanup
  private wheelHandler = (event: WheelEvent) => {
    // The Cut Room's timeline zooms and scrolls itself; Scout's stays where it was.
    if (this.cutRoomOpen()) return;

    // Check if over timeline area
    const timeline = (event.target as HTMLElement).closest('.timeline-area');

    if (event.metaKey || event.ctrlKey) {
      // Zoom with Ctrl/Cmd + wheel
      event.preventDefault();
      event.stopPropagation();

      // As the Cut Room zooms: in proportion to how far it scrolled, so a Magic Mouse or
      // trackpad's stream of small deltas zooms smoothly instead of a whole step per event.
      const factor = wheelZoomFactor(event.deltaY, event.deltaMode);
      if (factor === 1) return;
      if (timeline) {
        const rect = timeline.getBoundingClientRect();
        this.zoomBy(factor, (event.clientX - rect.left) / rect.width);
      } else {
        // Not over timeline, zoom on playhead
        this.zoomBy(factor);
      }
    } else if (timeline) {
      // Horizontal scroll/pan over timeline without modifiers
      const state = this.editorState();
      const visibleDuration = state.duration / state.zoomState.level;
      const maxOffset = state.duration - visibleDuration;

      if (maxOffset > 0) {
        event.preventDefault();

        // Use deltaX for horizontal scroll, deltaY for vertical wheel
        const delta = event.deltaX !== 0 ? event.deltaX : event.deltaY;

        // Pixel for pixel, as the Cut Room pans
        const scrollAmount = wheelPanSeconds(delta, visibleDuration, timeline.getBoundingClientRect().width);
        const newOffset = Math.max(0, Math.min(maxOffset, state.zoomState.offset + scrollAmount));

        this.onZoomChange({
          ...state.zoomState,
          offset: newOffset
        });
      }
    }
  };

  zoomIn(targetPercent?: number) {
    this.zoomBy(ZOOM_STEP, targetPercent);
  }

  zoomOut(targetPercent?: number) {
    this.zoomBy(1 / ZOOM_STEP, targetPercent);
  }

  /**
   * Zoom by `factor` (above 1 in, below 1 out), keeping the time under the pointer
   * (`targetPercent` of the timeline's width) where it is, else centring the playhead.
   * Never past a few frames filling the timeline, nor out past the whole video.
   */
  zoomBy(factor: number, targetPercent?: number) {
    const currentZoom = this.editorState().zoomState;
    const duration = this.editorState().duration;
    const newLevel = Math.max(1, Math.min(currentZoom.level * factor, maxZoomLevel(duration)));
    if (newLevel === currentZoom.level) return;

    const centerTime = targetPercent !== undefined
      ? currentZoom.offset + targetPercent * (duration / currentZoom.level)
      : this.editorState().currentTime;
    const newVisibleDuration = duration / newLevel;
    const anchored = targetPercent !== undefined
      ? centerTime - targetPercent * newVisibleDuration
      : centerTime - newVisibleDuration / 2;
    const maxOffset = Math.max(0, duration - newVisibleDuration);

    this.onZoomChange({
      level: newLevel,
      offset: Math.max(0, Math.min(anchored, maxOffset))
    });
  }

  resetZoom() {
    this.onZoomChange({
      level: 1,
      offset: 0
    });
  }

  /** The toolbar's zoom slider: zoom about the playhead, which stays where it is on screen (the middle when it is out of view). */
  onZoomSlider(position: number) {
    const state = this.editorState();
    const duration = state.duration;
    if (!(duration > 0)) return;
    const level = zoomLevelAt(position, maxZoomLevel(duration));
    const visible = duration / state.zoomState.level;
    const onScreen = (state.currentTime - state.zoomState.offset) / visible;
    const inView = onScreen >= 0 && onScreen <= 1;
    const anchor = inView ? state.currentTime : state.zoomState.offset + visible / 2;
    this.onZoomChange({ level, offset: offsetAbout(anchor, inView ? onScreen : 0.5, level, duration) });
  }

  getFullscreenZoomPercent(): number {
    const level = this.editorState().zoomState.level;
    const duration = this.editorState().duration;
    const maxZoom = maxZoomLevel(duration);
    if (maxZoom <= 1) return 0;
    return (Math.log(level) / Math.log(maxZoom)) * 100;
  }

  // Video data from route state
  videoId = signal<string | null>(null);
  private videoPath = signal<string | null>(null);
  private videoTitle = signal<string>('Untitled Video');
  /** The video's file name, shown whole above the picture (metadata.filename becomes the suggested title once analyzed). */
  readonly fileName = signal('');

  // True when opened in a separate popout window
  isPopoutMode = false;

  // Track if video has analysis
  hasAnalysis = signal(false);

  // Loading state
  isLoading = signal(true);
  errorMessage = signal<string | null>(null);

  // Editor state
  editorState = signal<VideoEditorState>({
    currentTime: 0,
    duration: 120,
    isPlaying: false,
    volume: getDefaultPlayerVolume(),
    playbackRate: 1,
    zoomState: { level: 1, offset: 0 }
  });

  /** The volume new videos open at; "Set default" saves the current one. */
  defaultVolume = signal(getDefaultPlayerVolume());

  /** Whether the slider sits at the saved default (to the displayed percent). */
  isAtDefaultVolume = computed(() =>
    Math.round(this.editorState().volume * 100) === Math.round(this.defaultVolume() * 100));

  // Current active tool
  currentTool = signal<EditorTool>(EditorTool.CURSOR);

  // Video scale/zoom
  videoScale = signal<number>(1.0); // 1.0 = normal, 2.0 = 2x zoom

  // 16:9 border overlay dimensions (calculated by ResizeObserver)
  borderWidth = signal<number>(0);
  borderHeight = signal<number>(0);
  showBorder = signal<boolean>(false);
  borderAspectRatio = signal<BorderAspect>('16:9');
  private resizeObserver?: ResizeObserver;

  // True once the video has played through to its final frame. Drives the
  // glowing/pulsing "finished" border. Cleared as soon as playback resumes,
  // the user seeks, or a different video is loaded.
  videoCompleted = signal<boolean>(false);

  // Selection state for highlighting
  highlightSelection = signal<TimelineSelection | null>(null);
  isSelecting = signal(false);
  selectionStart = signal<number | null>(null);

  // Mute sections for audio censoring
  muteSections = signal<MuteSection[]>([]);
  selectedMuteSection = signal<MuteSection | undefined>(undefined);
  // Track if we're in muted state due to mute section (not user manually muting)
  private isAutoMuted = false;

  // Context menu state
  showContextMenu$ = signal(false);
  contextMenuPosition = signal<ContextMenuPosition>({ x: 0, y: 0 });
  contextMenuActions = signal<ContextMenuAction[]>([]);

  // Marker dialog state
  showMarkerDialog = signal(false);
  markerDialogData = signal<MarkerDialogData | null>(null);

  /**
   * In-editor error toast (fallback-audit critical #7): the popout editor has
   * no notification surface — marker/chapter/mute save failures were console
   * only, silently losing the user's on-air marks. Cleared by timer or click.
   */
  editorErrorToast = signal<string | null>(null);
  private editorToastSub?: Subscription;

  /** Show an error toast inside the editor window and log the full error. */
  private showEditorError(message: string, error: unknown): void {
    console.error(`[Editor] ${message}:`, error);
    this.editorErrorToast.set(message);
    this.editorToastSub?.unsubscribe();
    this.editorToastSub = timer(6000).subscribe(() => this.editorErrorToast.set(null));
  }

  dismissEditorError(): void {
    this.editorToastSub?.unsubscribe();
    this.editorErrorToast.set(null);
  }

  /** A neutral note inside the editor (what was queued), cleared like the error toast. */
  editorInfoToast = signal<string | null>(null);
  private editorInfoSub?: Subscription;

  private showEditorInfo(message: string): void {
    this.editorInfoToast.set(message);
    this.editorInfoSub?.unsubscribe();
    this.editorInfoSub = timer(6000).subscribe(() => this.editorInfoToast.set(null));
  }

  dismissEditorInfo(): void {
    this.editorInfoSub?.unsubscribe();
    this.editorInfoToast.set(null);
  }

  /**
   * Cmd+Z / Cmd+Shift+Z: undo and redo of the editor's changes — sections and
   * markers (add, delete, resize), chapters (add, delete), mutes (add, delete,
   * resize) and the highlight. One history per video, kept for the session.
   */
  readonly history = new EditorHistory();

  undo(): Promise<void> {
    return this.stepHistory('undo');
  }

  redo(): Promise<void> {
    return this.stepHistory('redo');
  }

  private async stepHistory(direction: 'undo' | 'redo'): Promise<void> {
    const videoId = this.videoId();
    if (!videoId) return;
    const can = direction === 'undo' ? this.history.canUndo(videoId) : this.history.canRedo(videoId);
    if (!can) {
      this.showEditorInfo(`Nothing to ${direction}`);
      return;
    }
    try {
      const step = await this.history[direction](videoId);
      if (step) this.showEditorInfo(`${direction === 'undo' ? 'Undid' : 'Redid'}: ${step.label}`);
    } catch (error) {
      this.showEditorError(`Couldn't ${direction} that, so it was skipped`, error);
      // Show what is stored now, whatever part of the step landed.
      await this.reloadEditorRows(videoId).catch(() => undefined);
    }
  }

  /** Delete editor rows and get them back in full (for undo). Throws when the delete fails. */
  private async removeEditorRows(videoId: string, ids: EditorRowIds): Promise<EditorRows> {
    const response = await firstValueFrom(
      this.http.post<{ success: boolean; removed?: EditorRows; error?: string }>(
        `${this.API_BASE}/database/videos/${videoId}/editor-rows/remove`, ids
      )
    );
    if (!response.success) throw new Error(response.error || 'Delete failed');
    return response.removed ?? {};
  }

  /** Put rows from removeEditorRows back exactly as they were. */
  private async restoreEditorRows(videoId: string, rows: EditorRows): Promise<void> {
    const response = await firstValueFrom(
      this.http.post<{ success: boolean; error?: string }>(
        `${this.API_BASE}/database/videos/${videoId}/editor-rows/restore`, rows
      )
    );
    if (!response.success) throw new Error(response.error || 'Restore failed');
  }

  private async reloadEditorRows(videoId: string): Promise<void> {
    await Promise.all([this.loadAnalysisForVideo(videoId), this.loadMuteSections(videoId)]);
  }

  /**
   * Record rows that were just added or removed. Undo and redo move them
   * between the library and this step: a removal hands back the rows exactly
   * as stored (ids, scores, outline links), so a redo after an undo restores
   * the same rows. `selection` is the highlight before and after, when the
   * change also cleared it (a marker made from a highlight).
   */
  private recordRows(
    videoId: string,
    label: string,
    change: 'added' | 'removed',
    what: { ids: EditorRowIds; rows?: EditorRows },
    selection?: { before: TimelineSelection | null; after: TimelineSelection | null }
  ): void {
    let rows: EditorRows = what.rows ?? {};
    const take = async () => { rows = await this.removeEditorRows(videoId, what.ids); };
    const put = () => this.restoreEditorRows(videoId, rows);
    const apply = async (run: () => Promise<void>, highlight: TimelineSelection | null | undefined) => {
      await run();
      await this.reloadEditorRows(videoId);
      if (selection) this.highlightSelection.set(highlight ?? null);
    };
    this.history.record(videoId, {
      label,
      undo: () => apply(change === 'added' ? take : put, selection?.before),
      redo: () => apply(change === 'added' ? put : take, selection?.after),
    });
  }

  /**
   * Record a highlight change that just finished (a drag, a handle, in/out
   * point, a clear), when it changed anything.
   */
  private recordSelection(label: string, before: TimelineSelection | null): void {
    const videoId = this.videoId();
    const after = this.highlightSelection();
    if (!videoId || sameSelection(before, after)) return;
    this.history.record(videoId, {
      label,
      undo: () => this.highlightSelection.set(before),
      redo: () => this.highlightSelection.set(after),
    });
  }

  /** Save a section's (or custom marker's) edges. Throws when the save fails. */
  private async saveSectionBounds(videoId: string, sectionId: string, bounds: { startTime: number; endTime: number }): Promise<void> {
    const response = await firstValueFrom(
      this.http.patch<{ success: boolean; error?: string }>(
        `${this.API_BASE}/database/videos/${videoId}/sections/${sectionId}`,
        { startSeconds: bounds.startTime, endSeconds: bounds.endTime }
      )
    );
    if (!response.success) throw new Error(response.error || 'Resize failed');
  }

  /** Save a new custom marker and return its id. Throws when the save fails. */
  private async postMarker(videoId: string, startSeconds: number, endSeconds: number, text: string, category: string): Promise<string> {
    const result = await firstValueFrom(
      this.http.post<{ success: boolean; sectionId?: string; error?: string }>(`${this.API_BASE}/database/analysis-sections`, {
        videoId,
        startSeconds,
        endSeconds,
        title: text,
        description: text,
        category
      })
    );
    if (!result.success || !result.sectionId) throw new Error(result.error || 'Marker save failed');
    return result.sectionId;
  }

  /**
   * Rename a section or custom marker (and file it under `category`, when
   * given). Returns the row as it was, for undo. Throws when the save fails.
   */
  private async saveSectionText(videoId: string, sectionId: string, text: string, category?: string): Promise<EditorRows> {
    const response = await firstValueFrom(
      this.http.patch<{ success: boolean; previous?: EditorRows; error?: string }>(
        `${this.API_BASE}/database/videos/${videoId}/sections/${sectionId}/text`, { text, category }
      )
    );
    if (!response.success) throw new Error(response.error || 'Rename failed');
    return response.previous ?? {};
  }

  /**
   * Record a rename that just saved. Undo puts the row back as it was (text,
   * category, every column); redo saves the new words again. `selection` is
   * the highlight before and after, when the rename also cleared it.
   */
  private recordRename(
    videoId: string,
    label: string,
    rename: { id: string; text: string; category?: string; previous: EditorRows },
    selection?: { before: TimelineSelection | null; after: TimelineSelection | null }
  ): void {
    const apply = async (run: () => Promise<unknown>, highlight: TimelineSelection | null | undefined) => {
      await run();
      await this.loadAnalysisForVideo(videoId);
      if (selection) this.highlightSelection.set(highlight ?? null);
    };
    this.history.record(videoId, {
      label,
      undo: () => apply(() => this.restoreEditorRows(videoId, rename.previous), selection?.before),
      redo: () => apply(() => this.saveSectionText(videoId, rename.id, rename.text, rename.category), selection?.after),
    });
  }

  /** Save a mute section's edges. Throws when the save fails. */
  private async saveMuteBounds(sectionId: string, startSeconds: number, endSeconds: number): Promise<void> {
    const response = await firstValueFrom(this.libraryService.updateMuteSection(sectionId, startSeconds, endSeconds));
    if (!response.success) throw new Error(response.error || 'Resize failed');
  }

  /** The chapter whose flag analysis is being queued (its button waits). */
  chapterAnalyzeBusyId = signal<string | null>(null);
  /** Chapter analysis is an AI action: disabled, with the reason, while Crucible is not ready. */
  chapterAnalyzeLocked = computed(() => (this.readiness.ready() ? null : this.readiness.reason()));

  /**
   * Dismissible chip: AI analysis/sections failed to load — the timeline is
   * rendering without them (progressive render stands, silence doesn't).
   */
  analysisLoadFailed = signal(false);

  // ---- Cut Room --------------------------------------------------------------
  /** The Cut Room view is open over Scout (Scout stays as it was underneath). */
  cutRoomOpen = signal(false);
  /** The open video's Cut Room: its projects, and the other videos it imports highlights from. */
  // ── Snap to words (N): edges dragged on the timeline land on the transcript's words ──
  /** The open video's words, as far as they are known. */
  videoWords = computed(() => {
    const id = this.videoId();
    return id ? this.wordSnap.wordsOf(id)() : null;
  });
  /** Its words with their times, when it has them. */
  snapWords = computed(() => readyWords(this.videoWords()));
  /** The toggle, shared with the Cut Room and remembered. */
  snapToWords = this.wordSnap.enabled;
  /** Why snapping isn't available for this video (null: it is). */
  snapUnavailable = computed(() => snapUnavailableReason(this.videoWords()));
  /** Where a dragged edge has snapped to a word, for the snap line; null while not snapped. */
  snapLineTime = signal<number | null>(null);

  toggleSnapToWords(): void {
    if (this.snapUnavailable()) return;
    this.wordSnap.toggle();
  }

  /**
   * A dragged edge at `time` on its word: the nearest word start (a start edge) or end (an end
   * edge) within a few pixels, while Snap to words is on (⌥ held inverts it for the drag). Moves
   * the snap line there, or takes it away.
   */
  private snapDraggedEdge(time: number, side: SnapSide, event: MouseEvent): number {
    const words = readyWords(this.videoWords());
    if (!words || !snapActive(this.snapToWords(), event.altKey)) {
      this.snapLineTime.set(null);
      return time;
    }
    const result = snapEdge(time, side, words, this.timelinePixelsPerSecond());
    this.snapLineTime.set(result.snapped ? result.time : null);
    return result.time;
  }

  /** The track's pixels per second at the current zoom (0 when it isn't laid out). */
  private timelinePixelsPerSecond(): number {
    const container = document.querySelector('.track-content .timeline-track-container') as HTMLElement | null;
    const state = this.editorState();
    const visible = state.duration / state.zoomState.level;
    if (!container || !(visible > 0)) return 0;
    return container.getBoundingClientRect().width / visible;
  }

  cutRoomState = computed(() => this.cutRooms.stateOf(this.videoId()));
  cutRoomReady = computed(() => this.cutRooms.isLoaded(this.videoId()));
  /** Kept: this video's highlights used in any project of its Cut Room (the side panel's ticks). */
  keptIds = computed(() => {
    const videoId = this.videoId();
    return videoId ? keptSectionIds(this.cutRoomState(), videoId) : new Set<string>();
  });
  /** The kept clips' ranges as trimmed in their projects, for the orange outlines on Scout's timeline. */
  keptOutlineSpans = computed(() => {
    const videoId = this.videoId();
    return videoId ? keptSpans(this.cutRoomState(), videoId) : [];
  });
  /** The Cut Room's Highlights: this video's, as the side panel lists them (its filters, its order). */
  cutRoomHighlights = computed(() => inSidePanelOrder(this.filteredSections()));
  /** A clip's colour: its row's, as Scout draws it, or its category's once the row is gone. */
  private sectionColors = computed(() => new Map(this.sections().map(s => [s.id, s.color] as const)));
  readonly cutRoomColorOf = (sectionId: string, category: string): string =>
    this.sectionColors().get(sectionId) ?? this.getCategoryColor(category);
  /** A category's colour as Scout draws it, for highlights of other videos in the Cut Room. */
  readonly cutRoomCategoryColor = (category: string): string => this.getCategoryColor(category);

  /**
   * Apply a Cut Room edit to the open video. With a label it is one undoable step (from `before`,
   * or the state it replaced); without one it is live (a trim being dragged) and records nothing.
   */
  onCutRoomEdit(edit: CutRoomEdit): void {
    const videoId = this.videoId();
    if (!videoId || !this.cutRooms.isLoaded(videoId)) return;
    const before = edit.before ?? this.cutRoomState();
    this.cutRooms.set(videoId, edit.next);
    if (edit.label && edit.next !== before) this.recordCutRoom(videoId, edit.label, before, edit.next);
  }

  /** One undo step. Stepping back or forward keeps what has been exported since (not an edit). */
  private recordCutRoom(videoId: string, label: string, before: CutRoomState, after: CutRoomState): void {
    this.history.record(videoId, {
      label,
      undo: () => this.cutRooms.set(videoId, withExportsOf(before, this.cutRooms.stateOf(videoId))),
      redo: () => this.cutRooms.set(videoId, withExportsOf(after, this.cutRooms.stateOf(videoId))),
    });
  }

  /**
   * A side-panel tick: add the row to the end of the open Cut Room project (a new one, named
   * after the row, when none is open). Unticking takes it out of every project it is in. Both undo.
   */
  onKeepToggle(section: TimelineSection): void {
    const videoId = this.videoId();
    if (!videoId) return;
    const state = this.cutRoomState();
    const kept = this.keptIds().has(section.id);
    const duration = this.editorState().duration;
    // A tick goes into the open project, never the Full video one (it is the whole video): with
    // that one open, the tick starts a new project.
    const target = openProject(state)?.full ? setOpenProject(state, null) : state;
    const next = kept
      ? removeHighlightEverywhere(state, videoId, section.id)
      : addHighlights(target, [{
          id: section.id, videoId, startTime: section.startTime, endTime: section.endTime,
          description: section.description, category: section.category,
        }], () => duration);
    this.onCutRoomEdit({ next, label: kept ? 'Untick for the Cut Room' : 'Keep for the Cut Room' });
  }

  /** Open the Cut Room over Scout, which pauses and stays exactly where it is. */
  async openCutRoom(): Promise<void> {
    if (!this.videoId()) return;
    if (this.editorState().isPlaying) this.togglePlayPause();
    if (this.isFullscreen()) await this.toggleFullscreen();
    this.showContextMenu$.set(false);
    this.cutRoomOpen.set(true);
  }

  closeCutRoom(): void {
    this.cutRoomOpen.set(false);
  }

  // Export dialog
  showExportDialog = signal(false);
  exportDialogData = signal<ExportDialogData | null>(null);

  // Keyboard shortcuts dialog
  showKeyboardShortcuts = signal(false);

  // Video URL
  videoUrl = signal<string | undefined>(undefined);

  // Timeline sections from analysis
  sections = signal<TimelineSection[]>([]);

  // Timeline chapters from analysis
  chapters = signal<TimelineChapter[]>([]);
  /** The timeline shows the chapters (the outline's leaves, which tile the video) and marks where each story starts. */
  timelineChapters = computed(() => leafChapters(this.chapters()));
  timelineStoryStarts = computed(() => storyStarts(this.chapters()));
  selectedChapterId = signal<string | undefined>(undefined);

  // Transcript for video
  transcript = signal<TranscriptionSegment[]>([]);

  /**
   * Ask: the open chat's PROPOSED markers (the Ask tab emits them; [] when its
   * "Proposals on timeline" toggle is off). Drawn as a ghost lane, never saved
   * from here: applying them in the Ask tab makes real custom markers.
   */
  askProposals = signal<ChatMarker[]>([]);

  // Category filters
  categoryFilters = signal<CategoryFilter[]>([]);

  /**
   * THE FLAG FILTER — display-side, client-side, instant.
   *
   * The analysis captures everything and stores every verdict, so moving this
   * re-filters an array already in memory: no HTTP call, no re-run, nothing
   * recomputed on the backend, and nothing lost by moving it back. See
   * models/flag-filter.ts for the ruling and the thresholds.
   *
   * Its position is a VIEW PREFERENCE and lives with the filter — there is no
   * run-config control feeding it any more. It is read from localStorage on
   * construction and written back on every change, defaulting to MODERATE, the
   * calibrated position. See models/flag-filter.ts.
   */
  flagFilter = signal<FlagFilter>(loadFlagFilter());
  readonly flagFilterPositions = FLAG_FILTERS;

  // Analysis data
  analysisData = signal<AnalysisData | undefined>(undefined);

  /** The video's waveform (Scout's timeline and the Cut Room draw the same one). */
  waveform = signal<VideoWaveform | null>(null);

  // Video metadata
  metadata = signal<VideoMetadata>({
    filename: 'Loading...',
    format: '',
    resolution: '',
    frameRate: 0,
    bitrate: '',
    codec: '',
    fileSize: 0,
    duration: 0,
    createdDate: new Date()
  });

  // Editor settings
  settings = signal<EditorSettings>({
    snapToGrid: true,
    gridSize: 1,
    autoSave: true,
    waveformColor: FCP_AUDIO,
    showThumbnails: true,
    audioMonitoring: false
  });

  // Computed values
  formattedCurrentTime = computed(() => this.formatTime(this.editorState().currentTime));
  formattedDuration = computed(() => this.formatTime(this.editorState().duration));
  /** How long the range selection is (seconds), for the toolbar's readout; null with none (or a click's sliver). */
  selectionLength = computed(() => {
    const selection = this.highlightSelection();
    if (!selection) return null;
    const length = selection.endTime - selection.startTime;
    return length >= 0.1 ? length : null;
  });

  /** Where the transport's Previous and Next go: the nearest highlight start (as the panel lists them) before or after the playhead. */
  private highlightStarts = computed(() => this.filteredSections().map(s => s.startTime));
  previousHighlightTime = computed(() => adjacentStart(this.highlightStarts(), this.editorState().currentTime, -1));
  nextHighlightTime = computed(() => adjacentStart(this.highlightStarts(), this.editorState().currentTime, 1));

  /** The toolbar's zoom slider, from the zoom level. */
  zoomSliderPosition = computed(() => {
    const state = this.editorState();
    return zoomSliderPos(state.zoomState.level, maxZoomLevel(state.duration));
  });

  /**
   * The one list both the section panel and the timeline marker layer render.
   *
   * TWO INDEPENDENT FILTERS, applied in this order:
   *   1. the per-category chips (which kinds of finding am I looking at);
   *   2. the flag filter (how strong a finding has to be to be shown, and
   *      whether the verifier's rejections are shown ghosted).
   *
   * Ghosted rows are NOT removed here. At LOOSE they pass the filter and travel
   * down to the renderers, which style them from `verdict` — hiding them would
   * defeat the point of the position.
   */
  filteredSections = computed(() => {
    const filters = this.categoryFilters();
    const flagFilter = this.flagFilter();
    const allSections = this.sections();

    const byFlagFilter = allSections.filter(s => passesFlagFilter(s, flagFilter));
    if (filters.length === 0) return byFlagFilter;

    const enabledCategories = new Set(
      filters.filter(f => f.enabled).map(f => f.category)
    );

    return byFlagFilter.filter(s =>
      enabledCategories.has(s.category.toLowerCase())
    );
  });

  /** Each category's rows at the current Confirmed / All position, for its chip (on or off). */
  categoryCounts = computed(() => {
    const flagFilter = this.flagFilter();
    const counts = new Map<string, number>();
    for (const s of this.sections()) {
      if (!passesFlagFilter(s, flagFilter)) continue;
      const category = s.category.toLowerCase();
      counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    return counts;
  });

  /**
   * Per-position counts for the filter control, computed over the CATEGORY-
   * filtered set so the numbers on the control match what pressing it produces.
   */
  flagFilterCounts = computed(() => {
    const filters = this.categoryFilters();
    const enabled = new Set(filters.filter(f => f.enabled).map(f => f.category));
    const scoped = filters.length === 0
      ? this.sections()
      : this.sections().filter(s => enabled.has(s.category.toLowerCase()));
    return {
      confirmed: scoped.filter(s => passesFlagFilter(s, 'confirmed')).length,
      all: scoped.length,
    };
  });

  // Sidebar visibility
  showAnalysisSidebar = signal(true);
  // Tracks a manual sidebar toggle so the "collapse when empty" default
  // doesn't override the user's explicit choice.
  private sidebarUserOverride = false;
  // The sidebar popped out into its own window (see sidebar-window.ts).
  sidebarPoppedOut = signal(false);
  private sidebarWindow: SidebarWindow | null = null;


  // Fullscreen mode
  isFullscreen = signal(false);
  showTimelineInFullscreen = signal(true);
  private fullscreenTimeout?: any;

  private playbackInterval?: any;
  private unsubVideoPathUpdated?: () => void;
  private unsubVideoRenamed?: () => void;
  private unsubAnalysisCompleted?: () => void;

  // Track playing state separately to avoid effect re-triggering
  private wasPlaying = false;

  constructor() {
    // Each video's Cut Room is read when Scout opens it: the side panel's ticks need it.
    effect(() => {
      const videoId = this.videoId();
      if (videoId) untracked(() => void this.cutRooms.load(videoId));
    });

    // The popped-out sidebar's window is titled after the open video.
    effect(() => {
      if (this.sidebarPoppedOut()) this.sidebarWindow?.setTitle(this.sidebarWindowTitle());
    });

    // Initialize category filters from sections with error handling
    effect(() => {
      try {
        const sections = this.sections();
        this.updateCategoryFilters(sections);
      } catch (error) {
        console.error('Error updating category filters:', error);
      }
    }, { allowSignalWrites: true });

    // Set up playback effect - only react to isPlaying changes
    effect(() => {
      try {
        const isPlaying = this.editorState().isPlaying;
        if (isPlaying !== this.wasPlaying) {
          this.wasPlaying = isPlaying;
          if (isPlaying) {
            // Starting playback clears the "finished" glow.
            this.videoCompleted.set(false);
            this.startPlayback();
            // Hide timeline immediately in fullscreen when playing starts
            if (this.isFullscreen()) {
              this.clearFullscreenTimeout();
              this.showTimelineInFullscreen.set(false);
            }
          } else {
            this.stopPlayback();
            // Show timeline briefly when paused, then hide after delay
            if (this.isFullscreen()) {
              this.showTimelineInFullscreen.set(true);
              this.hideTimelineAfterDelay();
            }
          }
        }
      } catch (error) {
        console.error('Error in playback effect:', error);
        this.stopPlayback();
      }
    }, { allowSignalWrites: true });
  }

  ngOnInit() {
    // Hide the side navigation when entering the editor
    this.navService.hideNav();


    // Add wheel listener with passive: false to allow preventDefault
    window.addEventListener('wheel', this.wheelHandler, { passive: false });

    // Add fullscreen event listeners
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', this.onFullscreenChange);
    document.addEventListener('mousemove', this.onMouseMoveInFullscreen);

    // Set up ResizeObserver for 16:9 border calculation
    this.setupResizeObserver();

    // Get video data from route state or query params (for popout window)
    const navigation = this.router.getCurrentNavigation();
    const state = navigation?.extras?.state || history.state;
    let videoEditorData = state?.videoEditorData;

    // Check query params if no route state (popout window case)
    if (!videoEditorData) {
      const queryParams = this.route.snapshot.queryParams;
      if (queryParams['videoId']) {
        videoEditorData = {
          videoId: queryParams['videoId'],
          videoPath: queryParams['videoPath'] || null,
          videoTitle: queryParams['videoTitle'] ? decodeURIComponent(queryParams['videoTitle']) : 'Untitled Video',
          startSeconds: queryParams['t'] ? Number(queryParams['t']) : undefined
        };
        // Mark as popout mode for potential UI adjustments
        this.isPopoutMode = queryParams['popout'] === 'true';
      }
    }

    if (videoEditorData) {
      // Open video in a new tab
      this.openTab(
        videoEditorData.videoId,
        videoEditorData.videoPath || null,
        videoEditorData.videoTitle || 'Untitled Video',
        videoEditorData.startSeconds
      );
    } else {
      this.isLoading.set(false);
      this.errorMessage.set('No video data provided. Please select a video from the library.');
      this.hasAnalysis.set(false);
    }

    // Listen for video-path-updated events so replaced videos reload automatically.
    //
    // WHY IT HAPPENS. An overwrite export, or a processing task (normalize
    // audio, fix aspect ratio) that replaced the file in place. The stream
    // keeps reading the same path, so the element would go on fetching the
    // NEW file's bytes as if they were the old one's and die mid-playback.
    //
    // WHAT SCOUT DOES. Reloads the file and carries on from the exact spot it
    // was at, still playing if it was playing (the user plays downloads on air
    // while they are still being processed). Zoom and border are reset when
    // the picture changed (an overwrite export has them baked in, and a fixed
    // aspect ratio is a different frame); after normalize-audio the picture is
    // the same file's, so they are kept.
    this.unsubVideoPathUpdated = this.websocketService.onVideoPathUpdated((event) => {
      const tabs = this.tabs();
      const matchingTab = tabs.find(t => t.videoId === event.videoId);
      if (!matchingTab) return;

      const keepView = event.reason === 'normalize-audio';
      const freshUrl = `${this.API_BASE}/database/videos/${event.videoId}/stream?t=${Date.now()}`;
      this.tabs.update(allTabs => allTabs.map(t =>
        t.videoId === event.videoId
          ? {
              ...t,
              videoUrl: freshUrl,
              videoPath: event.newPath,
              ...(keepView ? {} : { videoScale: 1.0, showBorder: false, borderAspectRatio: '16:9' }),
            }
          : t
      ));

      // A tab in the background restores its own saved position when it is
      // next shown (restoreTabState). The active one reloads now, in place.
      if (this.activeTabId() === matchingTab.id) {
        this.videoPath.set(event.newPath);
        if (!keepView) {
          this.videoScale.set(1.0);
          this.showBorder.set(false);
          this.borderAspectRatio.set('16:9');
        }
        this.reloadInPlace(freshUrl);
      }
    });

    // Listen for video-renamed events so the editor's cached videoPath stays
    // in sync when a file is renamed (manually or via AI suggestion). Without
    // this, exporting after a rename would send a stale path to the backend
    // and fail with "Video file not found".
    this.unsubVideoRenamed = this.websocketService.onVideoRenamed((event) => {
      const tabs = this.tabs();
      const matchingTab = tabs.find(t => t.videoId === event.videoId);
      if (!matchingTab) return;

      this.tabs.update(allTabs => allTabs.map(t =>
        t.videoId === event.videoId
          ? { ...t, videoPath: event.newPath, videoTitle: event.newFilename }
          : t
      ));

      if (this.activeTabId() === matchingTab.id) {
        this.videoPath.set(event.newPath);
      }
    });

    // An analysis of the open video finished (a chapter's flags queued from
    // here, or any other run): show what is stored now.
    this.unsubAnalysisCompleted = this.websocketService.onAnalysisCompleted((event) => {
      if (event.videoId !== this.videoId()) return;
      // The run replaced the AI sections the video's undo steps name.
      this.history.clear(event.videoId);
      this.loadAnalysisForVideo(event.videoId).catch(err => console.error('Failed to reload analysis:', err));
    });

    // Try to start the video editor tour (basic tour first, then advanced)
    setTimeout(() => {
      if (this.tourService.tryAutoStartTour('video-editor', 1000)) {
        // Queue the advanced tour to run after basic tour completes
        this.tourService.queueTour('video-editor-advanced');
      } else if (!this.tourService.isTourCompleted('video-editor-advanced')) {
        // If basic tour was already completed, try the advanced tour
        this.tourService.tryAutoStartTour('video-editor-advanced', 1000);
      }
    }, 1500);

    // Listen for IPC events to add new tabs (when opening videos from library while editor is already open)
    window.addEventListener('electron-add-editor-tab', this.handleAddEditorTabEvent);

    // Listen for IPC events for group operations
    window.addEventListener('electron-receive-tab', this.handleReceiveTabEvent);
    window.addEventListener('electron-request-all-tabs', this.handleRequestAllTabsEvent);
    window.addEventListener('electron-restore-tab-state', this.handleRestoreTabStateEvent);
    // Tabs sent while this window was loading (several videos opened at once) come now.
    window.dispatchEvent(new Event('electron-editor-tabs-listening'));

    // Fetch current group number
    this.fetchCurrentGroupNumber();
  }

  private async fetchCurrentGroupNumber(): Promise<void> {
    try {
      if ((window as any).electron?.getCurrentGroupNumber) {
        const groupNumber = await (window as any).electron.getCurrentGroupNumber();
        this.currentGroupNumber.set(groupNumber);
        console.log('Current group number:', groupNumber);
      }
    } catch (error) {
      console.error('Error fetching current group number:', error);
    }
  }

  // Handler for add-editor-tab events from Electron
  private handleAddEditorTabEvent = (event: Event) => {
    const customEvent = event as CustomEvent<{ videoId: string; videoPath?: string; videoTitle: string; startSeconds?: number }>;
    const videoData = customEvent.detail;
    if (videoData) {
      this.openTab(videoData.videoId, videoData.videoPath || null, videoData.videoTitle || 'Untitled Video', videoData.startSeconds);
    }
  };

  // Handler for receive-tab events (when a tab is moved from another window)
  private handleReceiveTabEvent = (event: Event) => {
    const customEvent = event as CustomEvent<any>;
    const tabData = customEvent.detail;
    if (tabData) {
      console.log('Received tab from another window:', tabData.videoId);
      this.receiveTabFromOtherWindow(tabData);
    }
  };

  // Handler for request-all-tabs events (for consolidation)
  private handleRequestAllTabsEvent = (event: Event) => {
    const customEvent = event as CustomEvent<{ targetGroupNumber: number }>;
    const { targetGroupNumber } = customEvent.detail;
    console.log('Request to send all tabs to group:', targetGroupNumber);
    this.sendAllTabsToGroup(targetGroupNumber);
  };

  // Handler for restore-tab-state events (when a new window receives full tab state)
  private handleRestoreTabStateEvent = (event: Event) => {
    const customEvent = event as CustomEvent<any>;
    const tabData = customEvent.detail;
    if (tabData) {
      console.log('Restoring tab state:', tabData.videoId);
      this.restoreIncomingTabState(tabData);
    }
  };

  private async loadVideoData(videoId: string) {
    try {
      this.isLoading.set(true);
      this.errorMessage.set(null);
      this.sidebarUserOverride = false; // new video → re-evaluate sidebar default
      this.fileName.set('');

      // Load video details with timeout protection
      const timeoutId = setTimeout(() => {
        console.error('Video loading timed out');
        this.errorMessage.set('Video loading timed out. Please try again.');
        this.isLoading.set(false);
      }, 30000); // 30 second timeout

      // Load video details
      this.libraryService.getVideo(videoId).subscribe({
        next: (response) => {
          clearTimeout(timeoutId);
          if (response.success && response.data) {
            const video = response.data;
            this.metadata.update(m => ({
              ...m,
              filename: video.name,
              fileSize: video.size || 0
            }));
            this.fileName.set(video.name || '');

            // Its words with their times, for Snap to words (read again on each open: they may be new)
            void this.wordSnap.load(videoId);

            // Load transcript separately (non-blocking)
            this.loadTranscriptForVideo(videoId).catch(err => {
              console.warn('Transcript loading failed, continuing without it:', err);
            }).finally(() => this.applySidebarDefault());

            // Always load sections (includes both AI sections and custom markers)
            // loadAnalysisForVideo now handles both cases properly.
            // Progressive render stands, but the failure is no longer silent —
            // the timeline missing its AI sections gets a visible chip
            // (fallback-audit discuss #19).
            this.loadAnalysisForVideo(videoId).catch(err => {
              console.warn('Section/analysis loading failed, continuing without it:', err);
              this.hasAnalysis.set(false);
              this.analysisLoadFailed.set(true);
            }).finally(() => this.applySidebarDefault());

            // Load mute sections for audio censoring
            this.loadMuteSections(videoId).catch(err => {
              console.warn('Mute sections loading failed, continuing without it:', err);
            });

            // Set initial hasAnalysis state based on video metadata
            if (!video.hasAnalysis) {
              this.hasAnalysis.set(false);
            }

            // Mark tab as loaded and save state
            this.markTabLoaded();
          } else {
            this.hasAnalysis.set(false);
          }
          this.isLoading.set(false);
        },
        error: (error) => {
          clearTimeout(timeoutId);
          console.error('Failed to load video details:', error);
          this.hasAnalysis.set(false);
          this.isLoading.set(false);
        }
      });

    } catch (error) {
      console.error('Failed to load video data:', error);
      this.errorMessage.set('Failed to load video data. Please try again.');
      this.isLoading.set(false);
    }
  }

  private async loadTranscriptForVideo(videoId: string) {
    try {
      const data = await firstValueFrom(
        this.http.get<any>(`${this.API_BASE}/database/videos/${videoId}/transcript`)
      );

      if (data && data.transcript && Array.isArray(data.transcript)) {
        this.transcript.set(data.transcript);
      } else if (data && Array.isArray(data)) {
        this.transcript.set(data);
      } else if (data && data.srt_format) {
        // Parse SRT format into segments
        const segments = this.parseSrtToSegments(data.srt_format);
        this.transcript.set(segments);
      } else {
        this.transcript.set([]);
      }
    } catch (error) {
      console.log('Failed to load transcript:', error);
      this.transcript.set([]);
    }
  }

  private parseSrtToSegments(srtContent: string): TranscriptionSegment[] {
    const segments: TranscriptionSegment[] = [];
    const blocks = srtContent.trim().split(/\n\n+/);

    for (const block of blocks) {
      const lines = block.split('\n');
      if (lines.length < 3) continue;

      // Parse timestamp line (e.g., "00:00:00,000 --> 00:00:05,000")
      const timestampLine = lines[1];
      const timestampMatch = timestampLine.match(
        /(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})/
      );

      if (!timestampMatch) continue;

      const startTime =
        parseInt(timestampMatch[1]) * 3600 +
        parseInt(timestampMatch[2]) * 60 +
        parseInt(timestampMatch[3]) +
        parseInt(timestampMatch[4]) / 1000;

      const endTime =
        parseInt(timestampMatch[5]) * 3600 +
        parseInt(timestampMatch[6]) * 60 +
        parseInt(timestampMatch[7]) +
        parseInt(timestampMatch[8]) / 1000;

      // Text is everything after the timestamp line
      const text = lines.slice(2).join(' ').trim();

      segments.push({
        id: `segment-${segments.length}`,
        startTime,
        endTime,
        text
      });
    }

    return segments;
  }

  /**
   * Load mute sections for a video
   */
  private async loadMuteSections(videoId: string) {
    try {
      const response = await firstValueFrom(
        this.libraryService.getMuteSections(videoId)
      );
      if (response.success && response.data) {
        this.muteSections.set(response.data);
      } else {
        // success:false = load FAILED (mutes may exist) — warn so the user
        // doesn't edit mutes against an incomplete layer (fallback-audit #21).
        this.muteSections.set([]);
        this.showEditorError("Couldn't load mute sections — existing mutes may not show", response);
      }
    } catch (error) {
      this.muteSections.set([]);
      this.showEditorError("Couldn't load mute sections — existing mutes may not show", error);
    }
  }

  /**
   * Add a mute section for the current selection
   */
  async addMuteSection() {
    const selection = this.highlightSelection();
    if (!selection) return;

    const videoId = this.activeTab()?.videoId;
    if (!videoId) return;

    try {
      const response = await firstValueFrom(
        this.libraryService.addMuteSection(videoId, selection.startTime, selection.endTime)
      );

      if (response.success) {
        // Reload mute sections to get the new one
        await this.loadMuteSections(videoId);
        // Clear selection after adding mute
        this.highlightSelection.set(null);
        this.recordRows(videoId, 'Mute', 'added', { ids: { muteSections: [response.data!.id] } },
          { before: selection, after: null });
      } else {
        this.showEditorError("Mute didn't save — try again", response);
      }
    } catch (error) {
      this.showEditorError("Mute didn't save — try again", error);
    }
  }

  /**
   * Delete a mute section
   */
  async deleteMuteSection(section: MuteSection) {
    const videoId = section.videoId;
    try {
      const removed = await this.removeEditorRows(videoId, { muteSections: [section.id] });
      // Remove from local state
      this.muteSections.update(sections =>
        sections.filter(s => s.id !== section.id)
      );
      this.selectedMuteSection.set(undefined);
      this.recordRows(videoId, 'Delete mute', 'removed', { ids: idsOfRows(removed), rows: removed });
    } catch (error) {
      this.showEditorError("Mute didn't delete — try again", error);
    }
  }

  /**
   * Handle mute section click from timeline
   */
  onMuteSectionClick(section: MuteSection) {
    this.selectedMuteSection.set(section);
    // Seek to the start of the mute section
    this.seekTo(section.startSeconds);
  }

  /**
   * Handle mute section delete from timeline
   */
  onMuteSectionDelete(section: MuteSection) {
    this.deleteMuteSection(section);
  }

  // Track which mute section is being resized
  private resizingMuteSection: MuteSection | null = null;
  private resizingMuteHandle: 'left' | 'right' | null = null;

  /**
   * Handle mute section resize start from timeline
   */
  onMuteSectionResizeStart(event: MuteResizeEvent) {
    event.event.preventDefault();
    event.event.stopPropagation();

    this.resizingMuteSection = event.section;
    this.resizingMuteHandle = event.handle;
    const original = { startSeconds: event.section.startSeconds, endSeconds: event.section.endSeconds };
    document.body.style.cursor = 'ew-resize';

    const onMouseMove = (e: MouseEvent) => {
      const time = this.getTimeFromMousePositionDocument(e);
      if (time === null || !this.resizingMuteSection) return;

      const section = this.resizingMuteSection;

      if (this.resizingMuteHandle === 'left') {
        // Dragging left handle - update start time
        const newStart = Math.max(0, Math.min(time, section.endSeconds - 0.1));
        // Update local state immediately for smooth feedback
        this.muteSections.update(sections =>
          sections.map(s => s.id === section.id ? { ...s, startSeconds: newStart } : s)
        );
        this.resizingMuteSection = { ...section, startSeconds: newStart };
      } else if (this.resizingMuteHandle === 'right') {
        // Dragging right handle - update end time
        const newEnd = Math.min(this.editorState().duration, Math.max(time, section.startSeconds + 0.1));
        // Update local state immediately for smooth feedback
        this.muteSections.update(sections =>
          sections.map(s => s.id === section.id ? { ...s, endSeconds: newEnd } : s)
        );
        this.resizingMuteSection = { ...section, endSeconds: newEnd };
      }
    };

    const onMouseUp = async () => {
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);

      // Save the final position to the database
      const section = this.resizingMuteSection;
      if (section && (section.startSeconds !== original.startSeconds || section.endSeconds !== original.endSeconds)) {
        const videoId = section.videoId;
        const after = { startSeconds: section.startSeconds, endSeconds: section.endSeconds };
        try {
          await this.saveMuteBounds(section.id, after.startSeconds, after.endSeconds);
          const move = async (bounds: { startSeconds: number; endSeconds: number }) => {
            await this.saveMuteBounds(section.id, bounds.startSeconds, bounds.endSeconds);
            await this.loadMuteSections(videoId);
          };
          this.history.record(videoId, {
            label: 'Resize mute',
            undo: () => move(original),
            redo: () => move(after),
          });
        } catch (error) {
          // The DB still has the old bounds: reload so the timeline shows the
          // truth instead of an unsaved resize.
          this.showEditorError("Mute resize didn't save — reverting", error);
          await this.loadMuteSections(videoId);
        }
      }

      this.resizingMuteSection = null;
      this.resizingMuteHandle = null;
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  private async loadAnalysisForVideo(videoId: string) {
    this.analysisLoadFailed.set(false);
    try {
      // Always fetch sections (both AI and custom markers)
      const sectionsData = await firstValueFrom(
        this.http.get<any>(`${this.API_BASE}/database/videos/${videoId}/sections`)
      );
      const sections = sectionsData?.sections || [];

      // Fetch chapters
      let chaptersData: any[] = [];
      try {
        const chaptersResponse = await firstValueFrom(
          this.http.get<any>(`${this.API_BASE}/database/videos/${videoId}/chapters`)
        );
        chaptersData = chaptersResponse?.chapters || [];
      } catch {
        // Chapters don't exist, that's fine
      }

      // Another tab became active while this loaded: its state isn't ours to set.
      if (this.videoId() !== videoId) return;

      // Process chapters
      if (chaptersData.length > 0) {
        const timelineChapters: TimelineChapter[] = chaptersData.map((chapter: any) => ({
          id: chapter.id,
          videoId: chapter.video_id,
          sequence: chapter.sequence,
          startTime: chapter.start_seconds || 0,
          endTime: chapter.end_seconds || chapter.start_seconds + 60,
          title: chapter.title || `Chapter ${chapter.sequence}`,
          description: chapter.description,
          source: chapter.source || 'ai',
          level: chapter.level ?? 0,
          parentId: chapter.parent_id ?? null,
        }));
        this.chapters.set(timelineChapters);
      } else {
        this.chapters.set([]);
      }

      // Try to fetch analysis data (may not exist)
      let analysisData: any = null;
      try {
        analysisData = await firstValueFrom(
          this.http.get<any>(`${this.API_BASE}/database/videos/${videoId}/analysis`)
        );
      } catch {
        // Analysis doesn't exist, that's fine
      }
      if (this.videoId() !== videoId) return;

      if (analysisData && !analysisData.error) {
        this.processAnalysisFromDatabase(analysisData, sections);
      } else {
        // No analysis, but still process sections (custom markers)
        this.processSectionsOnly(sections);
      }
    } catch (error: any) {
      // Surface the failure so the caller's dismissible chip appears — this
      // inner catch used to swallow it, leaving analysisLoadFailed dead code.
      console.error('Failed to load sections/analysis:', error);
      this.hasAnalysis.set(false);
      this.analysisLoadFailed.set(true);
    }
  }

  /**
   * Process sections without analysis data (for custom markers only)
   */
  private processSectionsOnly(sections: any[]) {
    const timelineSections: TimelineSection[] = sections.map((section: any, index: number) => ({
      id: section.id || `section-${index}`,
      startTime: section.start_seconds || 0,
      endTime: section.end_seconds || section.start_seconds + 10,
      category: section.category || 'marker',
      description: section.description || section.title || '',
      color: CATEGORY_COLORS[section.category?.toLowerCase()] || CATEGORY_COLORS['default'],
      source: section.source === 'user' ? 'user' : 'ai',
      // NULL on legacy rows, custom markers and discovery-path flags. The
      // filter reads NULL as "an accepted flag with no score", so those render
      // exactly as they always have — see models/flag-filter.ts.
      verdict: section.verdict ?? null,
      nliScore: typeof section.nli_score === 'number' ? section.nli_score : null
    }));

    this.sections.set(colorSets(timelineSections));
  }

  private processAnalysisFromDatabase(analysis: any, sections: any[]) {
    // Convert database sections to timeline sections
    const timelineSections: TimelineSection[] = sections.map((section: any, index: number) => ({
      id: section.id || `section-${index}`,
      startTime: section.start_seconds || 0,
      endTime: section.end_seconds || section.start_seconds + 10,
      category: section.category || 'unknown',
      description: section.description || section.content || '',
      color: CATEGORY_COLORS[section.category?.toLowerCase()] || CATEGORY_COLORS['default'],
      source: section.source === 'user' ? 'user' : 'ai',
      // See processSectionsOnly: NULL means legacy/discovery and passes every
      // filter position.
      verdict: section.verdict ?? null,
      nliScore: typeof section.nli_score === 'number' ? section.nli_score : null
    }));

    this.sections.set(colorSets(timelineSections));
    this.hasAnalysis.set(true);

    // Set analysis data for sidebar
    this.analysisData.set({
      id: analysis.id || 'analysis',
      title: analysis.suggested_title || analysis.title || this.videoTitle(),
      summary: analysis.description || analysis.summary || '',
      sections: timelineSections.map(s => ({
        timeRange: `${this.formatTime(s.startTime)} - ${this.formatTime(s.endTime)}`,
        startSeconds: s.startTime,
        endSeconds: s.endTime,
        category: s.category,
        description: s.description
      })),
      quotes: analysis.quotes || []
    });

    // Update metadata
    if (analysis.suggested_title) {
      this.metadata.update(m => ({
        ...m,
        filename: analysis.suggested_title
      }));
    }
  }

  ngOnDestroy() {
    // Save what the Cut Room is still waiting to save.
    void this.cutRooms.flushAll();
    // Show the side navigation when leaving the editor
    this.navService.showNav();
    this.sidebarWindow?.close();
    this.stopPlayback();

    // Clean up websocket subscriptions
    this.unsubVideoPathUpdated?.();
    this.unsubVideoRenamed?.();
    this.unsubAnalysisCompleted?.();
    this.editorInfoSub?.unsubscribe();

    // Remove event listeners
    window.removeEventListener('wheel', this.wheelHandler);
    window.removeEventListener('electron-add-editor-tab', this.handleAddEditorTabEvent);
    window.removeEventListener('electron-receive-tab', this.handleReceiveTabEvent);
    window.removeEventListener('electron-request-all-tabs', this.handleRequestAllTabsEvent);
    window.removeEventListener('electron-restore-tab-state', this.handleRestoreTabStateEvent);
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    document.removeEventListener('webkitfullscreenchange', this.onFullscreenChange);
    document.removeEventListener('mousemove', this.onMouseMoveInFullscreen);

    // Clean up timeline dragging listeners
    document.removeEventListener('mousemove', this.onDocumentMouseMove);
    document.removeEventListener('mouseup', this.onDocumentMouseUp);

    this.clearFullscreenTimeout();

    // Stop reading the waveform
    this.waveform()?.dispose();

    // Clear the tab-restore fallback timeout
    if (this.restoreTabTimeout) {
      clearTimeout(this.restoreTabTimeout);
      this.restoreTabTimeout = undefined;
    }

    // Clean up ResizeObserver
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }
  }

  // Set up ResizeObserver to calculate 16:9 border dimensions
  private setupResizeObserver() {
    // Use requestAnimationFrame to wait for the view to be ready
    requestAnimationFrame(() => {
      const element = document.querySelector('.video-player-area') as HTMLElement;
      if (!element) {
        // Retry after a short delay
        setTimeout(() => this.setupResizeObserver(), 100);
        return;
      }

      this.resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          this.updateBorderDimensions(entry.contentRect.width, entry.contentRect.height);
        }
      });

      this.resizeObserver.observe(element);

      // Initial calculation
      const rect = element.getBoundingClientRect();
      this.updateBorderDimensions(rect.width, rect.height);
    });
  }

  // Calculate the largest rectangle of the selected aspect ratio that fits within the container
  private updateBorderDimensions(containerWidth: number, containerHeight: number) {
    const aspectRatio = this.borderAspectRatio();
    const targetAspectRatio = aspectRatio === '16:9' ? 16 / 9 : aspectRatio === '9:16' ? 9 / 16 : 4 / 3;
    const containerAspectRatio = containerWidth / containerHeight;

    let width: number;
    let height: number;

    if (containerAspectRatio > targetAspectRatio) {
      // Container is wider than target - height is the limiting factor
      height = containerHeight;
      width = height * targetAspectRatio;
    } else {
      // Container is taller than target - width is the limiting factor
      width = containerWidth;
      height = width / targetAspectRatio;
    }

    this.borderWidth.set(width);
    this.borderHeight.set(height);
  }

  // Toggle border visibility
  toggleBorder() {
    this.showBorder.update(v => !v);
  }

  // Change border aspect ratio
  onAspectRatioChange(ratio: BorderAspect) {
    this.borderAspectRatio.set(ratio);
    // Recalculate border dimensions
    const element = document.querySelector('.video-player-area') as HTMLElement;
    if (element) {
      const rect = element.getBoundingClientRect();
      this.updateBorderDimensions(rect.width, rect.height);
    }
  }

  /** No tabs left: Scout's own window closes; Scout in the main window goes back to the Library. */
  private leaveScout() {
    if (this.isPopoutMode) {
      window.close();
    } else {
      this.router.navigate(['/library']);
    }
  }

  /**
   * The titlebar's Library: Scout in its own window brings the main window (the Library) to the
   * front and stays open with its tabs; Scout in the main window goes back to the Library.
   */
  goBack() {
    const electron = (window as any).electron;
    if (this.isPopoutMode && electron?.showLibrary) {
      electron.showLibrary()
        .then((result: { success: boolean; error?: string }) => {
          if (!result?.success) this.showEditorError('Could not bring the Library forward', result?.error ?? 'unknown error');
        })
        .catch((err: unknown) => this.showEditorError('Could not bring the Library forward', err));
      return;
    }
    this.router.navigate(['/library']);
  }

  private updateCategoryFilters(sections: TimelineSection[]): void {
    const categories = new Map<string, CategoryFilter>();
    const previous = new Map(untracked(() => this.categoryFilters()).map(f => [f.category, f.enabled] as const));

    sections.forEach(section => {
      const category = section.category.toLowerCase();
      if (!categories.has(category)) {
        categories.set(category, {
          category,
          label: section.category,
          color: section.color,
          // A reload keeps the chips the user turned off; a new category starts on.
          enabled: previous.get(category) ?? true
        });
      }
    });

    const filters = Array.from(categories.values())
      .sort((a, b) => a.label.localeCompare(b.label));

    this.categoryFilters.set(filters);
  }

  private startPlayback() {
    this.stopPlayback();
    // Add safety check to prevent runaway intervals
    let intervalCount = 0;
    this.playbackInterval = setInterval(() => {
      intervalCount++;

      // Safety: stop after 1 hour of continuous playback
      if (intervalCount > 36000) {
        console.warn('Playback interval safety limit reached, stopping');
        this.stopPlayback();
        this.togglePlayPause();
        return;
      }

      const state = this.editorState();
      let newTime = state.currentTime + (0.1 * state.playbackRate);

      if (newTime >= state.duration) {
        newTime = state.duration;
        this.togglePlayPause();
        // Reached the final frame — light up the "finished" glowing border.
        this.videoCompleted.set(true);
      }

      this.updateCurrentTime(newTime);
    }, 100);
  }

  private stopPlayback() {
    if (this.playbackInterval) {
      clearInterval(this.playbackInterval);
      this.playbackInterval = undefined;
    }
  }

  // Playback controls
  togglePlayPause() {
    this.editorState.update(state => ({
      ...state,
      isPlaying: !state.isPlaying
    }));
  }

  updateCurrentTime(time: number) {
    this.editorState.update(state => ({
      ...state,
      currentTime: Math.max(0, Math.min(time, state.duration))
    }));
  }

  seekTo(time: number) {
    this.videoCompleted.set(false);
    this.updateCurrentTime(time);
    if (this.videoPlayer) {
      this.videoPlayer.seekTo(time);
    }
  }

  skipBackward(seconds: number = 5) {
    const state = this.editorState();
    this.seekTo(state.currentTime - seconds);
  }

  skipForward(seconds: number = 5) {
    const state = this.editorState();
    this.seekTo(state.currentTime + seconds);
  }

  setPlaybackRate(rate: number) {
    this.editorState.update(state => ({
      ...state,
      playbackRate: rate
    }));
  }

  // L: start playing when stopped, else the next speed up
  increasePlaybackSpeed() {
    if (!this.editorState().isPlaying) {
      this.togglePlayPause();
      return;
    }
    this.setPlaybackRate(fasterSpeed(this.editorState().playbackRate));
  }

  // J: the next speed down
  decreasePlaybackSpeed() {
    this.setPlaybackRate(slowerSpeed(this.editorState().playbackRate));
  }

  setVolume(volume: number) {
    // Allow volume up to 10 (1000%) for amplification
    const clampedVolume = Math.max(0, Math.min(10, volume));

    this.editorState.update(state => ({
      ...state,
      volume: clampedVolume
    }));

    // Initialize audio context on user interaction (needed for amplification)
    if (clampedVolume > 1 && this.videoPlayer) {
      this.videoPlayer.ensureAudioContext();
    }
  }

  /** Every video opened from now on starts at the current volume. */
  setVolumeAsDefault() {
    const volume = this.editorState().volume;
    try {
      setDefaultPlayerVolume(volume);
      this.defaultVolume.set(volume);
    } catch (error) {
      console.error('Could not save the default volume:', error);
    }
  }

  // Tool management
  setTool(tool: EditorTool) {
    this.currentTool.set(tool);
    console.log('Switched to tool:', tool);
  }

  setToolCursor() {
    this.setTool(EditorTool.CURSOR);
  }

  setToolHighlight() {
    this.setTool(EditorTool.HIGHLIGHT);
  }

  onScaleChange(scale: number) {
    this.videoScale.set(scale);
    if (scale > 1.0) {
      this.showBorder.set(true);
    }
  }

  // Get time from mouse position on timeline
  private getTimeFromMousePosition(event: MouseEvent): number | null {
    const target = event.currentTarget as HTMLElement;
    // Look for the timeline track container which has the margins
    const trackContainer = target.querySelector('.timeline-track-container') ||
                          target.querySelector('app-timeline-track');
    if (!trackContainer) return null;

    const containerRect = trackContainer.getBoundingClientRect();
    const clickX = event.clientX - containerRect.left;
    const trackWidth = containerRect.width;

    if (clickX < 0 || clickX > trackWidth || trackWidth <= 0) return null;

    const state = this.editorState();
    const visibleDuration = state.duration / state.zoomState.level;
    const percentage = clickX / trackWidth;

    return state.zoomState.offset + (percentage * visibleDuration);
  }

  // Get time from mouse position for document-level events
  private getTimeFromMousePositionDocument(event: MouseEvent): number | null {
    const timelineElement = document.querySelector('.track-content') as HTMLElement;
    if (!timelineElement) return null;

    // Look for the timeline track container which has the margins
    const trackContainer = timelineElement.querySelector('.timeline-track-container') ||
                          timelineElement.querySelector('app-timeline-track');
    if (!trackContainer) return null;

    const containerRect = trackContainer.getBoundingClientRect();
    const clickX = event.clientX - containerRect.left;
    const trackWidth = containerRect.width;

    const state = this.editorState();
    const visibleDuration = state.duration / state.zoomState.level;
    const percentage = Math.max(0, Math.min(1, clickX / trackWidth));

    return state.zoomState.offset + (percentage * visibleDuration);
  }

  // Show context menu for highlighted selection
  private showContextMenu(event: MouseEvent) {
    const actions: ContextMenuAction[] = [
      {
        id: 'export',
        label: 'Export Selection',
        icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>'
      },
      {
        id: 'add-marker',
        label: 'Add Marker',
        icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L12 22"/><path d="M17 7L12 2 7 7"/></svg>'
      },
      {
        id: 'mute-selection',
        label: 'Mute Selection',
        icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/></svg>'
      },
      { id: 'divider', label: '', divider: true },
      {
        id: 'clear',
        label: 'Clear Selection',
        icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6L6 18M6 6l12 12"/></svg>'
      }
    ];

    this.contextMenuActions.set(actions);
    this.contextMenuPosition.set({ x: event.clientX, y: event.clientY });
    this.showContextMenu$.set(true);
  }

  // Handle context menu action
  onContextMenuAction(actionId: string) {
    this.showContextMenu$.set(false);

    switch (actionId) {
      case 'export':
        this.openExportDialog();
        break;
      case 'add-marker':
        this.addMarker();
        break;
      case 'mute-selection':
        this.addMuteSection();
        break;
      case 'clear':
        this.clearSelection();
        break;
    }
  }

  // Close context menu
  onContextMenuClose() {
    this.showContextMenu$.set(false);
  }

  // Set in-point at current playhead position
  setInPoint() {
    const currentTime = this.editorState().currentTime;
    const selection = this.highlightSelection();

    if (selection) {
      // Update existing selection start
      this.highlightSelection.set({
        startTime: currentTime,
        endTime: Math.max(currentTime, selection.endTime)
      });
    } else {
      // Create new selection starting at current time
      this.highlightSelection.set({
        startTime: currentTime,
        endTime: currentTime
      });
    }
    this.recordSelection('Set in point', selection);
  }

  // Set out-point at current playhead position
  setOutPoint() {
    const currentTime = this.editorState().currentTime;
    const selection = this.highlightSelection();

    if (selection) {
      // Update existing selection end
      this.highlightSelection.set({
        startTime: Math.min(selection.startTime, currentTime),
        endTime: currentTime
      });
    } else {
      // Create new selection ending at current time
      this.highlightSelection.set({
        startTime: currentTime,
        endTime: currentTime
      });
    }
    this.recordSelection('Set out point', selection);
  }

  // Clear current selection (undoable)
  clearSelection() {
    const before = this.highlightSelection();
    this.resetSelection();
    this.recordSelection('Clear highlight', before);
  }

  /** Clear the highlight without recording it: the caller records it as part of its own change. */
  private resetSelection() {
    this.highlightSelection.set(null);
    this.selectionStart.set(null);
    this.isSelecting.set(false);
  }

  // Track which selection handle is being dragged
  private draggingHandle: 'left' | 'right' | null = null;

  // Start dragging a selection handle
  onSelectionHandleStart(event: MouseEvent, handle: 'left' | 'right') {
    event.preventDefault();
    event.stopPropagation();

    this.draggingHandle = handle;
    document.body.style.cursor = 'ew-resize';
    const before = this.highlightSelection();

    const onMouseMove = (e: MouseEvent) => {
      const time = this.getTimeFromMousePositionDocument(e);
      if (time === null) return;

      const selection = this.highlightSelection();
      if (!selection) return;

      if (this.draggingHandle === 'left') {
        // Dragging left handle - update start time
        const newStart = Math.min(this.snapDraggedEdge(time, 'start', e), selection.endTime - 0.1);
        this.highlightSelection.set({
          startTime: Math.max(0, newStart),
          endTime: selection.endTime
        });
        // Make playhead follow the handle
        this.seekTo(Math.max(0, newStart));
      } else if (this.draggingHandle === 'right') {
        // Dragging right handle - update end time
        const newEnd = Math.max(this.snapDraggedEdge(time, 'end', e), selection.startTime + 0.1);
        this.highlightSelection.set({
          startTime: selection.startTime,
          endTime: Math.min(this.editorState().duration, newEnd)
        });
        // Make playhead follow the handle
        this.seekTo(Math.min(this.editorState().duration, newEnd));
      }
    };

    const onMouseUp = () => {
      this.draggingHandle = null;
      this.snapLineTime.set(null);
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      this.recordSelection('Resize highlight', before);
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  // Handle dragging the entire selection to move it
  onSelectionDragStart(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();

    const selection = this.highlightSelection();
    if (!selection) return;

    const startTime = this.getTimeFromMousePositionDocument(event);
    if (startTime === null) return;

    const selectionDuration = selection.endTime - selection.startTime;
    const initialOffset = startTime - selection.startTime;

    document.body.style.cursor = 'move';

    const onMouseMove = (e: MouseEvent) => {
      const time = this.getTimeFromMousePositionDocument(e);
      if (time === null) return;

      // Calculate new position based on where we grabbed
      const newStart = time - initialOffset;
      const clampedStart = Math.max(0, Math.min(this.editorState().duration - selectionDuration, newStart));
      const clampedEnd = clampedStart + selectionDuration;

      this.highlightSelection.set({
        startTime: clampedStart,
        endTime: clampedEnd
      });
    };

    const onMouseUp = () => {
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      this.recordSelection('Move highlight', selection);
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  /**
   * A highlight drag just finished: save its range as a marker ("New marker",
   * renamed by double-clicking it in the side panel, or with M). The highlight
   * stays on it, so the highlight's own tools (mute, export, a chapter) still
   * work on the range. One undo step: undo removes the marker and puts back the
   * highlight from before the drag.
   */
  private async addMarkerFromDrag(range: TimelineSelection, before: TimelineSelection | null): Promise<void> {
    const videoId = this.videoId();
    if (!videoId) return;
    try {
      const id = await this.postMarker(videoId, range.startTime, range.endTime, DRAG_MARKER_TEXT, DRAG_MARKER_CATEGORY);
      await this.loadAnalysisForVideo(videoId);
      this.dragMarker = { videoId, id, range };
      const made = this.sections().find(s => s.id === id);
      if (made) this.editorState.update(state => ({ ...state, selectedSection: made }));
      this.recordRows(videoId, 'Add marker', 'added', { ids: { customMarkers: [id] } }, { before, after: range });
    } catch (error) {
      // The highlight is still there; M saves it the old way.
      this.recordSelection('Highlight', before);
      this.showEditorError("Marker didn't save — the highlight is still there, press M to try again", error);
    }
  }

  /** The marker the latest drag made, when the range given is still exactly its range (and it still exists). */
  private liveDragMarker(startTime: number | undefined, endTime: number | undefined): { id: string } | null {
    const made = this.dragMarker;
    if (!made || made.videoId !== this.videoId() || startTime === undefined || endTime === undefined) return null;
    if (!sameSelection(made.range, { startTime, endTime })) return null;
    return this.sections().some(s => s.id === made.id) ? made : null;
  }

  /**
   * The side panel renamed a section or marker (double-click its text). Shown
   * at once, saved, and undoable.
   */
  async onSectionTextChange({ id, text }: { id: string; text: string }): Promise<void> {
    const videoId = this.videoId();
    if (!videoId) return;
    this.sections.update(list => list.map(s => s.id === id ? { ...s, description: text } : s));
    const selected = this.editorState().selectedSection;
    if (selected?.id === id) {
      this.editorState.update(state => ({ ...state, selectedSection: { ...selected, description: text } }));
    }
    try {
      const previous = await this.saveSectionText(videoId, id, text);
      this.recordRename(videoId, 'Rename marker', { id, text, previous });
    } catch (error) {
      this.showEditorError("Rename didn't save — reverting", error);
      await this.loadAnalysisForVideo(videoId);
    }
  }

  // Add a marker to the current selection or current time
  addMarker() {
    const selection = this.highlightSelection();
    const videoId = this.videoId();

    if (!videoId) {
      console.error('No video ID available');
      return;
    }

    if (selection) {
      // Add marker for selected range
      this.openMarkerDialog(selection.startTime, selection.endTime);
    } else {
      // Add marker at current playhead position
      const currentTime = this.editorState().currentTime;
      this.openMarkerDialog(currentTime);
    }
  }

  // Open the marker dialog
  private openMarkerDialog(startTime: number, endTime?: number) {
    const videoId = this.videoId();
    if (!videoId) return;

    this.markerDialogData.set({
      videoId,
      startTime,
      endTime
    });
    this.showMarkerDialog.set(true);
  }

  /** Ask applied proposals as custom markers: reload so they show as real markers. */
  async onAskMarkersApplied(): Promise<void> {
    const videoId = this.videoId();
    if (videoId) await this.loadAnalysisForVideo(videoId);
  }

  onAskProposalClick(marker: ChatMarker): void {
    this.seekTo(marker.startSeconds);
  }

  // Handle marker dialog save
  async onMarkerSave(marker: Partial<CustomMarker>) {
    this.showMarkerDialog.set(false);
    const selectionBefore = this.highlightSelection();
    const videoId = marker.videoId!;
    const text = marker.message ?? '';
    const category = marker.category || 'marker';

    try {
      // M on the highlight a drag just saved names that marker rather than
      // stacking a second one on the same range.
      const dragged = this.liveDragMarker(marker.startTime, marker.endTime);
      if (dragged) {
        const previous = await this.saveSectionText(videoId, dragged.id, text, category);
        await this.loadAnalysisForVideo(videoId);
        this.resetSelection();
        this.recordRename(videoId, 'Name marker', { id: dragged.id, text, category, previous },
          { before: selectionBefore, after: null });
        return;
      }

      const id = await this.postMarker(videoId, marker.startTime!, marker.endTime || marker.startTime!, text, category);
      // Refresh sections to include new marker
      await this.loadAnalysisForVideo(videoId);
      // Clear selection after adding marker
      this.resetSelection();
      this.recordRows(videoId, 'Add marker', 'added', { ids: { customMarkers: [id] } },
        { before: selectionBefore, after: null });
    } catch (error) {
      this.showEditorError("Marker didn't save — try again", error);
    }
  }

  // Handle marker dialog cancel
  onMarkerCancel() {
    this.showMarkerDialog.set(false);
  }

  // Handle chapter save from marker dialog
  async onChapterSave(chapter: Partial<TimelineChapter>) {
    this.showMarkerDialog.set(false);
    const selectionBefore = this.highlightSelection();

    try {
      const result = await firstValueFrom(
        this.http.post<any>(`${this.API_BASE}/database/chapters`, {
          videoId: chapter.videoId,
          startSeconds: chapter.startTime,
          endSeconds: chapter.endTime,
          title: chapter.title,
          description: chapter.description,
          sequence: chapter.sequence
        })
      );

      if (result.success) {
        // Refresh chapters to include new chapter
        await this.loadAnalysisForVideo(chapter.videoId!);
        // Clear selection after adding chapter
        this.resetSelection();
        this.recordRows(chapter.videoId!, 'Add chapter', 'added', { ids: { chapters: [result.id] } },
          { before: selectionBefore, after: null });
      } else {
        this.showEditorError("Chapter didn't save — try again", result.error);
      }
    } catch (error) {
      this.showEditorError("Chapter didn't save — try again", error);
    }
  }

  // Handle marker delete
  async onMarkerDelete(markerId: string) {
    this.showMarkerDialog.set(false);

    const videoId = this.videoId();
    if (!videoId) return;

    try {
      // The id is an AI section's or a custom marker's; only one table has it.
      const removed = await this.removeEditorRows(videoId, { analysisSections: [markerId], customMarkers: [markerId] });
      await this.loadAnalysisForVideo(videoId);
      const label = removed.customMarkers?.length ? 'Delete marker' : 'Delete section';
      this.recordRows(videoId, label, 'removed', { ids: idsOfRows(removed), rows: removed });
    } catch (error) {
      this.showEditorError("Marker didn't delete — try again", error);
    }
  }

  // Open export dialog
  openExportDialog() {
    const videoId = this.videoId();
    const videoPath = this.videoPath();
    const videoTitle = this.metadata().filename;

    console.log('openExportDialog called:', { videoId, videoPath, videoTitle });

    if (!videoId) {
      console.error('Cannot open export dialog: missing video ID');
      return;
    }

    // videoPath might be null if opened from certain routes - that's ok, backend can look it up
    if (!videoPath) {
      console.warn('videoPath is null, export dialog may need to fetch it');
    }

    // Custom markers are NOT a second list to merge in. A saved marker is a
    // custom_markers row, and GET /videos/:id/sections returns those alongside
    // the AI sections, so markers are already in filteredSections() with their
    // own category. The customMarkers signal this used to merge was never
    // written to, so it contributed an empty array and made the marker path look
    // like it lived somewhere it doesn't.
    //
    // Listed in the side panel's order, each with its timeline color, so a clip
    // is found by eye where the panel has it.
    const sections = inSidePanelOrder(this.filteredSections()).map(section => ({
      id: section.id,
      category: section.category,
      description: section.description,
      startSeconds: section.startTime,
      endSeconds: section.endTime,
      color: section.color
    }));

    // Get current selection if any
    const selection = this.highlightSelection();

    // Convert mute sections for export dialog
    const muteSectionsForExport = this.muteSections().map(ms => ({
      id: ms.id,
      startSeconds: ms.startSeconds,
      endSeconds: ms.endSeconds
    }));

    this.exportDialogData.set({
      sections,
      muteSections: muteSectionsForExport,
      selectionStart: selection?.startTime,
      selectionEnd: selection?.endTime,
      videoId,
      videoPath,
      videoTitle,
      videoScale: this.videoScale(),
      cropAspectRatio: (this.showBorder() && this.videoScale() > 1.0) ? this.borderAspectRatio() : undefined,
    });
    this.showExportDialog.set(true);
  }

  onExportDialogClose(event: { exported: boolean; navigateToQueue?: boolean }) {
    this.showExportDialog.set(false);
    this.exportDialogData.set(null);

    if (event.navigateToQueue) {
      this.navigateToQueue();
    }
  }

  private navigateToQueue() {
    const electron = (window as any).electron;
    if (electron?.navigateToQueue) {
      // Popout window — tell main window to switch to queue tab
      electron.navigateToQueue();
    }
    // Also dispatch for same-window usage
    window.dispatchEvent(new CustomEvent('navigate-to-queue'));
  }

  // Get playhead position as percentage for fullscreen timeline
  getPlayheadPosition(): number {
    const state = this.editorState();
    const visibleStart = state.zoomState.offset;
    const visibleDuration = state.duration / state.zoomState.level;

    const relativeTime = state.currentTime - visibleStart;
    return (relativeTime / visibleDuration) * 100;
  }

  // Handle mousedown on fullscreen timeline to seek with drag support
  private isDraggingFullscreenTimeline = false;
  private fullscreenTimelineContainer: HTMLElement | null = null;

  onFullscreenTimelineMouseDown(event: MouseEvent) {
    event.preventDefault();
    this.isDraggingFullscreenTimeline = true;
    this.fullscreenTimelineContainer = event.currentTarget as HTMLElement;

    // Seek to initial position
    this.seekToFullscreenTimelinePosition(event);

    // Add document listeners for drag
    document.addEventListener('mousemove', this.onFullscreenTimelineMouseMove);
    document.addEventListener('mouseup', this.onFullscreenTimelineMouseUp);
  }

  private onFullscreenTimelineMouseMove = (event: MouseEvent) => {
    if (!this.isDraggingFullscreenTimeline || !this.fullscreenTimelineContainer) return;
    this.seekToFullscreenTimelinePosition(event);
  };

  private onFullscreenTimelineMouseUp = () => {
    this.isDraggingFullscreenTimeline = false;
    this.fullscreenTimelineContainer = null;
    document.removeEventListener('mousemove', this.onFullscreenTimelineMouseMove);
    document.removeEventListener('mouseup', this.onFullscreenTimelineMouseUp);
  };

  private seekToFullscreenTimelinePosition(event: MouseEvent) {
    if (!this.fullscreenTimelineContainer) return;

    const rect = this.fullscreenTimelineContainer.getBoundingClientRect();
    const clickX = event.clientX - rect.left;
    const percentage = Math.max(0, Math.min(1, clickX / rect.width));

    const state = this.editorState();
    const visibleDuration = state.duration / state.zoomState.level;
    const time = state.zoomState.offset + (percentage * visibleDuration);

    this.seekTo(Math.max(0, Math.min(state.duration, time)));
  }

  // Zoom controls
  onZoomChange(zoomState: ZoomState) {
    this.editorState.update(state => ({
      ...state,
      zoomState
    }));
  }

  // Section interaction
  onSectionClick(section: TimelineSection) {
    this.editorState.update(state => ({
      ...state,
      selectedSection: section
    }));
    // Seek to section start
    this.seekTo(section.startTime);
  }

  /**
   * Drag a highlighted section's edge to stretch or shrink it — e.g. a flag
   * that starts late or cuts off mid-word — before exporting. The playhead
   * follows the edge so you can see (and then play) where it lands. Saved on
   * release; a failed save reloads the sections so the timeline shows the truth.
   */
  onSectionResizeStart({ section, handle }: SectionResizeEvent) {
    const videoId = this.videoId();
    if (!videoId) return;

    const MIN_LENGTH = 0.1;
    const original = { startTime: section.startTime, endTime: section.endTime };
    let current = { ...original };
    document.body.style.cursor = 'ew-resize';

    const applyBounds = (bounds: { startTime: number; endTime: number }) => {
      this.sections.update(list =>
        list.map(s => s.id === section.id ? { ...s, ...bounds } : s)
      );
      const selected = this.editorState().selectedSection;
      if (selected?.id === section.id) {
        this.editorState.update(state => ({ ...state, selectedSection: { ...selected, ...bounds } }));
      }
    };

    const onMouseMove = (e: MouseEvent) => {
      const time = this.getTimeFromMousePositionDocument(e);
      if (time === null) return;

      if (handle === 'left') {
        const at = this.snapDraggedEdge(time, 'start', e);
        current = { ...current, startTime: Math.max(0, Math.min(at, current.endTime - MIN_LENGTH)) };
        this.seekTo(current.startTime);
      } else {
        const duration = this.editorState().duration;
        const at = this.snapDraggedEdge(time, 'end', e);
        current = { ...current, endTime: Math.min(duration, Math.max(at, current.startTime + MIN_LENGTH)) };
        this.seekTo(current.endTime);
      }
      applyBounds(current);
    };

    const onMouseUp = async () => {
      document.body.style.cursor = '';
      this.snapLineTime.set(null);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);

      if (current.startTime === original.startTime && current.endTime === original.endTime) return;

      const after = current;
      try {
        await this.saveSectionBounds(videoId, section.id, after);
        const move = async (bounds: { startTime: number; endTime: number }) => {
          await this.saveSectionBounds(videoId, section.id, bounds);
          await this.loadAnalysisForVideo(videoId);
        };
        this.history.record(videoId, {
          label: 'Resize section',
          undo: () => move(original),
          redo: () => move(after),
        });
      } catch (error) {
        this.showEditorError("Section resize didn't save — reverting", error);
        await this.loadAnalysisForVideo(videoId);
      }
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  onSectionHover(section: TimelineSection | null) {
    // Could show tooltip or highlight
  }

  // Chapter interaction: the side panel's "go to chapter" (select it, seek to its start)
  onChapterClick(chapter: TimelineChapter) {
    this.selectedChapterId.set(chapter.id);
    this.seekTo(chapter.startTime);
  }

  /**
   * A click on a chapter in the timeline's chapter strip selects it and seeks
   * to the point clicked, like the rest of the timeline: the press already
   * sought there (onTimelineMouseDown), and jumping on to the chapter's start
   * would lose your place.
   */
  onTimelineChapterClick(chapter: TimelineChapter) {
    this.selectedChapterId.set(chapter.id);
  }

  onChapterHover(chapter: TimelineChapter | null) {
    // Could show tooltip or highlight
  }

  // Delete chapter from analysis panel
  async onChapterDelete(chapterId: string) {
    const videoId = this.videoId();
    if (!videoId) return;

    try {
      // The backend deletes the chapter's sub-chapters with it, and returns them all.
      const removed = await this.removeEditorRows(videoId, { chapters: [chapterId] });
      const gone = new Set((removed.chapters ?? []).map(c => c.id));
      this.chapters.update(chapters => chapters.filter(c => !gone.has(c.id)));
      // Clear selection if deleted chapter was selected
      if (this.selectedChapterId() === chapterId) {
        this.selectedChapterId.set(undefined);
      }
      this.recordRows(videoId, 'Delete chapter', 'removed', { ids: idsOfRows(removed), rows: removed });
    } catch (error) {
      this.showEditorError("Chapter didn't delete — try again", error);
    }
  }

  // Delete section from analysis panel
  onSectionDeleteFromPanel(sectionId: string) {
    this.onMarkerDelete(sectionId);
  }

  /**
   * Move the flag filter. Purely local: `filteredSections` is a computed over
   * this signal, so the section list and the timeline both re-render on the next
   * change-detection pass with no work done anywhere else.
   */
  onFlagFilterChange(filter: FlagFilter) {
    this.flagFilter.set(filter);
    saveFlagFilter(filter);
  }

  // Category filter toggle
  onFilterToggle(category: string) {
    this.categoryFilters.update(filters =>
      filters.map(f =>
        f.category === category
          ? { ...f, enabled: !f.enabled }
          : f
      )
    );
  }

  // Select all category filters
  onFilterSelectAll() {
    this.categoryFilters.update(filters =>
      filters.map(f => ({ ...f, enabled: true }))
    );
  }

  // Deselect all category filters
  onFilterDeselectAll() {
    this.categoryFilters.update(filters =>
      filters.map(f => ({ ...f, enabled: false }))
    );
  }

  // Select only marker category filters
  onFilterSelectMarkers() {
    this.categoryFilters.update(filters =>
      filters.map(f => ({ ...f, enabled: f.category.toLowerCase() === 'marker' }))
    );
  }

  // Sidebar toggle
  toggleAnalysisSidebar() {
    this.sidebarUserOverride = true;
    this.showAnalysisSidebar.update(v => !v);
  }

  // Move the sidebar into its own window, leaving the video Scout's full width.
  popOutSidebar() {
    const element = this.analysisSidebar?.nativeElement;
    if (!element || this.sidebarWindow) return;
    // The window's own listeners are outside Angular's zone.
    this.sidebarWindow = SidebarWindow.open(element, this.sidebarWindowTitle(), {
      closed: () => this.zone.run(() => this.dockSidebar(false)),
      keydown: event => this.zone.run(() => this.handleKeyboardEvent(event)),
    });
    if (this.sidebarWindow) this.sidebarPoppedOut.set(true);
  }

  // The window's pop-in button: back in Scout, slid out.
  popInSidebar() {
    this.sidebarWindow?.close();
    this.dockSidebar(true);
  }

  // The sidebar is back in Scout: slid out after a pop in, slid in after the
  // user closed its window (the toggle shows it again).
  private dockSidebar(show: boolean) {
    this.sidebarWindow = null;
    this.sidebarPoppedOut.set(false);
    this.sidebarUserOverride = true;
    this.showAnalysisSidebar.set(show);
  }

  private sidebarWindowTitle(): string {
    return `${this.metadata().filename} — Analysis`;
  }

  // Collapse the sidebar by default when the video has no analysis or
  // transcript. Skipped once the user manually toggles it for this video.
  private applySidebarDefault() {
    if (this.sidebarUserOverride) return;
    const hasContent = this.sections().length > 0
      || this.chapters().length > 0
      || this.transcript().length > 0
      || this.hasAnalysis();
    this.showAnalysisSidebar.set(hasContent);
  }

  // Fullscreen toggle
  async toggleFullscreen() {
    const element = document.documentElement;

    if (!this.isFullscreen()) {
      try {
        if (element.requestFullscreen) {
          await element.requestFullscreen();
        } else if ((element as any).webkitRequestFullscreen) {
          await (element as any).webkitRequestFullscreen();
        }
      } catch (err) {
        console.error('Failed to enter fullscreen:', err);
      }
    } else {
      try {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if ((document as any).webkitExitFullscreen) {
          await (document as any).webkitExitFullscreen();
        }
      } catch (err) {
        console.error('Failed to exit fullscreen:', err);
      }
    }
  }

  // Handle fullscreen change events
  private onFullscreenChange = () => {
    const isFs = !!(document.fullscreenElement || (document as any).webkitFullscreenElement);
    this.isFullscreen.set(isFs);

    if (isFs) {
      // In fullscreen, show controls initially then hide after delay
      this.showTimelineInFullscreen.set(true);
      this.hideTimelineAfterDelay();
    } else {
      // Exiting fullscreen, always show timeline
      this.showTimelineInFullscreen.set(true);
      this.clearFullscreenTimeout();
    }
  };

  // Handle mouse movement in fullscreen to show timeline
  private onMouseMoveInFullscreen = () => {
    if (!this.isFullscreen()) return;

    this.showTimelineInFullscreen.set(true);

    // Always hide after delay in fullscreen (whether playing or paused)
    this.hideTimelineAfterDelay();
  };

  private hideTimelineAfterDelay() {
    this.clearFullscreenTimeout();
    this.fullscreenTimeout = setTimeout(() => {
      // Hide controls in fullscreen after mouse is idle (regardless of play state)
      if (this.isFullscreen()) {
        this.showTimelineInFullscreen.set(false);
      }
    }, 2000);
  }

  private clearFullscreenTimeout() {
    if (this.fullscreenTimeout) {
      clearTimeout(this.fullscreenTimeout);
      this.fullscreenTimeout = undefined;
    }
  }

  // Dragging state
  private isDraggingTimeline = false;
  /**
   * A press on the timeline or the playhead (Owen, 2026-12-13: holding a click while playing "keeps
   * jumping back to that spot every few milliseconds"). The press seeks once and playback goes on
   * from there; once the pointer really moves (SCRUB_START_PX) it is a scrub: playback holds, the
   * frame follows the pointer, and playback resumes on release. The same spot is never sought twice.
   */
  private scrub: { downX: number; moved: boolean; resume: boolean; last: number | null } | null = null;
  /**
   * The highlight-tool press in progress: the highlight before it (for undo),
   * where the pointer went down, and whether it has moved far enough to be a
   * drag (MIN_HIGHLIGHT_DRAG_PX) rather than a click.
   */
  private highlightGesture: { before: TimelineSelection | null; downX: number; dragged: boolean } | null = null;
  /**
   * The marker the latest highlight drag made, and the range it covers. While
   * the highlight still covers exactly that range, M (or "Add Marker") names
   * that marker instead of making a second one on top of it.
   */
  private dragMarker: { videoId: string; id: string; range: TimelineSelection } | null = null;

  // Timeline mouse down to start seeking or selection
  onTimelineMouseDown(event: MouseEvent) {
    event.preventDefault(); // Prevent text selection

    if (this.currentTool() === EditorTool.HIGHLIGHT) {
      // Only the main button draws (and so saves) a highlight. A right press
      // is for the context menu, which acts on the highlight already there.
      if (event.button !== 0) return;
      // Start selection for highlight tool
      const time = this.getTimeFromMousePosition(event);
      if (time !== null) {
        this.highlightGesture = { before: this.highlightSelection(), downX: event.clientX, dragged: false };
        this.selectionStart.set(time);
        this.isSelecting.set(true);
        this.highlightSelection.set({ startTime: time, endTime: time });

        document.body.style.cursor = 'crosshair';
        document.addEventListener('mousemove', this.onDocumentMouseMove);
        document.addEventListener('mouseup', this.onDocumentMouseUp);
      }
    } else {
      // Cursor tool - seek to position
      this.isDraggingTimeline = true;
      this.beginScrub(event.clientX, this.timeAtMousePosition(event));

      document.body.style.cursor = 'ew-resize';
      document.addEventListener('mousemove', this.onDocumentMouseMove);
      document.addEventListener('mouseup', this.onDocumentMouseUp);
    }
  }

  // Document mouse move while dragging
  private onDocumentMouseMove = (event: MouseEvent) => {
    if (this.isSelecting()) {
      // Update selection for highlight tool, once the press is a drag
      const gesture = this.highlightGesture;
      if (gesture && !gesture.dragged && Math.abs(event.clientX - gesture.downX) >= MIN_HIGHLIGHT_DRAG_PX) {
        gesture.dragged = true;
      }
      const time = this.getTimeFromMousePositionDocument(event);
      if (gesture?.dragged && time !== null && this.selectionStart() !== null) {
        // Both edges on their words: the pressed point and where the pointer is now, each as the
        // start or the end it has become. The snap line follows the edge being dragged.
        const anchor = this.selectionStart()!;
        const forward = time >= anchor;
        const fixed = this.snapDraggedEdge(anchor, forward ? 'start' : 'end', event);
        const moving = this.snapDraggedEdge(time, forward ? 'end' : 'start', event);
        const startTime = Math.min(fixed, moving);
        const endTime = Math.max(fixed, moving);
        this.highlightSelection.set({ startTime, endTime });
      }
    } else if (this.isDraggingTimeline) {
      // Find the timeline element
      const timelineElement = document.querySelector('.track-content') as HTMLElement;
      if (timelineElement) {
        this.scrubTo(event.clientX, this.timeAtMousePosition(event, timelineElement));
      }
    }
  }

  // Document mouse up to stop dragging
  private onDocumentMouseUp = () => {
    this.snapLineTime.set(null);
    if (this.isSelecting()) {
      this.isSelecting.set(false);
      const gesture = this.highlightGesture;
      this.highlightGesture = null;
      const range = this.highlightSelection();

      if (gesture?.dragged && range && range.endTime > range.startTime) {
        // A finished drag is saved as a marker straight away, so clicking
        // elsewhere can't lose it.
        void this.addMarkerFromDrag(range, gesture.before);
      } else {
        // A click, not a drag: seek there like the cursor tool. The old
        // highlight goes, as a click elsewhere always did.
        const time = this.selectionStart();
        this.highlightSelection.set(null);
        this.recordSelection('Clear highlight', gesture?.before ?? null);
        if (time !== null) this.seekTo(time);
      }
    }

    this.isDraggingTimeline = false;
    this.endScrub();
    document.body.style.cursor = ''; // Reset cursor
    document.removeEventListener('mousemove', this.onDocumentMouseMove);
    document.removeEventListener('mouseup', this.onDocumentMouseUp);
  }

  // Timeline click to seek (now calls the common seek method)
  onTimelineClick(event: MouseEvent) {
    // Handle right-click for context menu
    if (event.button === 2 && this.highlightSelection()) {
      event.preventDefault();
      this.showContextMenu(event);
      return;
    }

    // The press already sought (onTimelineMouseDown). Seeking again here, on release, would
    // throw playback back to where the press was.
  }

  /** The press (onTimelineMouseDown, the playhead's drag): seek there once; playback goes on. */
  private beginScrub(clientX: number, time: number | null): void {
    this.scrub = { downX: clientX, moved: false, resume: false, last: time };
    if (time !== null) this.seekTo(time);
  }

  /** The pointer moved while pressed: once it really moves, playback holds and the frame follows it. */
  private scrubTo(clientX: number, time: number | null): void {
    const s = this.scrub;
    if (!s || time === null) return;
    if (!s.moved) {
      if (Math.abs(clientX - s.downX) < SCRUB_START_PX) return;
      s.moved = true;
      if (this.editorState().isPlaying) {
        s.resume = true;
        this.togglePlayPause();
      }
    }
    if (s.last !== null && Math.abs(time - s.last) < 0.001) return;
    s.last = time;
    this.seekTo(time);
  }

  /** Released: playback resumes from where the scrub left it, if it was playing. */
  private endScrub(): void {
    const s = this.scrub;
    this.scrub = null;
    if (s?.resume && !this.editorState().isPlaying) this.togglePlayPause();
  }

  /** The playhead's own drag, as the timeline's. */
  onPlayheadDrag(e: { phase: 'start' | 'move' | 'end'; clientX: number; time: number }): void {
    if (e.phase === 'start') {
      this.scrub = { downX: e.clientX, moved: false, resume: false, last: null };
    } else if (e.phase === 'move') {
      this.scrubTo(e.clientX, e.time);
    } else {
      this.endScrub();
    }
  }

  /** The time under the pointer on the timeline's track, or null when the pointer is off it. */
  private timeAtMousePosition(event: MouseEvent, element?: HTMLElement): number | null {
    const target = element || event.currentTarget as HTMLElement;

    // Look for the timeline track container which has the actual margins
    const trackContainer = target.querySelector('.timeline-track-container') ||
                          target.querySelector('app-timeline-track');
    if (!trackContainer) return null;

    const containerRect = trackContainer.getBoundingClientRect();
    const clickX = event.clientX - containerRect.left;
    const trackWidth = containerRect.width;

    if (clickX < 0 || clickX > trackWidth || trackWidth <= 0) return null;

    const percentage = clickX / trackWidth;
    const zoomState = this.editorState().zoomState;
    const visibleDuration = this.editorState().duration / zoomState.level;
    const time = zoomState.offset + (percentage * visibleDuration);

    return Math.max(0, Math.min(time, this.editorState().duration));
  }

  // Video player events
  onVideoTimeUpdate(time: number) {
    // Ignore time updates during tab restoration (video resets to 0 when source changes)
    if (this.isRestoringTab) {
      return;
    }
    this.updateCurrentTime(time);

    // Auto-scroll timeline to follow playhead in fullscreen mode
    if (this.isFullscreen()) {
      this.autoScrollToPlayhead(time);
    }

    // Real-time muting: Check if current time is within any mute section
    this.handleAutoMute(time);
  }

  /**
   * Auto-scroll the timeline to keep the playhead visible in fullscreen mode
   */
  private autoScrollToPlayhead(currentTime: number) {
    const state = this.editorState();
    const zoomState = state.zoomState;
    const visibleDuration = state.duration / zoomState.level;
    const visibleStart = zoomState.offset;
    const visibleEnd = visibleStart + visibleDuration;

    // Check if playhead is outside the visible range (with some margin)
    const margin = visibleDuration * 0.1; // 10% margin
    if (currentTime < visibleStart + margin || currentTime > visibleEnd - margin) {
      // Center the view on the playhead
      const newOffset = Math.max(0, Math.min(
        state.duration - visibleDuration,
        currentTime - (visibleDuration / 2)
      ));

      this.editorState.update(s => ({
        ...s,
        zoomState: {
          ...s.zoomState,
          offset: newOffset
        }
      }));
    }
  }

  /**
   * Handle automatic muting based on mute sections
   */
  private handleAutoMute(currentTime: number) {
    const sections = this.muteSections();
    if (sections.length === 0) {
      // No mute sections, ensure we're not auto-muted
      if (this.isAutoMuted) {
        this.isAutoMuted = false;
        // Only unmute if the video element exists and user hasn't manually set volume to 0
        if (this.videoPlayer && this.editorState().volume > 0) {
          this.videoPlayer.setMuted(false);
        }
      }
      return;
    }

    // Check if current time is within any mute section
    const inMutedSection = sections.some(s =>
      currentTime >= s.startSeconds && currentTime <= s.endSeconds
    );

    if (inMutedSection && !this.isAutoMuted) {
      // Enter muted section
      this.isAutoMuted = true;
      if (this.videoPlayer) {
        this.videoPlayer.setMuted(true);
      }
    } else if (!inMutedSection && this.isAutoMuted) {
      // Exit muted section
      this.isAutoMuted = false;
      if (this.videoPlayer && this.editorState().volume > 0) {
        this.videoPlayer.setMuted(false);
      }
    }
  }

  async onVideoDurationChange(duration: number) {
    // Don't set duration to 0 - keep default if video fails to load
    if (duration <= 0) return;

    this.editorState.update(state => ({
      ...state,
      duration
    }));
    this.metadata.update(m => ({
      ...m,
      duration
    }));

    // If we were restoring a tab, seek to the saved position now that video is loaded
    if (this.isRestoringTab && this.pendingSeekTime !== null) {
      // Restore completed normally — cancel the media-error fallback timeout
      if (this.restoreTabTimeout) {
        clearTimeout(this.restoreTabTimeout);
        this.restoreTabTimeout = undefined;
      }
      // Use setTimeout to ensure video element is ready
      setTimeout(() => {
        if (this.videoPlayer && this.pendingSeekTime !== null) {
          this.videoPlayer.seekTo(this.pendingSeekTime);
        }
        this.isRestoringTab = false;
        this.pendingSeekTime = null;
      }, 50);
    }

    // The waveform of what is loaded now (a reload after the file was replaced reads it again).
    const videoId = this.videoId();
    this.waveform()?.dispose();
    this.waveform.set(videoId ? new VideoWaveform(`${this.API_BASE}/database/videos/${videoId}/waveform`) : null);
  }

  onVideoPlayStateChange(isPlaying: boolean) {
    this.editorState.update(state => ({
      ...state,
      isPlaying
    }));
  }

  onVideoEnded() {
    this.editorState.update(state => ({
      ...state,
      isPlaying: false,
      currentTime: 0
    }));
  }

  // Media failed to load — clear any in-flight tab-restore state so time updates
  // aren't dropped for later tabs. (Wire via (error) on <app-media-display>.)
  //
  // A video that errors is reloaded at the spot it reached, up to three times
  // in a minute; a fourth error within the minute is a real failure and is
  // left on screen. Two causes it recovers from: a file replaced under it (a
  // processing task finished before its notice arrived), and the decoder
  // giving up while AI work holds the GPU (Owen, 2026-12-20, on air: "it
  // worked again for about 5 minutes, now its broken again" while a 4-hour
  // analysis ran on this Mac's GPU; quitting and reopening was the cure).
  // Each reload waits a moment longer, so a busy GPU gets a breath.
  onVideoError(_message?: string) {
    if (this.restoreTabTimeout) {
      clearTimeout(this.restoreTabTimeout);
      this.restoreTabTimeout = undefined;
    }
    this.isRestoringTab = false;
    this.pendingSeekTime = null;

    const videoId = this.videoId();
    const now = Date.now();
    this.errorReloads = this.errorReloads.filter((t) => now - t < 60_000);
    if (!videoId || this.errorReloads.length >= 3) return;
    this.errorReloads.push(now);
    const tries = this.errorReloads.length;
    console.warn(`[Editor] The video stopped; reloading it where it was (try ${tries} of 3)`);
    setTimeout(() => {
      if (this.videoId() !== videoId) return; // moved on to another video meanwhile
      this.reloadInPlace(`${this.API_BASE}/database/videos/${videoId}/stream?t=${Date.now()}`);
    }, 500 * tries);
  }

  /**
   * Load `url` into the player and pick up exactly where the current one is,
   * playing if it was playing. The media element (and the volume boost wired
   * to it) is kept; only its source changes.
   */
  private reloadInPlace(url: string): void {
    const at = this.videoPlayer?.getCurrentTime() || this.editorState().currentTime;
    this.videoPlayer?.reloadAt(at, this.editorState().isPlaying);
    this.videoUrl.set(url);
    this.tabs.update(allTabs => allTabs.map(t => t.id === this.activeTabId() ? { ...t, videoUrl: url } : t));
  }

  // Utilities
  formatTime(seconds: number): string {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 100);

    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`;
  }

  formatFileSize(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB'];
    let size = bytes;
    let unitIndex = 0;

    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024;
      unitIndex++;
    }

    return `${size.toFixed(2)} ${units[unitIndex]}`;
  }

  // Get category color
  getCategoryColor(category: string): string {
    const set = this.sections().find(s => s.category.toLowerCase() === category.toLowerCase());
    return set?.color ?? CATEGORY_COLORS[category.toLowerCase()] ?? CATEGORY_COLORS['default'];
  }

  // Handle generate analysis button click
  onGenerateAnalysis(videoId: string) {
    // Navigate to library page with state to trigger analysis
    this.router.navigate(['/'], {
      state: {
        triggerAnalysis: true,
        videoId: videoId,
        videoName: this.metadata().filename
      }
    });
  }

  /**
   * Run the flag analysis (the "Analysis" part) on one chapter only: a queue
   * job whose analyze task carries parts ['flags'] and the chapter's range. The
   * backend ranks and checks only the transcript inside the range, at its real
   * times, and replaces only the stored flags that start inside it; the rest of
   * the video's flags, its chapters and its metadata are kept. It is queued to
   * run now (this window has no staging queue of its own) and shows up in the
   * main window's queue; when it finishes the analysis-completed event reloads
   * this panel.
   */
  async onChapterAnalyze(chapter: TimelineChapter): Promise<void> {
    const videoId = this.videoId();
    if (!videoId || this.chapterAnalyzeBusyId()) return;
    if (!this.readiness.requireReady()) {
      this.showEditorError(`Crucible is needed to analyze a chapter: ${this.readiness.reason()}`, null);
      return;
    }

    this.chapterAnalyzeBusyId.set(chapter.id);
    try {
      const model = await this.resolveAnalysisModel();
      if (!model) {
        this.showEditorError('No AI model is chosen: pick one in Process or Settings, then try again', null);
        return;
      }
      const { aiProvider, aiModel } = splitAiModelValue(model);
      const range = { start: chapter.startTime, end: chapter.endTime, label: chapter.title };
      await firstValueFrom(
        this.http.post<{ success: boolean; jobId: string }>(`${this.API_BASE}/queue/jobs`, {
          videoId,
          displayName: `${this.metadata().filename || this.videoTitle()} — flags in "${chapter.title}"`,
          tasks: [{ type: 'analyze', options: { aiModel, aiProvider, parts: ['flags'], range } }],
        })
      );
      this.showEditorInfo(
        `Queued: flags for "${chapter.title}" (${this.formatTime(chapter.startTime)} - ${this.formatTime(chapter.endTime)}). ` +
        `They appear here when the job finishes.`
      );
    } catch (error) {
      const refusal = this.readiness.handleRefusal(error);
      this.showEditorError(refusal ?? "Couldn't queue the chapter analysis — try again", error);
    } finally {
      this.chapterAnalyzeBusyId.set(null);
    }
  }

  /**
   * The AI model a chapter analysis runs on, in the library page's order: the
   * model last chosen in the Process picker, then the library's default, then
   * the global default. Null when none is set (the user is told, nothing runs).
   */
  private async resolveAnalysisModel(): Promise<string | null> {
    const remembered = this.pipelinePresets.lastChosenAiModel();
    if (remembered) return remembered;
    const library = await firstValueFrom(
      this.http.get<{ aiModel: string | null }>(`${this.API_BASE}/database/libraries/default-ai-model`)
    ).catch(() => null);
    if (library?.aiModel) return library.aiModel;
    const global = await firstValueFrom(
      this.http.get<{ defaultAI: { provider: string; model: string } | null }>(`${this.API_BASE}/config/default-ai`)
    ).catch(() => null);
    return global?.defaultAI ? `${global.defaultAI.provider}:${global.defaultAI.model}` : null;
  }

  // ========== TAB MANAGEMENT ==========

  /**
   * Open a video in a new tab or focus existing tab
   */
  openTab(videoId: string, videoPath: string | null, videoTitle: string, startSeconds?: number): void {
    const startAt = startSeconds !== undefined && Number.isFinite(startSeconds) && startSeconds > 0 ? startSeconds : null;

    // Already open: show it, and go to the asked-for moment (a search hit).
    const existingTab = this.tabs().find(t => t.videoId === videoId);
    if (existingTab) {
      // Opening the video already showing: reload its markers (switchTab does it for a background tab).
      if (this.activeTabId() === existingTab.id && existingTab.isLoaded) {
        this.loadAnalysisForVideo(videoId).catch(err => console.error('Failed to refresh markers:', err));
      }
      if (startAt !== null && this.activeTabId() !== existingTab.id) {
        // Restoring the tab seeks to its saved playhead once its video loads.
        this.tabs.update(tabs => tabs.map(t => t.id === existingTab.id ? { ...t, editorState: { ...t.editorState, currentTime: startAt } } : t));
      }
      this.switchTab(existingTab.id);
      if (startAt !== null && this.activeTabId() === existingTab.id && existingTab.isLoaded) this.seekTo(startAt);
      return;
    }

    // Check tab limit
    if (this.tabs().length >= this.MAX_TABS) {
      console.warn(`Maximum tabs (${this.MAX_TABS}) reached`);
      return;
    }

    // Save current tab state before opening new one
    this.saveCurrentTabState();

    // Create new tab
    const videoUrl = `${this.API_BASE}/database/videos/${videoId}/stream`;
    const created = createEditorTab(videoId, videoPath, videoTitle, videoUrl);
    // A search hit opens at its moment: the restore below seeks there once the video loads.
    const newTab = startAt === null ? created : { ...created, editorState: { ...created.editorState, currentTime: startAt } };

    // Add tab and make it active
    this.tabs.update(tabs => [...tabs, newTab]);
    this.activeTabId.set(newTab.id);

    // Restore new tab state to signals
    this.restoreTabState(newTab);

    // Load video data for the new tab
    this.loadVideoData(videoId);
  }

  /**
   * Switch to a different tab
   */
  switchTab(tabId: string): void {
    if (this.activeTabId() === tabId) return;

    const tab = this.tabs().find(t => t.id === tabId);
    if (!tab) return;

    // Pause playback before switching
    if (this.editorState().isPlaying) {
      this.togglePlayPause();
    }

    // Save current tab state
    this.saveCurrentTabState();

    // Switch to new tab
    this.activeTabId.set(tabId);

    // Restore new tab's state
    this.restoreTabState(tab);

    // If tab data isn't loaded yet, load it
    if (!tab.isLoaded) {
      this.loadVideoData(tab.videoId);
    } else {
      // Its markers may have changed while it sat in the background (Ask, a
      // finished analysis, another window): show what is stored now.
      this.loadAnalysisForVideo(tab.videoId).catch(err => console.error('Failed to refresh markers:', err));
    }
  }

  /**
   * Close a tab
   */
  closeTab(tabId: string): void {
    const tabs = this.tabs();
    const tabIndex = tabs.findIndex(t => t.id === tabId);
    if (tabIndex === -1) return;

    // Pause playback if closing active tab
    if (this.activeTabId() === tabId && this.editorState().isPlaying) {
      this.togglePlayPause();
    }

    // Its Cut Room saves now rather than after the usual pause.
    const closing = tabs[tabIndex];
    if (closing.videoId) void this.cutRooms.flush(closing.videoId);

    // Remove the tab
    this.tabs.update(tabs => tabs.filter(t => t.id !== tabId));

    // If we closed the active tab, switch to another
    if (this.activeTabId() === tabId) {
      const remainingTabs = this.tabs();
      if (remainingTabs.length > 0) {
        // Switch to adjacent tab (prefer right, then left)
        const newIndex = Math.min(tabIndex, remainingTabs.length - 1);
        this.switchTab(remainingTabs[newIndex].id);
      } else {
        // No tabs left, go back to library
        this.activeTabId.set(null);
        this.leaveScout();
      }
    }
  }

  /**
   * Close all tabs except the specified one
   */
  closeOtherTabs(keepTabId: string): void {
    const tabToKeep = this.tabs().find(t => t.id === keepTabId);
    if (!tabToKeep) return;

    // Pause playback if needed
    if (this.editorState().isPlaying) {
      this.togglePlayPause();
    }

    this.tabs.set([tabToKeep]);
    this.switchTab(keepTabId);
  }

  /**
   * Close all tabs
   */
  closeAllTabs(): void {
    // Pause playback if needed
    if (this.editorState().isPlaying) {
      this.togglePlayPause();
    }

    this.tabs.set([]);
    this.activeTabId.set(null);
    this.leaveScout();
  }

  /**
   * Switch to the previous tab
   */
  switchToPreviousTab(): void {
    const tabs = this.tabs();
    if (tabs.length <= 1) return;

    const currentIndex = tabs.findIndex(t => t.id === this.activeTabId());
    if (currentIndex === -1) return;

    const previousIndex = currentIndex === 0 ? tabs.length - 1 : currentIndex - 1;
    this.switchTab(tabs[previousIndex].id);
  }

  /**
   * Switch to the next tab
   */
  switchToNextTab(): void {
    const tabs = this.tabs();
    if (tabs.length <= 1) return;

    const currentIndex = tabs.findIndex(t => t.id === this.activeTabId());
    if (currentIndex === -1) return;

    const nextIndex = currentIndex === tabs.length - 1 ? 0 : currentIndex + 1;
    this.switchTab(tabs[nextIndex].id);
  }

  /**
   * Save current signal state to the active tab
   */
  private saveCurrentTabState(): void {
    const tabId = this.activeTabId();
    if (!tabId) return;

    this.tabs.update(tabs => tabs.map(tab => {
      if (tab.id !== tabId) return tab;

      return {
        ...tab,
        editorState: this.editorState(),
        sections: this.sections(),
        chapters: this.chapters(),
        muteSections: this.muteSections(),
        transcript: this.transcript(),
        analysisData: this.analysisData() || null,
        categoryFilters: this.categoryFilters(),
        highlightSelection: this.highlightSelection(),
        hasAnalysis: this.hasAnalysis(),
        videoScale: this.videoScale(),
        showBorder: this.showBorder(),
        borderAspectRatio: this.borderAspectRatio(),
      };
    }));
  }

  /**
   * Restore a tab's state to the component signals
   */
  private restoreTabState(tab: EditorTab): void {
    const currentUrl = this.videoUrl();
    const isVideoChanging = currentUrl !== tab.videoUrl;

    // If video URL is changing, set up restoration to preserve playhead position
    if (isVideoChanging && tab.editorState.currentTime > 0) {
      this.isRestoringTab = true;
      this.pendingSeekTime = tab.editorState.currentTime;
      // Fallback: if the video never reports a duration (e.g. media error),
      // clear the restore flag so time updates aren't dropped for later tabs.
      if (this.restoreTabTimeout) clearTimeout(this.restoreTabTimeout);
      this.restoreTabTimeout = setTimeout(() => {
        this.isRestoringTab = false;
        this.pendingSeekTime = null;
        this.restoreTabTimeout = undefined;
      }, 5000);
    }

    this.videoId.set(tab.videoId);
    this.videoPath.set(tab.videoPath);
    this.videoTitle.set(tab.videoTitle);
    this.videoUrl.set(tab.videoUrl);
    this.editorState.set(tab.editorState);
    this.sections.set(tab.sections);
    this.chapters.set(tab.chapters);
    this.muteSections.set(tab.muteSections ?? []);
    this.transcript.set(tab.transcript);
    this.analysisData.set(tab.analysisData || undefined);
    this.categoryFilters.set(tab.categoryFilters);
    this.highlightSelection.set(tab.highlightSelection);
    this.hasAnalysis.set(tab.hasAnalysis);
    this.videoScale.set(tab.videoScale ?? 1.0);
    this.showBorder.set(tab.showBorder ?? false);
    this.borderAspectRatio.set(tab.borderAspectRatio ?? '16:9');
    this.videoCompleted.set(false);
    this.sidebarUserOverride = false;
    this.applySidebarDefault();

    // Update metadata
    this.metadata.update(m => ({
      ...m,
      filename: tab.videoTitle
    }));

    // If video URL didn't change but position did, seek directly
    if (!isVideoChanging && tab.editorState.currentTime > 0 && this.videoPlayer) {
      this.videoPlayer.seekTo(tab.editorState.currentTime);
    }
  }

  /**
   * Mark the current tab as loaded and save its state
   */
  private markTabLoaded(): void {
    const tabId = this.activeTabId();
    if (!tabId) return;

    this.tabs.update(tabs => tabs.map(tab => {
      if (tab.id !== tabId) return tab;
      return { ...tab, isLoaded: true };
    }));

    this.saveCurrentTabState();
  }

  /**
   * Handle tab selection from tab bar
   */
  onTabSelect(tabId: string): void {
    this.switchTab(tabId);
  }

  /**
   * Handle tab close from tab bar
   */
  onTabClose(tabId: string): void {
    this.closeTab(tabId);
  }

  /**
   * Handle close other tabs from tab bar
   */
  onTabCloseOthers(tabId: string): void {
    this.closeOtherTabs(tabId);
  }

  /**
   * Handle close all tabs from tab bar
   */
  onTabCloseAll(): void {
    this.closeAllTabs();
  }

  // ===== Group Management Methods =====

  /**
   * Handle moving a tab to another group
   */
  async onMoveTabToGroup(event: { tabId: string; targetGroupNumber: number }): Promise<void> {
    const tab = this.tabs().find(t => t.id === event.tabId);
    if (!tab) return;

    // Prepare tab data for transfer
    const tabData = this.prepareTabDataForTransfer(tab);

    try {
      // Send to target group
      const success = await (window as any).electron.moveTabToGroup(tabData, event.targetGroupNumber);
      if (success) {
        // Remove from this window
        this.closeTab(event.tabId);
        console.log(`Moved tab ${tab.videoTitle} to Group ${event.targetGroupNumber}`);
      }
    } catch (error) {
      console.error('Error moving tab to group:', error);
    }
  }

  /**
   * Handle moving a tab to a new group (new window)
   */
  async onMoveTabToNewGroup(tabId: string): Promise<void> {
    const tab = this.tabs().find(t => t.id === tabId);
    if (!tab) return;

    // Prepare tab data for transfer
    const tabData = this.prepareTabDataForTransfer(tab);

    try {
      // Create new group with this tab
      const newGroupNumber = await (window as any).electron.createGroupWithTab(tabData);
      if (newGroupNumber) {
        // Remove from this window
        this.closeTab(tabId);
        console.log(`Moved tab ${tab.videoTitle} to new Group ${newGroupNumber}`);
      }
    } catch (error) {
      console.error('Error creating new group with tab:', error);
    }
  }

  /**
   * Handle consolidating all groups
   */
  async onConsolidateGroups(): Promise<void> {
    try {
      await (window as any).electron.consolidateGroups();
      console.log('Consolidate groups request sent');
    } catch (error) {
      console.error('Error consolidating groups:', error);
    }
  }

  /**
   * Handle renaming a tab
   */
  onTabRename(tabId: string): void {
    const tab = this.tabs().find(t => t.id === tabId);
    if (!tab) return;

    const newTitle = prompt('Enter new tab title:', tab.videoTitle);
    if (newTitle && newTitle.trim() !== '') {
      this.tabs.update(tabs => tabs.map(t => {
        if (t.id !== tabId) return t;
        return { ...t, videoTitle: newTitle.trim() };
      }));
    }
  }

  /**
   * Handle tab reorder from drag and drop
   */
  onTabReorder({ fromIndex, toIndex }: { fromIndex: number; toIndex: number }): void {
    this.tabs.update(tabs => {
      const newTabs = [...tabs];
      const [movedTab] = newTabs.splice(fromIndex, 1);
      newTabs.splice(toIndex, 0, movedTab);
      return newTabs;
    });
  }

  /**
   * Prepare tab data for transfer to another window
   */
  private prepareTabDataForTransfer(tab: EditorTab): any {
    return {
      videoId: tab.videoId,
      videoPath: tab.videoPath,
      videoTitle: tab.videoTitle,
      videoUrl: tab.videoUrl,
      editorState: tab.editorState,
      sections: tab.sections,
      chapters: tab.chapters,
      muteSections: tab.muteSections,
      transcript: tab.transcript,
      analysisData: tab.analysisData,
      highlightSelection: tab.highlightSelection,
      categoryFilters: tab.categoryFilters,
      hasAnalysis: tab.hasAnalysis,
      videoScale: tab.videoScale,
      showBorder: tab.showBorder,
      borderAspectRatio: tab.borderAspectRatio,
    };
  }

  /**
   * Receive a tab from another window
   */
  private receiveTabFromOtherWindow(tabData: any): void {
    // Check if we already have this video open
    const existingTab = this.tabs().find(t => t.videoId === tabData.videoId);
    if (existingTab) {
      // Just switch to the existing tab
      this.switchTab(existingTab.id);
      return;
    }

    // Check max tabs
    if (this.tabs().length >= this.MAX_TABS) {
      console.warn('Cannot receive tab: at max tabs limit');
      return;
    }

    // Create new tab with the transferred data
    const newTab = createEditorTab(
      tabData.videoId,
      tabData.videoPath,
      tabData.videoTitle,
      tabData.videoUrl
    );

    // Restore the full state
    const restoredTab: EditorTab = {
      ...newTab,
      editorState: tabData.editorState || newTab.editorState,
      sections: tabData.sections || [],
      chapters: tabData.chapters || [],
      muteSections: tabData.muteSections || [],
      transcript: tabData.transcript || [],
      analysisData: tabData.analysisData,
      highlightSelection: tabData.highlightSelection,
      categoryFilters: tabData.categoryFilters || [],
      hasAnalysis: tabData.hasAnalysis || false,
      isLoaded: true, // Mark as loaded since we already have the data
      videoScale: tabData.videoScale ?? 1.0,
      showBorder: tabData.showBorder ?? false,
      borderAspectRatio: tabData.borderAspectRatio ?? '16:9',
    };

    this.tabs.update(tabs => [...tabs, restoredTab]);
    this.activeTabId.set(restoredTab.id);
  }

  /**
   * Send all tabs to another group (for consolidation)
   */
  private async sendAllTabsToGroup(targetGroupNumber: number): Promise<void> {
    const allTabs = this.tabs();

    for (const tab of allTabs) {
      const tabData = this.prepareTabDataForTransfer(tab);
      try {
        await (window as any).electron.moveTabToGroup(tabData, targetGroupNumber);
      } catch (error) {
        console.error('Error sending tab to group:', error);
      }
    }

    // Close this window after sending all tabs
    window.close();
  }

  /**
   * Restore incoming tab state (when window is created with tab data from another window)
   */
  private restoreIncomingTabState(tabData: any): void {
    const currentTab = this.tabs().find(t => t.videoId === tabData.videoId);
    if (currentTab) {
      // Update the existing tab with the full state
      this.tabs.update(tabs => tabs.map(t => {
        if (t.videoId !== tabData.videoId) return t;
        return {
          ...t,
          editorState: tabData.editorState || t.editorState,
          sections: tabData.sections || t.sections,
          chapters: tabData.chapters || t.chapters,
          muteSections: tabData.muteSections || t.muteSections,
          transcript: tabData.transcript || t.transcript,
          analysisData: tabData.analysisData ?? t.analysisData,
          highlightSelection: tabData.highlightSelection ?? t.highlightSelection,
          categoryFilters: tabData.categoryFilters || t.categoryFilters,
          hasAnalysis: tabData.hasAnalysis ?? t.hasAnalysis,
          isLoaded: true
        };
      }));
    }
  }
}
