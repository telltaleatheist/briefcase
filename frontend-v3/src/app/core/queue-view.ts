import { QueueJob, QueueTask } from '../models/queue-job.model';
import type { LaneView } from '../models/queue-lanes.model';
import { formatHms } from './format';
import { trackLabel } from './track';
import type { MenuEntry } from '../ui/menu/menu-entry';

/**
 * The queue page, as pure parts: which group each job is in, what its row
 * says it is doing, its time, and the capacity strip. Everything comes from
 * the jobs' own state and the backend's pools; nothing is guessed.
 */

export interface QueueGroups {
  /** Started and not finished: something running, or waiting its turn on the backend. */
  readonly running: QueueJob[];
  /** Staged, waiting for Start. */
  readonly waiting: QueueJob[];
  /** Failed, or finished with a step that failed. */
  readonly attention: QueueJob[];
  /** Finished, every step done, newest first. */
  readonly done: QueueJob[];
  /** "Done today", or "Done" when some finished before today (the queue keeps a day). */
  readonly doneLabel: string;
}

function failedTask(job: QueueJob): QueueTask | undefined {
  return job.tasks.find(t => t.state === 'failed');
}

function sameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

/** The queue's jobs in their groups, each in the order it reads best. */
export function queueGroups(jobs: readonly QueueJob[], now: number): QueueGroups {
  const running: QueueJob[] = [];
  const waiting: QueueJob[] = [];
  const attention: QueueJob[] = [];
  const done: QueueJob[] = [];
  for (const job of jobs) {
    if (job.state === 'pending') waiting.push(job);
    else if (job.state === 'processing') running.push(job);
    else if (job.state === 'failed' || failedTask(job) || job.trimTask?.state === 'failed') attention.push(job);
    else done.push(job);
  }
  running.sort((a, b) => (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt));
  waiting.sort((a, b) => a.createdAt - b.createdAt);
  const finished = (j: QueueJob) => j.completedAt ?? j.startedAt ?? j.createdAt;
  attention.sort((a, b) => finished(b) - finished(a));
  done.sort((a, b) => finished(b) - finished(a));
  const doneLabel = done.every(j => sameDay(finished(j), now)) ? 'Done today' : 'Done';
  return { running, waiting, attention, done, doneLabel };
}

/** The task a started job is on: the running one, else none. */
export function activeTask(job: QueueJob): QueueTask | undefined {
  return job.tasks.find(t => t.state === 'running');
}

/** "Transcribing on titan · 42%": what a job's row says it is doing. */
export function jobStatus(job: QueueJob): string {
  if (job.state === 'pending') {
    if (job.titleResolved === false) return 'Looking up the title…';
    const steps = job.tasks.length + ((job.trimStartTime ?? 0) > 0 || (job.trimEndTime ?? 0) > 0 ? 1 : 0);
    return `Waiting for Start · ${steps} ${steps === 1 ? 'step' : 'steps'}`;
  }
  const failed = failedTask(job);
  if (job.state === 'failed' || failed || job.trimTask?.state === 'failed') {
    const step = failed ? trackLabel(failed.type) : job.trimTask?.state === 'failed' ? 'Trim' : null;
    const why = failed?.errorMessage ?? job.trimTask?.errorMessage ?? job.errorMessage ?? 'it stopped without saying why';
    return step ? `${step} failed: ${why}` : `Failed: ${why}`;
  }
  if (job.state === 'completed') {
    const n = job.tasks.length;
    return `Done · ${n} ${n === 1 ? 'step' : 'steps'}`;
  }
  // Processing.
  const task = activeTask(job);
  if (!task) {
    if (job.trimTask?.state === 'running') return `Trimming · ${Math.round(job.trimTask.progress)}%`;
    return job.parkedReason ?? job.waitingPhase ?? 'Waiting its turn';
  }
  const label = (task.taskLabel?.replace(/\.{3}$|…$/, '') || trackLabel(task.type)).trim();
  const where = job.venue && (task.type === 'transcribe' || task.type === 'align-words' || task.type === 'ai-analyze') ? ` on ${job.venue}` : '';
  if (task.recording) return `${label}${where}`;
  return `${label}${where} · ${Math.round(task.progress)}%`;
}

/** The job's progress bar: the running step's progress, or null when there is none to show. */
export function jobProgress(job: QueueJob): number | null {
  if (job.state !== 'processing') return null;
  const task = activeTask(job);
  if (task) return task.recording ? null : Math.max(0, Math.min(100, task.progress));
  if (job.trimTask?.state === 'running') return job.trimTask.progress;
  return null;
}

/**
 * The row's time: "00:06:10 left" from the running step's own estimate, else
 * how long it has been going; how long a finished job took. Nothing for a job
 * waiting for Start: there is no honest estimate of work not started.
 */
export function jobTime(job: QueueJob, now: number): string | null {
  if (job.state === 'processing') {
    const eta = activeTask(job)?.eta;
    if (eta !== undefined && eta > 0) return `${formatHms(eta)} left`;
    return job.startedAt ? `${formatHms(Math.max(0, (now - job.startedAt) / 1000))} so far` : null;
  }
  if ((job.state === 'completed' || job.state === 'failed') && job.startedAt && job.completedAt) {
    return `took ${formatHms(Math.max(0, (job.completedAt - job.startedAt) / 1000))}`;
  }
  return null;
}

