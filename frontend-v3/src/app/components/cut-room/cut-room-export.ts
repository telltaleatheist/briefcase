// What the Cut Room's Export sends to the queue: one job per project, each one joined file. Pure.

import { CutProject, ProjectClip, projectJoins } from './cut-room-model';

export interface MuteSpan {
  startSeconds: number;
  endSeconds: number;
}

export interface CutRoomExportContext {
  /** The video whose Cut Room the projects are in: each file is imported as its clip. */
  videoId: string;
  /**
   * The library the Cut Room was read from: the jobs run there even if another library is open
   * by the time they start. (Each clip's video is found by its id, where the library says it is.)
   */
  libraryId: string;
  /** A video's mute sections (source seconds): each clip is silenced where it overlaps one of its video's. */
  mutesOf: (videoId: string) => readonly MuteSpan[];
}

/** A job for POST /queue/jobs/bulk. */
export interface QueueJobRequest {
  videoId: string;
  libraryId: string;
  displayName: string;
  tasks: Array<{ type: 'export-story'; options: Record<string, unknown> }>;
}

/** The mute sections that overlap a clip (source seconds). */
export function mutesWithin(mutes: readonly MuteSpan[], clip: Pick<ProjectClip, 'in' | 'out'>): MuteSpan[] {
  return mutes
    .filter(m => m.endSeconds > clip.in && m.startSeconds < clip.out)
    .map(m => ({ startSeconds: m.startSeconds, endSeconds: m.endSeconds }));
}

/** Why a project can't be exported, or null when it can. */
export function exportProblem(project: CutProject): string | null {
  return project.clips.length ? null : `"${project.name}" is empty: add a highlight to it first.`;
}

/**
 * One queue job per project, in the order given: an export-story of its clips (each from its own
 * video, with that video's mutes) and the joins between them, re-encoded into one file named
 * after the project, landing where the export dialog's clips do. Empty projects are left out.
 */
export function buildExportJobs(projects: readonly CutProject[], ctx: CutRoomExportContext): QueueJobRequest[] {
  return projects.filter(p => !exportProblem(p)).map(project => ({
    videoId: ctx.videoId,
    libraryId: ctx.libraryId,
    displayName: project.name,
    tasks: [{
      type: 'export-story' as const,
      options: {
        videoId: ctx.videoId,
        projectId: project.id,
        name: project.name,
        category: project.clips[0].category,
        pieces: project.clips.map(c => {
          const mutes = mutesWithin(ctx.mutesOf(c.videoId), c);
          return { videoId: c.videoId, startTime: c.in, endTime: c.out, ...(mutes.length ? { muteSections: mutes } : {}) };
        }),
        joins: projectJoins(project),
        quality: 'medium',
      },
    }],
  }));
}
