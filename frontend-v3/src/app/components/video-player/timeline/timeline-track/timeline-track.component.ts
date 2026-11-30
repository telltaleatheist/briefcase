import { AfterViewInit, Component, ElementRef, Input, Output, EventEmitter, OnChanges, OnDestroy, SimpleChanges, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TimelineBandComponent, SectionResizeEvent } from '../timeline-band/timeline-band.component';
import { BandKind, splitBands } from '../timeline-bands';
import { TimelineChaptersLayerComponent } from '../timeline-chapters-layer/timeline-chapters-layer.component';
import { TimelineMuteLayerComponent, MuteResizeEvent } from '../timeline-mute-layer/timeline-mute-layer.component';
import { TimelineWaveformComponent } from '../timeline-waveform/timeline-waveform.component';
import { TimelineProposalsLayerComponent } from '../timeline-proposals-layer/timeline-proposals-layer.component';
import { ChatMarker } from '../../../../models/video-chat.model';
import { VisibleSpan, visibleSpan } from '../visible-span';
import { FCP_AUDIO_GREEN } from '../../../fcp-look/fcp-look';
import { TimelineSection, TimelineChapter, MuteSection, ZoomState, TimelineSelection } from '../../../../models/video-editor.model';
import { VideoWaveform } from '../../../fcp-look/video-waveform';
import { formatHmsHundredths } from '../../../../core/format';
import { WORD_TEXT_MIN_PX_PER_SEC, WORD_TICKS_MIN_PX_PER_SEC, WordTimes, wordsInView } from '../../../word-snap/word-snap';

/** One word drawn on the waveform at deep zoom: where it starts (percent) and, when there is room, its text. */
export interface WordMark {
  left: number;
  /** Up to the next word's start (percent): the room its text has. */
  width: number;
  text: string | null;
}

@Component({
  selector: 'app-timeline-track',
  standalone: true,
  imports: [
    CommonModule,
    TimelineBandComponent,
    TimelineChaptersLayerComponent,
    TimelineMuteLayerComponent,
    TimelineWaveformComponent,
    TimelineProposalsLayerComponent
  ],
  templateUrl: './timeline-track.component.html',
  styleUrls: ['./timeline-track.component.scss']
})
export class TimelineTrackComponent implements OnChanges, AfterViewInit, OnDestroy {
  private host = inject(ElementRef<HTMLElement>);
  @Input() sections: TimelineSection[] = [];
  @Input() chapters: TimelineChapter[] = [];
  /** Chapters that begin a story (id -> story title): a stories outline marks them. */
  @Input() storyStarts: ReadonlyMap<string, string> = new Map();
  @Input() muteSections: MuteSection[] = [];
  /** Ask's proposed markers (the open chat's), drawn as their own dashed lane. */
  @Input() proposals: ChatMarker[] = [];
  @Input() duration: number = 0;
  @Input() currentTime: number = 0;
  @Input() zoomState: ZoomState = { level: 1, offset: 0 };
  @Input() selectedSection: TimelineSection | undefined;
  @Input() selectedChapterId?: string;
  @Input() selectedMuteSection?: MuteSection;
  @Input() waveform: VideoWaveform | null = null;
  @Input() waveformColor: string = FCP_AUDIO_GREEN;
  /** The video's file name, shown at the waveform clip's top left. */
  @Input() clipName = '';

  // Selection highlight inputs
  @Input() selection: TimelineSelection | null = null;

  /** The clips kept for the Cut Room, at the ranges they are trimmed to there. */
  @Input() keptSpans: ReadonlyArray<{ id: string; startTime: number; endTime: number }> = [];

  /** Where a dragged edge has snapped to a word: the snap line (null: none). */
  @Input() snapTime: number | null = null;
  /** The video's words with their times: their starts are marked on the waveform at deep zoom. */
  @Input() words: WordTimes | null = null;

  @Output() sectionClick = new EventEmitter<TimelineSection>();
  @Output() sectionHover = new EventEmitter<TimelineSection | null>();
  @Output() sectionResizeStart = new EventEmitter<SectionResizeEvent>();
  @Output() chapterClick = new EventEmitter<TimelineChapter>();
  @Output() chapterHover = new EventEmitter<TimelineChapter | null>();
  @Output() proposalClick = new EventEmitter<ChatMarker>();
  @Output() muteSectionClick = new EventEmitter<MuteSection>();
  @Output() muteSectionDelete = new EventEmitter<MuteSection>();
  @Output() muteSectionResizeStart = new EventEmitter<MuteResizeEvent>();
  @Output() selectionHandleStart = new EventEmitter<{ event: MouseEvent; handle: 'left' | 'right' }>();
  @Output() selectionDragStart = new EventEmitter<MouseEvent>();

  /** The highlights band and the markers band, top to bottom. */
  bands: Array<{ kind: BandKind; label: string; sections: TimelineSection[] }> = [];

  /** The words marked on the waveform now (none until zoomed in far enough). */
  wordMarks: WordMark[] = [];
  private widthPx = 0;
  private resizeObserver?: ResizeObserver;

  ngAfterViewInit(): void {
    this.resizeObserver = new ResizeObserver(entries => {
      this.widthPx = entries[0]?.contentRect.width ?? 0;
      this.layoutWords();
    });
    // The lanes' container: what the percentages are of.
    const lanes = this.host.nativeElement.querySelector('.timeline-track-container') ?? this.host.nativeElement;
    this.resizeObserver.observe(lanes);
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
  }