/** GET /queue/status's main pool: the work this computer does (downloads, ffmpeg, imports). */
export interface MainPoolStatus {
  active: number;
  maxConcurrent: number;
}

/** One lane of the capacity strip: who does the work, and how many of its slots are taken. */
export interface CapacityLane {
  readonly id: string;
  readonly label: string;
  /** What runs there. */
  readonly what: string;
  readonly used: number;
  readonly slots: number;
  readonly state: 'ready' | 'busy' | 'unreachable' | 'unavailable';
  /** Why it is busy or out, from the backend. */
  readonly detail: string | null;
  readonly waiting: number;
}

/**
 * The capacity strip: this computer's pool when the backend has said, then each
 * Crucible lane. A lane the backend says nothing about is left out.
 */
export function capacityLanes(main: MainPoolStatus | null, lanes: readonly LaneView[] | null): CapacityLane[] {
  const strip: CapacityLane[] = [];
  if (main && main.maxConcurrent > 0) {
    strip.push({
      id: 'main',
      label: 'This computer',
      what: 'Downloads, trims, audio and aspect',
      used: Math.min(main.active, main.maxConcurrent),
      slots: main.maxConcurrent,
      state: main.active >= main.maxConcurrent ? 'busy' : 'ready',
      detail: null,
      waiting: Math.max(0, main.active - main.maxConcurrent),
    });
  }
  for (const lane of lanes ?? []) {
    strip.push({
      id: lane.id,
      label: lane.kind === 'cloud' ? 'Cloud' : lane.server ?? lane.label,
      what: lane.kind === 'cloud' ? 'AI through Claude, OpenAI' : 'Transcribe, align, analyze',
      used: lane.running.length,
      slots: Math.max(1, lane.width),
      state: lane.state,
      detail: lane.detail,
      waiting: lane.waiting,
    });
  }
  return strip;
}

/** What a row's ··· menu offers, by where the job is. */
export function queueRowMenu(job: QueueJob): MenuEntry[] {
  const entries: MenuEntry[] = [];
  const failed = job.state === 'failed' || !!failedTask(job) || job.trimTask?.state === 'failed';
  if (job.state === 'pending') {
    entries.push({ kind: 'item', id: 'start', label: 'Start', icon: 'play' });
    entries.push({ kind: 'divider' });
    entries.push({ kind: 'item', id: 'remove', label: 'Remove from Queue', icon: 'trash', danger: true });
    return entries;
  }
  if (job.state === 'processing') {
    if (activeTask(job)?.recording) {
      entries.push({ kind: 'item', id: 'stop-recording', label: 'Stop Recording and Keep It', icon: 'stop' });
    }
    entries.push({ kind: 'item', id: 'cancel', label: 'Cancel', icon: 'close', danger: true });
    return entries;
  }
  if (failed) entries.push({ kind: 'item', id: 'retry', label: 'Retry', icon: 'refresh' });
  if (job.videoId) {
    entries.push({ kind: 'item', id: 'open', label: 'Open in Scout', icon: 'scout' });
    entries.push({ kind: 'item', id: 'locate', label: 'Show in Library', icon: 'library' });
  }
  if (entries.length > 0) entries.push({ kind: 'divider' });
  entries.push({ kind: 'item', id: 'remove', label: 'Remove from Queue', icon: 'trash' });
  return entries;
}

/** A component install (ffmpeg, yt-dlp, a model) as Activity shows it. */
export interface InstallActivity {
  readonly id: string;
  readonly name: string;
  readonly state: 'queued' | 'downloading' | 'done' | 'failed';
  readonly progress: number;
  readonly error: string | null;
}

/** The toolbar's Activity ring and its popover footer, from the queue's groups and the installs. */
export interface ActivitySummary {
  /** Jobs running plus installs not finished: the number in the ring. */
  readonly count: number;
  /** How full the ring is: the average progress of what reports one, else null (an empty ring). */
  readonly progress: number | null;
  readonly waiting: number;
  readonly attention: number;
  /** "3 waiting for Start · 1 needs attention", or null when neither. */
  readonly footer: string | null;
}

export function activitySummary(groups: QueueGroups, installs: readonly InstallActivity[]): ActivitySummary {
  const liveInstalls = installs.filter(i => i.state === 'queued' || i.state === 'downloading');
  const known = [
    ...groups.running.map(jobProgress).filter((p): p is number => p !== null),
    ...liveInstalls.filter(i => i.state === 'downloading').map(i => i.progress),
  ];
  const waiting = groups.waiting.length;
  const attention = groups.attention.length + installs.filter(i => i.state === 'failed').length;
  const parts: string[] = [];
  if (waiting > 0) parts.push(`${waiting} waiting for Start`);
  if (attention > 0) parts.push(`${attention} ${attention === 1 ? 'needs' : 'need'} attention`);
  return {
    count: groups.running.length + liveInstalls.length,
    progress: known.length > 0 ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null,
    waiting,
    attention,
    footer: parts.length > 0 ? parts.join(' · ') : null,
  };
}
