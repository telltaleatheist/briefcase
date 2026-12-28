import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, NgZone, ViewChild, computed, effect, inject, input, output, signal, untracked,
} from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { MuteSection, TimelineSection } from '../../models/video-editor.model';
import { VideoWaveform } from '../fcp-look/video-waveform';
import { formatHms, formatHmsHundredths } from '../../core/format';
import { getApiBase } from '../../core/runtime-url';
import { ErrorSurface } from '../../core/error-surface.service';
import { NotificationService } from '../../services/notification.service';
import { ElectronService } from '../../services/electron.service';
import { MenuOverlayService } from '../../ui/menu/menu-overlay.service';
import { MenuEntry } from '../../ui/menu/menu-entry';
import { UiIconComponent } from '../../ui/icon/ui-icon.component';
import { SegmentOption, UiSegmentedControlComponent } from '../../ui';
import { formatSpeed } from '../video-player/transport/transport';
import { ConfirmDialogService } from '../../ui/confirm/confirm-dialog.service';
import {
  ClipFraming, ConnectedClip, FULL_VIDEO_ID, PROJECT_SHAPES, ProjectShape, canReplaceSource, isPlainFraming, setFraming, setShape, shapeRatio, withFullVideo,
  CutProject, CutRoomState, EMPTY_CUT_ROOM, JOIN_KINDS, JOIN_LABEL, JOIN_NAME, JoinKind, MIN_CLIP_SECONDS, PlacedClip, PlacedConnected, ProjectClip,
  ProjectExportState, SourcedHighlight, TimelineLayout, addHighlights, addSource, allClips, bladeTargets, clipOrder, commonJoin, connectHighlights, connectedAt,
  copySelection, copyToProject, createProject, deleteProjects, duplicateProjects, hasCopied, joinProblem, joinTargets, layoutProject,
  markExported, newId, openProject, pasteGap, pasteIntoOpen, projectById, projectExportState, projectFromSelection, projectLength,
  projectsFromEach, removeClips, removeSource, renameProject, replaceProject, setJoins, setOpenProject, splitClip, splitProblem, videosUsed,
} from './cut-room-model';
import { CutRoomClipboard } from './cut-room-clipboard';
import { TransitionKind, TransitionsPanelComponent } from './transitions-panel/transitions-panel.component';
import { buildExportJobs, exportProblem } from './cut-room-export';
import { CutRoomService, SaveStatus } from './cut-room.service';
import { CutRoomExportDialog } from './export-dialog/cut-room-export-dialog.component';
import { CutRoomSourcesService, PickableVideo } from './cut-room-sources.service';
import { WordSnapService, readyWords, snapUnavailableReason } from '../word-snap/word-snap.service';
import { SNAP_KEY, WordTimes } from '../word-snap/word-snap';
import { previewLookAt } from './preview-look';
import { FrameBox, clampZoom, fillZoom, frameBox, keepInFrame } from './framing';
import { carryPlayhead, clipIndexAt, loadPlayThrough, loadSkimming, nextClipIndex, playStartTime, savePlayThrough, saveSkimming } from './playback';
import { SkimMotion, skimMoved, skimStep } from './skimmer';
import { CutTimelineComponent, ProjectEdit, TimelineDrop, TimelineTool } from './timeline/cut-timeline.component';
import { ProjectRow, ProjectsPanelComponent } from './projects-panel/projects-panel.component';
import { HighlightsPanelComponent } from './highlights-panel/highlights-panel.component';
import { HighlightGroup, HighlightRow, pickKeys, rowsOf } from './highlights-panel/highlight-list';
import { ImportPickerOverlay } from './import-picker/import-picker-overlay.service';

/** An edit of a video's Cut Room. `label` null: live (a trim being dragged), not an undo step yet. */
export interface CutRoomEdit {
  next: CutRoomState;
  label: string | null;
  /** The state the step undoes to, when it is not the current one (the end of a trim). */
  before?: CutRoomState;
}

/** Seconds J jumps back, and ←/→ skip. */
const SKIP_SECONDS = 5;
/** L pressed again while playing: these speeds in turn. */
const L_RATES = [1, 2, 4];
/** The speeds the transport's switch offers (as in Scout's strip, plus 3×). L multiplies the chosen one. */
const SPEEDS: readonly number[] = [1, 1.5, 2, 3];
/** How far a highlight is dragged before it is a drag onto the timeline. */
const DRAG_THRESHOLD_PX = 5;
/** How many clip colours a project's mini strip shows. */
const STRIP_CLIPS = 6;
/** A connected clip this soon after the playhead has its media loaded and cued, ready to start on time. */
const LANE_PREROLL_SECONDS = 2;
/** While playing, a lane's media this far from where it should be is put back (a smaller drift is left: a seek stalls it). */
const LANE_DRIFT_SECONDS = 0.3;

const EXPORT_NOTE: Record<ProjectExportState, string> = { new: 'Not exported yet', exported: 'Exported', changed: 'Changed since export' };

/** A drag of highlights from the list onto the timeline. */
interface HighlightDrag {
  rows: HighlightRow[];
  key: string;
  x0: number;
  y0: number;
  x: number;
  y: number;
  moved: boolean;
  /** Where they would land: into the storyline, or connected in a lane (null: not over the timeline). */
  target: TimelineDrop | null;
}

/** The media playing a connected clip in the preview (see syncLanes). */
interface LaneMedia {
  el: HTMLVideoElement;
  videoId: string;
  /** Its sound's route into the preview's Web Audio graph, once there is one. */
  routed: boolean;
  /** A seek waiting for it to load (source seconds). */
  pending: number | null;
}

/** A transition dragged from the browser onto a seam of the timeline. */
interface TransitionDrag {
  kind: TransitionKind;
  x0: number;
  y0: number;
  x: number;
  y: number;
  moved: boolean;
  /** The clip whose seam it would land on, and why it can't go there (null: it can). */
  seam: string | null;
  problem: string | null;
}

/** Whether keys typed now belong to text: focus in a text field, or text selected on the page (Cmd-C copies that). */
function textHasKeys(target: EventTarget | null): boolean {
  const el = (target as HTMLElement | null) ?? null;
  if (el && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) return true;
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  return !!sel && !sel.isCollapsed && sel.toString().length > 0;
}

/**
 * The Cut Room, Final Cut style: Projects on the left (one open at a time, each one finished
 * video), the viewer in the middle playing the open project, the Highlights on the right (this
 * video's, and any imported from other videos), and the open project's timeline underneath.
 * Highlights are never used up: + (or E) adds them to the open project, dragging places them.
 *
 * Every change goes out through `edit`, so Scout records it on the video's undo stack and the
 * Cut Room service saves it; the room keeps only what is on screen (selections, the playhead,
 * what is being renamed or dragged).
 */

