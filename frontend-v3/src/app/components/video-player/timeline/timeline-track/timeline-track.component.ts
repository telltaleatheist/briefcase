import { Component, Input, Output, EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TimelineSectionsLayerComponent, SectionResizeEvent } from '../timeline-sections-layer/timeline-sections-layer.component';
import { TimelineChaptersLayerComponent } from '../timeline-chapters-layer/timeline-chapters-layer.component';
import { TimelineMuteLayerComponent, MuteResizeEvent } from '../timeline-mute-layer/timeline-mute-layer.component';
import { TimelineWaveformComponent } from '../timeline-waveform/timeline-waveform.component';
import { TimelineProposalsLayerComponent } from '../timeline-proposals-layer/timeline-proposals-layer.component';
import { ChatMarker } from '../../../../models/video-chat.model';
import { VisibleSpan, visibleSpan } from '../visible-span';
import { FCP_AUDIO_GREEN } from '../../../fcp-look/fcp-look';
import { TimelineSection, TimelineChapter, MuteSection, ZoomState, WaveformData, TimelineSelection } from '../../../../models/video-editor.model';

@Component({
  selector: 'app-timeline-track',
  standalone: true,
  imports: [
    CommonModule,
    TimelineSectionsLayerComponent,
    TimelineChaptersLayerComponent,
    TimelineMuteLayerComponent,
    TimelineWaveformComponent,
    TimelineProposalsLayerComponent
  ],
  templateUrl: './timeline-track.component.html',
  styleUrls: ['./timeline-track.component.scss']
})
export class TimelineTrackComponent {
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
  @Input() waveformData: WaveformData = { samples: [], sampleRate: 44100, duration: 0 };
  @Input() waveformColor: string = FCP_AUDIO_GREEN;

  // Selection highlight inputs
  @Input() selection: TimelineSelection | null = null;

  /** The clips kept for the Cut Room, at the ranges they are trimmed to there. */
  @Input() keptSpans: ReadonlyArray<{ id: string; startTime: number; endTime: number }> = [];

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
   * Where the highlight is drawn: anchored to its video time, so scrolling or
   * zooming moves the view past it rather than dragging it along. Null when it
   * is out of view or has no length yet (a press that hasn't become a drag).
   */
  /** Each kept clip's outline, anchored to its video time like the highlight. */
  get keptOutlines(): Array<VisibleSpan & { id: string }> {
    const out: Array<VisibleSpan & { id: string }> = [];
    for (const kept of this.keptSpans) {
      const span = visibleSpan(kept.startTime, kept.endTime, this.duration, this.zoomState);
      if (span) out.push({ ...span, id: kept.id });
    }
    return out;
  }

  get selectionSpan(): VisibleSpan | null {
    const selection = this.selection;
    if (!selection || selection.endTime <= selection.startTime) return null;
    return visibleSpan(selection.startTime, selection.endTime, this.duration, this.zoomState);
  }
}