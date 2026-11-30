import { AfterViewInit, ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ZoomState } from '../../../../models/video-editor.model';
import { rulerTicks } from '../../../../core/ruler-ticks';

export interface TimeMarker {
  position: number;
  label: string;
  isMajor: boolean;
  showLabel: boolean;
}

@Component({
  selector: 'app-timeline-ruler',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './timeline-ruler.component.html',
  styleUrls: ['./timeline-ruler.component.scss']
})
export class TimelineRulerComponent implements OnChanges, AfterViewInit, OnDestroy {
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private cdr = inject(ChangeDetectorRef);
  private resizeObserver?: ResizeObserver;

  @Input() duration: number = 0;
  @Input() zoomState: ZoomState = { level: 1, offset: 0 };
  @Output() seek = new EventEmitter<number>();

  markers: TimeMarker[] = [];

  onRulerClick(event: MouseEvent): void {
    const target = event.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    const paddingLeft = 24; // Must match CSS padding
    const clickX = event.clientX - rect.left - paddingLeft;
    const rulerWidth = rect.width - paddingLeft;

    if (clickX < 0 || rulerWidth <= 0 || this.duration <= 0) return;

    const percentage = clickX / rulerWidth;
    const visibleDuration = this.duration / this.zoomState.level;

    // Guard against invalid visibleDuration
    if (!isFinite(visibleDuration) || visibleDuration <= 0) return;

    const time = this.zoomState.offset + (percentage * visibleDuration);

    this.seek.emit(Math.max(0, Math.min(time, this.duration)));
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['duration'] || changes['zoomState']) {
      this.generateMarkers();
    }
  }

  ngAfterViewInit(): void {
    // The ticks' spacing depends on the ruler's width: work them out again when it changes.
    this.resizeObserver = new ResizeObserver(() => {
      this.generateMarkers();
      this.cdr.detectChanges();
    });
    this.resizeObserver.observe(this.host.nativeElement);
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
  }

  private generateMarkers(): void {
    this.markers = [];
    if (this.duration <= 0) return;

    const visibleStart = this.zoomState.offset;
    const visibleDuration = this.duration / this.zoomState.level;
    if (!isFinite(visibleDuration) || visibleDuration <= 0) return;

    const content = this.host.nativeElement.querySelector('.ruler-content') as HTMLElement | null;
    const width = content?.clientWidth || 1000;
    const visibleEnd = Math.min(this.duration, visibleStart + visibleDuration);
    this.markers = rulerTicks(visibleStart, visibleEnd, width / visibleDuration).map(t => ({
      position: ((t.time - visibleStart) / visibleDuration) * 100,
      label: t.label ?? '',
      isMajor: t.major,
      showLabel: t.major,
    }));
  }
}
