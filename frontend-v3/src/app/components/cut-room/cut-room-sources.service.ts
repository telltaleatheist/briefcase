import { Injectable, Signal, WritableSignal, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { getApiBase } from '../../core/runtime-url';
import { LibraryService } from '../../services/library.service';
import { VideoItem } from '../../models/video.model';
import { VideoWaveform } from '../fcp-look/video-waveform';
import { MuteSpan } from './cut-room-export';

/** A highlight of another video, as its sections endpoint gives it (coloured by the room). */
export interface SourceHighlight {
  id: string;
  startTime: number;
  endTime: number;
  description: string;
  category: string;
  source: 'ai' | 'user';
  verdict: 'flag' | 'skip' | null;
  nliScore: number | null;
}

/** What the Cut Room knows of another video it draws clips from. */
export type SourceInfo =
  | { status: 'loading' }
  | { status: 'ready'; title: string; duration: number; highlights: SourceHighlight[]; mutes: MuteSpan[] }
  | { status: 'error'; message: string };

/** A library video the import picker offers. */
export interface PickableVideo {
  id: string;
  title: string;
  duration: number;
  highlights: number;
}

/**
 * The other videos a Cut Room draws on (imported highlights, clips from them in projects): each
 * one's title, length, highlights and mute sections, read once per session, and its waveform,
 * made the first time a timeline draws one of its clips. Also the library list the import picker
 * offers. Read from the open library, as Scout reads the video it opens.
 */
@Injectable({ providedIn: 'root' })
export class CutRoomSourcesService {
  private http = inject(HttpClient);
  private library = inject(LibraryService);
  private readonly API_BASE = getApiBase();
  private readonly infos = new Map<string, WritableSignal<SourceInfo>>();
  private readonly waves = new Map<string, VideoWaveform>();

  /** A video's title, length, highlights and mutes, read the first time they are asked for. */
  infoOf(videoId: string): Signal<SourceInfo> {
    let entry = this.infos.get(videoId);
    if (!entry) {
      entry = signal<SourceInfo>({ status: 'loading' });
      this.infos.set(videoId, entry);
      void this.load(videoId, entry);
    }
    return entry;
  }

  /** Read a video's highlights again (they were edited in Scout since). */
  reload(videoId: string): void {
    const entry = this.infos.get(videoId);
    if (entry) void this.load(videoId, entry);
  }

  /** The video's waveform, made (and streamed) the first time it is asked for. */
  waveformOf(videoId: string): VideoWaveform {
    let wave = this.waves.get(videoId);
    if (!wave) {
      wave = new VideoWaveform(`${this.API_BASE}/database/videos/${encodeURIComponent(videoId)}/waveform`);
      this.waves.set(videoId, wave);
    }
    return wave;
  }

  /** Where a video streams from. */
  streamUrl(videoId: string): string {
    return `${this.API_BASE}/database/videos/${encodeURIComponent(videoId)}/stream`;
  }

  /** The library's videos that have highlights, for the import picker. Throws when the list can't be read. */
  async pickableVideos(): Promise<PickableVideo[]> {
    const res = await firstValueFrom(this.library.loadVideos());
    if (!res.success) throw new Error('the library list could not be read');
    return (res.data ?? [])
      .filter((v: VideoItem) => (v.highlightCount ?? 0) > 0)
      .map((v: VideoItem) => ({ id: v.id, title: v.name, duration: v.durationSeconds ?? 0, highlights: v.highlightCount ?? 0 }));
  }

  private async load(videoId: string, entry: WritableSignal<SourceInfo>): Promise<void> {
    try {
      const id = encodeURIComponent(videoId);
      const [video, sections, mutes] = await Promise.all([
        firstValueFrom(this.library.getVideo(videoId)),
        firstValueFrom(this.http.get<{ sections?: any[] }>(`${this.API_BASE}/database/videos/${id}/sections`)),
        firstValueFrom(this.library.getMuteSections(videoId)),
      ]);
      if (!video.success || !video.data) throw new Error('the video is not in the library');
      if (!mutes.success) throw new Error('its mute sections could not be read');
      entry.set({
        status: 'ready',
        title: video.data.name,
        duration: video.data.durationSeconds ?? 0,
        highlights: (sections.sections ?? []).map(toHighlight),
        mutes: (mutes.data ?? []).map(m => ({ startSeconds: m.startSeconds, endSeconds: m.endSeconds })),
      });
    } catch (error: any) {
      entry.set({ status: 'error', message: error?.error?.error || error?.message || 'the request failed' });
    }
  }
}

function toHighlight(row: any, index: number): SourceHighlight {
  const start = Number(row.start_seconds) || 0;
  return {
    id: row.id || `section-${index}`,
    startTime: start,
    endTime: Number(row.end_seconds) || start + 10,
    description: row.description || row.content || row.title || '',
    category: row.category || 'marker',
    source: row.source === 'user' ? 'user' : 'ai',
    verdict: row.verdict ?? null,
    nliScore: typeof row.nli_score === 'number' ? row.nli_score : null,
  };
}
