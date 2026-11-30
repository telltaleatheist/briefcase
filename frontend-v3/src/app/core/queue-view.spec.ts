import { QueueJob, createQueueJob, createQueueTask } from '../models/queue-job.model';
import type { LaneView } from '../models/queue-lanes.model';
import { activitySummary, capacityLanes, jobProgress, jobStatus, jobTime, queueGroups, queueRowMenu } from './queue-view';

const NOW = new Date(2026, 10, 30, 15, 0, 0).getTime();
const HOUR = 3600_000;

function job(over: Partial<QueueJob> & { title?: string }): QueueJob {
  return { ...createQueueJob({ title: over.title ?? 'A video', createdAt: NOW - HOUR }), ...over };
}

const task = (type: Parameters<typeof createQueueTask>[0], over: Partial<ReturnType<typeof createQueueTask>> = {}) => ({
  ...createQueueTask(type),
  ...over,
});

describe('queue view', () => {
  it('puts each job in its group: running, waiting for Start, needs attention, done', () => {
    const waiting = job({ id: 'w', state: 'pending', tasks: [task('download-import')] });
    const running = job({ id: 'r', state: 'processing', startedAt: NOW - 60_000, tasks: [task('download-import', { state: 'running', progress: 40 })] });
    const failed = job({ id: 'f', state: 'failed', completedAt: NOW - 1000, tasks: [task('download-import', { state: 'failed', errorMessage: 'Unsupported URL' })] });
    const partial = job({ id: 'p', state: 'completed', completedAt: NOW - 2000, tasks: [task('download-import', { state: 'completed' }), task('transcribe', { state: 'failed' })] });
    const done = job({ id: 'd', state: 'completed', completedAt: NOW - 3000, tasks: [task('transcribe', { state: 'completed' })] });
    const groups = queueGroups([done, partial, failed, running, waiting], NOW);
    expect(groups.running.map(j => j.id)).toEqual(['r']);
    expect(groups.waiting.map(j => j.id)).toEqual(['w']);
    expect(groups.attention.map(j => j.id)).toEqual(['f', 'p']);
    expect(groups.done.map(j => j.id)).toEqual(['d']);
    expect(groups.doneLabel).toBe('Done today');
  });

  it('says "Done" when something finished before today', () => {
    const old = job({ state: 'completed', completedAt: NOW - 20 * HOUR, tasks: [] });
    expect(queueGroups([old], NOW).doneLabel).toBe('Done');
  });

  it('says what a job is doing, where, and how far', () => {
    const transcribing = job({
      state: 'processing', venue: 'titan',
      tasks: [task('download-import', { state: 'completed' }), task('transcribe', { state: 'running', progress: 42.4, taskLabel: 'Transcribing...' })],
    });
    expect(jobStatus(transcribing)).toBe('Transcribing on titan · 42%');
    expect(jobProgress(transcribing)).toBe(42.4);

    const recording = job({ state: 'processing', tasks: [task('download-import', { state: 'running', recording: true, taskLabel: 'Recording live' })] });
    expect(jobStatus(recording)).toBe('Recording live');
    expect(jobProgress(recording)).toBeNull();

    const parked = job({ state: 'processing', parkedReason: 'Waiting for titan to finish another job', tasks: [task('transcribe')] });
    expect(jobStatus(parked)).toBe('Waiting for titan to finish another job');
  });

  it('a waiting job counts its steps, with the trim; a failed one says which step and why', () => {
    expect(jobStatus(job({ state: 'pending', trimEndTime: 30, tasks: [task('download-import'), task('transcribe')] }))).toBe('Waiting for Start · 3 steps');
    expect(jobStatus(job({ state: 'pending', titleResolved: false, tasks: [] }))).toBe('Looking up the title…');
    expect(jobStatus(job({ state: 'failed', tasks: [task('download-import', { state: 'failed', errorMessage: 'Unsupported URL' })] })))
      .toBe('Download failed: Unsupported URL');
    expect(jobStatus(job({ state: 'failed', errorMessage: 'Cancelled', tasks: [] }))).toBe('Failed: Cancelled');
  });

  it('time left from the step\'s own estimate, else how long it has run; nothing for work not started', () => {
    const withEta = job({ state: 'processing', startedAt: NOW - 90_000, tasks: [task('transcribe', { state: 'running', eta: 370 })] });
    expect(jobTime(withEta, NOW)).toBe('00:06:10 left');
    const noEta = job({ state: 'processing', startedAt: NOW - 90_000, tasks: [task('transcribe', { state: 'running' })] });
    expect(jobTime(noEta, NOW)).toBe('00:01:30 so far');
    const finished = job({ state: 'completed', startedAt: NOW - 600_000, completedAt: NOW - 300_000, tasks: [] });
    expect(jobTime(finished, NOW)).toBe('took 00:05:00');
    expect(jobTime(job({ state: 'pending', tasks: [] }), NOW)).toBeNull();
  });

  it('the capacity strip has this computer\'s pool and each Crucible lane, and nothing it was not told', () => {
    const lanes: LaneView[] = [
      { id: 'gpu:titan', kind: 'gpu', label: 'GPU · titan', server: 'titan', state: 'busy', detail: 'Transcribing for briefcase@mac', residentModel: null, width: 1, running: [{ jobId: 'j', title: 't', model: 'm', lane: 'gpu:titan' }], waiting: 2 },
      { id: 'cloud', kind: 'cloud', label: 'Cloud', server: null, state: 'ready', detail: null, residentModel: null, width: 2, running: [], waiting: 0 },
    ];
    const strip = capacityLanes({ active: 2, maxConcurrent: 5 }, lanes);
    expect(strip.map(l => [l.label, l.used, l.slots, l.state, l.waiting])).toEqual([
      ['This computer', 2, 5, 'ready', 0],
      ['titan', 1, 1, 'busy', 2],
      ['Cloud', 0, 2, 'ready', 0],
    ]);
    expect(capacityLanes(null, null)).toEqual([]);
    expect(capacityLanes(null, lanes).map(l => l.id)).toEqual(['gpu:titan', 'cloud']);
  });
});

