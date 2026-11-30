// What the Cut Room's Export sends to the queue: one job per Files row. Pure.

import { CutFile } from './cut-room-model';

export interface MuteSpan {
  startSeconds: number;
  endSeconds: number;
}

export interface CutRoomExportContext {
  videoId: string;
  /**
   * The library the Cut Room was read from: the jobs run there even if another library is open
   * by the time they start. (The video's file is found by its id, where the library says it is.)
   */
  libraryId: string;
  /** The video's mute sections (source seconds): each file is silenced where it overlaps one. */
  muteSections: readonly MuteSpan[];
}

/** A job for POST /queue/jobs/bulk. */
export interface QueueJobRequest {
  videoId: string;
  libraryId: string;
  displayName: string;
  tasks: Array<{ type: 'export-clip' | 'export-story'; options: Record<string, unknown> }>;
}

/** The mute sections that overlap any of the spans (source seconds). */
export function mutesWithin(mutes: readonly MuteSpan[], spans: ReadonlyArray<{ in: number; out: number }>): MuteSpan[] {
  return mutes
    .filter(m => spans.some(s => m.endSeconds > s.in && m.startSeconds < s.out))
    .map(m => ({ startSeconds: m.startSeconds, endSeconds: m.endSeconds }));
}

/**
 * One queue job per file, in the Files list's order. A loose clip is today's export-clip with its
 * trimmed range: a stream copy, unless it overlaps a mute section (silencing needs a re-encode).
 * A story is an export-story, re-encoded with its joins. Both land where the export dialog's
 * clips do (no custom folder), named after the file: the clip's text or the story's name.
 */
export function buildExportJobs(files: readonly CutFile[], ctx: CutRoomExportContext): QueueJobRequest[] {
  return files.map(file => {
    const mutes = mutesWithin(ctx.muteSections, file.clips);
    const muteSections = mutes.length ? mutes : undefined;
    if (file.kind === 'clip') {
      const clip = file.clips[0];
      return {
        videoId: ctx.videoId,
        libraryId: ctx.libraryId,
        displayName: file.name,
        tasks: [{
          type: 'export-clip' as const,
          options: {
            videoId: ctx.videoId,
            startTime: clip.in,
            endTime: clip.out,
            title: clip.text,
            description: clip.text,
            category: clip.category,
            reEncode: !!muteSections,
            quality: muteSections ? 'medium' : undefined,
            muteSections,
          },
        }],
      };
    }
    return {
      videoId: ctx.videoId,
      libraryId: ctx.libraryId,
      displayName: file.name,
      tasks: [{
        type: 'export-story' as const,
        options: {
          videoId: ctx.videoId,
          name: file.name,
          category: file.clips[0]?.category,
          pieces: file.clips.map(c => ({ startTime: c.in, endTime: c.out })),
          joins: [...file.joins],
          muteSections,
          quality: 'medium',
        },
      }],
    };
  });
}
