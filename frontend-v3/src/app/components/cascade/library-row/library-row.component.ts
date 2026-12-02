import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { VideoItem } from '../../../models/video.model';
import { rowStage, StatusTag } from '../../../core/library-status';
import { classifyItemKind } from '../../../core/item-kind';
import { formatBytes, formatHms } from '../../../core/format';
import { UiIconComponent } from '../../../ui';

/**
 * What a library row says under its title: a problem first, else the
 * suggestion, else where it came from. `editable` when it is the AI's
 * suggested title, which the row offers to edit (the rename box).
 */
export function rowSubline(video: VideoItem): { text: string; tone: 'error' | 'warn' | 'plain'; editable?: true } {
  const failed = video.tags?.includes('download-failed') || video.tags?.includes('status:failed');
  if (video.errorMessage && failed) return { text: video.errorMessage, tone: 'error' };
  if (video.warnings?.length) {
    const more = video.warnings.length > 1 ? ` (+${video.warnings.length - 1} more)` : '';
    return { text: video.warnings[0] + more, tone: 'warn' };
  }
  if (video.statusNote) return { text: video.statusNote, tone: 'plain' };
  if (video.suggestedTitle) {
    // A duplicate warning rides in the same field; it is said, not offered as a title.
    if (video.suggestedTitle.startsWith('⚠️')) return { text: video.suggestedTitle.substring(2).trim(), tone: 'warn' };
    return { text: `Suggested title: ${video.suggestedTitle}`, tone: 'plain', editable: true };
  }
  if (video.webPageTitle) return { text: video.webPageTitle, tone: 'plain' };
  const site = siteOf(video.sourceUrl);
  if (site) return { text: site, tone: 'plain' };
  return { text: video.fileExtension ? `Imported · ${video.fileExtension.replace(/^\./, '').toUpperCase()}` : 'Imported', tone: 'plain' };
}

/** A source URL's site (youtube.com), or '' when there is none. */
export function siteOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * One row of the Library's list view: its stage box, thumbnail with its length, upload date,
 * title over a subline, status tags, length and size (or, in search results,
 * the download date). Presentational: the cascade owns selection and clicks.
 */
@Component({
  selector: 'app-library-row',
  standalone: true,
  imports: [UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './library-row.component.html',
  styleUrls: ['./library-row.component.scss'],
})
export class LibraryRowComponent {
  readonly video = input.required<VideoItem>();
  /** The title without its date prefix. */
  readonly title = input.required<string>();
  /** The upload date, YYYY-MM-DD ('' when unknown). */
  readonly uploaded = input('');
  readonly tags = input<StatusTag[]>([]);
  /** The last column: the size (library), or the download date (search results). */
  readonly lastCell = input<'size' | 'downloaded'>('size');
  /** Edit beside a suggested title: open the rename box with it. */
  readonly editTitle = output<void>();

  protected readonly kind = computed(() => classifyItemKind(this.video()));
  protected readonly length = computed(() => {
    const seconds = this.video().durationSeconds ?? 0;
    return seconds > 0 ? formatHms(seconds) : '';
  });
  /** The thumbnail's badge: the length without leading zero hours (01:17:39, 48:12). */
  protected readonly badge = computed(() => this.length().replace(/^00:/, ''));
  protected readonly last = computed(() => {
    const video = this.video();
    if (this.lastCell() === 'downloaded') {
      const date = video.downloadDate;
      return date ? isoDate(new Date(date)) : '';
    }
    return video.size ? formatBytes(video.size) : '';
  });
  protected readonly subline = computed(() => rowSubline(this.video()));
  /** The lettered box before the thumbnail: how far along it is (N, T, A, W, D, !). */
  protected readonly stage = computed(() => rowStage(this.video()));

  protected thumbFailed = false;

  protected onEditTitle(event: MouseEvent): void {
    event.stopPropagation(); // the row's click would select it instead
    this.editTitle.emit();
  }

  protected onThumbError(): void {
    this.thumbFailed = true;
  }
}

function isoDate(date: Date): string {
  if (isNaN(date.getTime())) return '';
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
