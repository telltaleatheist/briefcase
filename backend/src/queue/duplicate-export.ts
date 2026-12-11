import type { QueueJob, Task } from '../common/interfaces/task.interface';

/** Tasks that write a file named after what they export: a second identical one only overwrites the first. */
const EXPORT_TASKS: ReadonlySet<string> = new Set(['export-story', 'export-clip']);

/**
 * The queued or running job doing exactly this export already, if any. A
 * press of Export (the button, File → Export… or ⌘E) that lands again while
 * the first is still in the queue asks for the same file twice. Rendering
 * it twice only wastes the time, and the two could clash over the one file
 * (2026-12-11).
 *
 * Only jobs made entirely of export tasks, with the same video and the same
 * options, count. An export queued after the first has finished is a real
 * re-export and is never matched.
 */
export function sameExportInFlight(
  job: { videoId?: string; tasks: Task[] },
  queued: Iterable<QueueJob>,
): QueueJob | undefined {
  if (job.tasks.length === 0 || !job.tasks.every((t) => EXPORT_TASKS.has(t.type))) return undefined;
  const key = exportKey(job);
  for (const other of queued) {
    if (other.status !== 'pending' && other.status !== 'processing') continue;
    if (exportKey(other) === key) return other;
  }
  return undefined;
}

function exportKey(job: { videoId?: string; tasks: Task[] }): string {
  return JSON.stringify([job.videoId ?? null, job.tasks.map((t) => [t.type, (t as { options?: unknown }).options ?? null])]);
}
