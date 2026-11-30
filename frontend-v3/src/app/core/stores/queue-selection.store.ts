import { Injectable, computed, signal } from '@angular/core';

/**
 * The jobs selected on the queue page, by job id (any state). The inspector
 * shows them: a waiting job's recipe and trim to edit, any other job's track
 * and what can be done with it. The library's SelectionStore stays untouched.
 *
 * The queue page is the writer; it drops ids whose job has left the queue and
 * clears the selection when it closes.
 */
@Injectable({ providedIn: 'root' })
export class QueueSelectionStore {
  /** Selected job ids. */
  selectedJobIds = signal<Set<string>>(new Set());

  count = computed(() => this.selectedJobIds().size);
  hasSelection = computed(() => this.count() > 0);
  firstId = computed(() => (this.count() > 0 ? [...this.selectedJobIds()][0] : null));

  set(ids: Iterable<string>): void {
    this.selectedJobIds.set(new Set(ids));
  }

  clear(): void {
    this.selectedJobIds.set(new Set());
  }
}
