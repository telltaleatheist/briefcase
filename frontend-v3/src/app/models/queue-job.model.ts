/**
 * Unified Queue Job Model
 *
 * Single source of truth for all queue state. Jobs have a `state` property
 * that determines which section they appear in (pending, processing, completed).
 */

import { TaskType } from './task.model';

// Job states
export type JobState = 'pending' | 'processing' | 'completed' | 'failed';

// Task states within a job
export type TaskState = 'pending' | 'running' | 'completed' | 'failed';

/**
 * A task within a queue job
 */
export interface QueueTask {
  type: TaskType;
  options: Record<string, any>;
  state: TaskState;
  progress: number; // 0-100
  errorMessage?: string;
  eta?: number;           // Estimated seconds remaining
  taskLabel?: string;     // Human-readable task name (e.g., "Transcribing...")
  recording?: boolean;    // Recording a live stream, with no end to measure against
}

/**
 * A job in the processing queue
 */
export interface QueueJob {
  id: string;
  state: JobState;

  // Source info (one of these should be set)
  url?: string;           // For URL downloads
  videoId?: string;       // For library video processing
  videoPath?: string;     // For local file imports

  // Display info
  title: string;
  duration?: string;      // HH:MM:SS format
  thumbnail?: string;
  titleResolved?: boolean; // False while fetching metadata

  // Backend tracking
  backendJobId?: string;  // ID returned by backend when job is submitted

  // Tasks
  tasks: QueueTask[];

  // Timestamps (using numbers for easy localStorage serialization)
  createdAt: number;
  startedAt?: number;
  completedAt?: number;

  // Error info (for failed jobs)
  errorMessage?: string;

  // Non-fatal issues from the backend (e.g. "downloaded without upload date",
  // "exported without source link") — rendered on the queue item so partial
  // degradation is visible, not silent (fallback-audit).
  warnings?: string[];

  // Queue admission (Crucible lanes). A parked job is WAITING, not failed:
  // parkedReason is the backend's one-sentence why, shown grey on the row.
  parkedReason?: string;
  lane?: string;          // 'gpu:<server>' | 'cloud'
  venue?: string;         // server name the job was admitted to
  // A started job with nothing running yet (backend status 'pending'): the
  // backend's phase line, e.g. "Waiting in queue...", so the row reads as
  // waiting its turn rather than stalled. Cleared once a task starts.
  waitingPhase?: string;

  // Trim opener: seconds to trim from the start of the video after download
  trimStartTime?: number;

  // Trim ending: seconds to trim from the end of the video after download
  trimEndTime?: number;

  // The trim's own progress once the job runs. The trim is not one of the
  // job's tasks (it is added as an export-clip cut at submit), so its
  // backend events land here: the queue's track shows it like any step.
  trimTask?: Pick<QueueTask, 'state' | 'progress' | 'errorMessage'>;
}

/**
 * Statistics about queue state
 */
export interface QueueStats {
  pending: number;
  processing: number;
  completed: number;
  failed: number;
  total: number;
}

/**
 * Helper to create a new job with defaults
 */
export function createQueueJob(partial: Partial<QueueJob> & { title: string }): QueueJob {
  return {
    id: partial.id || generateJobId(),
    state: partial.state || 'pending',
    title: partial.title,
    url: partial.url,
    videoId: partial.videoId,
    videoPath: partial.videoPath,
    duration: partial.duration,
    thumbnail: partial.thumbnail,
    titleResolved: partial.titleResolved ?? true,
    backendJobId: partial.backendJobId,
    tasks: partial.tasks || [],
    createdAt: partial.createdAt || Date.now(),
    startedAt: partial.startedAt,
    completedAt: partial.completedAt,
    errorMessage: partial.errorMessage,
    trimStartTime: partial.trimStartTime,
    trimEndTime: partial.trimEndTime,
    trimTask: partial.trimTask,
    parkedReason: partial.parkedReason,
    lane: partial.lane,
    venue: partial.venue,
    waitingPhase: partial.waitingPhase,
  };
}

/**
 * Helper to create a new task with defaults
 */
export function createQueueTask(type: TaskType, options: Record<string, any> = {}): QueueTask {
  return {
    type,
    options,
    state: 'pending',
    progress: 0,
  };
}

/**
 * Generate a unique job ID
 */
function generateJobId(): string {
  return `job-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * Check if a job is done (completed or failed)
 */
export function isJobDone(job: QueueJob): boolean {
  return job.state === 'completed' || job.state === 'failed';
}

/**
 * Check if all tasks in a job are done
 */
export function areAllTasksDone(job: QueueJob): boolean {
  if (job.tasks.length === 0) return false;
  return job.tasks.every(t => t.state === 'completed' || t.state === 'failed');
}

/**
 * Check if any task in a job has failed
 */
export function hasFailedTask(job: QueueJob): boolean {
  return job.tasks.some(t => t.state === 'failed');
}

/**
 * Calculate overall job progress from task progress
 */
export function calculateJobProgress(job: QueueJob): number {
  if (job.tasks.length === 0) return 0;
  const total = job.tasks.reduce((sum, t) => sum + t.progress, 0);
  return Math.round(total / job.tasks.length);
}
