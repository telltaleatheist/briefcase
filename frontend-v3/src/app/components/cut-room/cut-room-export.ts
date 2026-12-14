// What the Cut Room's Export sends to the queue: one job per project, each one joined file. Pure.

import { ClipFraming, CutProject, JOIN_SECONDS, ProjectClip, layoutProject, projectJoins, shapeRatio } from './cut-room-model';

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
  /** Keep each project's earlier export and save the new one beside it (default: the new one replaces it). */
  keepPrevious?: boolean;
  /** The project (the Full video one) whose export replaces the video file itself. */
  replaceSourceProjectId?: string;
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

/** A connected clip as the export takes it: where it starts in the FILE (seconds), and its lane. */
export interface ExportOverlay {
  videoId: string;
  startTime: number;
  endTime: number;
  at: number;
  lane: number;
  muteSections?: MuteSpan[];
  framing?: ClipFraming;
}

/**
 * The project's connected clips where they land in the file. The timeline lays storyline clips
 * end to end, but in the file each crossfade overlaps two clips by JOIN_SECONDS: a connected clip
 * keeps its place on its anchor, so it starts that much earlier for every crossfade up to and
 * including the one into its anchor. One that would start past the file's end is left out (the
 * export cuts the rest of one hanging past it off).
 */
export function exportOverlays(project: CutProject, mutesOf: (videoId: string) => readonly MuteSpan[]): ExportOverlay[] {
  const layout = layoutProject(project);
  const fileStart = new Map<string, number>();
  let overlap = 0;
  layout.clips.forEach(p => {
    if (p.joinBefore === 'crossfade') overlap += JOIN_SECONDS;
    fileStart.set(p.clip.id, p.start - overlap);
  });
  const fileLength = layout.duration - overlap;
  const out: ExportOverlay[] = [];
  for (const p of layout.connected) {
    const at = fileStart.get(p.clip.anchorId)! + p.clip.offset;
    if (!(at < fileLength)) continue;
    const mutes = mutesWithin(mutesOf(p.clip.videoId), p.clip);
    out.push({
      videoId: p.clip.videoId, startTime: p.clip.in, endTime: p.clip.out, at: Math.max(0, at), lane: p.lane, ...(mutes.length ? { muteSections: mutes } : {}),
      ...(p.clip.framing ? { framing: { ...p.clip.framing } } : {}),
    });
  }
  return out;
}

/** Why a project can't be exported, or null when it can. */
export function exportProblem(project: CutProject): string | null {
  return project.clips.length ? null : `"${project.name}" is empty: add a highlight to it first.`;
}

/**
 * One queue job per project, in the order given: an export-story of its clips (each from its own
 * video, with that video's mutes) and the joins between them, with its connected clips over them, re-encoded into one file named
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
          return {
            videoId: c.videoId, startTime: c.in, endTime: c.out, ...(mutes.length ? { muteSections: mutes } : {}),
            ...(c.framing ? { framing: { ...c.framing } } : {}),
          };
        }),
        joins: projectJoins(project),
        ...(project.connected.length ? { overlays: exportOverlays(project, ctx.mutesOf) } : {}),
        quality: 'medium',
        ...(ctx.keepPrevious ? { keepPrevious: true } : {}),
        ...(project.shape ? { shape: shapeRatio(project.shape) } : {}),
        ...(ctx.replaceSourceProjectId === project.id ? { replaceSource: true } : {}),
      },
    }],
  }));
}
