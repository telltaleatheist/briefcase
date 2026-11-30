import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { getApiBase } from '../../core/runtime-url';
import { CutRoomState, EMPTY_CUT_ROOM, parseCutRoomState } from './cut-room-model';

/** How long after the last edit a video's Cut Room is saved. */
const SAVE_DELAY_MS = 400;

interface Entry {
  state: CutRoomState;
  /** The library the Cut Room was read from; every save goes back to it, whatever is open by then. */
  libraryId: string | null;
  loaded: boolean;
  /** Edited since the last save started. */
  dirty: boolean;
  saving: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Each video's Cut Room (its timeline: order, trims, merged groups, names, joins; and its Files), read from the video's
 * library when Scout opens it and saved back on every change, a moment after the last one.
 *
 * A save names the library the Cut Room was read from, and the backend writes it there even if
 * another library has been opened since (the library database is one shared connection that
 * follows a switch). Saves of one video never overlap: an edit made while one is on its way is
 * saved after it lands.
 */
@Injectable({ providedIn: 'root' })
export class CutRoomService {
  private http = inject(HttpClient);
  private readonly API_BASE = getApiBase();

  private readonly entries = new Map<string, Entry>();
  /** Bumped on every change, so views of stateOf/isLoaded update. */
  private readonly revision = signal(0);

  /** The last save that failed, for the editor's error line; cleared by the next good save. */
  readonly saveError = signal<string | null>(null);

  stateOf(videoId: string | null | undefined): CutRoomState {
    this.revision();
    return (videoId && this.entries.get(videoId)?.state) || EMPTY_CUT_ROOM;
  }

  /** The library a video's Cut Room was read from (where its saves and exports go). */
  libraryOf(videoId: string | null | undefined): string | null {
    return (videoId && this.entries.get(videoId)?.libraryId) || null;
  }

  isLoaded(videoId: string | null | undefined): boolean {
    this.revision();
    return !!videoId && !!this.entries.get(videoId)?.loaded;
  }

  /** Read a video's Cut Room, once per video per session (later opens use what is in memory). */
  async load(videoId: string): Promise<void> {
    if (this.entries.has(videoId)) return;
    const entry: Entry = { state: EMPTY_CUT_ROOM, libraryId: null, loaded: false, dirty: false, saving: false };
    this.entries.set(videoId, entry);
    try {
      const res = await firstValueFrom(this.http.get<{ success: boolean; libraryId?: string; state?: unknown; error?: string }>(
        `${this.API_BASE}/database/videos/${encodeURIComponent(videoId)}/cut-room`,
      ));
      if (!res.success) throw new Error(res.error || 'Could not read the Cut Room');
      entry.libraryId = res.libraryId ?? null;
      entry.state = parseCutRoomState(res.state);
      entry.loaded = true;
    } catch (error) {
      // Not loaded: forget it so the next open tries again, and keep the timeline locked meanwhile.
      this.entries.delete(videoId);
      this.saveError.set(`Couldn't read this video's Cut Room: ${describe(error)}`);
    } finally {
      this.bump();
    }
  }

  /** Replace a video's Cut Room and save it shortly. Ignored until the video's Cut Room has loaded. */
  set(videoId: string, state: CutRoomState): void {
    const entry = this.entries.get(videoId);
    if (!entry?.loaded || entry.state === state) return;
    entry.state = state;
    entry.dirty = true;
    this.bump();
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void this.save(videoId), SAVE_DELAY_MS);
  }

  /** Save now whatever is waiting (closing a tab, leaving Scout). */
  flush(videoId: string): Promise<void> {
    const entry = this.entries.get(videoId);
    if (!entry) return Promise.resolve();
    clearTimeout(entry.timer);
    return this.save(videoId);
  }

  /** Save every video with unsaved changes. */
  flushAll(): Promise<void> {
    return Promise.all([...this.entries.keys()].map(id => this.flush(id))).then(() => undefined);
  }

  private async save(videoId: string): Promise<void> {
    const entry = this.entries.get(videoId);
    if (!entry || !entry.dirty || !entry.libraryId) return;
    if (entry.saving) return; // the save on its way calls back here when it lands
    entry.saving = true;
    entry.dirty = false;
    const state = entry.state;
    try {
      const res = await firstValueFrom(this.http.put<{ success: boolean; error?: string }>(
        `${this.API_BASE}/database/videos/${encodeURIComponent(videoId)}/cut-room`,
        { libraryId: entry.libraryId, state },
      ));
      if (!res.success) throw new Error(res.error || 'Save failed');
      this.saveError.set(null);
    } catch (error) {
      // Still unsaved: the next edit (or flush) tries again.
      entry.dirty = true;
      this.saveError.set(`Couldn't save the Cut Room: ${describe(error)}`);
    } finally {
      entry.saving = false;
      if (entry.dirty && entry.state !== state) void this.save(videoId);
    }
  }

  private bump(): void {
    this.revision.update(n => n + 1);
  }
}

function describe(error: unknown): string {
  const e = error as { error?: { error?: string; message?: string }; message?: string } | null;
  return e?.error?.error || e?.error?.message || e?.message || 'unknown error';
}