  /**
   * The words in view, marked at their starts once a word gets WORD_TICKS_MIN_PX_PER_SEC, with
   * their text from WORD_TEXT_MIN_PX_PER_SEC: where a snap would land, seen before dragging.
   */
  private layoutWords(): void {
    const words = this.words;
    const visible = this.duration / this.zoomState.level;
    const pxPerSec = visible > 0 ? this.widthPx / visible : 0;
    if (!words || pxPerSec < WORD_TICKS_MIN_PX_PER_SEC) {
      this.wordMarks = [];
      return;
    }
    const from = this.zoomState.offset;
    const [first, last] = wordsInView(words, from, from + visible);
    const showText = pxPerSec >= WORD_TEXT_MIN_PX_PER_SEC;
    const marks: WordMark[] = [];
    for (let i = first; i < last; i++) {
      if (words.starts[i] < from) continue;
      const next = i + 1 < words.starts.length ? words.starts[i + 1] : words.ends[i];
      marks.push({
        left: ((words.starts[i] - from) / visible) * 100,
        width: (Math.max(0, next - words.starts[i]) / visible) * 100,
        text: showText ? words.texts[i] : null,
      });
    }
    this.wordMarks = marks;
  }

  /** The snap line's place on the track (percent), or null when it is out of view. */
  get snapLine(): number | null {
    const t = this.snapTime;
    if (t === null) return null;
    const span = visibleSpan(t, t, this.duration, this.zoomState);
    return span ? span.left : null;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['words'] || changes['zoomState'] || changes['duration']) this.layoutWords();
    if (changes['sections']) {
      const split = splitBands(this.sections);
      this.bands = [
        { kind: 'highlights', label: 'Highlights', sections: split.highlights },
        { kind: 'markers', label: 'Markers', sections: split.markers },
      ];
    }
  }

  onSectionClick(section: TimelineSection) {
    this.sectionClick.emit(section);
  }

  onSectionHover(section: TimelineSection | null) {
    this.sectionHover.emit(section);
  }

  onChapterClick(chapter: TimelineChapter) {
    this.chapterClick.emit(chapter);
  }

  onChapterHover(chapter: TimelineChapter | null) {
    this.chapterHover.emit(chapter);
  }

  onMuteSectionClick(section: MuteSection) {
    this.muteSectionClick.emit(section);
  }

  onMuteSectionDelete(section: MuteSection) {
    this.muteSectionDelete.emit(section);
  }

  onMuteSectionResizeStart(event: MuteResizeEvent) {
    this.muteSectionResizeStart.emit(event);
  }

  onSelectionHandleMouseDown(event: MouseEvent, handle: 'left' | 'right') {
    event.stopPropagation();
    this.selectionHandleStart.emit({ event, handle });
  }

  onSelectionDragMouseDown(event: MouseEvent) {
    event.stopPropagation();
    this.selectionDragStart.emit(event);
  }

  /**
   * The selected section's stretch on the waveform, in its colour. Null when nothing on the
   * timeline is selected (a selection filtered off it included) or it is out of view.
   */
  get selectedRange(): (VisibleSpan & { color: string }) | null {
    const selected = this.selectedSection;
    if (!selected) return null;
    const section = this.sections.find(s => s.id === selected.id);
    if (!section) return null;
    const span = visibleSpan(section.startTime, section.endTime, this.duration, this.zoomState);
    return span ? { ...span, color: section.color } : null;
  }

  /** Where the clip's name goes (percent): its start, or the lane's left edge once that is scrolled past. Null out of view. */
  get clipNameLeft(): number | null {
    const span = visibleSpan(0, this.duration, this.duration, this.zoomState);
    return span ? span.left : null;
  }

  /** The selection's length, HH:MM:SS.mm, on the selection. */
  get selectionLength(): string {
    const selection = this.selection;
    return selection ? formatHmsHundredths(selection.endTime - selection.startTime) : '';
  }

  /** The kept clips' ids, for the outline on their highlight in its band. */
  get keptIds(): ReadonlySet<string> {
    if (this.keptSpans !== this.keptIdsFor) {
      this.keptIdsFor = this.keptSpans;
      this.keptIdsCache = new Set(this.keptSpans.map(k => k.id));
    }
    return this.keptIdsCache;
  }
  private keptIdsFor: ReadonlyArray<{ id: string }> | null = null;
  private keptIdsCache: ReadonlySet<string> = new Set();

  /** Each kept clip's outline, anchored to its video time like the highlight. */
  get keptOutlines(): Array<VisibleSpan & { id: string }> {
    const out: Array<VisibleSpan & { id: string }> = [];
    for (const kept of this.keptSpans) {
      const span = visibleSpan(kept.startTime, kept.endTime, this.duration, this.zoomState);
      if (span) out.push({ ...span, id: kept.id });
    }
    return out;
  }

  /**
   * Where the highlight is drawn: anchored to its video time, so scrolling or
   * zooming moves the view past it rather than dragging it along. Null when it
   * is out of view or has no length yet (a press that hasn't become a drag).
   */
  get selectionSpan(): VisibleSpan | null {
    const selection = this.selection;
    if (!selection || selection.endTime <= selection.startTime) return null;
    return visibleSpan(selection.startTime, selection.endTime, this.duration, this.zoomState);
  }
}