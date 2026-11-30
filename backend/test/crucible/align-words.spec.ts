/**
 * Align words: a transcript's own text placed in time by Crucible's `align`
 * job, for a video transcribed before words were kept. The window plan (at
 * most 240 s of cues, cut only between cues, a too-long cue refused by name),
 * the aligner's items mapped onto the punctuated text in the video's time,
 * one align job over every window against the fake Crucible, and the task's
 * body: every window placed or nothing stored, the stretch named when one
 * fails, Crucible down a park and never a fallback, the cut audio removed.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Alignment } from '@crucible/client';
import { CRUCIBLE_CLIENT_NAME } from '../../src/crucible/client-factory';
import { CrucibleServersService } from '../../src/crucible/crucible-servers.service';
import { InFlightLedger } from '../../src/crucible/in-flight-ledger';
import { CrucibleAsrJobFailed, CrucibleAsrUnavailable } from '../../src/crucible/asr/crucible-asr-job';
import { CrucibleTranscriptionService } from '../../src/crucible/asr/crucible-transcription.service';
import {
  ALIGN_PAD_S,
  ALIGN_WINDOW_MAX_S,
  AlignPlanError,
  AlignWindowsFailed,
  alignmentToWords,
  planAlignWindows,
  windowWords,
  type AlignWindowPlan,
} from '../../src/crucible/asr/crucible-align';
import { AlignWordsService, TRANSCRIPT_WORDS_CHANGED_EVENT } from '../../src/media/align-words.service';
import { TranscriptionUnavailableError, isTranscriptionRetryable } from '../../src/media/whisper.service';
import { startFakeCrucible, stockedForBriefcase, unusedLoopbackUrl, type FakeCrucible } from '../fake-crucible/fake-crucible';
import { harness, type Harness } from './harness';
import { tempDir } from './helpers';

const cue = (start: number, end: number, text: string) => ({ start, end, text });

describe('the window plan', () => {
  it('gathers cues into one window with half a second of audio either side', () => {
    const plans = planAlignWindows([cue(10, 14, 'Hello there.'), cue(14, 20, "Don't stop."), cue(21, 25, 'Go!')]);
    expect(plans).toEqual([{
      index: 0, cueStart: 10, cueEnd: 25, audioStart: 10 - ALIGN_PAD_S, audioEnd: 25 + ALIGN_PAD_S,
      text: "Hello there. Don't stop. Go!", cues: 3,
    }]);
  });

  it(`cuts only between cues, never past ${ALIGN_WINDOW_MAX_S} s of cue time in a window`, () => {
    const cues = [cue(0, 100, 'a.'), cue(100, 200, 'b.'), cue(200, 240, 'c.'), cue(240, 300, 'd.'), cue(300, 420, 'e.')];
    const plans = planAlignWindows(cues);
    expect(plans.map((p) => [p.cueStart, p.cueEnd, p.text])).toEqual([[0, 240, 'a. b. c.'], [240, 420, 'd. e.']]);
    for (const p of plans) {
      expect(p.cueEnd - p.cueStart).toBeLessThanOrEqual(ALIGN_WINDOW_MAX_S);
      // The server refuses audio over 300 s: the pads never take a window there.
      expect(p.audioEnd - p.audioStart).toBeLessThanOrEqual(300);
    }
    expect(plans.map((p) => p.index)).toEqual([0, 1]);
  });

  it('a long silence between cues ends a window; cues come in time order; textless cues are left out; the pad stops at 0', () => {
    const plans = planAlignWindows([cue(600, 610, 'Later.'), cue(0.2, 5, 'First.'), cue(6, 7, '  '), cue(5, 9, 'Second.')]);
    expect(plans.map((p) => ({ text: p.text, audioStart: p.audioStart, audioEnd: p.audioEnd }))).toEqual([
      { text: 'First. Second.', audioStart: 0, audioEnd: 9.5 },
      { text: 'Later.', audioStart: 599.5, audioEnd: 610.5 },
    ]);
  });

  it('a single cue longer than a window is refused by name, its stretch in HH:MM:SS, never split', () => {
    const run = () => planAlignWindows([cue(0, 5, 'Fine.'), cue(600, 850, 'A very long stretch of music captioned as one line.')]);
    expect(run).toThrow(AlignPlanError);
    expect(run).toThrow(/00:10:00 to 00:14:10 runs 250 s, longer than the 240 s/);
  });

  it('no cues, no windows', () => {
    expect(planAlignWindows([])).toEqual([]);
  });
});

describe("the aligner's items as words", () => {
  const plan: AlignWindowPlan = { index: 0, cueStart: 100, cueEnd: 103, audioStart: 99.5, audioEnd: 103.5, text: "Don't stop. Go now!", cues: 2 };

  it('moves items into the video’s time and gives them the punctuated text, "don\'t" whole on its first token’s start', () => {
    const words = windowWords(plan, [
      { text: 'Don', start: 0.5, end: 0.7 },
      { text: 't', start: 0.7, end: 0.9 },
      { text: 'stop', start: 0.9, end: 1.3 },
      { text: 'Go', start: 1.5, end: 1.7 },
      { text: 'now', start: 1.7, end: 2.0 },
    ]);
    expect(words.map((w) => [+w.start.toFixed(3), +w.end.toFixed(3), w.word])).toEqual([
      [100, 100.4, "Don't"],
      [100.4, 100.8, 'stop.'],
      [101, 101.2, 'Go'],
      [101.2, 101.5, 'now!'],
    ]);
  });

  const two: AlignWindowPlan[] = [
    { index: 0, cueStart: 0, cueEnd: 240, audioStart: 0, audioEnd: 240.5, text: 'One two.', cues: 1 },
    { index: 1, cueStart: 240, cueEnd: 300, audioStart: 239.5, audioEnd: 300.5, text: 'Three.', cues: 1 },
  ];

  it('joins the windows in order; a word the pad let start before the last one starts with it', () => {
    const alignment: Alignment = {
      model: 'qwen3-aligner',
      windows: [
        { index: 0, items: [{ text: 'One', start: 239, end: 239.4 }, { text: 'two', start: 239.8, end: 240.2 }], error: null },
        // Placed inside the pad: 239.5 + 0.1 = 239.6, before "two" at 239.8.
        { index: 1, items: [{ text: 'Three', start: 0.1, end: 0.9 }], error: null },
      ],
    };
    const words = alignmentToWords(two, alignment, 'mac');
    expect(words.map((w) => w.word)).toEqual(['One', 'two.', 'Three.']);
    expect(words[2].start).toBeCloseTo(239.8);
    expect(words[2].end).toBeCloseTo(240.4);
  });

  it('a failed window, or one with no result, fails the whole run naming each stretch; no words come back', () => {
    const alignment: Alignment = {
      model: 'qwen3-aligner',
      windows: [{ index: 0, items: null, error: 'the text is longer than the audio can hold' }],
    };
    let caught: unknown;
    try {
      alignmentToWords(two, alignment, 'mac');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AlignWindowsFailed);
    expect((caught as AlignWindowsFailed).stretches).toEqual(['00:00:00 to 00:04:00', '00:04:00 to 00:05:00']);
    expect((caught as Error).message).toBe(
      'Crucible on mac could not align the words of 2 stretches 00:00:00 to 00:04:00 (the text is longer than the audio can hold); 00:04:00 to 00:05:00 (no result came back for it). No words were kept.',
    );
    expect(isTranscriptionRetryable(caught)).toBe(false);
  });
});

// ── against the fake Crucible ─────────────────────────────────────────────

let fake: FakeCrucible;
let h: Harness;
let ledger: InFlightLedger;
let svc: CrucibleTranscriptionService;
let audioDir: string;

async function wire(opts: Parameters<typeof startFakeCrucible>[0] = {}, url?: string): Promise<void> {
  fake = await startFakeCrucible({ ...stockedForBriefcase(), ...opts });
  h = harness();
  h.registry.add({ name: 'mac', url: url ?? fake.url, token: fake.token });
  ledger = InFlightLedger.inDir(h.dir, () => undefined);
  svc = new CrucibleTranscriptionService(new CrucibleServersService(h.registry, h.factory), h.probes, h.factory, ledger);
  svc.jobTiming = { doorDelaysMs: [5], streamDelaysMs: [5, 5, 5] };
  audioDir = tempDir('align-audio-');
}

afterEach(async () => {
  await fake?.close();
});

const PLANS: AlignWindowPlan[] = [
  { index: 0, cueStart: 10, cueEnd: 200, audioStart: 9.5, audioEnd: 200.5, text: "Welcome back. Don't go!", cues: 2 },
  { index: 1, cueStart: 260, cueEnd: 300, audioStart: 259.5, audioEnd: 300.5, text: 'Thanks for watching.', cues: 1 },
];

function windowsOnDisk(plans: AlignWindowPlan[] = PLANS) {
  return plans.map((plan) => {
    const file = path.join(audioDir, `${plan.index}.flac`);
    fs.writeFileSync(file, Buffer.alloc(4096 + plan.index, 3));
    return { plan, file };
  });
}

describe('one align job over every window', () => {
  it('uploads each window, submits ONE align job with the text and language, and maps the alignment to words', async () => {
    await wire();
    const seen: Array<{ percent: number; message: string }> = [];
    const outcome = await svc.align({
      server: 'mac', model: 'qwen3-aligner', language: 'en', windows: windowsOnDisk(), localId: 'job-7',
      onProgress: (percent, message) => seen.push({ percent, message }),
    });

    expect(fake.uploads.map((u) => [u.filename, u.bytes])).toEqual([['0.flac', 4096], ['1.flac', 4097]]);
    expect(fake.jobs).toHaveLength(1);
    const job = fake.jobs[0];
    expect(job).toMatchObject({ type: 'align', model: 'qwen3-aligner', client: CRUCIBLE_CLIENT_NAME, status: 'done' });
    expect(job.params).toEqual({ language: 'en', chunks: [{ index: 0, text: "Welcome back. Don't go!" }, { index: 1, text: 'Thanks for watching.' }] });
    expect(job.inputs).toEqual({ '0.flac': fake.uploads[0].blobId, '1.flac': fake.uploads[1].blobId });
    expect((fake.requestsTo('/v1/jobs', 'POST')[0].body as Record<string, unknown>)['client_ref']).toMatch(/^briefcase:align-words:job-7:[0-9a-f]{8}$/);

    // The fake places each token 0.4 s apart from 0.5 s into the window's audio.
    expect(outcome.model).toBe('qwen3-aligner');
    expect(outcome.jobId).toBe(job.jobId);
    expect(outcome.words.map((w) => [+w.start.toFixed(3), +w.end.toFixed(3), w.word])).toEqual([
      [10, 10.4, 'Welcome'],
      [10.4, 10.8, 'back.'],
      [10.8, 11.6, "Don't"],
      [11.6, 12, 'go!'],
      [260, 260.4, 'Thanks'],
      [260.4, 260.8, 'for'],
      [260.8, 261.2, 'watching.'],
    ]);

    expect(seen[0].message).toBe('Sending the audio to Crucible on mac...');
    expect(seen).toContainEqual({ percent: 57, message: 'Aligning words on mac... 1 of 2 stretches' });
    expect(seen.at(-1)).toEqual({ percent: 94, message: 'Aligning words on mac... 2 of 2 stretches' });
    for (let i = 1; i < seen.length; i++) expect(seen[i].percent).toBeGreaterThanOrEqual(seen[i - 1].percent);
    // Written down while it ran, settled when it ended.
    expect(ledger.read()).toEqual([]);
  });

  it('a window the aligner failed fails the run naming its stretch; nothing comes back', async () => {
    await wire({ align: { result: (chunk) => (chunk.index === 1 ? { error: 'no speech found' } : [{ text: 'x', start: 0, end: 1 }]) } });
    await expect(svc.align({ server: 'mac', model: 'qwen3-aligner', language: 'en', windows: windowsOnDisk(), localId: 'job-8' }))
      .rejects.toMatchObject({ name: 'AlignWindowsFailed', stretches: ['00:04:20 to 00:05:00'], message: expect.stringContaining('00:04:20 to 00:05:00 (no speech found)') });
    expect(ledger.read()).toEqual([]);
  });

  it('a job the server ran and failed fails with its message, named as an alignment', async () => {
    await wire({ align: { failWith: { code: 'aligner_crashed', message: 'the worker exited' } } });
    const err = await svc.align({ server: 'mac', model: 'qwen3-aligner', language: 'en', windows: windowsOnDisk(), localId: 'job-9' }).catch((e) => e);
    expect(err).toBeInstanceOf(CrucibleAsrJobFailed);
    expect(err.message).toBe("Crucible on mac could not align this video's words (aligner_crashed): the worker exited");
    expect(isTranscriptionRetryable(err)).toBe(false);
  });

  it('a server that is not there is unavailable, which the queue parks on', async () => {
    await wire({}, await unusedLoopbackUrl());
    const err = await svc.align({ server: 'mac', model: 'qwen3-aligner', language: 'en', windows: windowsOnDisk(), localId: 'job-10' }).catch((e) => e);
    expect(err).toBeInstanceOf(CrucibleAsrUnavailable);
    expect(err.code).toBe('crucible_unreachable');
    expect(isTranscriptionRetryable(err)).toBe(true);
  });

  it('the venue: the selected server with the aligner, or none with why', async () => {
    await wire();
    expect(await svc.alignRoute()).toEqual({ kind: 'crucible', server: 'mac', model: 'qwen3-aligner' });
    await fake.close();
    const stocked = stockedForBriefcase();
    await wire({ ...stocked, catalog: stocked.catalog.map((row) => (row.id === 'qwen3-aligner' ? { ...row, installed: false } : row)) });
    expect(await svc.alignRoute()).toEqual({ kind: 'none', reason: 'Crucible on mac has not downloaded qwen3-aligner (the word aligner) yet.' });
  });
});

// ── the align-words task's body ─────────────────────────────────────────

const SRT = [
  '1', '00:00:10,000 --> 00:00:14,000', 'Welcome back.', '',
  '2', '00:00:14,000 --> 00:00:20,000', "Don't go!", '',
  '3', '00:04:20,000 --> 00:04:25,000', 'Thanks for watching.', '',
].join('\n');

function bodyRig(opts: { transcript?: { srt_format: string | null; language: string | null } | null } = {}) {
  const dir = tempDir('align-task-');
  const videoPath = path.join(dir, 'video.mp4');
  fs.writeFileSync(videoPath, Buffer.alloc(16, 1));
  const saved: unknown[][] = [];
  const listeners: Array<(change: unknown) => void> = [];
  const db = {
    getCurrentDbPath: () => '/libs/a/library.db',
    getVideoById: (id: string) => (id === 'v1' ? { id: 'v1', current_path: videoPath } : null),
    getTranscript: () => (opts.transcript === undefined ? { srt_format: SRT, language: 'en' } : opts.transcript),
    saveTranscriptWordsAt: (...args: unknown[]) => { saved.push(args); },
    onTranscriptWordsChanged: (l: (change: unknown) => void) => { listeners.push(l); return () => undefined; },
  };
  const cuts: Array<{ start: number; duration: number; file: string }> = [];
  const ffmpeg = {
    extractAudioWindow: async (_src: string, start: number, duration: number, file: string) => {
      cuts.push({ start, duration, file });
      fs.writeFileSync(file, Buffer.alloc(2048, 5));
    },
  };
  const progress: Array<[number, string]> = [];
  const emitted: Array<[string, unknown]> = [];
  const events = {
    emitTaskProgress: (_job: string, type: string, percent: number, message: string) => { expect(type).toBe('align-words'); progress.push([percent, message]); },
    emitEvent: (name: string, data: unknown) => { emitted.push([name, data]); },
  };
  const service = new AlignWordsService(db as never, ffmpeg as never, svc, events as never);
  return { service, saved, cuts, progress, emitted, listeners };
}

describe('the align-words task', () => {
  it('cuts each window’s audio, aligns them in one job, and stores every word for the SRT they came from, in the library it started in', async () => {
    await wire();
    const r = bodyRig();
    const result = await r.service.alignWords('v1', 'job-1', { kind: 'crucible', server: 'mac', model: 'qwen3-aligner' });
    expect(result).toEqual({ success: true, data: { wordCount: 7 } });
    // Two windows: the first two cues, then the one four minutes on.
    expect(r.cuts.map((c) => [c.start, c.duration])).toEqual([[9.5, 11], [259.5, 6]]);
    expect(r.saved).toHaveLength(1);
    const [dbPath, videoId, words, source, model, forSrt] = r.saved[0] as [string, string, Array<{ start: number; end: number; text: string }>, string, string, string];
    expect([dbPath, videoId, source, model, forSrt]).toEqual(['/libs/a/library.db', 'v1', 'align', 'qwen3-aligner', SRT]);
    expect(words.map((w) => w.text)).toEqual(['Welcome', 'back.', "Don't", 'go!', 'Thanks', 'for', 'watching.']);
    expect(words[4].start).toBeCloseTo(260);
    // The cut audio is gone.
    for (const c of r.cuts) expect(fs.existsSync(path.dirname(c.file))).toBe(false);
    expect(r.progress[0]).toEqual([0, 'Cutting the audio...']);
    expect(r.progress.at(-1)).toEqual([100, 'Aligned 7 words']);
  });

  it('a failed window fails the task by its stretch and stores nothing; the cut audio is still removed', async () => {
    await wire({ align: { result: (chunk) => (chunk.index === 1 ? { error: 'no speech found' } : [{ text: 'Welcome', start: 0.5, end: 1 }]) } });
    const r = bodyRig();
    const result = await r.service.alignWords('v1', 'job-2', { kind: 'crucible', server: 'mac', model: 'qwen3-aligner' });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/00:04:20 to 00:04:25 \(no speech found\)\. No words were kept\./);
    expect(r.saved).toEqual([]);
    for (const c of r.cuts) expect(fs.existsSync(path.dirname(c.file))).toBe(false);
  });

  it('Crucible not answering is rethrown for the queue to park on, never a failure and never another way', async () => {
    await wire({}, await unusedLoopbackUrl());
    const r = bodyRig();
    const err = await r.service.alignWords('v1', 'job-3', { kind: 'crucible', server: 'mac', model: 'qwen3-aligner' }).catch((e) => e);
    expect(isTranscriptionRetryable(err)).toBe(true);
    expect(r.saved).toEqual([]);
  });

  it('with no placement, no server that can align is a park too', async () => {
    await wire({}, await unusedLoopbackUrl());
    const r = bodyRig();
    const err = await r.service.alignWords('v1', 'job-4').catch((e) => e);
    expect(err).toBeInstanceOf(TranscriptionUnavailableError);
    expect(err.message).toBe("Crucible on mac isn't answering.");
    expect(r.cuts).toEqual([]);
  });

  it('a video with no transcript, or in a language the aligner does not take, fails by name before any audio is cut', async () => {
    await wire();
    const none = bodyRig({ transcript: null });
    expect(await none.service.alignWords('v1', 'job-5', { kind: 'crucible', server: 'mac', model: 'qwen3-aligner' }))
      .toEqual({ success: false, error: 'This video has no transcript to align. Transcribe it first.' });
    const greek = bodyRig({ transcript: { srt_format: SRT, language: 'el' } });
    const result = await greek.service.alignWords('v1', 'job-6', { kind: 'crucible', server: 'mac', model: 'qwen3-aligner' });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/^Qwen3's aligner places words in en, de, .*; "el" is not one of them\.$/);
    expect([...none.cuts, ...greek.cuts]).toEqual([]);
    expect(fake.jobs).toEqual([]);
  });

  it('every change to a video’s words goes to the renderer as transcript-words-changed', async () => {
    await wire();
    const r = bodyRig();
    r.service.onModuleInit();
    r.listeners.forEach((l) => l({ videoId: 'v1', wordCount: 7, source: 'align' }));
    expect(TRANSCRIPT_WORDS_CHANGED_EVENT).toBe('transcript-words-changed');
    expect(r.emitted).toEqual([['transcript-words-changed', { videoId: 'v1', wordCount: 7, source: 'align' }]]);
  });
});
