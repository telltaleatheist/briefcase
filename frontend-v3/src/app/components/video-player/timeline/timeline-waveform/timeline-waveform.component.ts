import { Component, Input, OnChanges, OnDestroy, SimpleChanges, ElementRef, ViewChild, AfterViewInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ZoomState } from '../../../../models/video-editor.model';
import { CLIP_INSET_Y, FCP_AUDIO_GREEN, FCP_LABEL, FCP_LANE_BG, MIN_WAVEFORM_PX, clipWave } from '../../../fcp-look/fcp-look';
import { drawWaveEnvelope, drawWaveMessage, fillClipBody, strokeClipBorder } from '../../../fcp-look/fcp-canvas';
import { VideoWaveform } from '../../../fcp-look/video-waveform';

/**
 * The video's waveform in the Cut Room's look: the whole video is one clip, its body tinted by
 * `color` and its sound drawn as a min/max envelope, so its rounded ends show where the video
 * starts and stops. Only the stretch in view is drawn, a column per device pixel; it redraws as
 * the waveform arrives, and as a deep zoom's detail does. When it can't be read, it says why.
 */
@Component({
  selector: 'app-timeline-waveform',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './timeline-waveform.component.html',
  styleUrls: ['./timeline-waveform.component.scss']
})
export class TimelineWaveformComponent implements OnChanges, AfterViewInit, OnDestroy {
  @Input() waveform: VideoWaveform | null = null;
  @Input() duration: number = 0;
  @Input() zoomState: ZoomState = { level: 1, offset: 0 };
  @Input() color: string = FCP_AUDIO_GREEN;
  /** Paint the lane behind the clip (Scout's timeline); off, the clip sits on whatever is behind. */
  @Input() lane = false;

  @ViewChild('canvas') canvasRef!: ElementRef<HTMLCanvasElement>;

  private resizeObserver?: ResizeObserver;
  private watched: VideoWaveform | null = null;
  private unwatch: (() => void) | null = null;
  private frame = 0;

  ngAfterViewInit(): void {
    this.drawWaveform();
    this.setupResizeObserver();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['waveform'] && this.waveform !== this.watched) {
      this.unwatch?.();
      this.watched = this.waveform;
      this.unwatch = this.waveform?.onChange(() => this.scheduleDraw()) ?? null;
    }
    if (changes['waveform'] || changes['duration'] || changes['zoomState'] || changes['color'] || changes['lane']) {
      this.drawWaveform();
    }
  }

  private setupResizeObserver(): void {
    if (this.canvasRef?.nativeElement) {
      this.resizeObserver = new ResizeObserver(() => {
        this.drawWaveform();
      });
      this.resizeObserver.observe(this.canvasRef.nativeElement.parentElement!);
    }
  }

  ngOnDestroy(): void {
    this.unwatch?.();
    cancelAnimationFrame(this.frame);
    this.resizeObserver?.disconnect();
  }

  /** One redraw a frame however often the waveform says it has more. */
  private scheduleDraw(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.drawWaveform();
    });
  }

  private drawWaveform(): void {
    const canvas = this.canvasRef?.nativeElement;
    const ctx = canvas?.getContext('2d');
    const rect = canvas?.parentElement?.getBoundingClientRect();
    if (!canvas || !ctx || !rect) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const W = rect.width;
    const H = rect.height;
    ctx.clearRect(0, 0, W, H);
    if (this.lane) {
      ctx.fillStyle = FCP_LANE_BG;
      ctx.fillRect(0, 0, W, H);
    }

    const visibleStart = this.zoomState.offset;
    const visibleDuration = this.duration / this.zoomState.level;
    if (!(this.duration > 0) || !Number.isFinite(visibleDuration) || visibleDuration <= 0) return;
    const timeToX = (t: number) => ((t - visibleStart) / visibleDuration) * W;

    // The clip: the whole video, so its ends are where the video starts and stops.
    const x0 = timeToX(0);
    const x1 = timeToX(this.duration);
    if (x1 < 0 || x0 > W) return;
    const top = Math.min(CLIP_INSET_Y, H / 4);
    const h = H - 2 * top;

    ctx.save();
    fillClipBody(ctx, x0, top, x1 - x0, h, this.color);
    // Its sound, for the stretch in view only.
    const spanIn = Math.max(0, visibleStart);
    const spanOut = Math.min(this.duration, visibleStart + visibleDuration);
    const sx0 = timeToX(spanIn);
    const sx1 = timeToX(spanOut);
    const wave = this.waveform;
    if (wave?.state.kind === 'failed') {
      drawWaveMessage(ctx, `No waveform: ${wave.state.message}`, sx0, sx1, top, h, W, FCP_LABEL);
    } else if (sx1 - sx0 >= MIN_WAVEFORM_PX) {
      drawWaveEnvelope(ctx, wave, { in: spanIn, out: spanOut }, sx0, sx1, top, h, W, clipWave(this.color), 0.9);
    }
    ctx.restore();

    ctx.save();
    strokeClipBorder(ctx, x0, top, x1 - x0, h, this.color, false);
    ctx.restore();
  }
}