@Component({
  selector: 'app-cut-room',
  standalone: true,
  imports: [CutTimelineComponent, ProjectsPanelComponent, HighlightsPanelComponent, TransitionsPanelComponent, UiIconComponent, UiSegmentedControlComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './cut-room.component.html',
  styleUrls: ['./cut-room.component.scss'],
})
export class CutRoomComponent {
  private http = inject(HttpClient);
  private zone = inject(NgZone);
  private errors = inject(ErrorSurface);
  private notifications = inject(NotificationService);
  private electron = inject(ElectronService);
  private menus = inject(MenuOverlayService);
  private picker = inject(ImportPickerOverlay);
  private cutRooms = inject(CutRoomService);
  private exportDialog = inject(CutRoomExportDialog);
  private sources = inject(CutRoomSourcesService);
  private wordSnap = inject(WordSnapService);
  private clipboard = inject(CutRoomClipboard);
  private host = inject(ElementRef<HTMLElement>);
  private confirm = inject(ConfirmDialogService);
  private readonly API_BASE = getApiBase();

  readonly videoId = input<string | null>(null);
  readonly videoTitle = input('');
  /** Where the Cut Room's own video streams from. */
  readonly videoUrl = input<string | undefined>(undefined);
  readonly state = input<CutRoomState>(EMPTY_CUT_ROOM);
  /** The Cut Room has loaded from the library (until then nothing can be edited). */
  readonly ready = input(false);
  /** The Cut Room's own video's length. */
  readonly duration = input(0);
  /** This video's highlights, as Scout's side panel lists them (its order and flag filter). */
  readonly highlights = input<readonly TimelineSection[]>([]);
  /** A highlight of this video's colour, as Scout draws it (its category's once it is gone). */
  readonly colorOf = input<(sectionId: string, category: string) => string>(() => '#6c757d');
  /** A category's colour, for another video's highlights. */
  readonly categoryColor = input<(category: string) => string>(() => '#6c757d');
  /** This video's waveform (Scout's, shared). */
  readonly waveform = input<VideoWaveform | null>(null);
  /** Scout's volume (1 = 100%, up to 10). */
  readonly volume = input(1);
  readonly muteSections = input<readonly MuteSection[]>([]);

  readonly edit = output<CutRoomEdit>();
  readonly back = output<void>();

  @ViewChild(CutTimelineComponent) private timeline?: CutTimelineComponent;
  @ViewChild('preview') private previewRef?: ElementRef<HTMLVideoElement>;

  // ── What is on screen ─────────────────────────────────────────────────────
  /** Clips selected on the timeline (only those in the open project count). */
  private readonly selectedClips = signal<ReadonlySet<string>>(new Set());
  private clipAnchor: string | null = null;
  /** Highlights selected in the list, by row key. */
  readonly selectedKeys = signal<ReadonlySet<string>>(new Set());
  private keyAnchor: string | null = null;
  /** Projects picked to export together (⌘-click, Shift-click). */
  private readonly pickedIds = signal<ReadonlySet<string>>(new Set());
  private pickAnchor: string | null = null;
  readonly renamingId = signal<string | null>(null);
  readonly drag = signal<HighlightDrag | null>(null);
  /** The selected transition on the timeline: the clip it joins into (FCP selects a clip or a transition, not both). */
  private readonly selectedJoin = signal<string | null>(null);
  /** The timeline's tool: Select (A) or Blade (B). */
  readonly tool = signal<TimelineTool>('select');
  /** What the right side shows: the Highlights, or the Transitions browser. */
  readonly sidePane = signal<'highlights' | 'transitions'>('highlights');
  readonly transitionDrag = signal<TransitionDrag | null>(null);
  /** The project row clips dragged from the timeline are over (it lights). */
  readonly dropProjectId = signal<string | null>(null);

  /** Timeline seconds. */
  readonly playheadTime = signal(0);
  readonly playing = signal(false);
  /** The preview's fade to black (0..1). */
  readonly black = signal(0);
  /** Play through: playback runs on from clip to clip to the end of the project, not just the clip. */
  readonly playThrough = signal(loadPlayThrough());
  /** Skimming on (S): the preview follows the pointer over the timeline. */
  readonly skimming = signal(loadSkimming());
  readonly exporting = signal(false);

  private rateIndex = 0;
  /** The speed picked on the transport's switch: kept across pauses (L's boost is not). */
  readonly speed = signal(1);
  protected readonly speedOptions: SegmentOption[] = SPEEDS.map(r => ({ value: String(r), label: formatSpeed(r) }));
  /** What the preview plays at: the picked speed, times L's boost while playing. */
  private playRate(): number {
    return this.speed() * L_RATES[this.rateIndex];
  }

  /** The speed switch: takes effect at once, on the preview and every connected clip's video. */
  onSpeed(value: string): void {
    const rate = Number(value);
    if (!Number.isFinite(rate) || rate === this.speed()) return;
    this.speed.set(rate);
    if (!this.playing()) return;
    const video = this.previewRef?.nativeElement;
    if (video) video.playbackRate = this.playRate();
    for (const m of this.laneMedia.values()) m.el.playbackRate = this.playRate();
  }
  /** The clip of the layout the preview is playing. */
  private piece = -1;
  private raf = 0;
  /** The video the preview element is loaded with, and a seek waiting for it to load. */
  private previewSource: string | null = null;
  private pendingCue: { time: number; play: boolean } | null = null;
  /** Where the skimmer is (timeline seconds): the preview shows this instead of the playhead. */
  private skimAt: number | null = null;
  /** The pointer's skim (skimmer.ts), and the frame loop that moves the preview after it. */
  private skimMotion: SkimMotion | null = null;
  private skimRaf = 0;
  /**
   * The cut playback keeps to while a trim is held during playback (Owen, 2026-12-13: "it just
   * keeps playing where it was while i adjust it"): the project as it was when the trim began.
   * The playhead runs in its time; the timeline shows that moment in the cut as trimmed. When the
   * trim ends, playback goes on from that moment's new place (settleTrim).
   */
  readonly heldLayout = signal<TimelineLayout | null>(null);
  /** The trim ended during playback: the next frame settles it (the trimmed project has arrived by then). */
  private trimEnded = false;
  // Web Audio: the preview's volume can go past 100% like Scout's, and fades ramp it. Connected
  // clips' sound goes through `lanes` (the volume only: the storyline's fades are not theirs).
  private audio?: { ctx: AudioContext; gain: GainNode; lanes: GainNode };
  /** The connected clips' media in the preview, by clip id. */
  private readonly laneMedia = new Map<string, LaneMedia>();
  @ViewChild('lanes') private lanesRef?: ElementRef<HTMLDivElement>;
  /** The import picker's last list, for the step's name. */
  private pickable: PickableVideo[] = [];

  // ── Framing (Transform) and the picture's shape ───────────────────────────
  /** Each video's picture shape (width / height), as its media reports once loaded. */
  private readonly ratios = signal<ReadonlyMap<string, number>>(new Map());
  /** The storyline clip the preview shows: its video and framing place the picture. */
  private readonly shownClip = signal<ProjectClip | null>(null);
  /**
   * Transform on (Owen, 2026-12-13: a video that went to TikTok and back is "a tiny square inside a
   * larger square"; zoom in and move it up): the picture is dragged to move it, scrolled to zoom.
   */
  readonly transforming = signal(false);
  /** A drag of the picture: where it started, the framing then, and the state the undo step goes back to. */
  private framingDrag: { x: number; y: number; w: number; h: number; start: ClipFraming; before: CutRoomState; moved: boolean } | null = null;
  /** A zoom by scrolling or the slider: the state its undo step goes back to, and the pause that ends it. */
  private zoomBefore: CutRoomState | null = null;
  private zoomTimer = 0;

  // ── Derived ───────────────────────────────────────────────────────────────
  readonly project = computed(() => openProject(this.state()));
  readonly layout = computed(() => layoutProject(this.project()));
  /** The cut playback follows: the held one through a trim, else the project's. */
  private playLayout(): TimelineLayout {
    return this.heldLayout() ?? this.layout();
  }
  /** Where the timeline draws the playhead: through a held trim, the playing moment in the cut as trimmed. */
  readonly timelinePlayhead = computed(() => {
    const held = this.heldLayout();
    const t = this.playheadTime();
    return held ? carryPlayhead(held, this.layout(), t)?.time ?? t : t;
  });
  readonly projectLength = computed(() => this.layout().duration);
  /** The picture's shape (width / height): the open project's, else its first clip's video's own. */
  readonly frameRatio = computed(() => {
    const p = this.project();
    if (p?.shape) return shapeRatio(p.shape);
    const first = p?.clips[0];
    return (first && this.ratios().get(first.videoId)) || 16 / 9;
  });
  readonly shapeLabel = computed(() => this.project()?.shape ?? 'Original shape');
  /** The project is framed (a shape of its own, or a clip zoomed or moved): the export frames every clip. */
  private readonly framed = computed(() => {
    const p = this.project();
    return !!p && (!!p.shape || allClips(p).some(c => !isPlainFraming(c.framing)));
  });
  /** Where the preview's picture sits in the frame (shares of it). */
  readonly mainBox = computed<FrameBox>(() => {
    const c = this.shownClip();
    return frameBox(c ? this.ratioOf(c.videoId) : 16 / 9, this.frameRatio(), c?.framing);
  });
  /** The clip Transform frames: the one selected clip, else the storyline clip under the playhead. */
  readonly framingTarget = computed<ProjectClip | ConnectedClip | null>(() => {
    const p = this.project();
    if (!p) return null;
    const sel = [...this.selectedIds()];
    if (sel.length === 1) {
      const c = allClips(p).find(k => k.id === sel[0]);
      if (c) return c;
    }
    const layout = this.layout();
    return layout.clips[clipIndexAt(layout, this.playheadTime())]?.clip ?? null;
  });
  /** The framed clip's picture in the frame (its outline, while Transform is on). */
  readonly targetBox = computed<FrameBox | null>(() => {
    const c = this.framingTarget();
    return c ? frameBox(this.ratioOf(c.videoId), this.frameRatio(), c.framing) : null;
  });
  readonly targetZoom = computed(() => this.framingTarget()?.framing?.zoom ?? 1);
  readonly targetLabel = computed(() => {
    const c = this.framingTarget();
    if (!c) return '';
    return this.project()?.full && !c.sectionId ? 'the full video' : `"${c.text || 'this clip'}"`;
  });
  readonly selectedIds = computed<ReadonlySet<string>>(() => {
    const p = this.project();
    const sel = this.selectedClips();
    return new Set(p ? allClips(p).filter(c => sel.has(c.id)).map(c => c.id) : []);
  });
  /** The selected transition, while that seam still has one. */
  readonly selectedJoinId = computed(() => {
    const id = this.selectedJoin();
    const at = this.project()?.clips.findIndex(c => c.id === id) ?? -1;
    const clip = at > 0 ? this.project()!.clips[at] : null;
    return clip && clip.join && clip.join !== 'cut' ? clip.id : null;
  });

  /** Every video the room draws on besides its own: the imported ones and those in its projects. */
  private readonly otherVideos = computed(() => {
    const own = this.videoId();
    return own ? videosUsed(this.state(), own) : [];
  });

  readonly projectRows = computed<ProjectRow[]>(() => {
    const state = this.state();
    const picked = this.pickedIds();
    const colorOf = this.clipColor();
    return state.projects.map(p => ({
      id: p.id,
      name: p.name,
      auto: !p.named,
      clipCount: p.clips.length,
      length: projectLength(p),
      exportState: p.clips.length ? projectExportState(state, p) : null,
      strip: p.clips.slice(0, STRIP_CLIPS).map(colorOf),
      open: p.id === state.openProjectId,
      picked: picked.has(p.id),
      full: !!p.full,
    }));
  });

  readonly highlightGroups = computed<HighlightGroup[]>(() => {
    const state = this.state();
    const own = this.videoId();
    if (!own) return [];
    const ownColor = this.colorOf();
    const catColor = this.categoryColor();
    const groups: HighlightGroup[] = [{
      videoId: own,
      title: this.videoTitle(),
      own: true,
      status: 'ready',
      rows: rowsOf(state, own, this.highlights(), h => ownColor(h.id, h.category)),
    }];
    for (const id of state.sources) {
      const info = this.sources.infoOf(id)();
      if (info.status === 'ready') {
        // The passages its flag verifier rejected stay out, as Scout leaves them out by default.
        const shown = info.highlights.filter(h => h.verdict !== 'skip');
        groups.push({ videoId: id, title: info.title, own: false, status: 'ready', rows: rowsOf(state, id, shown, h => catColor(h.category)) });
      } else {
        groups.push({
          videoId: id,
          title: info.status === 'error' ? 'A video that couldn’t be read' : 'Reading…',
          own: false,
          status: info.status,
          message: info.status === 'error' ? info.message : undefined,
          rows: [],
        });
      }
    }
    return groups;
  });

  private readonly rowsByKey = computed(() => new Map(this.highlightGroups().flatMap(g => g.rows).map(r => [r.key, r] as const)));

  /** The selected highlights still listed, in list order. */
  private readonly selectedRows = computed(() => {
    const keys = this.selectedKeys();
    return this.highlightGroups().flatMap(g => g.rows).filter(r => keys.has(r.key));
  });

  /** What ⌘E, the File menu and the title bar's Export act on: the picked projects, else the open one. */
  readonly exportTargets = computed<CutProject[]>(() => {
    const state = this.state();
    const picked = this.pickedIds();
    const targets = picked.size ? state.projects.filter(p => picked.has(p.id)) : [this.project()].filter((p): p is CutProject => !!p);
    return targets;
  });

  readonly exportLabel = computed(() => {
    const n = this.exportTargets().length;
    return n > 1 ? `Export ${n}` : 'Export';
  });

  readonly openExportNote = computed(() => {
    const p = this.project();
    return p?.clips.length ? EXPORT_NOTE[projectExportState(this.state(), p)] : null;
  });
  readonly openExportState = computed(() => {
    const p = this.project();
    return p?.clips.length ? projectExportState(this.state(), p) : null;
  });

  readonly saveStatus = computed<SaveStatus>(() => this.cutRooms.statusOf(this.videoId()));

  /** The joins Between clips sets: between the selected clips, into a lone one, or all of them. */
  readonly joinTargetIds = computed(() => {
    const p = this.project();
    return p ? joinTargets(p, this.selectedIds()) : [];
  });
  readonly currentJoin = computed<JoinKind | null>(() => {
    const p = this.project();
    const ids = this.joinTargetIds();
    return p && ids.length ? commonJoin(p, ids) : null;
  });

  readonly emptyText = computed(() => {
    if (!this.ready()) return 'Loading the Cut Room…';
    if (!this.project()) return this.state().projects.length ? 'Open a project on the left.' : 'New Project starts one; + on a highlight starts one too.';
    return 'Drag highlights here from the right, or press + on one.';
  });

  /** Words of each video, when it has them (read as asked for). */
  readonly wordsOf = (videoId: string): WordTimes | null => readyWords(this.wordSnap.wordsOf(videoId)());
  readonly durationOf = (videoId: string): number => {
    if (videoId === this.videoId()) return this.duration();
    const info = this.sources.infoOf(videoId)();
    return info.status === 'ready' ? info.duration : 0;
  };
  readonly waveformOf = (videoId: string): VideoWaveform | null =>
    videoId === this.videoId() ? this.waveform() : this.sources.waveformOf(videoId);

  /** A clip's colour: its highlight's, in this video; its category's for another video's. */
  readonly clipColor = computed(() => {
    const own = this.videoId();
    const ownColor = this.colorOf();
    const catColor = this.categoryColor();
    return (clip: ProjectClip) => (clip.videoId === own ? ownColor(clip.sectionId, clip.category) : catColor(clip.category));
  });

  /** The snap toggle (shared with Scout), and why it can't work for the open project's videos. */
  readonly snapToWords = this.wordSnap.enabled;
  readonly snapUnavailable = computed(() => {
    const p = this.project();
    const ids = new Set(p ? allClips(p).map(c => c.videoId) : []);
    const own = this.videoId();
    if (!ids.size && own) ids.add(own);
    const reasons = [...ids].map(id => snapUnavailableReason(this.wordSnap.wordsOf(id)()));
    // Snapping works while any of its videos has words.
    return reasons.every(r => r) ? reasons[0] ?? null : null;
  });

  readonly formatHms = formatHms;
  readonly formatHmsHundredths = formatHmsHundredths;
  readonly joinKinds = JOIN_KINDS;
  readonly joinName = JOIN_NAME;
  readonly joinLabel = JOIN_LABEL;

  constructor() {
    const destroyRef = inject(DestroyRef);

    // The other videos the room draws on are read as soon as they are named (durations for
    // trims, titles, highlights, mutes for export).
    effect(() => {
      for (const id of this.otherVideos()) this.sources.infoOf(id);
    });

    // Another project opened (a click, an undo): stop, and start at its beginning.
    let lastOpen: string | null | undefined;
    effect(() => {
      const id = this.state().openProjectId;
      if (id === lastOpen) return;
      const first = lastOpen === undefined;
      lastOpen = id;
      untracked(() => {
        if (first) return;
        this.pause();
        this.clearLanes();
        this.selectedClips.set(new Set());
        this.selectedJoin.set(null);
        this.playheadTime.set(0);
      });
    }, { allowSignalWrites: true });

    // The project changed: hold the playhead to it, and show the frame under it.
    effect(() => {
      const layout = this.layout();
      untracked(() => {
        // Playback is on the held cut until the trim ends (settleTrim).
        if (this.heldLayout()) return;
        if (this.playheadTime() > layout.duration) this.playheadTime.set(layout.duration);
        if (this.playing()) this.piece = clipIndexAt(layout, this.playheadTime());
        else this.showFrame();
      });
    }, { allowSignalWrites: true });

    effect(() => {
      this.volume();
      untracked(() => this.applyLook());
    }, { allowSignalWrites: true });

    // The Full video project (the whole video, first, never deleted) is there once the video's
    // length is known; with nothing open, it opens. Not an undo step: it was always meant to be there.
    effect(() => {
      const videoId = this.videoId();
      const duration = this.duration();
      const state = this.state();
      if (!videoId || !this.ready() || !(duration > 0)) return;
      const title = this.videoTitle();
      untracked(() => {
        let next = withFullVideo(state, videoId, duration, title || 'Full video');
        if (next !== state && !next.openProjectId) next = setOpenProject(next, FULL_VIDEO_ID);
        this.commit(next, null);
      });
    });

    // The File menu's Export… is on while the Cut Room is showing, and comes here.
    this.electron.setCutRoomShowing(true);
    const stopMenu = this.electron.onCutRoomExport(() => this.zone.run(() => void this.export()));
    destroyRef.onDestroy(() => {
      cancelAnimationFrame(this.skimRaf);
      clearTimeout(this.zoomTimer);
      stopMenu();
      this.electron.setCutRoomShowing(false);
      this.menus.close();
      this.picker.close();
      this.pause();
      this.endDrag();
      this.endTransitionDrag();
      this.clearLanes();
      void this.audio?.ctx.close().catch(error => console.warn('Cut Room preview: audio context did not close:', error));
    });
  }

  // ── Edits ─────────────────────────────────────────────────────────────────
  private commit(next: CutRoomState, label: string | null, before?: CutRoomState): void {
    if (!this.ready() || next === this.state()) return;
    this.edit.emit({ next, label, before });
  }

  /** An edit of the open project from the timeline. */
  onProjectEdit(e: ProjectEdit): void {
    // A trim's first live step while playing: playback keeps to the cut as it was until the trim ends.
    if (e.label === null && this.playing() && !this.heldLayout()) this.heldLayout.set(this.layout());
    const state = this.state();
    this.commit(replaceProject(state, e.next), e.label, e.before ? replaceProject(state, e.before) : undefined);
  }

  /** The timeline's trim ended. Playing: settled on the next frame, when the trimmed project is here. */
  onTrimEnd(): void {
    if (!this.heldLayout()) return;
    if (this.playing()) this.trimEnded = true;
    else this.settleTrim();
  }

  /**
   * Playback leaves the held cut for the trimmed one, at the same moment: the same clip's same
   * source second, where it now sits, so the picture and sound go straight on. When the trim cut
   * that moment away, it goes on from the nearest of what is left of the clip.
   */
  private settleTrim(): void {
    const from = this.heldLayout();
    if (!from) return;
    this.heldLayout.set(null);
    this.trimEnded = false;
    const to = this.layout();
    const carried = carryPlayhead(from, to, this.playheadTime());
    if (!carried) {
      this.pause();
      this.playheadTime.set(Math.min(this.playheadTime(), to.duration));
      this.showFrame();
      return;
    }
    this.playheadTime.set(carried.time);
    this.piece = carried.index;
    if (!this.playing()) {
      this.showFrame();
      return;
    }
    if (carried.cut) {
      const q = to.clips[carried.index];
      this.cue(q.clip.videoId, q.clip.in + (carried.time - q.start), true);
    }
    this.applyLook();
    this.syncLanes();
    this.timeline?.refresh();
  }

  // ── Projects ──────────────────────────────────────────────────────────────
  newProject(): void {
    if (!this.ready()) return;
    const id = newId('project');
    this.commit(createProject(this.state(), id), 'New Project');
    this.pickedIds.set(new Set());
    this.renamingId.set(id);
  }

  openProjectById(id: string): void {
    if (!this.ready()) return;
    this.pickedIds.set(new Set());
    const next = setOpenProject(this.state(), id);
    // Opening is not an edit: nothing to undo, but it is saved.
    if (next !== this.state()) this.edit.emit({ next, label: null });
  }

  onProjectPick(e: { id: string; additive: boolean; range: boolean }): void {
    const order = this.state().projects.map(p => p.id);
    const open = this.state().openProjectId;
    // The open project counts as picked when picking starts from it.
    const base = this.pickedIds().size || !open ? this.pickedIds() : new Set([open]);
    const anchor = this.pickAnchor ?? open;
    const next = pickKeys(order, base, anchor, e.id, { additive: e.additive || e.range, range: e.range });
    this.pickedIds.set(next.selected);
    this.pickAnchor = next.anchor;
    // Picking projects moves Delete / Backspace / Cmd-X to the project list: no clip or transition stays selected under it.
    this.selectedClips.set(new Set());
    this.selectedJoin.set(null);
  }

  clearPicked(): void {
    this.pickedIds.set(new Set());
  }

  /** What a project's menu (or its shortcut) acts on: the picked projects when it is one of them, else it alone. */
  private projectsFor(id: string | null): CutProject[] {
    const state = this.state();
    const picked = this.pickedIds();
    if (id && picked.has(id)) return state.projects.filter(p => picked.has(p.id));
    const p = projectById(state, id);
    return p ? [p] : [];
  }

  startRename(id: string): void {
    if (this.ready()) this.renamingId.set(id);
  }

  onRename(e: { id: string; name: string | null }): void {
    if (this.renamingId() !== e.id) return;
    this.renamingId.set(null);
    if (e.name === null) return;
    this.commit(renameProject(this.state(), e.id, e.name), 'Rename Project');
  }

  duplicate(projects: CutProject[]): void {
    if (!projects.length) return;
    this.commit(duplicateProjects(this.state(), projects.map(p => p.id)), projects.length === 1 ? 'Duplicate Project' : `Duplicate ${projects.length} projects`);
  }

  deleteProjectsOf(projects: CutProject[]): void {
    if (!projects.length) return;
    this.commit(deleteProjects(this.state(), projects.map(p => p.id)), projects.length === 1 ? `Delete "${projects[0].name}"` : `Delete ${projects.length} projects`);
    this.pickedIds.set(new Set());
  }

  /**
   * Delete, Backspace and Cmd-X go to the project list when projects are picked there and no
   * clip or transition is selected (selecting one after picking takes the keys back to it).
   */
  private projectsPickedForKeys(): boolean {
    return this.pickedIds().size > 0 && this.selectedIds().size === 0 && !this.selectedJoinId();
  }

  /** The picked projects go (the Full video project stays); Cmd-Z brings them back. */
  private deletePickedProjects(): void {
    const picked = this.pickedIds();
    this.deleteProjectsOf(this.state().projects.filter(p => picked.has(p.id) && !p.full));
  }

  onProjectMenu(e: { id: string; x: number; y: number }): void {
    if (!this.ready()) return;
    const targets = this.projectsFor(e.id);
    const n = targets.length;
    const one = n === 1 ? targets[0] : null;
    const exported = !!one && projectExportState(this.state(), one) !== 'new' && this.electron.isElectron;
    const entries: MenuEntry[] = [
      { kind: 'item', id: 'open', label: 'Open', shortcut: '↩', disabled: !one },
      { kind: 'item', id: 'rename', label: 'Rename', disabled: !one },
      { kind: 'item', id: 'duplicate', label: n > 1 ? `Duplicate ${n} Projects` : 'Duplicate', shortcut: '⌘D' },
      { kind: 'divider' },
      { kind: 'item', id: 'export', label: n > 1 ? `Export ${n} Projects…` : 'Export…', shortcut: '⌘E', icon: 'export' },
      ...(exported ? [{ kind: 'item' as const, id: 'reveal', label: 'Show exported file in Finder', icon: 'folder' as const }] : []),
      { kind: 'divider' },
      // The Full video project can't be deleted (with others picked, the others go).
      { kind: 'item', id: 'delete', label: n > 1 ? `Delete ${n} Projects` : 'Delete Project', shortcut: '⌘⌫', danger: true,
        disabled: targets.every(p => p.full), reason: 'The Full video project is the video itself: it stays' },
    ];
    this.menus.open({ x: e.x, y: e.y }, entries, choice => this.zone.run(() => {
      if (choice === 'open' && one) this.openProjectById(one.id);
      else if (choice === 'rename' && one) this.startRename(one.id);
      else if (choice === 'duplicate') this.duplicate(targets);
      else if (choice === 'export') void this.export(targets);
      else if (choice === 'reveal' && one) void this.revealExport(one);
      else if (choice === 'delete') this.deleteProjectsOf(targets);
    }));
  }

  /** Show a project's exported file in Finder (it is noted on the project when its export finishes). */
  private async revealExport(project: CutProject): Promise<void> {
    const videoId = this.videoId();
    if (!videoId) return;
    try {
      const path = await this.cutRooms.exportedFile(videoId, project.id);
      if (!path) {
        this.notifications.info('Not exported yet', `"${project.name}" has no finished export yet: its export may still be running in the queue.`, true);
        return;
      }
      await this.electron.showInFolder(path);
    } catch (error) {
      this.errors.surfaceError(`Couldn't show "${project.name}"'s exported file`, error);
    }
  }

  // ── Highlights ────────────────────────────────────────────────────────────
  private highlightsOf(rows: readonly HighlightRow[]): SourcedHighlight[] {
    return rows.map(r => r.highlight);
  }

  private addLabel(n: number): string {
    const name = this.project()?.name;
    const what = n === 1 ? 'highlight' : `${n} highlights`;
    return name ? `Add ${what} to ${name}` : `Add ${what} to a new project`;
  }

  /** Add all, E, the menu's Add to…, or a drop: these highlights onto the open project (a new one if none is open). */
  addRows(rows: readonly HighlightRow[], gap: number | null = null): void {
    if (!this.ready() || !rows.length) return;
    const next = addHighlights(this.state(), this.highlightsOf(rows), this.durationOf, gap);
    this.commit(next, this.addLabel(rows.length));
  }

  /** Highlights dropped above or below the storyline: connected clips in that lane from `start` (selected). */
  connectRows(rows: readonly HighlightRow[], lane: number, start: number): void {
    if (!this.ready() || !rows.length) return;
    const before = this.project();
    const known = new Set(before ? allClips(before).map(c => c.id) : []);
    const next = connectHighlights(this.state(), this.highlightsOf(rows), this.durationOf, lane, start);
    const n = rows.length;
    const where = lane > 0 ? 'above' : 'below';
    this.commit(next, `Connect ${n === 1 ? 'highlight' : `${n} highlights`} ${where} the storyline`);
    const after = openProject(next);
    const added = after ? allClips(after).filter(c => !known.has(c.id)).map(c => c.id) : [];
    if (added.length) {
      this.selectedClips.set(new Set(added));
      this.clipAnchor = added[0];
      this.selectedJoin.set(null);
    }
  }

  onHighlightPick(e: { key: string; additive: boolean; range: boolean; order: string[] }): void {
    const next = pickKeys(e.order, this.selectedKeys(), this.keyAnchor, e.key, e);
    this.selectedKeys.set(next.selected);
    this.keyAnchor = next.anchor;
  }

  onHighlightMenu(e: { row: HighlightRow; x: number; y: number }): void {
    if (!this.ready()) return;
    if (!this.selectedKeys().has(e.row.key)) {
      this.selectedKeys.set(new Set([e.row.key]));
      this.keyAnchor = e.row.key;
    }
    const rows = this.selectedRows();
    const n = rows.length;
    const name = this.project()?.name;
    const entries: MenuEntry[] = [
      { kind: 'item', id: 'add', label: name ? `Add to ${name}` : 'Add to a new project', shortcut: 'E', icon: 'plus' },
      { kind: 'divider' },
      ...(n > 1
        ? [
            { kind: 'item' as const, id: 'each', label: `New Project from each (${n})` },
            { kind: 'item' as const, id: 'selection', label: `New Project from selection (${n} clips)` },
          ]
        : [{ kind: 'item' as const, id: 'each', label: 'New Project from this highlight' }]),
    ];
    this.menus.open({ x: e.x, y: e.y }, entries, choice => this.zone.run(() => {
      if (choice === 'add') this.addRows(rows);
      else if (choice === 'each') this.newProjectsFromEach(rows);
      else if (choice === 'selection') this.newProjectFromSelection(rows);
    }));
  }

  newProjectsFromEach(rows: readonly HighlightRow[]): void {
    if (!rows.length) return;
    this.commit(projectsFromEach(this.state(), this.highlightsOf(rows), this.durationOf), rows.length === 1 ? 'New Project from highlight' : `New Project from each (${rows.length})`);
  }

  newProjectFromSelection(rows: readonly HighlightRow[]): void {
    if (!rows.length) return;
    this.commit(projectFromSelection(this.state(), this.highlightsOf(rows), this.durationOf), 'New Project from selection');
  }

  openImportPicker(origin: HTMLElement): void {
    const own = this.videoId();
    if (!own || !this.ready()) return;
    const exclude = new Set([own, ...this.state().sources]);
    this.picker.open(
      origin,
      exclude,
      () => this.sources.pickableVideos().then(list => (this.pickable = list)),
      id => this.zone.run(() => this.importFrom(id)),
    );
  }

  private importFrom(videoId: string): void {
    const own = this.videoId();
    if (!own) return;
    const title = this.pickable.find(v => v.id === videoId)?.title;
    this.sources.reload(videoId);
    this.commit(addSource(this.state(), videoId, own), title ? `Import highlights from ${title}` : 'Import highlights');
  }

  removeSourceVideo(videoId: string): void {
    const info = this.sources.infoOf(videoId)();
    const title = info.status === 'ready' ? info.title : 'a video';
    this.commit(removeSource(this.state(), videoId), `Remove ${title}'s highlights`);
    this.selectedKeys.set(new Set([...this.selectedKeys()].filter(k => !k.startsWith(`${videoId}:`))));
  }

  // ── Dragging highlights onto the timeline ─────────────────────────────────
  onRowPress(e: { row: HighlightRow; event: PointerEvent }): void {
    if (!this.ready()) return;
    const ev = e.event;
    // Dragging a selected row takes the whole selection; another row goes alone.
    const rows = this.selectedKeys().has(e.row.key) ? this.selectedRows() : [e.row];
    this.drag.set({ rows, key: e.row.key, x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY, moved: false, target: null });
    this.zone.runOutsideAngular(() => {
      window.addEventListener('pointermove', this.onDragMove);
      window.addEventListener('pointerup', this.onDragUp);
      window.addEventListener('pointercancel', this.onDragCancel);
    });
  }

  private readonly onDragMove = (ev: PointerEvent) => {
    const d = this.drag();
    if (!d) return;
    if (!d.moved && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) < DRAG_THRESHOLD_PX) return;
    ev.preventDefault();
    const target = this.timeline?.dropTargetAt(ev.clientX, ev.clientY, this.rowsLength(d.rows)) ?? null;
    this.zone.run(() => this.drag.set({ ...d, moved: true, x: ev.clientX, y: ev.clientY, target }));
  };

  /** How long these highlights run end to end as clips (each at least the shortest clip). */
  private rowsLength(rows: readonly HighlightRow[]): number {
    return rows.reduce((t, r) => t + Math.max(MIN_CLIP_SECONDS, Math.abs(r.highlight.endTime - r.highlight.startTime)), 0);
  }

  private readonly onDragUp = () => {
    const d = this.drag();
    this.zone.run(() => {
      this.endDrag();
      const target = d?.moved ? d.target : null;
      if (!d || !target) return;
      if ('gap' in target) this.addRows(d.rows, target.gap);
      else this.connectRows(d.rows, target.lane, target.start);
    });
  };

  private readonly onDragCancel = () => this.zone.run(() => this.endDrag());

  private endDrag(): void {
    this.drag.set(null);
    window.removeEventListener('pointermove', this.onDragMove);
    window.removeEventListener('pointerup', this.onDragUp);
    window.removeEventListener('pointercancel', this.onDragCancel);
  }

  readonly externalDrop = computed<TimelineDrop | null>(() => {
    const d = this.drag();
    return d?.moved ? d.target : null;
  });

  readonly dragActive = computed(() => !!this.drag()?.moved);

  /** What the drag's ghost says about where the highlights would go. */
  readonly dragWhere = computed(() => {
    const t = this.drag()?.target;
    return t && 'lane' in t ? (t.lane > 0 ? 'connected above: picture and sound' : 'connected below: sound only') : null;
  });

  readonly draggingKey = computed(() => (this.drag()?.moved ? this.drag()!.key : null));

  // ── The timeline: selection, joins, removal ───────────────────────────────
  /** A click on a clip selects it (Cmd toggles, Shift ranges); it leaves the playhead where it is, as in Final Cut. */
  onClipClick(e: { id: string; additive: boolean; range: boolean }): void {
    const order = clipOrder(this.project());
    const next = pickKeys(order, this.selectedIds(), this.clipAnchor, e.id, { additive: e.additive || e.range, range: e.range });
    this.selectedClips.set(next.selected);
    this.clipAnchor = next.anchor;
    this.selectedJoin.set(null);
  }

  /** A click on a transition's chip selects it (and no clip). */
  onJoinClick(clipId: string): void {
    this.selectedClips.set(new Set());
    this.selectedJoin.set(clipId);
  }

  /** A marquee on the timeline: what it selects now (with what it added to, under ⌘ or Shift). */
  onMarqueeSelect(ids: string[]): void {
    this.selectedClips.set(new Set(ids));
    this.selectedJoin.set(null);
    // Shift-click ranges from a clip of this selection, not from one the marquee left out.
    if (ids.length && (!this.clipAnchor || !ids.includes(this.clipAnchor))) this.clipAnchor = ids[0];
  }

  clearSelection(): void {
    this.selectedClips.set(new Set());
    this.selectedJoin.set(null);
  }

  setJoin(kind: JoinKind): void {
    const p = this.project();
    const ids = this.joinTargetIds();
    if (!p || !ids.length) return;
    this.commit(replaceProject(this.state(), setJoins(p, ids, kind)), `Between clips: ${JOIN_NAME[kind]}`);
  }

  /**
   * Set the join into one clip (a transition dropped on its seam, the seam's menu, or a cut to
   * take a transition off), refused with the reason when it can't fit.
   */
  setSeamJoin(clipId: string, kind: JoinKind): void {
    const p = this.project();
    if (!p) return;
    const problem = joinProblem(p, clipId, kind);
    if (problem) {
      this.notifications.info(kind === 'cut' ? "Can't change that join" : `No room for a ${JOIN_NAME[kind].toLowerCase()} there`, problem, true);
      return;
    }
    const next = setJoins(p, [clipId], kind);
    if (next === p) return;
    const had = p.clips.find(c => c.id === clipId)?.join ?? 'cut';
    this.commit(replaceProject(this.state(), next), kind === 'cut' ? `Remove ${JOIN_NAME[had]}` : `Add ${JOIN_LABEL[kind]}`);
    this.selectedJoin.set(kind === 'cut' ? null : clipId);
  }

  /** Delete / Backspace: the selected transition goes (the seam is a plain cut again), else the selected clips. */
  removeSelected(): void {
    const join = this.selectedJoinId();
    if (join) {
      this.setSeamJoin(join, 'cut');
      return;
    }
    const p = this.project();
    const ids = [...this.selectedIds()];
    if (!p || !ids.length) return;
    this.commit(replaceProject(this.state(), removeClips(p, ids)), ids.length === 1 ? 'Remove clip' : `Remove ${ids.length} clips`);
    this.selectedClips.set(new Set());
  }

  onTimelineMenu(e: { id: string | null; joinId: string | null; x: number; y: number }): void {
    if (!this.ready() || !this.project()) return;
    if (e.joinId) {
      this.openSeamMenu(e.joinId, e.x, e.y);
      return;
    }
    if (e.id && !this.selectedIds().has(e.id)) {
      this.selectedClips.set(new Set([e.id]));
      this.clipAnchor = e.id;
    }
    const n = this.selectedIds().size;
    const joins = this.joinTargetIds().length;
    const current = this.currentJoin();
    const entries: MenuEntry[] = n
      ? [
          { kind: 'item', id: 'remove', label: n === 1 ? 'Remove from Project' : `Remove ${n} clips from Project`, shortcut: '⌫' },
          { kind: 'divider' },
          { kind: 'header', label: 'Between clips' },
          ...JOIN_KINDS.map(k => ({
            kind: 'item' as const, id: `join:${k}`, label: JOIN_NAME[k], icon: current === k ? 'check' as const : undefined,
            disabled: !joins, reason: 'A project\'s first clip has no join before it',
          })),
        ]
      : [{ kind: 'item', id: 'all', label: 'Select All', shortcut: '⌘A', disabled: !clipOrder(this.project()).length }];
    this.menus.open({ x: e.x, y: e.y }, entries, choice => this.zone.run(() => {
      if (choice === 'remove') this.removeSelected();
      else if (choice === 'all') this.selectAll();
      else if (choice.startsWith('join:')) this.setJoin(choice.slice(5) as JoinKind);
    }));
  }

  /** Right-click on a seam: how its two clips meet (Cut takes a transition off). */
  private openSeamMenu(clipId: string, x: number, y: number): void {
    const p = this.project();
    const clip = p?.clips.find(c => c.id === clipId);
    if (!p || !clip) return;
    const current = clip.join ?? 'cut';
    if (current !== 'cut') this.onJoinClick(clipId);
    const entries: MenuEntry[] = [
      { kind: 'header', label: 'Between these clips' },
      ...JOIN_KINDS.map(k => {
        const reason = joinProblem(p, clipId, k);
        return {
          kind: 'item' as const, id: `join:${k}`, label: JOIN_LABEL[k], icon: current === k ? 'check' as const : undefined,
          disabled: !!reason, reason: reason ?? undefined, shortcut: k === 'cut' && current !== 'cut' ? '⌫' : undefined,
        };
      }),
    ];
    this.menus.open({ x, y }, entries, choice => this.zone.run(() => {
      if (choice.startsWith('join:')) this.setSeamJoin(clipId, choice.slice(5) as JoinKind);
    }));
  }

  // ── The Blade (B), Blade at playhead (Cmd-B) ──────────────────────────────
  setTool(tool: TimelineTool): void {
    this.tool.set(tool);
  }

  /** Cut a clip in two at source time `time`; the second half is selected. Refused, with why, where it can't be cut. */
  splitAt(clipId: string, time: number): void {
    const p = this.project();
    if (!this.ready() || !p) return;
    const problem = splitProblem(p, clipId, time);
    if (problem) {
      this.notifications.info("Can't split there", problem, true);
      return;
    }
    const id = newId('clip');
    this.commit(replaceProject(this.state(), splitClip(p, clipId, time, id)), 'Blade');
    this.selectedClips.set(new Set([id]));
    this.clipAnchor = id;
    this.selectedJoin.set(null);
  }

  /**
   * Cmd-B, whatever the tool, as in Final Cut: cut the selected clips under the playhead there (in
   * any lane), or with none of them under it, the storyline clip under it. One step; the second
   * halves are selected. Those that can't be cut there are left whole, and said.
   */
  bladeAtPlayhead(): void {
    const layout = this.layout();
    const p = this.project();
    if (!this.ready() || !p) return;
    const targets = bladeTargets(layout, this.selectedIds(), this.playheadTime());
    if (!targets.length) {
      if (layout.clips.length) this.notifications.info("Can't split there", 'Put the playhead inside a clip to cut it there.', true);
      return;
    }
    if (targets.length === 1) {
      this.splitAt(targets[0].id, targets[0].time);
      return;
    }
    let next = p;
    const halves: string[] = [];
    const problems: string[] = [];
    for (const t of targets) {
      const problem = splitProblem(next, t.id, t.time);
      if (problem) {
        problems.push(problem);
        continue;
      }
      const id = newId('clip');
      next = splitClip(next, t.id, t.time, id);
      halves.push(id);
    }
    if (problems.length) this.notifications.info(halves.length ? 'Some clips were not split' : "Can't split there", problems[0], true);
    if (!halves.length) return;
    this.commit(replaceProject(this.state(), next), 'Blade');
    this.selectedClips.set(new Set(halves));
    this.clipAnchor = halves[0];
    this.selectedJoin.set(null);
  }

  // ── Clipboard (Cmd-C, Cmd-X, Cmd-V) and copying to another project ─────────
  /**
   * Cmd-C: the selected clips to the Cut Room's clipboard: storyline clips in play order with the
   * joins between them and the clips connected to them, and connected clips on their own.
   */
  copySelected(): boolean {
    const p = this.project();
    const ids = this.selectedIds();
    if (!p || !ids.size) return false;
    this.clipboard.set(copySelection(p, ids));
    return true;
  }

  /** Cmd-X: copy the selected clips, then take them out of the project (one undo step). */
  cutSelected(): void {
    const p = this.project();
    const n = this.selectedIds().size;
    if (!p || !this.copySelected()) return;
    this.commit(replaceProject(this.state(), removeClips(p, [...this.selectedIds()])), n === 1 ? 'Cut clip' : `Cut ${n} clips`);
    this.selectedClips.set(new Set());
  }

  /**
   * Cmd-V: the clipboard's clips into the open project at the playhead (after the clip it is in;
   * a paste never splits one), selected. A clip from a video this Cut Room doesn't list yet lists
   * it as an imported source.
   */
  paste(): void {
    const copied = this.clipboard.clips();
    const own = this.videoId();
    const p = this.project();
    if (!this.ready() || !hasCopied(copied) || !own) return;
    if (!p) {
      this.notifications.info('Nothing to paste into', 'Open a project (or make one with ⌘N) to paste clips into it.', true);
      return;
    }
    const gap = pasteGap(this.layout(), this.playheadTime());
    const { state: next, ids: pasted } = pasteIntoOpen(this.state(), copied, gap, this.playheadTime(), own);
    const n = copied.clips.length + copied.connected.length;
    this.commit(next, n === 1 ? 'Paste clip' : `Paste ${n} clips`);
    for (const c of [...copied.clips, ...copied.connected]) if (c.videoId !== own) this.sources.infoOf(c.videoId);
    this.selectedClips.set(new Set(pasted));
    this.clipAnchor = pasted[0] ?? null;
    this.selectedJoin.set(null);
  }

  /** Clips dragged from the timeline onto another project's row: copies at its end; the open project stays as it is. */
  onCopyToProject(e: { projectId: string; clipIds: string[] }): void {
    const target = projectById(this.state(), e.projectId);
    if (!target) return;
    const n = e.clipIds.length;
    this.commit(copyToProject(this.state(), e.projectId, e.clipIds), `Copy ${n === 1 ? 'clip' : `${n} clips`} to ${target.name}`);
  }

  /** The project row under a pointer (for clips dragged off the timeline). */
  readonly projectAt = (clientX: number, clientY: number): string | null => {
    const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const row = el?.closest<HTMLElement>('[data-project-id]');
    return row && (this.host.nativeElement as HTMLElement).contains(row) ? row.dataset['projectId'] ?? null : null;
  };

  // ── Dragging a transition onto a seam ─────────────────────────────────────
  onTransitionPress(e: { kind: TransitionKind; event: PointerEvent }): void {
    if (!this.ready()) return;
    const ev = e.event;
    this.transitionDrag.set({ kind: e.kind, x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY, moved: false, seam: null, problem: null });
    this.zone.runOutsideAngular(() => {
      window.addEventListener('pointermove', this.onTransitionMove);
      window.addEventListener('pointerup', this.onTransitionUp);
      window.addEventListener('pointercancel', this.onTransitionCancel);
    });
  }

  private readonly onTransitionMove = (ev: PointerEvent) => {
    const d = this.transitionDrag();
    if (!d) return;
    if (!d.moved && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) < DRAG_THRESHOLD_PX) return;
    ev.preventDefault();
    const seam = this.timeline?.seamTargetAt(ev.clientX, ev.clientY) ?? null;
    const p = this.project();
    const problem = seam && p ? joinProblem(p, seam, d.kind) : null;
    this.zone.run(() => this.transitionDrag.set({ ...d, moved: true, x: ev.clientX, y: ev.clientY, seam, problem }));
  };

  private readonly onTransitionUp = () => {
    const d = this.transitionDrag();
    this.zone.run(() => {
      this.endTransitionDrag();
      if (d?.moved && d.seam) this.setSeamJoin(d.seam, d.kind);
    });
  };

  private readonly onTransitionCancel = () => this.zone.run(() => this.endTransitionDrag());

  private endTransitionDrag(): void {
    this.transitionDrag.set(null);
    window.removeEventListener('pointermove', this.onTransitionMove);
    window.removeEventListener('pointerup', this.onTransitionUp);
    window.removeEventListener('pointercancel', this.onTransitionCancel);
  }

  /** The seam a dragged transition would land on, lit on the timeline (dim where it can't go). */
  readonly dropSeam = computed(() => {
    const d = this.transitionDrag();
    return d?.moved && d.seam ? { clipId: d.seam, ok: !d.problem } : null;
  });

  readonly draggingTransition = computed(() => (this.transitionDrag()?.moved ? this.transitionDrag()!.kind : null));

  private selectAll(): void {
    this.selectedJoin.set(null);
    this.selectedClips.set(new Set(clipOrder(this.project())));
  }

  // ── Export ────────────────────────────────────────────────────────────────
  /**
   * Export projects (the picked ones, else the open one): one queue job each, one joined file per
   * project, named after it. Then each is noted as exported as it is now.
   */
  async export(projects: CutProject[] = this.exportTargets()): Promise<void> {
    const videoId = this.videoId();
    const libraryId = this.cutRooms.libraryOf(videoId);
    if (!videoId || !libraryId || !this.ready() || this.exporting()) return;
    if (!projects.length) {
      this.notifications.info('Nothing to export', 'Open a project, or pick some on the left, to export it.', true);
      return;
    }
    const problems = projects.map(exportProblem).filter((p): p is string => !!p);
    if (problems.length === projects.length) {
      this.notifications.info('Nothing to export', problems[0], true);
      return;
    }
    const mutes = this.mutesFor(projects);
    if (typeof mutes === 'string') {
      this.notifications.info('Not yet', mutes, true);
      return;
    }
    const candidates = projects.filter(p => !exportProblem(p));
    // Held from here: a second press of Export while the window is up does nothing.
    this.exporting.set(true);
    try {
      const answer = await this.exportDialog.open(candidates.map(p => ({
        id: p.id,
        name: p.name,
        state: projectExportState(this.state(), p),
        length: projectLength(p),
        canReplaceSource: canReplaceSource(p, videoId, this.duration()),
      })));
      if (!answer) return;
      const { names, replace } = answer;
      // Replacing the video file is asked again (Owen, 2026-12-13: "a second extra 'are you sure' dialog").
      const replacing = answer.replaceSource ? candidates.find(p => canReplaceSource(p, videoId, this.duration())) ?? null : null;
      if (replacing) {
        const sure = await this.confirm.confirm({
          title: 'Replace the original video?',
          message: `"${this.videoTitle() || 'This video'}" will be replaced by the version in the Cut Room, framed as you set it.`,
          detail: 'Its transcript, analysis and highlights stay with it. The original file goes to the Trash, where you can put it back.',
          icon: 'warning',
          confirmLabel: 'Replace Original',
          tone: 'danger',
        });
        if (!sure) return;
      }
      // A name changed in the window renames its project (the file is named after it). Built here,
      // from the state as renamed: the state input only catches up on the next check, so reading it
      // back now would export (and record) the names from before the rename.
      let state = this.state();
      for (const p of candidates) if (names[p.id] && names[p.id] !== p.name) state = renameProject(state, p.id, names[p.id]);
      if (state !== this.state()) this.commit(state, candidates.length === 1 ? 'Rename project' : 'Rename projects');
      const ready = candidates.map(p => projectById(state, p.id)).filter((p): p is CutProject => !!p && !exportProblem(p));
      if (!ready.length) return;
      const jobs = buildExportJobs(ready, {
        videoId, libraryId, mutesOf: id => mutes.get(id) ?? [], keepPrevious: !replace,
        ...(replacing ? { replaceSourceProjectId: replacing.id } : {}),
      });
      await firstValueFrom(this.http.post(`${this.API_BASE}/queue/jobs/bulk`, { jobs, paused: false }));
      const n = jobs.length;
      const skipped = projects.length - ready.length;
      this.notifications.success(
        'Export started',
        `${n === 1 ? `"${ready[0].name}"` : `${n} projects`} queued, one file each.${skipped ? ` ${skipped} empty project${skipped === 1 ? '' : 's'} left out.` : ''}`,
        true,
      );
      // Not an edit (nothing to undo): a record of what was exported, so a later change shows.
      // The state as it is now (renames included, by now), recording the projects as exported.
      this.edit.emit({ next: markExported(this.state(), ready), label: null });
    } catch (error) {
      this.errors.surfaceError("Couldn't queue the export", error);
    } finally {
      this.exporting.set(false);
    }
  }

  /** Every clip's video's mute sections, or why they aren't known yet. */
  private mutesFor(projects: CutProject[]): Map<string, Array<{ startSeconds: number; endSeconds: number }>> | string {
    const own = this.videoId();
    const out = new Map<string, Array<{ startSeconds: number; endSeconds: number }>>();
    out.set(own ?? '', this.muteSections().map(m => ({ startSeconds: m.startSeconds, endSeconds: m.endSeconds })));
    for (const id of new Set(projects.flatMap(p => allClips(p).map(c => c.videoId)))) {
      if (id === own) continue;
      const info = this.sources.infoOf(id)();
      if (info.status === 'loading') return 'Still reading the other videos these clips come from; try again in a moment.';
      if (info.status === 'error') return `A clip's video couldn't be read (${info.message}), so its muted parts aren't known.`;
      out.set(id, info.mutes);
    }
    return out;
  }

  // ── Preview ───────────────────────────────────────────────────────────────
  /** Where in the project the playhead is, and how long the project plays. */
  readonly clock = computed(() => `${formatHmsHundredths(this.playheadTime())}`);

  seekTo(t: number): void {
    const layout = this.layout();
    this.playheadTime.set(Math.max(0, Math.min(layout.duration, t)));
    this.piece = clipIndexAt(layout, this.playheadTime());
    this.showFrame();
  }

  /** The start of the clip before (or of this one, when past its start). */
  prevClip(): void {
    const layout = this.layout();
    const t = this.playheadTime();
    const starts = layout.clips.map(c => c.start).filter(s => s < t - 0.25);
    this.jumpTo(starts.length ? starts[starts.length - 1] : 0);
  }

  nextClip(): void {
    const layout = this.layout();
    const t = this.playheadTime();
    const next = layout.clips.find(c => c.start > t + 0.001);
    this.jumpTo(next ? next.start : layout.duration);
  }

  /** The playhead moved by a key or a button: the timeline follows it again. */
  private jumpTo(t: number): void {
    this.timeline?.setFollow('seek');
    const wasPlaying = this.playing();
    if (wasPlaying) this.pause();
    this.seekTo(t);
    this.timeline?.refresh();
    if (wasPlaying) this.play();
  }

  private urlOf(videoId: string): string | null {
    return videoId === this.videoId() ? this.videoUrl() ?? null : this.sources.streamUrl(videoId);
  }

  /**
   * Put the preview on source time `time` of `videoId`'s footage, loading that video first when
   * the preview holds another (a project's clips can come from several videos).
   */
  private cue(videoId: string, time: number, play: boolean): void {
    const video = this.previewRef?.nativeElement;
    if (!video) return;
    if (this.previewSource !== videoId) {
      const url = this.urlOf(videoId);
      if (!url) return;
      this.previewSource = videoId;
      this.pendingCue = { time, play };
      video.src = url;
      video.load();
      return;
    }
    if (this.pendingCue) {
      this.pendingCue = { time, play };
      return;
    }
    if (Math.abs(video.currentTime - time) > 0.04) video.currentTime = time;
    if (!play) return;
    // Already going (skimming leaves it playing at the pointer's rate): back to the play rate, or it
    // would play the whole clip at the skim's speed, stretched (Owen, 2026-12-13: it sounded "like
    // the person is cramming the mic up to their mouth").
    if (video.paused) this.startVideo(video);
    else video.playbackRate = this.playRate();
  }

  /** The preview's video has loaded: make the seek (and play) that was waiting for it. */
  onPreviewLoaded(): void {
    const video = this.previewRef?.nativeElement;
    if (video && this.previewSource) this.noteRatio(this.previewSource, video);
    const cue = this.pendingCue;
    this.pendingCue = null;
    if (!video || !cue) return;
    video.currentTime = cue.time;
    if (cue.play && this.playing()) this.startVideo(video);
  }

  onPreviewError(): void {
    const video = this.previewRef?.nativeElement;
    if (!video?.error || !this.previewSource) return;
    this.pendingCue = null;
    this.pause();
    this.errors.surfaceError("Couldn't load a clip's video in the preview", video.error.message || `media error ${video.error.code}`);
  }

  private startVideo(video: HTMLVideoElement): void {
    video.playbackRate = this.playRate();
    video.play().catch(error => {
      // A new source or a pause interrupting play is not a failure.
      if ((error as DOMException)?.name === 'AbortError') return;
      this.zone.run(() => {
        this.pause();
        this.errors.surfaceError("Couldn't play the preview", error);
      });
    });
  }

  /** What the preview shows: the skimmer's time while skimming, else the playhead's. */
  private viewTime(): number {
    return this.skimAt ?? this.playheadTime();
  }

  /**
   * Skimming (Owen, 2026-12-11: "scrub/move the cursor across video and it plays, the way fcpx does
   * it"): the preview follows the pointer, picture and sound, and the playhead stays where it is.
   * Off the timeline, the preview is back on the playhead. Playback has the preview to itself.
   * The preview flows after the pointer rather than seeking at every move (skimmer.ts).
   */
  onSkim(t: number | null): void {
    if (this.playing()) return;
    if (t === null) {
      this.endSkim();
      return;
    }
    this.skimAt = t;
    this.skimMotion = skimMoved(this.skimMotion, t, performance.now());
    this.applyLook();
    this.syncLanes();
    if (!this.skimRaf) this.zone.runOutsideAngular(() => { this.skimRaf = requestAnimationFrame(this.skimTick); });
  }

  /** One frame of skimming: the preview plays, holds or seeks toward the pointer, until it rests on its frame. */
  private readonly skimTick = () => {
    this.skimRaf = 0;
    const m = this.skimMotion;
    const video = this.previewRef?.nativeElement;
    const layout = this.layout();
    const p = m ? layout.clips[clipIndexAt(layout, m.target)] : undefined;
    if (!m || !video || !p || this.playing()) return;
    const step = skimStep(m, this.shownTime(p, video), performance.now());
    if (step.kind === 'play') {
      this.ensureAudio();
      void this.audio?.ctx.resume().catch(error => console.warn('Cut Room preview: audio did not resume:', error));
      video.playbackRate = step.rate;
      if (video.paused) {
        video.play().catch(error => {
          // A seek or a new source interrupting it is not a failure.
          if ((error as DOMException)?.name !== 'AbortError') console.warn('Cut Room skimming: no sound:', error);
        });
      }
    } else {
      if (!video.paused) video.pause();
      if (step.kind !== 'hold') {
        const source = p.clip.in + (Math.max(p.start, Math.min(p.end, step.time)) - p.start);
        if (this.previewSource !== p.clip.videoId || this.pendingCue) this.cue(p.clip.videoId, source, false);
        // One seek at a time: the next frame after it lands seeks to wherever the pointer is then.
        else if (!video.seeking && Math.abs(video.currentTime - source) > 0.02) video.currentTime = source;
      }
      // Resting on the pointer's frame: nothing to do until it moves again.
      if (step.kind === 'rest' && !video.seeking && !this.pendingCue) return;
    }
    this.skimRaf = requestAnimationFrame(this.skimTick);
  };

  /** Where the preview is, in timeline time, when it is on clip `p`'s video within the clip; else null. */
  private shownTime(p: PlacedClip, video: HTMLVideoElement): number | null {
    if (this.previewSource !== p.clip.videoId || this.pendingCue || video.readyState < 1) return null;
    const source = video.currentTime;
    if (source < p.clip.in - 0.05 || source > p.clip.out + 0.05) return null;
    return p.start + (source - p.clip.in);
  }

  /** The pointer left the timeline (or skimming went off): quiet, and back on the playhead's frame. */
  private endSkim(): void {
    cancelAnimationFrame(this.skimRaf);
    this.skimRaf = 0;
    this.skimMotion = null;
    const was = this.skimAt !== null;
    this.skimAt = null;
    if (this.playing()) return;
    this.previewRef?.nativeElement.pause();
    if (was) this.showFrame();
  }

  /** S: skimming on or off. Remembered for next time. */
  toggleSkimming(): void {
    this.skimming.update(on => !on);
    saveSkimming(this.skimming());
    if (!this.skimming()) this.onSkim(null);
  }

  /** Put the preview on the frame under the playhead. */
  private showFrame(): void {
    const layout = this.layout();
    const t = this.viewTime();
    const p = layout.clips[clipIndexAt(layout, t)];
    if (p) this.cue(p.clip.videoId, p.clip.in + Math.max(0, Math.min(p.end, t) - p.start), false);
    this.applyLook();
    this.syncLanes();
  }

  togglePlay(): void {
    if (this.playing()) this.pause();
    else this.play();
  }

  /** Play the clip under the playhead to its end, or with Play through on, the project to its end. */
  play(): void {
    const layout = this.layout();
    if (!this.previewRef || !layout.clips.length) return;
    // Playing takes the preview from the skimmer.
    cancelAnimationFrame(this.skimRaf);
    this.skimRaf = 0;
    this.skimMotion = null;
    this.skimAt = null;
    this.playheadTime.set(playStartTime(layout, this.playheadTime(), this.playThrough()));
    this.piece = clipIndexAt(layout, this.playheadTime());
    this.ensureAudio();
    void this.audio?.ctx.resume().catch(error => console.warn('Cut Room preview: audio did not resume:', error));
    this.playing.set(true);
    // Playing again: the timeline follows the playhead again, wherever the user scrolled it.
    this.timeline?.setFollow('play');
    const p = layout.clips[this.piece];
    this.cue(p.clip.videoId, p.clip.in + (this.playheadTime() - p.start), true);
    this.applyLook();
    this.syncLanes();
    this.timeline?.refresh();
    cancelAnimationFrame(this.raf);
    this.zone.runOutsideAngular(() => { this.raf = requestAnimationFrame(this.tick); });
  }

  pause(): void {
    this.playing.set(false);
    // Paused mid-trim: the playhead goes to the playing moment's place in the trimmed cut.
    if (this.heldLayout()) this.settleTrim();
    this.rateIndex = 0;
    cancelAnimationFrame(this.raf);
    this.previewRef?.nativeElement.pause();
    for (const m of this.laneMedia.values()) m.el.pause();
  }

  /** P: Play through on or off (it applies at once, also while playing). Remembered for next time. */
  togglePlayThrough(): void {
    this.playThrough.update(on => !on);
    savePlayThrough(this.playThrough());
  }

  /**
   * Follow the video: move the playhead with it, go on to the next clip when this one reaches its
   * out point (with Play through on; its video may be another), and stop at the end of the clip
   * (or of the project).
   */
  private readonly tick = () => {
    if (this.trimEnded) this.zone.run(() => this.settleTrim());
    const video = this.previewRef?.nativeElement;
    const layout = this.playLayout();
    const p = layout.clips[this.piece];
    if (!this.playing() || !video || !p) return;
    if (!this.pendingCue) {
      const src = video.currentTime;
      this.zone.run(() => {
        if (src >= p.clip.out - 0.03 || video.ended) {
          const i = nextClipIndex(layout, this.piece, this.playThrough());
          const next = layout.clips[i];
          if (next) {
            this.piece = i;
            this.playheadTime.set(next.start);
            this.cue(next.clip.videoId, next.clip.in, true);
          } else {
            this.playheadTime.set(p.end);
            this.pause();
          }
        } else {
          this.playheadTime.set(Math.max(p.start, Math.min(p.end, p.start + (src - p.clip.in))));
        }
        this.applyLook();
        this.syncLanes();
        this.timeline?.refresh();
      });
    }
    if (this.playing()) this.raf = requestAnimationFrame(this.tick);
  };

  private applyLook(): void {
    const layout = this.playLayout();
    const shown = layout.clips[clipIndexAt(layout, this.viewTime())]?.clip ?? null;
    if (shown !== this.shownClip()) this.shownClip.set(shown);
    const look = previewLookAt(layout, this.viewTime());
    this.black.set(look.black);
    const level = Math.max(0, this.volume()) * look.gain;
    if (this.audio) this.audio.gain.gain.value = level;
    else if (this.previewRef) this.previewRef.nativeElement.volume = Math.min(1, level);
    // Connected clips: the volume, never the storyline's fades (the export mixes them in after its joins).
    if (this.audio) this.audio.lanes.gain.value = Math.max(0, this.volume());
    for (const m of this.laneMedia.values()) if (!m.routed) m.el.volume = Math.min(1, Math.max(0, this.volume()));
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
      const lanes = ctx.createGain();
      lanes.connect(ctx.destination);
      video.volume = 1;
      this.audio = { ctx, gain, lanes };
      for (const m of this.laneMedia.values()) this.routeLane(m);
    } catch (error) {
      // The element still plays at up to 100% through its own volume.
      console.warn('Cut Room preview: no Web Audio, volume capped at 100%:', error);
    }
  }

  // ── Connected clips in the preview ────────────────────────────────────────
  /**
   * Put the connected clips' media where the playhead is: one video element per connected clip
   * playing now (or starting within LANE_PREROLL_SECONDS, loaded and cued at its in point so it
   * starts on time), layered over the storyline's picture. The highest lane above the storyline
   * playing now shows (it covers the rest, as in the export); every one plays its sound (lanes
   * below are sound only). Paused or scrubbing: each is put on the frame under the playhead.
   * Playing: each plays along, put back when it drifts more than LANE_DRIFT_SECONDS.
   */
  private syncLanes(): void {
    const layout = this.playLayout();
    const t = this.viewTime();
    const playing = this.playing();
    const now = connectedAt(layout, t);
    const soon = layout.connected.filter(p => p.start > t && p.start - t <= LANE_PREROLL_SECONDS && p.start < layout.duration);
    const top = now.filter(p => p.lane > 0).reduce<PlacedConnected | null>((best, p) => (!best || p.lane > best.lane ? p : best), null);
    const wanted = new Set([...now, ...soon].map(p => p.clip.id));
    for (const [id, m] of this.laneMedia) {
      const placed = layout.connected.find(p => p.clip.id === id);
      if (!wanted.has(id) || placed?.clip.videoId !== m.videoId) this.dropLane(id);
    }
    for (const p of [...now, ...soon]) {
      const m = this.laneMedia.get(p.clip.id) ?? this.makeLane(p);
      if (!m) continue;
      const active = t >= p.start;
      const at = active ? p.clip.in + (t - p.start) : p.clip.in;
      m.el.style.visibility = top && p.clip.id === top.clip.id ? 'visible' : 'hidden';
      this.placeLane(m.el, p.clip);
      m.el.style.zIndex = String(Math.max(0, p.lane));
      if (m.el.readyState < 1) {
        m.pending = at;
        continue;
      }
      const drift = Math.abs(m.el.currentTime - at);
      // Paused or skimming: one seek at a time (each landing re-syncs, below); playing: put back when it drifts.
      if (!(active && playing) ? drift > 0.04 && !m.el.seeking : drift > LANE_DRIFT_SECONDS) m.el.currentTime = at;
      if (active && playing) {
        m.el.playbackRate = this.playRate();
        if (m.el.paused) m.el.play().catch(error => {
          if ((error as DOMException)?.name !== 'AbortError') console.warn('Cut Room preview: a connected clip did not play:', error);
        });
      } else if (!m.el.paused) m.el.pause();
    }
  }

  /** A video element for a connected clip, over the storyline's picture (null when its video can't be streamed). */
  private makeLane(p: PlacedConnected): LaneMedia | null {
    const host = this.lanesRef?.nativeElement;
    const url = this.urlOf(p.clip.videoId);
    if (!host || !url) return null;
    const el = document.createElement('video');
    el.preload = 'auto';
    el.playsInline = true;
    // Made here, not by the template, so styled here: the full frame, fitted, on black (it covers).
    Object.assign(el.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', objectFit: 'contain', background: '#000', visibility: 'hidden' });
    const m: LaneMedia = { el, videoId: p.clip.videoId, routed: false, pending: null };
    el.addEventListener('loadedmetadata', () => {
      this.noteRatio(m.videoId, el);
      if (m.pending !== null) el.currentTime = m.pending;
      m.pending = null;
      this.zone.run(() => this.syncLanes());
    });
    el.addEventListener('seeked', () => {
      if (!this.playing()) this.zone.run(() => this.syncLanes());
    });
    el.addEventListener('error', () => console.warn(`Cut Room preview: a connected clip's video did not load (${el.error?.message || el.error?.code})`));
    el.src = url;
    host.appendChild(el);
    this.laneMedia.set(p.clip.id, m);
    this.routeLane(m);
    el.volume = m.routed ? 1 : Math.min(1, Math.max(0, this.volume()));
    return m;
  }

  /**
   * Where a connected clip's picture sits. In a framed project, by its framing, with nothing around
   * it (the storyline shows there, as the export lays it on clear); otherwise over the whole frame,
   * fitted, on black (it covers), as before framing.
   */
  private placeLane(el: HTMLVideoElement, clip: ConnectedClip): void {
    const pct = (n: number) => `${n * 100}%`;
    if (this.framed()) {
      const b = frameBox(this.ratioOf(clip.videoId), this.frameRatio(), clip.framing);
      Object.assign(el.style, { left: pct(b.left), top: pct(b.top), width: pct(b.width), height: pct(b.height), background: 'transparent' });
    } else {
      Object.assign(el.style, { left: '0', top: '0', width: '100%', height: '100%', background: '#000' });
    }
  }

  /** Send a connected clip's sound through the preview's Web Audio graph (once there is one). */
  private routeLane(m: LaneMedia): void {
    if (!this.audio || m.routed) return;
    try {
      this.audio.ctx.createMediaElementSource(m.el).connect(this.audio.lanes);
      m.el.volume = 1;
      m.routed = true;
    } catch (error) {
      console.warn('Cut Room preview: a connected clip plays at up to 100%:', error);
    }
  }

  private dropLane(id: string): void {
    const m = this.laneMedia.get(id);
    if (!m) return;
    this.laneMedia.delete(id);
    m.el.pause();
    m.el.removeAttribute('src');
    m.el.load();
    m.el.remove();
  }

  private clearLanes(): void {
    for (const id of [...this.laneMedia.keys()]) this.dropLane(id);
  }

  // ── Framing (Transform) and the picture's shape ───────────────────────────
  private ratioOf(videoId: string): number {
    return this.ratios().get(videoId) ?? 16 / 9;
  }

  /** A video's picture shape, once its media knows it. */
  private noteRatio(videoId: string, el: HTMLVideoElement): void {
    if (!el.videoWidth || !el.videoHeight) return;
    const ratio = el.videoWidth / el.videoHeight;
    if (Math.abs((this.ratios().get(videoId) ?? 0) - ratio) < 1e-6) return;
    this.zone.run(() => this.ratios.update(m => new Map(m).set(videoId, ratio)));
  }

  toggleTransform(): void {
    this.transforming.update(on => !on);
  }

  /**
   * The framed clip with this framing (kept so some of the picture stays in the frame; null: fitted
   * whole). `label` null is live (a drag going on); with a label it is an undo step back to `before`.
   */
  private frameTarget(framing: ClipFraming | null, label: string | null, before?: CutRoomState): void {
    const c = this.framingTarget();
    const p = this.project();
    if (!c || !p) return;
    const held = framing ? keepInFrame(this.ratioOf(c.videoId), this.frameRatio(), framing) : null;
    this.commit(replaceProject(this.state(), setFraming(p, [c.id], held)), label, before);
  }

  private framingOfTarget(): ClipFraming {
    return { zoom: 1, x: 0, y: 0, ...this.framingTarget()?.framing };
  }

  /** Transform: pressing on the picture starts moving it. */
  onFramePress(event: PointerEvent): void {
    if (event.button !== 0 || !this.framingTarget()) return;
    const el = event.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    this.framingDrag = { x: event.clientX, y: event.clientY, w: rect.width, h: rect.height, start: this.framingOfTarget(), before: this.state(), moved: false };
    el.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  onFrameMove(event: PointerEvent): void {
    const d = this.framingDrag;
    if (!d) return;
    if (!d.moved && Math.hypot(event.clientX - d.x, event.clientY - d.y) < 3) return;
    d.moved = true;
    this.frameTarget({ ...d.start, x: d.start.x + (event.clientX - d.x) / d.w, y: d.start.y + (event.clientY - d.y) / d.h }, null);
  }

  onFrameUp(): void {
    const d = this.framingDrag;
    this.framingDrag = null;
    if (d?.moved) this.frameTarget(this.framingOfTarget(), 'Move Picture', d.before);
  }

  /** Transform: scrolling zooms, about the point under the pointer (it stays put). */
  onFrameWheel(event: WheelEvent): void {
    if (!this.framingTarget()) return;
    event.preventDefault();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const f = this.framingOfTarget();
    const zoom = clampZoom(f.zoom * Math.exp(-event.deltaY * 0.0015));
    const k = zoom / f.zoom;
    const px = (event.clientX - rect.left) / rect.width;
    const py = (event.clientY - rect.top) / rect.height;
    this.zoomLive({ zoom, x: px - (px - (0.5 + f.x)) * k - 0.5, y: py - (py - (0.5 + f.y)) * k - 0.5 });
  }

  /** The zoom slider (a log scale: each step multiplies), about the picture's centre. */
  onZoomSlider(value: number): void {
    this.zoomLive({ ...this.framingOfTarget(), zoom: clampZoom(2 ** value) });
  }

  readonly zoomSliderValue = computed(() => Math.log2(this.targetZoom()));

  /** A zoom step, live; a pause in zooming makes it one undo step. */
  private zoomLive(framing: ClipFraming): void {
    if (!this.zoomBefore) this.zoomBefore = this.state();
    this.frameTarget(framing, null);
    clearTimeout(this.zoomTimer);
    this.zoomTimer = window.setTimeout(() => this.zone.run(() => this.endZoom()), 400);
  }

  private endZoom(): void {
    clearTimeout(this.zoomTimer);
    const before = this.zoomBefore;
    this.zoomBefore = null;
    if (before) this.frameTarget(this.framingOfTarget(), 'Zoom', before);
  }

  /** Fit: the picture whole in the frame, centred (no framing). */
  fitPicture(): void {
    this.endZoom();
    this.frameTarget(null, 'Fit Picture');
  }

  /** Fill: zoomed to cover the frame, centred (cropping what falls outside). */
  fillFrame(): void {
    const c = this.framingTarget();
    if (!c) return;
    this.endZoom();
    this.frameTarget({ zoom: fillZoom(this.ratioOf(c.videoId), this.frameRatio()), x: 0, y: 0 }, 'Fill Frame');
  }

  /** The framed clip's framing on every clip of the project (a stream reframed throughout). */
  frameEveryClip(): void {
    const c = this.framingTarget();
    const p = this.project();
    if (!c || !p) return;
    this.endZoom();
    this.commit(replaceProject(this.state(), setFraming(p, allClips(p).map(k => k.id), c.framing ?? null)), 'Framing on Every Clip');
  }

  /** The shape menu: the video's own, or one of PROJECT_SHAPES, for the open project's file. */
  openShapeMenu(event: MouseEvent): void {
    const p = this.project();
    if (!p || !this.ready()) return;
    const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const entries: MenuEntry[] = [
      { kind: 'header', label: 'Shape of the exported file' },
      { kind: 'item', id: 'own', label: 'Original shape (the video\'s own)', ...(p.shape ? {} : { icon: 'check' as const }) },
      { kind: 'divider' },
      ...PROJECT_SHAPES.map(sh => ({ kind: 'item' as const, id: sh.id, label: sh.label, ...(p.shape === sh.id ? { icon: 'check' as const } : {}) })),
    ];
    this.menus.open({ x: r.left, y: r.bottom + 4 }, entries, id => this.zone.run(() => {
      const open = this.project();
      if (!open) return;
      const shape = id === 'own' ? null : (id as ProjectShape);
      this.commit(replaceProject(this.state(), setShape(open, shape)), shape ? `Shape ${shape}` : 'Original Shape');
    }));
  }

  // ── Snap to words (N): trims land on the transcript's words; Scout shares the toggle ──
  toggleSnapToWords(): void {
    if (this.snapUnavailable()) return;
    this.wordSnap.toggle();
  }

  // ── Keys (Scout hands them over while the Cut Room is open) ───────────────
  onKeydown(event: KeyboardEvent): void {
    // An open menu or the import picker takes the keys (they close themselves on Escape).
    if (this.menus.isOpen) return;
    if (event.key === 'Escape' && this.transforming() && !textHasKeys(event.target)) {
      event.preventDefault();
      this.transforming.set(false);
      return;
    }
    const meta = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    // Cmd-C / X / V are the Cut Room's only for clips: with focus in a text field, text selected
    // on the page, or nothing to copy or paste, they are left alone for the Edit menu to do.
    if (meta && !event.altKey && !event.shiftKey && (key === 'c' || key === 'x' || key === 'v')) {
      if (textHasKeys(event.target)) return;
      if (key === 'x' && this.projectsPickedForKeys()) {
        event.preventDefault();
        this.deletePickedProjects();
        return;
      }
      const has = key === 'v' ? hasCopied(this.clipboard.clips()) && !!this.project() : this.selectedIds().size > 0;
      if (!has) return;
      event.preventDefault();
      if (key === 'c') this.copySelected();
      else if (key === 'x') this.cutSelected();
      else this.paste();
      return;
    }
    if (meta && (key === '=' || key === '+')) {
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
      this.selectAll();
    } else if (meta && key === 'e') {
      // Also the File menu's Export… accelerator: in Electron a key the page handles never reaches the menu.
      event.preventDefault();
      void this.export();
    } else if (meta && key === 'n' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      this.newProject();
    } else if (meta && key === 'b' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      this.bladeAtPlayhead();
    } else if (meta && key === 'd') {
      event.preventDefault();
      this.duplicate(this.projectsFor(this.pickedIds().size ? [...this.pickedIds()][0] : this.state().openProjectId));
    } else if (meta && (event.key === 'Backspace' || event.key === 'Delete')) {
      event.preventDefault();
      this.deleteProjectsOf(this.projectsFor(this.pickedIds().size ? [...this.pickedIds()][0] : this.state().openProjectId));
    } else if (meta) {
      return;
    } else if (event.code === 'Space') {
      event.preventDefault();
      this.togglePlay();
    } else if (key === 'e') {
      event.preventDefault();
      this.addRows(this.selectedRows());
    } else if (key === 'b' && !event.altKey) {
      event.preventDefault();
      this.setTool('blade');
    } else if (key === 'a' && !event.altKey) {
      event.preventDefault();
      this.setTool('select');
    } else if (key === 'p') {
      event.preventDefault();
      this.togglePlayThrough();
    } else if (key === 's' && !event.altKey) {
      event.preventDefault();
      this.toggleSkimming();
    } else if (key === SNAP_KEY && !event.altKey) {
      event.preventDefault();
      this.toggleSnapToWords();
    } else if (key === 'k') {
      event.preventDefault();
      this.pause();
    } else if (key === 'l') {
      event.preventDefault();
      if (this.playing()) {
        this.rateIndex = Math.min(L_RATES.length - 1, this.rateIndex + 1);
        const video = this.previewRef?.nativeElement;
        if (video) video.playbackRate = this.playRate();
        for (const m of this.laneMedia.values()) m.el.playbackRate = this.playRate();
      } else {
        this.play();
      }
    } else if (key === 'j' || event.key === 'ArrowLeft') {
      event.preventDefault();
      this.jumpTo(this.playheadTime() - SKIP_SECONDS);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.jumpTo(this.playheadTime() + SKIP_SECONDS);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.prevClip();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.nextClip();
    } else if (event.key === 'Enter' && this.pickedIds().size === 1) {
      event.preventDefault();
      this.openProjectById([...this.pickedIds()][0]);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      if (this.projectsPickedForKeys()) this.deletePickedProjects();
      else this.removeSelected();
    } else if (event.key === 'Escape') {
      this.endTransitionDrag();
      this.clearSelection();
      this.selectedKeys.set(new Set());
      this.pickedIds.set(new Set());
    }
  }
}
