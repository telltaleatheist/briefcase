import { HttpClient } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { getApiBase } from '../runtime-url';
import { classifyItemKind } from '../item-kind';
import { HighlightRow, HighlightSummary, summarizeHighlights } from '../highlight-categories';
import { keptSpans, parseCutRoomState } from '../../components/cut-room/cut-room-model';
import { InspectorStore } from './inspector.store';

export type HighlightsView =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; summary: HighlightSummary; /** Highlights kept in the Cut Room. */ kept: number };

/**
 * The single selected video's highlights for the inspector: how many are
 * confirmed, by category, and how many the Cut Room keeps. Read when the
 * selection changes to an analyzed video; null for anything else.
 */
@Injectable({ providedIn: 'root' })
export class InspectorHighlightsStore {
  private readonly http = inject(HttpClient);
  private readonly inspector = inject(InspectorStore);
  private readonly apiBase = getApiBase();

  private readonly target = computed(() => {
    const item = this.inspector.singleItem();
    return item && classifyItemKind(item) === 'video' && (item.hasAnalysis || (item.highlightCount ?? 0) > 0) ? item.id : null;
  });
  private readonly retries = signal(0);
  readonly view = signal<HighlightsView | null>(null);

  constructor() {
    effect(onCleanup => {
      this.retries();
      const id = this.target();
      if (!id) {
        this.view.set(null);
        return;
      }
      let live = true;
      onCleanup(() => (live = false));
      this.view.set({ state: 'loading' });
      void this.read(id).then(view => {
        if (live) this.view.set(view);
      });
    }, { allowSignalWrites: true });
  }

  retry(): void {
    this.retries.update(n => n + 1);
  }

  private async read(videoId: string): Promise<HighlightsView> {
    const base = `${this.apiBase}/database/videos/${encodeURIComponent(videoId)}`;
    try {
      const [sections, room] = await Promise.all([
        firstValueFrom(this.http.get<{ sections?: HighlightRow[] }>(`${base}/sections`)),
        firstValueFrom(this.http.get<{ success: boolean; state?: unknown; error?: string }>(`${base}/cut-room`)),
      ]);
      if (!room.success) throw new Error(room.error || "Couldn't read the Cut Room");
      const kept = new Set(keptSpans(parseCutRoomState(room.state)).map(s => s.id)).size;
      return { state: 'ready', summary: summarizeHighlights(sections.sections ?? []), kept };
    } catch (error) {
      const message = (error as { error?: { error?: string }; message?: string })?.error?.error
        ?? (error as Error)?.message ?? 'the request failed';
      return { state: 'error', message: `Couldn't read the highlights: ${message}` };
    }
  }
}
