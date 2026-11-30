import { VideoItem } from '../models/video.model';
import { QueueJob, QueueTask } from '../models/queue-job.model';
import { rowJobsFromQueue, rowStage, rowStatusTags } from './library-status';

const video = (over: Partial<VideoItem> = {}): VideoItem => ({ id: 'v1', name: 'clip.mp4', ...over } as VideoItem);
const task = (over: Partial<QueueTask>): QueueTask => ({ type: 'transcribe', options: {}, state: 'pending', progress: 0, ...over });
const job = (over: Partial<QueueJob>): QueueJob => ({ id: 'j', state: 'pending', title: 't', tasks: [], createdAt: 0, ...over } as QueueJob);

describe('rowStage', () => {
  it('is N red for a video with nothing done', () => {
    expect(rowStage(video())).toEqual(jasmine.objectContaining({ letter: 'N', tone: 'todo' }));
  });
  it('is T orange once transcribed', () => {
    expect(rowStage(video({ hasTranscript: true }))).toEqual(jasmine.objectContaining({ letter: 'T', tone: 'transcribed' }));
  });
  it('is A green when analyzed and 10 minutes or shorter, blue when longer', () => {
    expect(rowStage(video({ hasTranscript: true, hasAnalysis: true, durationSeconds: 600 })).tone).toBe('done');
    expect(rowStage(video({ hasTranscript: true, hasAnalysis: true, durationSeconds: 601 })).tone).toBe('done-long');
  });
  it('is W for a web archive and D for a document', () => {
    expect(rowStage(video({ mediaType: 'webpage' })).letter).toBe('W');
    expect(rowStage(video({ mediaType: 'application/pdf' })).letter).toBe('D');
  });
  it('is ! red when the download failed, whatever else it is', () => {
    expect(rowStage(video({ hasTranscript: true, tags: ['download-failed'] }))).toEqual(jasmine.objectContaining({ letter: '!', tone: 'failed' }));
  });
});

describe('rowStatusTags', () => {
  it('shows the highlight count, and nothing at zero', () => {
    expect(rowStatusTags(video({ hasTranscript: true, highlightCount: 12 }), undefined)).toEqual([{ kind: 'highlights', count: 12 }]);
    expect(rowStatusTags(video({ highlightCount: 0 }), undefined)).toEqual([]);
  });

  it('adds the running job, or queued', () => {
    expect(rowStatusTags(video({ hasTranscript: true }), { state: 'running', label: 'Analyzing', progress: 0.62 })).toEqual([
      { kind: 'running', label: 'Analyzing', progress: 0.62 },
    ]);
    expect(rowStatusTags(video(), { state: 'queued' })[0]).toEqual({ kind: 'queued' });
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
