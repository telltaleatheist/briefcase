import { Component, Input, Output, EventEmitter, HostBinding, OnChanges, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TimelineSection, ZoomState } from '../../../../models/video-editor.model';
import { ghostLabel, isGhosted } from '../../../../models/flag-filter';
import { formatHms } from '../../../../core/format';
import { FCP_BAND_BG, FCP_LABEL, FCP_LABEL_FONT, clipBody, clipBorder } from '../../../fcp-look/fcp-look';
import { visibleSpan } from '../visible-span';
import { BAND_ROW_H, stackRows } from '../timeline-bands';

export interface SectionResizeEvent {
  section: TimelineSection;
  handle: 'left' | 'right';
  event: MouseEvent;
}

/** One block in the band: a section where it is drawn, in its sub-row, in its colours. */
export interface BandBlock {
  section: TimelineSection;
  row: number;
  left: number;
  width: number;
  /** The section runs past the visible window on this side (zoomed in): the drawn edge isn't
   *  its real edge, so it gets no resize handle and no rounded corner. */
  clippedLeft: boolean;
  clippedRight: boolean;
  /** The Cut Room clip's body and border in the section's colour. */
  body: string;
  border: string;
  /** Its text along the block, and the tooltip with its category and range. */
  label: string;
  tooltip: string;
  /** A verifier rejection (only listed at the loose filter position): drawn dashed. */
  ghosted: boolean;
}

/**
 * A band over Scout's waveform: each section a block across its time range, drawn like the name
 * bar along a Cut Room clip's top (the clip's body in the section's colour, its text along it, cut
 * with an ellipsis). Sections that overlap stack into sub-rows (stackRows), so every one stays
 * readable; the band is as tall as its rows. Click a block to select it, drag an edge to resize it.
 */
@Component({
  selector: 'app-timeline-band',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './timeline-band.component.html',
  styleUrls: ['./timeline-band.component.scss']
})
export class TimelineBandComponent implements OnChanges {
  @Input() sections: TimelineSection[] = [];
  @Input() duration: number = 0;
  @Input() zoomState: ZoomState = { level: 1, offset: 0 };
  @Input() selectedSection?: TimelineSection;
  /** The sections kept for the Cut Room: outlined in the accent. */
  @Input() keptIds: ReadonlySet<string> = new Set();
  /** What the band holds ("Highlights", "Markers"): its tooltip and accessible name. */
  @Input() label = '';
  @Output() sectionClick = new EventEmitter<TimelineSection>();
  @Output() sectionHover = new EventEmitter<TimelineSection | null>();
  @Output() sectionResizeStart = new EventEmitter<SectionResizeEvent>();

  readonly rowHeight = BAND_ROW_H;
  blocks: BandBlock[] = [];
  private rows = 0;

  @HostBinding('style.height.px') get height(): number { return this.rows * BAND_ROW_H; }
  @HostBinding('style.background') readonly background = FCP_BAND_BG;
  @HostBinding('style.color') readonly textColor = FCP_LABEL;
  @HostBinding('style.font') readonly font = FCP_LABEL_FONT;
  @HostBinding('attr.title') get title(): string { return this.label; }
  @HostBinding('attr.aria-label') get ariaLabel(): string { return this.label; }

  /**
   * Set when an edge drag begins and cleared just after the mouse comes back
   * up: the click that ends a drag must not count as a click on the section
   * (which would jump the playhead to its start).
   */
  private resizing = false;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['sections'] || changes['duration'] || changes['zoomState']) {
      this.layout();
    }
  }

  /** Sub-rows from every section (so they stay put while scrolling), blocks for those in view. */
  private layout(): void {
    const stacking = stackRows(this.sections);
    this.rows = stacking.rows;
    this.blocks = [];
    for (const section of this.sections) {
      const span = visibleSpan(section.startTime, section.endTime, this.duration, this.zoomState);
      if (!span) continue;
      const ghosted = isGhosted(section);
      const range = `${formatHms(section.startTime)} - ${formatHms(section.endTime)}`;
      this.blocks.push({
        section,
        row: stacking.rowOf.get(section.id) ?? 0,
        left: span.left,
        width: span.width,
        clippedLeft: span.clippedLeft,
        clippedRight: span.clippedRight,
        body: clipBody(section.color),
        border: clipBorder(section.color),
        label: section.description || section.category,
        tooltip: ghosted
          ? `${section.category} [${ghostLabel(section)}]: ${section.description} (${range})`
          : `${section.category}: ${section.description} (${range})`,
        ghosted,
      });
    }
  }

  onSectionClick(section: TimelineSection, event: MouseEvent): void {
    event.stopPropagation();
    if (this.resizing) return;
    this.sectionClick.emit(section);
  }

  onSectionMouseEnter(section: TimelineSection): void {
    this.sectionHover.emit(section);
  }

  onSectionMouseLeave(): void {
    this.sectionHover.emit(null);
  }

  onResizeHandleMouseDown(section: TimelineSection, handle: 'left' | 'right', event: MouseEvent): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    this.resizing = true;
    // The click (if any) fires right after mouseup in the same task; clear the
    // flag after it so the next real click on a section works.
    document.addEventListener('mouseup', () => setTimeout(() => { this.resizing = false; }), { once: true, capture: true });
    this.sectionResizeStart.emit({ section, handle, event });
  }
}
