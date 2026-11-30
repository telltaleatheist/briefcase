import { Injectable, Signal, WritableSignal, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { getApiBase } from '../../core/runtime-url';
import { WebsocketService } from '../../services/websocket.service';
import { WordTimes, loadSnapToWords, saveSnapToWords, wordTimesOf } from './word-snap';

/** What is known of a video's words. */
export type VideoWords =
  | { status: 'loading' }
  | { status: 'ready'; words: WordTimes; fps: number | null }
  /** No word times: `hasTranscript` says whether it has a transcript at all. */
  | { status: 'none'; hasTranscript: boolean; fps: number | null }
  | { status: 'error'; message: string };

interface WordsReply {
  success: boolean;
  hasTranscript: boolean;
  fps: number | null;
  words: Array<[number, number, string]> | null;
}

/** The tasks that write a video's words: a transcription, or an alignment of the transcript it has. */
export const WORD_WRITING_TASKS: ReadonlySet<string> = new Set(['transcribe', 'align-words']);

/** Where "Align Words" is, for the sentence that says how to get word times. */
export const ALIGN_WORDS_HOW = 'right-click the video in the library and choose Align Words';

/**
 * Snap to words: the one toggle Scout and the Cut Room share (remembered), and each video's words
 * as the backend keeps them (GET /database/videos/:id/words), read once per video and again when
 * they change (a transcription or an alignment finished).
 */
@Injectable({ providedIn: 'root' })
export class WordSnapService {
  private http = inject(HttpClient);
  private readonly API_BASE = getApiBase();
  private readonly videos = new Map<string, WritableSignal<VideoWords>>();

  /** Snap to words is on (N, or the magnet button). Off until turned on; remembered. */
  readonly enabled = signal(loadSnapToWords());

  constructor() {
    // A video's words change when a transcription or an alignment of it finishes: read them again
    // if they have been asked for (the toggle and the word marks then follow).
    inject(WebsocketService).onTaskCompleted(event => {
      if (event.videoId && WORD_WRITING_TASKS.has(event.type) && this.videos.has(event.videoId)) {
        void this.load(event.videoId);
      }
    });
  }

  toggle(): void {
    this.enabled.update(on => !on);
    saveSnapToWords(this.enabled());
  }

  /** The video's words, loaded the first time they are asked for. */
  wordsOf(videoId: string): Signal<VideoWords> {
    let entry = this.videos.get(videoId);
    if (!entry) {
      entry = signal<VideoWords>({ status: 'loading' });
      this.videos.set(videoId, entry);
      void this.load(videoId);
    }
    return entry;
  }

  /** Read the video's words again (they changed). */
  async load(videoId: string): Promise<void> {
    let entry = this.videos.get(videoId);
    if (!entry) {
      entry = signal<VideoWords>({ status: 'loading' });
      this.videos.set(videoId, entry);
    }
    try {
      const reply = await firstValueFrom(this.http.get<WordsReply>(`${this.API_BASE}/database/videos/${videoId}/words`));
      const fps = reply.fps && reply.fps > 0 ? reply.fps : null;
      entry.set(reply.words && reply.words.length
        ? { status: 'ready', words: wordTimesOf(reply.words), fps }
        : { status: 'none', hasTranscript: !!reply.hasTranscript, fps });
    } catch (error: any) {
      entry.set({ status: 'error', message: error?.error?.error || error?.message || 'the request failed' });
    }
  }
}

/** The words to snap to, or null when there are none (yet). */
export function readyWords(state: VideoWords | null): WordTimes | null {
  return state?.status === 'ready' ? state.words : null;
}

/** Why snapping to words isn't available for this video, and how to get it; null when it is. */
export function snapUnavailableReason(state: VideoWords | null): string | null {
  if (!state) return 'Open a video to snap to its words.';
  switch (state.status) {
    case 'ready':
      return null;
    case 'loading':
      return "Reading this video's words…";
    case 'none':
      return state.hasTranscript
        ? `This video's transcript has no word timings (it was transcribed before they were kept), so there is nothing to snap to. To get them, ${ALIGN_WORDS_HOW}, or transcribe it again.`
        : 'This video has no transcript, so there are no words to snap to. Transcribe it to get them.';
    case 'error':
      return `This video's words could not be read (${state.message}).`;
  }
}
