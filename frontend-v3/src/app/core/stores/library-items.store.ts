import { Injectable, computed, signal } from '@angular/core';
import { VideoItem } from '../../models/video.model';
import { ItemKind, classifyItemKind } from '../item-kind';

/** How many library items there are of each kind, and in all. */
export type KindCounts = Record<ItemKind | 'all', number>;

/** Count items by kind (the library type filter's taxonomy). */
export function countByKind(items: readonly VideoItem[]): KindCounts {
  const counts: KindCounts = { all: items.length, video: 0, doc: 0, web: 0 };
  for (const item of items) counts[classifyItemKind(item)]++;
  return counts;
}

/**
 * The open library's items, flattened and deduped, as the workspace (library
 * page) last loaded them. The inspector resolves the selection against them;
 * the sidebar and the type filter show their counts.
 */
@Injectable({ providedIn: 'root' })
export class LibraryItemsStore {
  readonly items = signal<VideoItem[]>([]);
  readonly counts = computed(() => countByKind(this.items()));

  set(items: VideoItem[]): void {
    this.items.set(items);
  }

  clear(): void {
    this.items.set([]);
  }
}
