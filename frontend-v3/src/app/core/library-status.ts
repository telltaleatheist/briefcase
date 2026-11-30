import { VideoItem } from '../models/video.model';
import { QueueJob } from '../models/queue-job.model';
import { taskTypeLabel } from '../models/task.model';
import { classifyItemKind } from './item-kind';

/** A video's job in the queue, as its library row shows it. */
export type RowJob =
  | { state: 'running'; label: string; /** 0–1, or null while it cannot be measured. */ progress: number | null }
  | { state: 'queued' };

/** One status tag on a library row, in the order they are shown. */
export type StatusTag =
  /** T: transcribed (green) or not (grey). Videos only. */
  | { kind: 'transcript'; done: boolean }
  /** The orange count: how many confirmed highlights the video has. */
  | { kind: 'highlights'; count: number }
  /** A job running on it now, with how far along (yellow). */
  | { kind: 'running'; label: string; progress: number | null }
  /** Staged in the queue, waiting for Start. */
  | { kind: 'queued' };

/** The status tags of a library row: transcribed, highlights, then its job. */
export function rowStatusTags(video: VideoItem, job: RowJob | undefined): StatusTag[] {
  const tags: StatusTag[] = [];
  if (classifyItemKind(video) === 'video') {
    tags.push({ kind: 'transcript', done: video.hasTranscript === true });
  }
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
