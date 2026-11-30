import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { getApiBase } from '../../core/runtime-url';
import { ErrorSurface } from '../../core/error-surface.service';
import { CutRoomState, EMPTY_CUT_ROOM, parseCutRoomState, toStored } from './cut-room-model';

/** How long after the last edit a video's Cut Room is saved. */
const SAVE_DELAY_MS = 400;

/** Where a video's Cut Room stands against the library: what the toolbar's "saved" says. */
export type SaveStatus = 'saved' | 'saving' | 'unsaved' | 'failed';

interface Entry {
  state: CutRoomState;
  /** The library the Cut Room was read from; every save goes back to it, whatever is open by then. */
  libraryId: string | null;
  loaded: boolean;
  /** Edited since the last save started. */
  dirty: boolean;
  saving: boolean;
  /** The last save failed (cleared by the next good one). */
  failed: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Each video's Cut Room (its projects, the one open, the videos it imports highlights from, and
 * what was last exported), read from the video's library when Scout opens it and saved as you go:
 * every change is written a moment after the last one, whole.
 *
 * A save names the library the Cut Room was read from, and the backend writes it there even if
 * another library has been opened since (the library database is one shared connection that
 * follows a switch). Saves of one video never overlap: an edit made while one is on its way is
 * saved after it lands. A save that fails says so (error surface) and the status stays "failed"
 * until one succeeds: nothing claims "saved" that wasn't.
 */
@Injectable({ providedIn: 'root' })
export class CutRoomService {
  private http = inject(HttpClient);
  private errors = inject(ErrorSurface);
  private readonly API_BASE = getApiBase();

  private readonly entries = new Map<string, Entry>();
  /** Bumped on every change, so views of stateOf/isLoaded/statusOf update. */
  private readonly revision = signal(0);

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

  /** Whether the video's Cut Room is in the library as it is now. */
  statusOf(videoId: string | null | undefined): SaveStatus {
    this.revision();
    const e = videoId ? this.entries.get(videoId) : undefined;
    if (!e?.loaded) return 'saved';
    if (e.failed) return 'failed';
    if (e.saving) return 'saving';
    return e.dirty ? 'unsaved' : 'saved';
  }

  /** Read a video's Cut Room, once per video per session (later opens use what is in memory). */
  async load(videoId: string): Promise<void> {
    if (this.entries.has(videoId)) return;
    const entry: Entry = { state: EMPTY_CUT_ROOM, libraryId: null, loaded: false, dirty: false, saving: false, failed: false };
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
      // Not loaded: forget it so the next open tries again, and keep the Cut Room locked meanwhile.
      this.entries.delete(videoId);
      this.errors.surfaceError("Couldn't read this video's Cut Room", error);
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

  /**
   * The file a project's last export made, from the library the Cut Room was read from: null
   * when no export of it has finished yet. Throws when it can't be read.
   */
  async exportedFile(videoId: string, projectId: string): Promise<string | null> {
    const libraryId = this.libraryOf(videoId);
    if (!libraryId) throw new Error("this video's Cut Room hasn't been read");
    const res = await firstValueFrom(this.http.get<{ success: boolean; path?: string | null; error?: string }>(
      `${this.API_BASE}/database/videos/${encodeURIComponent(videoId)}/cut-room/projects/${encodeURIComponent(projectId)}/export`,
      { params: { libraryId } },
    ));
    if (!res.success) throw new Error(res.error || 'Could not read the export');
    return res.path ?? null;
  }

  private async save(videoId: string): Promise<void> {
    const entry = this.entries.get(videoId);
    if (!entry || !entry.dirty || !entry.libraryId) return;
    if (entry.saving) return; // the save on its way calls back here when it lands
    entry.saving = true;
    entry.dirty = false;
    this.bump();
    const state = entry.state;
    try {
      const res = await firstValueFrom(this.http.put<{ success: boolean; error?: string }>(
        `${this.API_BASE}/database/videos/${encodeURIComponent(videoId)}/cut-room`,
        { libraryId: entry.libraryId, state: toStored(state) },
      ));
      if (!res.success) throw new Error(res.error || 'Save failed');
      entry.failed = false;
    } catch (error) {
      // Still unsaved: the next edit (or flush) tries again.
      entry.dirty = true;
      entry.failed = true;
      this.errors.surfaceError("Couldn't save the Cut Room", error);
    } finally {
      entry.saving = false;
      this.bump();
      if (entry.dirty && entry.state !== state) void this.save(videoId);
    }
  }

  private bump(): void {
    this.revision.update(n => n + 1);
  }
}
