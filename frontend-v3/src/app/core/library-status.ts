import { VideoItem } from '../models/video.model';
import { QueueJob } from '../models/queue-job.model';
import { taskTypeLabel } from '../models/task.model';
import { classifyItemKind } from './item-kind';

/** A video's job in the queue, as its library row shows it. */
export type RowJob =
  | { state: 'running'; label: string; /** 0–1, or null while it cannot be measured. */ progress: number | null }
  | { state: 'queued' };

/**
 * The lettered box at the start of a library row: how far along a video is,
 * in the old status dot's colours so they read the same at a glance.
 * N red: nothing done yet · T orange: transcribed, not analyzed ·
 * A green: analyzed, 10 minutes or shorter · A blue: analyzed, longer ·
 * W purple: web archive · D green: document · ! red: the download failed.
 */
export type StageTone = 'todo' | 'transcribed' | 'done' | 'done-long' | 'web' | 'doc' | 'failed';
export interface RowStage { letter: string; tone: StageTone; title: string }

/** Longer than this (seconds), an analyzed video shows blue rather than green. */
export const LONG_VIDEO_SECONDS = 10 * 60;

export function rowStage(video: VideoItem): RowStage {
  if (video.tags?.includes('download-failed') || video.tags?.includes('status:failed')) {
    return { letter: '!', tone: 'failed', title: 'The download failed' };
  }
  const kind = classifyItemKind(video);
  if (kind === 'web') return { letter: 'W', tone: 'web', title: 'Web archive' };
  if (kind === 'doc') return { letter: 'D', tone: 'doc', title: 'Document, nothing to process' };
  if (video.hasAnalysis) {
    const long = (video.durationSeconds ?? 0) > LONG_VIDEO_SECONDS;
    return long
      ? { letter: 'A', tone: 'done-long', title: 'Transcribed and analyzed, over 10 minutes' }
      : { letter: 'A', tone: 'done', title: 'Transcribed and analyzed' };
  }
  if (video.hasTranscript) return { letter: 'T', tone: 'transcribed', title: 'Transcribed, not analyzed yet' };
  return { letter: 'N', tone: 'todo', title: 'Not transcribed or analyzed yet' };
}

/** One status tag on a library row, in the order they are shown. */
export type StatusTag =
  /** The orange count: how many confirmed highlights the video has. */
  | { kind: 'highlights'; count: number }
  /** A job running on it now, with how far along (yellow). */
  | { kind: 'running'; label: string; progress: number | null }
  /** Staged in the queue, waiting for Start. */
  | { kind: 'queued' };

/** The status tags of a library row: highlights, then its job. (How far along it is lives in its stage box.) */
export function rowStatusTags(video: VideoItem, job: RowJob | undefined): StatusTag[] {
  const tags: StatusTag[] = [];
  if (video.highlightCount && video.highlightCount > 0) {
    tags.push({ kind: 'highlights', count: video.highlightCount });
  }
  if (job?.state === 'running') {
    tags.push({ kind: 'running', label: job.label, progress: job.progress });
  } else if (job?.state === 'queued') {
    tags.push({ kind: 'queued' });
  }
  return tags;
}

/**
 * Each library video's job, from the queue: a processing job's running task
 * (its label and progress), else "queued" for a job staged and not started.
 * A video with jobs in both shows the running one.
 */
export function rowJobsFromQueue(pending: readonly QueueJob[], processing: readonly QueueJob[]): Map<string, RowJob> {
  const jobs = new Map<string, RowJob>();
  for (const job of pending) {
    if (job.videoId) jobs.set(job.videoId, { state: 'queued' });
  }
  for (const job of processing) {
    if (!job.videoId) continue;
    const task = job.tasks.find(t => t.state === 'running') ?? job.tasks.find(t => t.state === 'pending');
    if (!task) continue;
    const measured = task.state === 'running' && !task.recording && task.progress > 0;
    jobs.set(job.videoId, {
      state: 'running',
      label: taskLabel(task.taskLabel, task.type),
      progress: measured ? Math.min(1, task.progress / 100) : null,
    });
  }
  return jobs;
}

/** A task's short name for a tag: its own label without the trailing dots, else the step's name. */
function taskLabel(label: string | undefined, type: Parameters<typeof taskTypeLabel>[0]): string {
  const own = label?.replace(/[.…]+$/, '').trim();
  return own || taskTypeLabel(type);
}
