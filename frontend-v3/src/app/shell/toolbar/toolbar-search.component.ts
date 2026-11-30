import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, untracked, viewChild } from '@angular/core';
import { LibrarySearchStore } from '../../core/stores/library-search.store';
import { UiIconComponent } from '../../ui';

const SEARCH_TIPS = `Search tips:
• Words: all must be in the title; spaces and punctuation are ignored (pastor props finds pastorswithprops)
• A repeated word must be there that many times (strike and strike)
• Exact phrase: "strike and strike" must be there in that order, run together
• Exclude: -unwanted
• Either: word1 OR word2
• The closest matches come first, newest upload first; click a column header to sort by it
• Deep: also what is said in the transcripts`;

/**
 * The titlebar's search field: one field for the library search, over the
 * titles and, with Deep on, what is said in the transcripts. ⌘F focuses it,
 * Escape clears it. Reads and writes LibrarySearchStore; the workspace runs
 * the search.
 */
@Component({
  selector: 'app-toolbar-search',
  standalone: true,
  imports: [UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:keydown)': 'onDocumentKeydown($event)',
  },
  template: `
    <div class="search" [class.has-query]="store.query()">
      <ui-icon name="search" [size]="14" />
      <input
        #field
        type="search"
        class="field"
        [value]="store.query()"
        [placeholder]="store.deep() ? 'Search titles and what\\'s said' : 'Search titles'"
        [attr.aria-label]="store.deep() ? 'Search titles and what is said' : 'Search titles'"
        [title]="tips"
        (input)="onInput($event)"
        (keydown.escape)="onEscape()" />
      @if (store.query()) {
        <button type="button" class="clear" aria-label="Clear search" (click)="clear()">
          <ui-icon name="close" [size]="12" />
        </button>
      }
      <button
        type="button"
        class="deep"
        [class.on]="store.deep()"
        [attr.aria-pressed]="store.deep()"
        title="Deep search: also search what is said in the transcripts (the words, and moments that mean what you typed). Title matches still come first."
        (click)="store.setDeep(!store.deep())">Deep</button>
      <span class="kbd" aria-hidden="true">⌘F</span>
    </div>
  `,
  styles: [`
    :host { display: block; width: 320px; min-width: 160px; flex: 0 1 320px; }

    .search {
      height: var(--control-height);
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 0 4px 0 10px;
      border-radius: var(--radius-lg);
      background: var(--surface-well);
      border: 1px solid var(--hairline-strong);
      color: var(--ink-faint);

      &:focus-within { border-color: var(--selection-ring); }
    }

    .field {
      flex: 1;
      min-width: 0;
      height: 100%;
      border: 0;
      outline: 0;
      background: transparent;
      color: var(--ink);
      font: inherit;
      font-size: var(--text-md);

      &::placeholder { color: var(--ink-faint); }
      &::-webkit-search-cancel-button { display: none; }
    }

    .clear {
      display: grid;
      place-items: center;
      width: 18px;
      height: 18px;
      border: 0;
      border-radius: 50%;
      background: var(--surface-raised);
      color: var(--ink-dim);
      &:hover { color: var(--ink); }
    }

    .deep {
      height: 20px;
      padding: 0 6px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--hairline-strong);
      background: transparent;
      color: var(--ink-faint);
      font: inherit;
      font-size: var(--text-xs);
      font-weight: 600;

      &:hover { color: var(--ink); }
      &.on { color: var(--accent-ink); border-color: var(--tag-highlight-line); background: var(--accent-faint); }
      &:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    }

    .kbd {
      font-family: var(--font-mono);
      font-size: var(--text-xs);
      color: var(--ink-faint);
      border: 1px solid var(--hairline-strong);
      border-radius: var(--radius-sm);
      padding: 0 4px;
      margin-right: 4px;
    }

    .has-query .kbd { display: none; }
  `],
})
export class ToolbarSearchComponent {
  protected readonly store = inject(LibrarySearchStore);
  protected readonly tips = SEARCH_TIPS;
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');

  constructor() {
    let first = true;
    effect(() => {
      this.store.focusRequests();
      if (first) {
        first = false;
        return;
      }
      untracked(() => {
        const input = this.field().nativeElement;
        input.focus();
        input.select();
      });
    });
  }

  onInput(event: Event): void {
    this.store.setQuery((event.target as HTMLInputElement).value);
  }

  onEscape(): void {
    if (this.store.query()) {
      this.store.clear();
    } else {
      this.field().nativeElement.blur();
    }
  }

  clear(): void {
    this.store.clear();
    this.field().nativeElement.focus();
  }

  /** ⌘F / Ctrl+F: focus the field (and select what is in it). */
  onDocumentKeydown(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      this.store.requestFocus();
    }
  }
}
