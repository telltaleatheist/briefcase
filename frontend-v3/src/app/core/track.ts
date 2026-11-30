import { QueueJob, QueueTask, TaskState } from '../models/queue-job.model';
import { TaskType } from '../models/task.model';
import { VideoItem } from '../models/video.model';
import { classifyItemKind } from './item-kind';

/**
 * Where a step is, on a track: done (green check), running (an orange ring
 * filling with its progress), waiting for Start (dashed), still to come in a
 * started job (plain), or failed (red).
 */
export type TrackNodeState = 'done' | 'active' | 'wait' | 'todo' | 'fail';

/** One dot on a track. */
export interface TrackNode {
  /** The step: a task type, or 'trim' / 'source' for the two that are not tasks. */
  readonly key: TrackStepKey;
  readonly label: string;
  readonly state: TrackNodeState;
  /** 0–100 while running and measurable; null otherwise (a live recording has no end). */
  readonly progress: number | null;
  /** Why it failed, for its tooltip. */
  readonly error?: string;
}

export type TrackStepKey = TaskType | 'trim' | 'source';

/**
 * The order steps run in on the backend (queue.service convertTasksToBackendFormat):
 * the download, the trim cut, the file passes, the words, exports, then analysis.
 */
const RUN_ORDER: readonly TrackStepKey[] = [
  'source',
  'download-import',
  'trim',
  'fix-aspect-ratio',
  'normalize-audio',
  'transcribe',
  'align-words',
  'export-clip',
  'export-story',
  'ai-analyze',
  'analyze-webpage',
];

const LABELS: Record<TrackStepKey, string> = {
  source: 'Import',
  'download-import': 'Download',
  trim: 'Trim',
  'fix-aspect-ratio': 'Aspect',
  'normalize-audio': 'Normalize',
  transcribe: 'Transcribe',
  'align-words': 'Align words',
  'export-clip': 'Export',
  'export-story': 'Export project',
  'ai-analyze': 'Analyze',
  'analyze-webpage': 'Analyze page',
};

/** A step's short name on a track. */
export function trackLabel(key: TrackStepKey): string {
  return LABELS[key];
}

function byRunOrder(a: TrackNode, b: TrackNode): number {
  return RUN_ORDER.indexOf(a.key) - RUN_ORDER.indexOf(b.key);
}

/** A task's dot: a pending task waits for Start in a staged job, and is simply still to come in a started one. */
function nodeOf(key: TrackStepKey, task: Pick<QueueTask, 'state' | 'progress' | 'errorMessage'> & { recording?: boolean }, jobStaged: boolean): TrackNode {
  const label = LABELS[key];
  switch (task.state as TaskState) {
    case 'completed':
      return { key, label, state: 'done', progress: null };
    case 'running':
      return { key, label, state: 'active', progress: task.recording ? null : Math.max(0, Math.min(100, Math.round(task.progress))) };
    case 'failed':
      return { key, label, state: 'fail', progress: null, ...(task.errorMessage ? { error: task.errorMessage } : {}) };
    default:
      return { key, label, state: jobStaged ? 'wait' : 'todo', progress: null };
  }
}

/** A trim export-clip (an overwrite of the job's own file) is the job's trim, not an export. */
function isTrimCut(task: QueueTask): boolean {
  return task.type === 'export-clip' && task.options?.['isOverwrite'] === true;
}

/**
 * A queue job's track: its steps in the order they run, each where it is.
 * The trim, carried on the job rather than as a task, is a step of its own.
 * Derived only from the job's task states.
 */
export function jobTrack(job: QueueJob): TrackNode[] {
  const staged = job.state === 'pending';
  const nodes: TrackNode[] = [];
  const seen = new Set<TrackStepKey>();
  for (const task of job.tasks) {
    const key: TrackStepKey = isTrimCut(task) ? 'trim' : task.type;
    if (seen.has(key)) continue;
    seen.add(key);
    nodes.push(nodeOf(key, task, staged));
  }
  if (!seen.has('trim') && ((job.trimStartTime ?? 0) > 0 || (job.trimEndTime ?? 0) > 0)) {
    nodes.push(nodeOf('trim', job.trimTask ?? { state: 'pending', progress: 0 }, staged));
  }
  return nodes.sort(byRunOrder);
}

/** The steps a library video has had, as track keys (its source first). */
function doneSteps(video: VideoItem): TrackStepKey[] {
  const done: TrackStepKey[] = [video.sourceUrl ? 'download-import' : 'source'];
  if (classifyItemKind(video) !== 'video') return done;
  if (video.aspectRatioFixed) done.push('fix-aspect-ratio');
  if (video.audioNormalized) done.push('normalize-audio');
  if (video.hasTranscript) done.push('transcribe');
  if (video.hasTranscript && video.hasWords) done.push('align-words');
  if (video.hasAnalysis) done.push('ai-analyze');
  return done;
}

/**
 * A library video's track: the steps it has had (done), then the steps of its
 * job in the queue, if it has one: staged (waiting for Start), or started
 * (running, still to come, failed). A step it has had and is queued for again
 * shows where the new run is.
 */
export function videoTrack(video: VideoItem, jobs: readonly QueueJob[]): TrackNode[] {
  const nodes = new Map<TrackStepKey, TrackNode>();
  for (const key of doneSteps(video)) {
    nodes.set(key, { key, label: key === 'align-words' ? 'Words timed' : LABELS[key], state: 'done', progress: null });
  }
  // Its job: a running one over a staged one, the newest of each.
  const own = jobs
    .filter(j => j.videoId === video.id && (j.state === 'pending' || j.state === 'processing'))
    .sort((a, b) => (a.state === b.state ? b.createdAt - a.createdAt : a.state === 'processing' ? -1 : 1))[0];
  if (own) {
    for (const node of jobTrack(own)) {
      if (node.key === 'download-import' || node.key === 'source') continue;
      nodes.set(node.key, node);
    }
  }
  return [...nodes.values()].sort(byRunOrder);
}

/** "2 of 5 done": how far along a track is. */
export function trackSummary(nodes: readonly TrackNode[]): string {
  const done = nodes.filter(n => n.state === 'done').length;
  return `${done} of ${nodes.length} done`;
}
