import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { UiIconComponent } from '../../ui';

/** The volume a library lives on, from its path (/Volumes/Callisto/… → Callisto), or '' for the startup disk. */
export function libraryVolume(path: string): string {
  const match = /^\/Volumes\/([^/]+)/.exec(path) ?? /^([A-Za-z]):[\\/]/.exec(path);
  if (!match) return '';
  return match[1].length === 1 ? `${match[1].toUpperCase()}:` : match[1];
}

/**
 * The library switcher at the top of the sidebar: the open library's name,
 * how many items it holds and the volume it is on. Clicking it opens
 * Settings › Libraries (the shell routes `manage`).
 */
@Component({
  selector: 'app-library-switcher',
  standalone: true,
  imports: [UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="switcher" (click)="manage.emit()" title="Switch or manage libraries">
      <span class="logo"><ui-icon name="library" [size]="14" /></span>
      <span class="text">
        <span class="name">{{ libraryName() || 'No library' }}</span>
        @if (detail()) {
          <span class="detail">{{ detail() }}</span>
        }
      </span>
      <ui-icon class="chevron" name="chevron-down" [size]="14" />
    </button>
  `,
  styles: [`
    :host { display: block; margin-bottom: 8px; }

    .switcher {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 8px;
      border-radius: var(--radius-lg);
      border: 0;
      background: transparent;
      color: var(--ink);
      font: inherit;
      text-align: left;
      cursor: default;

      &:hover { background: var(--surface-hover); }
      &:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    }

    .logo {
      display: grid;
      place-items: center;
      width: 28px;
      height: 28px;
      border-radius: var(--radius-lg);
      background: var(--accent);
      color: var(--ink-on-accent);
      flex: none;
    }

    .text { flex: 1; min-width: 0; display: flex; flex-direction: column; }

    .name, .detail { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .name { font-size: 13px; font-weight: 600; }
    .detail { font-size: 11px; color: var(--ink-faint); }

    .chevron { color: var(--ink-faint); }
  `]
})
export class LibrarySwitcherComponent {
  readonly libraryName = input('');
  /** How many items the open library holds (null while unknown). */
  readonly itemCount = input<number | null>(null);
  readonly volume = input('');
  readonly manage = output<void>();

  protected readonly detail = computed(() => {
    const count = this.itemCount();
    const parts = count === null ? [] : [`${count.toLocaleString()} ${count === 1 ? 'item' : 'items'}`];
    if (this.volume()) parts.push(this.volume());
    return parts.join(' · ');
  });
}
