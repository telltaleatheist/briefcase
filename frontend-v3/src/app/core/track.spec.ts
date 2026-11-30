import { QueueJob, QueueTask } from '../models/queue-job.model';
import { VideoItem } from '../models/video.model';
import { jobTrack, trackSummary, videoTrack } from './track';

const task = (over: Partial<QueueTask>): QueueTask => ({ type: 'transcribe', options: {}, state: 'pending', progress: 0, ...over });
const job = (over: Partial<QueueJob>): QueueJob => ({ id: 'j', state: 'pending', title: 't', tasks: [], createdAt: 0, ...over } as QueueJob);
const video = (over: Partial<VideoItem> = {}): VideoItem => ({ id: 'v1', name: 'clip.mp4', ...over } as VideoItem);
const states = (nodes: ReturnType<typeof jobTrack>) => nodes.map(n => `${n.label}:${n.state}${n.progress !== null ? ` ${n.progress}` : ''}`);

describe('jobTrack', () => {
  it('a staged job waits for Start at every step, in run order, with the trim as a step', () => {
    const nodes = jobTrack(job({
      state: 'pending',
      trimStartTime: 190,
      tasks: [task({ type: 'ai-analyze' }), task({ type: 'download-import' }), task({ type: 'normalize-audio' }), task({ type: 'transcribe' })],
    }));
    expect(states(nodes)).toEqual(['Download:wait', 'Trim:wait', 'Normalize:wait', 'Transcribe:wait', 'Analyze:wait']);
  });

  it('a running job: done, the running step with its progress, then the rest still to come', () => {
    const nodes = jobTrack(job({
      state: 'processing',
      tasks: [
        task({ type: 'download-import', state: 'completed', progress: 100 }),
        task({ type: 'normalize-audio', state: 'completed', progress: 100 }),
        task({ type: 'transcribe', state: 'running', progress: 41.6 }),
        task({ type: 'ai-analyze' }),
      ],
    }));
    expect(states(nodes)).toEqual(['Download:done', 'Normalize:done', 'Transcribe:active 42', 'Analyze:todo']);
  });

  it('a live recording runs without a progress to show', () => {
    const nodes = jobTrack(job({ state: 'processing', tasks: [task({ type: 'download-import', state: 'running', progress: 0, recording: true })] }));
    expect(nodes[0]).toEqual(jasmine.objectContaining({ state: 'active', progress: null }));
  });

  it('a failed step is red with its message', () => {
    const nodes = jobTrack(job({
      state: 'failed',
      tasks: [task({ type: 'download-import', state: 'failed', errorMessage: 'This video is private.' }), task({ type: 'transcribe' })],
    }));
    expect(nodes[0]).toEqual({ key: 'download-import', label: 'Download', state: 'fail', progress: null, error: 'This video is private.' });
    expect(nodes[1].state).toBe('todo');
  });

  it('the trim follows its own events once the job runs', () => {
    const nodes = jobTrack(job({
      state: 'processing',
      trimEndTime: 120,
      trimTask: { state: 'running', progress: 30 },
      tasks: [task({ type: 'download-import', state: 'completed', progress: 100 }), task({ type: 'transcribe' })],
    }));
    expect(states(nodes)).toEqual(['Download:done', 'Trim:active 30', 'Transcribe:todo']);
  });

  it('a job restored from the backend shows its trim cut as the trim, and a real export as an export', () => {
    const trimmed = jobTrack(job({
      state: 'processing',
      tasks: [task({ type: 'download-import', state: 'completed' }), task({ type: 'export-clip', state: 'running', progress: 10, options: { isOverwrite: true } })],
    }));
    expect(trimmed.map(n => n.label)).toEqual(['Download', 'Trim']);
    const exported = jobTrack(job({ state: 'processing', tasks: [task({ type: 'export-clip', state: 'running', progress: 10, options: {} })] }));
    expect(exported.map(n => n.label)).toEqual(['Export']);
  });
});

describe('videoTrack', () => {
  it('the steps a video has had, its source first', () => {
    const nodes = videoTrack(video({ sourceUrl: 'https://youtube.com/x', hasTranscript: true, hasWords: false, hasAnalysis: true, audioNormalized: true }), []);
    expect(states(nodes)).toEqual(['Download:done', 'Normalize:done', 'Transcribe:done', 'Analyze:done']);
  });

  it('an imported video starts with Import, and words with times show as timed', () => {
    const nodes = videoTrack(video({ hasTranscript: true, hasWords: true }), []);
    expect(states(nodes)).toEqual(['Import:done', 'Transcribe:done', 'Words timed:done']);
  });

  it('adds the steps of its job in the queue: staged ones wait, a running one shows its progress', () => {
    const v = video({ hasTranscript: true, hasWords: false });
    const staged = job({ id: 'a', videoId: 'v1', state: 'pending', tasks: [task({ type: 'align-words' })] });
    expect(states(videoTrack(v, [staged]))).toEqual(['Import:done', 'Transcribe:done', 'Align words:wait']);
    const running = job({ id: 'b', videoId: 'v1', state: 'processing', tasks: [task({ type: 'ai-analyze', state: 'running', progress: 7 })] });
    expect(states(videoTrack(v, [staged, running]))).toEqual(['Import:done', 'Transcribe:done', 'Analyze:active 7']);
  });

  it('a step it has had and is queued for again shows the new run; other videos\' jobs are not its own', () => {
    const v = video({ hasTranscript: true });
    const redo = job({ videoId: 'v1', state: 'processing', tasks: [task({ type: 'transcribe', state: 'running', progress: 50 })] });
    const other = job({ id: 'o', videoId: 'v2', state: 'processing', tasks: [task({ type: 'ai-analyze', state: 'running', progress: 1 })] });
    expect(states(videoTrack(v, [other, redo]))).toEqual(['Import:done', 'Transcribe:active 50']);
  });

  it('a web archive has only its source', () => {
    expect(states(videoTrack(video({ mediaType: 'webpage', hasTranscript: true }), []))).toEqual(['Import:done']);
  });
});

describe('trackSummary', () => {
  it('says how many steps are done', () => {
    const nodes = videoTrack(video({ hasTranscript: true }), [job({ videoId: 'v1', tasks: [task({ type: 'ai-analyze' })] })]);
    expect(trackSummary(nodes)).toBe('2 of 3 done');
  });
});
