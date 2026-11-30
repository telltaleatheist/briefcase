import { Injectable, signal } from '@angular/core';
import { readDeepSearch, rememberDeepSearch } from '../../services/library-filter.service';

/**
 * The library search as the titlebar's search field holds it: what is typed,
 * and whether Deep search (what is said in the transcripts, as well as the
 * titles) is on. The field writes here; the workspace (library page) reads it
 * and runs the search, layering its Filters on top.
 *
 * `focusRequests` is bumped by ⌘F so the field can take focus wherever it is.
 */
@Injectable({ providedIn: 'root' })
export class LibrarySearchStore {
  /** The query as typed (the workspace trims and debounces it). */
  readonly query = signal('');
  /** Deep search: titles and what is said. Remembered across launches. */
  readonly deep = signal(readDeepSearch());
  readonly focusRequests = signal(0);

  setQuery(query: string): void {
    this.query.set(query);
  }

  clear(): void {
    this.query.set('');
  }

  setDeep(on: boolean): void {
    this.deep.set(on);
    rememberDeepSearch(on);
  }

  requestFocus(): void {
    this.focusRequests.update(n => n + 1);
  }
}