describe('queue row menu', () => {
  const ids = (j: QueueJob) => queueRowMenu(j).filter(e => e.kind === 'item').map(e => (e as { id: string }).id);

  it('offers what fits where the job is', () => {
    expect(ids(job({ state: 'pending', tasks: [] }))).toEqual(['start', 'remove']);
    expect(ids(job({ state: 'processing', tasks: [task('download-import', { state: 'running', recording: true })] }))).toEqual(['stop-recording', 'cancel']);
    expect(ids(job({ state: 'processing', tasks: [task('transcribe', { state: 'running' })] }))).toEqual(['cancel']);
    expect(ids(job({ state: 'failed', tasks: [task('download-import', { state: 'failed' })] }))).toEqual(['retry', 'remove']);
    expect(ids(job({ state: 'completed', videoId: 'v', tasks: [task('transcribe', { state: 'completed' })] }))).toEqual(['open', 'locate', 'remove']);
  });
});

describe('activity summary', () => {
  it('counts running jobs and live installs, fills the ring with their average progress, and words the footer', () => {
    const groups = queueGroups([
      job({ id: 'r1', state: 'processing', tasks: [task('transcribe', { state: 'running', progress: 40 })] }),
      job({ id: 'r2', state: 'processing', tasks: [task('download-import', { state: 'running', recording: true })] }),
      job({ id: 'w1', state: 'pending', tasks: [task('transcribe')] }),
      job({ id: 'w2', state: 'pending', tasks: [task('transcribe')] }),
      job({ id: 'f1', state: 'failed', tasks: [task('download-import', { state: 'failed' })] }),
    ], NOW);
    const s = activitySummary(groups, [
      { id: 'ffmpeg', name: 'FFmpeg', state: 'downloading', progress: 80, error: null },
      { id: 'yt', name: 'yt-dlp', state: 'queued', progress: 0, error: null },
      { id: 'done', name: 'Done one', state: 'done', progress: 100, error: null },
    ]);
    expect(s.count).toBe(4);
    // The recording reports no progress and the queued install has not started: 40 and 80.
    expect(s.progress).toBe(60);
    expect(s.footer).toBe('2 waiting for Start · 1 needs attention');
  });

  it('is empty and says nothing when there is nothing', () => {
    expect(activitySummary(queueGroups([], NOW), [])).toEqual({ count: 0, progress: null, waiting: 0, attention: 0, footer: null });
  });

  it('a failed install needs attention too', () => {
    const s = activitySummary(queueGroups([], NOW), [{ id: 'x', name: 'X', state: 'failed', progress: 0, error: 'Offline' }]);
    expect(s.attention).toBe(1);
    expect(s.footer).toBe('1 needs attention');
  });
});
