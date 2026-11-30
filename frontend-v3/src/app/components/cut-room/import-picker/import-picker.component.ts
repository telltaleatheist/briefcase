import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, input, output, signal, viewChild } from '@angular/core';
import { formatHms } from '../../../core/format';
import { UiIconComponent } from '../../../ui/icon/ui-icon.component';
import { PickableVideo } from '../cut-room-sources.service';

/** What the picker lists: still reading, the videos, or why it couldn't. */
export type PickerList = { status: 'loading' } | { status: 'ready'; videos: PickableVideo[] } | { status: 'error'; message: string };

/** The videos a search leaves: every word in the title, any order, any case. */
export function matchVideos(videos: readonly PickableVideo[], search: string, exclude: ReadonlySet<string>): PickableVideo[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return videos.filter(v => !exclude.has(v.id) && words.every(w => v.title.toLowerCase().includes(w)));
}

/**
 * Import from another video…: a searchable list of the library's videos that have highlights,
 * each with how many and how long it is. Picking one lists its highlights in the Cut Room.
 * Presentational: shown in a CDK overlay by the Cut Room.
 */
@Component({
  selector: 'app-import-picker',
  standalone: true,
  imports: [UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'dialog', 'aria-label': 'Import highlights from another video', '(keydown)': 'onKeydown($event)' },
  template: `
    <div class="head">Import highlights from another video</div>
    <label class="search">
      <ui-icon name="search" [size]="14" />
      <input #search type="search" placeholder="Search the library" aria-label="Search the library"
             [value]="query()" (input)="query.set($any($event.target).value); active.set(0)" />
    </label>
    <div class="list" role="listbox">
      @switch (list().status) {
        @case ('loading') {
          <p class="note">Reading the library…</p>
        }
        @case ('error') {
          <p class="note bad">Couldn't read the library: {{ errorMessage() }}</p>
        }
        @default {
          @for (v of shown(); track v.id; let i = $index) {
            <button type="button" class="video" role="option" [class.active]="active() === i" [attr.aria-selected]="active() === i"
                    [title]="v.title" (mouseenter)="active.set(i)" (click)="pick.emit(v.id)">
              <span class="title">{{ v.title }}</span>
              <span class="meta">{{ v.highlights }} highlight{{ v.highlights === 1 ? '' : 's' }} · <span class="tc">{{ formatHms(v.duration) }}</span></span>
            </button>
          } @empty {
            <p class="note">{{ query().trim() ? 'No video with highlights matches that.' : 'No other video in this library has highlights yet.' }}</p>
          }
        }
      }
    </div>
  `,
  styleUrls: ['./import-picker.component.scss'],
})
export class ImportPickerComponent {
  readonly list = input.required<PickerList>();
  /** Videos not to offer: the Cut Room's own and those already imported. */
  readonly exclude = input<ReadonlySet<string>>(new Set());

  readonly pick = output<string>();
  readonly close = output<void>();

  readonly query = signal('');
  readonly active = signal(0);
  readonly shown = computed(() => {
    const list = this.list();
    return list.status === 'ready' ? matchVideos(list.videos, this.query(), this.exclude()) : [];
  });
  readonly errorMessage = computed(() => {
    const list = this.list();
    return list.status === 'error' ? list.message : '';
  });

  private readonly searchRef = viewChild<ElementRef<HTMLInputElement>>('search');
  readonly formatHms = formatHms;

  constructor() {
    afterNextRender(() => this.searchRef()?.nativeElement.focus());
  }

  onKeydown(ev: KeyboardEvent): void {
    const n = this.shown().length;
    if (ev.key === 'Escape') this.close.emit();
    else if (ev.key === 'ArrowDown' && n) this.active.set((this.active() + 1) % n);
    else if (ev.key === 'ArrowUp' && n) this.active.set((this.active() - 1 + n) % n);
    else if (ev.key === 'Enter' && n) this.pick.emit(this.shown()[Math.min(this.active(), n - 1)].id);
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  }
}
