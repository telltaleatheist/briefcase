import { HttpClient } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { getApiBase } from '../runtime-url';
import { classifyItemKind } from '../item-kind';
import { HistoryRow, ProcessHistory, historyRows } from '../process-history';
import { InspectorStore } from './inspector.store';

export type ProcessHistoryView =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; rows: HistoryRow[] };

/**
 * The single selected video's Process history for the inspector: the steps it
 * has had, with what did them and when (GET /database/videos/:id/process-history).
 * Read again whenever one of its steps lands (the library row's flags change),
 * so a finished transcription shows up without reselecting.
 */
@Injectable({ providedIn: 'root' })
export class ProcessHistoryStore {
  private readonly http = inject(HttpClient);
  private readonly inspector = inject(InspectorStore);
  private readonly apiBase = getApiBase();

  /** The video, and what its row says has been done: a change re-reads the history. */
  private readonly target = computed(() => {
    const item = this.inspector.singleItem();
    if (!item || classifyItemKind(item) !== 'video') return null;
    return [item.id, item.hasTranscript, item.hasWords, item.hasAnalysis, item.audioNormalized, item.aspectRatioFixed, item.highlightCount].join('|');
  }, { equal: (a, b) => a === b });
  private readonly retries = signal(0);
  readonly view = signal<ProcessHistoryView | null>(null);

  constructor() {
    effect(onCleanup => {
      this.retries();
      const key = this.target();
      if (!key) {
        this.view.set(null);
        return;
      }
      const id = key.split('|')[0];
      let live = true;
      onCleanup(() => (live = false));
      // Untracked: the effect writes the view, so reading it tracked would loop
      // (each answer would start the next request).
      if (untracked(this.view)?.state !== 'ready') this.view.set({ state: 'loading' });
      void this.read(id).then(view => {
        if (live) this.view.set(view);
      });
    }, { allowSignalWrites: true });
  }

  retry(): void {
    this.retries.update(n => n + 1);
  }

  private async read(videoId: string): Promise<ProcessHistoryView> {
    try {
      const response = await firstValueFrom(
        this.http.get<{ success: boolean; history?: ProcessHistory; error?: string }>(
          `${this.apiBase}/database/videos/${encodeURIComponent(videoId)}/process-history`,
        ),
      );
      if (!response.success || !response.history) throw new Error(response.error || 'no history came back');
      return { state: 'ready', rows: historyRows(response.history) };
    } catch (error) {
      const message = (error as { error?: { error?: string }; message?: string })?.error?.error
        ?? (error as Error)?.message ?? 'the request failed';
      return { state: 'error', message: `Couldn't read what has been done: ${message}` };
    }
  }
}
