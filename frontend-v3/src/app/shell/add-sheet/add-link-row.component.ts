import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { AddRow, rowQuality } from '../../core/add-rows';
import { formatBytes, formatHms } from '../../core/format';
import { DownloadQuality, QUALITY_OPTIONS } from '../../core/stores/add-defaults.service';
import { UiIconComponent } from '../../ui/icon/ui-icon.component';
import { UiTimecodeInputComponent } from '../../ui/timecode-input/ui-timecode-input.component';

/** A change to one row, from its controls. */
export type AddRowChange =
  | { kind: 'quality'; quality: DownloadQuality | null }
  | { kind: 'trim'; start: number | null; end: number | null; invalid: boolean }
  | { kind: 'live'; on: boolean };

/**
 * One pasted link in the Add sheet: its thumbnail, title, site, channel and
 * length once the lookup answers (a quiet "Looking up…" until then, and the
 * reason with Retry if it fails), its quality (the footer's until it is set),
 * its trim as two timecodes (the end is an amount off the end), and for a live
 * stream the switch to keep recording until it ends.
 *
 * Presentational: the row in, changes out.
 */
@Component({
  selector: 'app-add-link-row',
  standalone: true,
  imports: [UiIconComponent, UiTimecodeInputComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './add-link-row.component.html',
  styleUrl: './add-link-row.component.scss',
})
export class AddLinkRowComponent {
  readonly row = input.required<AddRow>();
  /** The footer's quality, which a row without its own takes. */
  readonly footerQuality = input.required<DownloadQuality>();

  readonly changed = output<AddRowChange>();
  readonly removed = output<void>();
  readonly retried = output<void>();

  readonly qualityOptions = QUALITY_OPTIONS;
  /** The trim line is open (it is always shown while a trim is set). */
  private readonly trimOpen = signal(false);
  private startInvalid = false;
  private endInvalid = false;

  readonly meta = computed(() => this.row().meta);
  readonly ready = computed(() => {
    const meta = this.meta();
    return meta.state === 'ready' ? meta : null;
  });
  readonly failure = computed(() => {
    const meta = this.meta();
    return meta.state === 'failed' ? meta.error : null;
  });
  readonly title = computed(() => this.ready()?.title ?? this.row().url);
  readonly length = computed(() => {
    const seconds = this.ready()?.durationSeconds;
    return seconds ? formatHms(seconds) : null;
  });
  readonly quality = computed(() => rowQuality(this.row(), this.footerQuality()));
  readonly size = computed(() => {
    const bytes = this.ready()?.bytes[this.quality()];
    return bytes !== undefined ? `about ${formatBytes(bytes)}` : null;
  });
  readonly showTrim = computed(() => this.trimOpen() || this.row().trimStart !== null || this.row().trimEnd !== null);

  onQuality(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.changed.emit({ kind: 'quality', quality: value === '' ? null : (value as DownloadQuality) });
  }

  toggleTrim(): void {
    if (this.showTrim()) {
      this.trimOpen.set(false);
      this.startInvalid = false;
      this.endInvalid = false;
      this.changed.emit({ kind: 'trim', start: null, end: null, invalid: false });
    } else {
      this.trimOpen.set(true);
    }
  }

  onTrimStart(seconds: number | null): void {
    this.changed.emit({ kind: 'trim', start: seconds && seconds > 0 ? seconds : null, end: this.row().trimEnd, invalid: this.startInvalid || this.endInvalid });
  }

  onTrimEnd(seconds: number | null): void {
    this.changed.emit({ kind: 'trim', start: this.row().trimStart, end: seconds && seconds > 0 ? seconds : null, invalid: this.startInvalid || this.endInvalid });
  }

  onStartInvalid(invalid: boolean): void {
    this.startInvalid = invalid;
    this.changed.emit({ kind: 'trim', start: this.row().trimStart, end: this.row().trimEnd, invalid: this.startInvalid || this.endInvalid });
  }

  onEndInvalid(invalid: boolean): void {
    this.endInvalid = invalid;
    this.changed.emit({ kind: 'trim', start: this.row().trimStart, end: this.row().trimEnd, invalid: this.startInvalid || this.endInvalid });
  }

  toggleLive(): void {
    this.changed.emit({ kind: 'live', on: !this.row().keepRecording });
  }
}
