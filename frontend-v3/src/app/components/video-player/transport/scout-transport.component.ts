import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { CdkConnectedOverlay, CdkOverlayOrigin, ConnectedPosition } from '@angular/cdk/overlay';
import { UiIconComponent, UiSegmentedControlComponent, SegmentOption } from '../../../ui';
import { formatHms, formatHmsHundredths } from '../../../core/format';
import { BorderAspect, formatSpeed, speedSegments } from './transport';
import { ViewMenuComponent } from './view-menu.component';

/** The View menu opens above its button (the strip is at the bottom of the viewer). */
const VIEW_MENU_POSITIONS: ConnectedPosition[] = [
  { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -6 },
  { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 6 },
];

/** Volume runs to 1000% (the boost past 100% amplifies quiet videos). */
export const MAX_VOLUME = 10;

/**
 * The one transport strip under Scout's video: the View menu (scale, border, aspect, every speed)
 * on the left; Previous, a round Play and Next with a large HH:MM:SS.mm / HH:MM:SS timecode and
 * the 1× 1.5× 2× speeds in the middle; the volume (to 1000%) and its Default on the right.
 * Presentational: the player's state in, each intent out.
 */
@Component({
  selector: 'app-scout-transport',
  standalone: true,
  imports: [UiIconComponent, UiSegmentedControlComponent, CdkConnectedOverlay, CdkOverlayOrigin, ViewMenuComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './scout-transport.component.html',
  styleUrls: ['./scout-transport.component.scss'],
})
export class ScoutTransportComponent {
  readonly playing = input(false);
  readonly currentTime = input(0);
  readonly duration = input(0);
  readonly rate = input(1);
  readonly volume = input(1);
  /** The volume videos open at. */
  readonly defaultVolume = input(1);
  /** Where Previous and Next go (a highlight's start), or null when there is none that way. */
  readonly previousTime = input<number | null>(null);
  readonly nextTime = input<number | null>(null);
  readonly scale = input(1);
  readonly border = input(false);
  readonly aspect = input<BorderAspect>('16:9');

  readonly playPause = output<void>();
  readonly seek = output<number>();
  readonly rateChange = output<number>();
  readonly volumeChange = output<number>();
  /** Open videos at the current volume from now on. */
  readonly saveDefaultVolume = output<void>();
  readonly scaleChange = output<number>();
  readonly borderToggle = output<void>();
  readonly aspectChange = output<BorderAspect>();

  protected readonly viewOpen = signal(false);
  protected readonly viewPositions = VIEW_MENU_POSITIONS;
  protected readonly maxVolume = MAX_VOLUME;

  protected readonly clock = computed(() => formatHmsHundredths(this.currentTime()));
  protected readonly total = computed(() => formatHms(this.duration()));
  protected readonly speedOptions = computed<SegmentOption[]>(() =>
    speedSegments(this.rate()).map(r => ({ value: String(r), label: formatSpeed(r) })),
  );
  protected readonly volumePercent = computed(() => Math.round(this.volume() * 100));
  protected readonly defaultPercent = computed(() => Math.round(this.defaultVolume() * 100));
  /** The slider sits at the saved default (to the percent shown). */
  protected readonly atDefault = computed(() => this.volumePercent() === this.defaultPercent());

  protected onSpeed(value: string): void {
    const rate = Number(value);
    if (Number.isFinite(rate) && rate !== this.rate()) this.rateChange.emit(rate);
  }

  protected goTo(time: number | null): void {
    if (time !== null) this.seek.emit(time);
  }

  protected onViewKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      this.viewOpen.set(false);
    }
  }
}
