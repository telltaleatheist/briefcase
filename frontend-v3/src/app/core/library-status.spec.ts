import { VideoItem } from '../models/video.model';
import { QueueJob, QueueTask } from '../models/queue-job.model';
import { rowJobsFromQueue, rowStatusTags } from './library-status';

const video = (over: Partial<VideoItem> = {}): VideoItem => ({ id: 'v1', name: 'clip.mp4', ...over } as VideoItem);
const task = (over: Partial<QueueTask>): QueueTask => ({ type: 'transcribe', options: {}, state: 'pending', progress: 0, ...over });
const job = (over: Partial<QueueJob>): QueueJob => ({ id: 'j', state: 'pending', title: 't', tasks: [], createdAt: 0, ...over } as QueueJob);

describe('rowStatusTags', () => {
  it('marks a transcribed video with its highlights', () => {
    expect(rowStatusTags(video({ hasTranscript: true, highlightCount: 12 }), undefined)).toEqual([
      { kind: 'transcript', done: true },
      { kind: 'highlights', count: 12 },
    ]);
  });

  it('shows an untranscribed video as T, not done, and no highlight tag at zero', () => {
    expect(rowStatusTags(video({ highlightCount: 0 }), undefined)).toEqual([{ kind: 'transcript', done: false }]);
  });

  it('gives a web archive or a document no transcript tag', () => {
    expect(rowStatusTags(video({ mediaType: 'webpage' }), undefined)).toEqual([]);
    expect(rowStatusTags(video({ mediaType: 'application/pdf' }), undefined)).toEqual([]);
  });

  it('adds the running job, or queued', () => {
    expect(rowStatusTags(video({ hasTranscript: true }), { state: 'running', label: 'Analyzing', progress: 0.62 })).toEqual([
      { kind: 'transcript', done: true },
      { kind: 'running', label: 'Analyzing', progress: 0.62 },
    ]);
    expect(rowStatusTags(video(), { state: 'queued' })[1]).toEqual({ kind: 'queued' });
  });
});

describe('rowJobsFromQueue', () => {
  it('reads a processing job as its running task, with its progress', () => {
    const jobs = rowJobsFromQueue(
      [],
      [job({ videoId: 'v1', state: 'processing', tasks: [
        task({ type: 'transcribe', state: 'completed', progress: 100 }),
        task({ type: 'ai-analyze', state: 'running', progress: 40, taskLabel: 'Analyzing...' }),
      ] })],
    );
    expect(jobs.get('v1')).toEqual({ state: 'running', label: 'Analyzing', progress: 0.4 });
  });

  it("names the task by its step when it has no label, and has no progress before it can measure one", () => {
    const jobs = rowJobsFromQueue([], [job({ videoId: 'v2', state: 'processing', tasks: [task({ type: 'transcribe', state: 'running', progress: 0 })] })]);
    expect(jobs.get('v2')).toEqual({ state: 'running', label: 'Transcribe', progress: null });
  });

  it('marks a staged job queued, and a running one wins over it', () => {
    const jobs = rowJobsFromQueue(
      [job({ videoId: 'v1' }), job({ videoId: 'v3' }), job({ url: 'https://x' })],
      [job({ videoId: 'v1', state: 'processing', tasks: [task({ state: 'running', progress: 10 })] })],
    );
    expect(jobs.get('v3')).toEqual({ state: 'queued' });
    expect(jobs.get('v1')?.state).toBe('running');
    expect(jobs.size).toBe(2);
  });
});
