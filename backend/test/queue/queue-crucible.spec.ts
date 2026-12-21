/**
 * The queue with the REAL lanes against the fake Crucible (migration plan §7,
 * P4): the reservation (load + lease before the task starts, released after),
 * the ledger around it, parking on a busy card at the preflight, at the door
 * and inside the run, re-admission when the card frees, cancel mid-run, the
 * lane strip and the Running/Paused switch, and the download regression:
 * twenty downloads with Crucible unreachable run exactly as before.
 */
import { CRUCIBLE_CLIENT_NAME } from '../../src/crucible/client-factory';
import { AIProviderService } from '../../src/analysis/ai-provider.service';
import { isCancellation } from '../../src/analysis/cancellation';
import { CrucibleServersService } from '../../src/crucible/crucible-servers.service';
import { InFlightLedger } from '../../src/crucible/in-flight-ledger';
import { CrucibleTranscriptionService } from '../../src/crucible/asr/crucible-transcription.service';
import { CrucibleChatService } from '../../src/crucible/llm/crucible-chat.service';
import { CrucibleLanesService } from '../../src/queue/crucible-lanes';
import { crucibleTargetOf } from '../../src/crucible/llm/target';
import type { TaskResult } from '../../src/common/interfaces/task.interface';
import { startFakeCrucible, unusedLoopbackUrl, type FakeCrucible } from '../fake-crucible/fake-crucible';
import { harness, type Harness } from '../crucible/harness';
import { tempDir } from '../crucible/helpers';
import { analyzeJob, downloadJob, gate, makeRig, StubReadiness, tick, until, type Rig } from './queue-rig';

const savedEnv = { ...process.env };
const BUSY = { client: 'bookforge crucible-client/1.0.6', type: 'tts', progress: 0.4 };

let fake: FakeCrucible;
let h: Harness;
let ledger: InFlightLedger;
let chat: CrucibleChatService;
let lanes: CrucibleLanesService;
let provider: AIProviderService;
let offset = 0;

async function wire(url?: string): Promise<void> {
  h = harness();
  h.registry.add({ name: 'mac', url: url ?? fake.url, token: fake.token });
  ledger = InFlightLedger.inDir(h.dir, () => undefined);
  const servers = new CrucibleServersService(h.registry, h.factory);
  chat = new CrucibleChatService(servers, h.factory, h.probes, ledger);
  const transcription = new CrucibleTranscriptionService(servers, h.probes, h.factory, ledger);
  lanes = new CrucibleLanesService(servers, h.probes, chat, h.factory, h.registry, transcription, ledger);
  lanes.now = () => Date.now() + offset;
  lanes.sweepTiming = { confirmForMs: 200, pollEveryMs: 20 };
  provider = new AIProviderService(chat);
}

/** An analysis body that makes real calls through the provider, as ai-analysis does. */
function analysisThatCalls(models: string[], hooks: { between?: () => Promise<void> | void; seen?: string[][]; signal?: AbortSignal } = {}) {
  return async (): Promise<TaskResult> => {
    try {
      for (const [i, model] of models.entries()) {
        if (i > 0) await hooks.between?.();
        hooks.seen?.push(ledger.read().map((r) => `${r.kind}:${r.model}`));
        await provider.generateText('prompt', { provider: 'local', model }, 'chapter', { signal: hooks.signal });
      }
      return { success: true, data: { sectionsCount: 1 } };
    } catch (error) {
      // media-operations' own rule: a cancellation (and a park) is a result, not a throw.
      if (isCancellation(error)) return { success: false, error: 'Analysis cancelled' };
      return { success: false, error: (error as Error).message };
    }
  };
}

beforeEach(async () => {
  offset = 0;
  process.env = { ...savedEnv, APPDATA: tempDir('queue-appdata-') };
  fake = await startFakeCrucible({ models: [{ id: 'qwen3.5-9b', paramsB: 9 }, { id: 'qwen3.5-4b', paramsB: 4 }], upstreams: { anthropic: { key: 'sk-ant-9999' } } });
});
afterEach(async () => {
  process.env = savedEnv;
  await fake.close();
});

function reask(rig: Rig): void {
  offset += 120_000;
  (rig.qm as any).processQueue();
}

describe('the reservation', () => {
  it('opens a session and loads the model on its server before the task starts, holds it across the run, closes it when no more work comes', async () => {
    await wire();
    const rig = makeRig(lanes);
    const seen: string[][] = [];
    rig.media.analyze = analysisThatCalls(['qwen3.5-9b', 'qwen3.5-9b'], { seen });
    const id = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-9b'));
    await until(() => rig.qm.getJob(id)?.status === 'completed');
    // The load (in the run's session) happened before the task started, once.
    // At the analysis engine's window: the engine reads its decisions from this
    // same model, and a reservation at the default window would load it twice.
    expect(fake.jobs.map((j) => [j.type, j.model, (j.params as any).context])).toEqual([['load-model', 'qwen3.5-9b', 32768]]);
    expect(fake.sessions.opened).toEqual([{ sessionId: 'ses-1', client: CRUCIBLE_CLIENT_NAME, act: 'analysis' }]);
    const startedAt = rig.events.findIndex((e) => e.name === 'task.started');
    expect(rig.events[startedAt].data).toMatchObject({ jobId: id, pool: 'lane', lane: 'gpu:mac', venue: 'mac' });
    // Inside the run the session was on the ledger, naming its model; once the
    // queue has no more work for the server, closed and gone.
    expect(seen).toEqual([['session:qwen3.5-9b'], ['session:qwen3.5-9b']]);
    await until(() => fake.openSession() === null, 2_000, 'the batch to let go');
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
    expect(fake.openSession()).toBeNull();
    expect(ledger.read()).toEqual([]);
    expect(rig.qm.getJob(id)).toMatchObject({ lane: 'gpu:mac', venue: 'mac' });
  });
});

describe('the reservation of a model the analysis engine does not read from', () => {
  it('loads at the model\'s own default window', async () => {
    await wire();
    const rig = makeRig(lanes);
    rig.media.analyze = analysisThatCalls(['qwen3.5-4b']);
    const id = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-4b'));
    await until(() => rig.qm.getJob(id)?.status === 'completed');
    expect(fake.jobs.map((j) => [j.type, j.model, (j.params as any).context])).toEqual([['load-model', 'qwen3.5-4b', undefined]]);
  });
});

describe('the reservation of the largest (local:largest)', () => {
  it('is placed as the largest, opens the run\'s session with act generate + the server\'s uncapped pick, and every call names it', async () => {
    await fake.close();
    fake = await startFakeCrucible({ models: [{ id: 'qwen3.5-9b', paramsB: 9 }, { id: 'qwen4-35b-a3b', paramsB: 35 }, { id: 'qwen5-70b', paramsB: 70, installed: false }], version: '2.0.19' });
    await wire();
    const rig = makeRig(lanes);
    rig.media.analyze = analysisThatCalls(['largest', 'largest']);
    const id = rig.qm.addJob(analyzeJob('v1', 'local:largest'));
    await until(() => rig.qm.getJob(id)?.status === 'completed');
    expect(rig.qm.getJob(id)).toMatchObject({ lane: 'gpu:mac', venue: 'mac' });
    expect(fake.requestsTo('/v1/queue/sessions', 'POST').map((r) => r.body)).toEqual([{ act: 'generate', model: 'qwen4-35b-a3b' }]);
    expect(fake.jobs).toHaveLength(0);
    expect(fake.chatBodies().map((b) => b['model'])).toEqual(['qwen4-35b-a3b', 'qwen4-35b-a3b']);
    await until(() => fake.openSession() === null, 2_000, 'the batch to let go');
    expect(fake.sessions.closed.map((x) => x.sessionId)).toEqual(fake.sessions.opened.map((x) => x.sessionId));
    expect(ledger.read()).toEqual([]);
  });

  it('nothing to pick: the task fails with the server\'s refusal by code, and runs nothing', async () => {
    await fake.close();
    fake = await startFakeCrucible({ models: [{ id: 'qwen3.5-9b', paramsB: 9 }], picks: { pick: () => null }, version: '2.0.19' });
    await wire();
    const rig = makeRig(lanes);
    rig.media.analyze = analysisThatCalls(['largest']);
    const id = rig.qm.addJob(analyzeJob('v1', 'local:max-27b'));
    await until(() => ['failed', 'completed'].includes(rig.qm.getJob(id)?.status ?? ''));
    expect(rig.qm.getJob(id)?.status).toBe('failed');
    expect(JSON.stringify(rig.qm.getJob(id))).toMatch(/nothing_fits/);
    expect(fake.chatBodies()).toHaveLength(0);
    expect(fake.jobs).toHaveLength(0);
  });
});

describe('an ollama: choice the server has a model of its own for', () => {
  it('is placed on the GPU lane as that local model, loaded in a session before the task, and every call runs on it', async () => {
    await wire();
    const rig = makeRig(lanes);
    rig.media.analyze = async (): Promise<TaskResult> => {
      await provider.generateText('prompt', { provider: 'ollama', model: 'qwen3.5:9b' }, 'chapter');
      await provider.generateText('prompt', { provider: 'ollama', model: 'qwen3.5:9b' }, 'flags');
      return { success: true, data: { sectionsCount: 1 } };
    };
    const id = rig.qm.addJob(analyzeJob('v1', 'ollama:qwen3.5:9b'));
    await until(() => rig.qm.getJob(id)?.status === 'completed');
    expect(rig.qm.getJob(id)).toMatchObject({ lane: 'gpu:mac', venue: 'mac' });
    expect(fake.jobs.map((j) => [j.type, j.model])).toEqual([['load-model', 'qwen3.5-9b']]);
    expect(fake.chatBodies().map((b) => b['model'])).toEqual(['qwen3.5-9b', 'qwen3.5-9b']);
    expect(fake.sessions.opened).toHaveLength(1);
    await until(() => fake.openSession() === null, 2_000, 'the batch to let go');
    expect(fake.sessions.closed.map((x) => x.sessionId)).toEqual(fake.sessions.opened.map((x) => x.sessionId));
  });
});

describe('the batch: a GPU lane keeps its session and model for its next task', () => {
  const LOCAL_9B = crucibleTargetOf('local', 'qwen3.5-9b');
  /** A lane admission on mac's GPU lane, as the queue makes one. */
  const admission = (target = LOCAL_9B, signal = new AbortController().signal) => ({
    lane: 'gpu:mac', server: 'mac', target, signal, localId: 'job', onActivity: () => undefined,
  });
  const ok = async (): Promise<TaskResult> => ({ success: true, data: {} });

  it('analyses queued together share one session and one load; it closes once the queue has no more for the server', async () => {
    await wire();
    const rig = makeRig(lanes);
    const inSession: Array<string | null> = [];
    rig.media.analyze = async () => {
      inSession.push(fake.openSession()?.sessionId ?? null);
      return analysisThatCalls(['qwen3.5-9b'])();
    };
    const ids = ['v1', 'v2', 'v3'].map((v) => rig.qm.addJob(analyzeJob(v, 'local:qwen3.5-9b')));
    await until(() => ids.every((id) => rig.qm.getJob(id)?.status === 'completed'));
    expect(fake.jobs.map((j) => [j.type, j.model])).toEqual([['load-model', 'qwen3.5-9b']]);
    expect(inSession).toEqual(['ses-1', 'ses-1', 'ses-1']);
    await until(() => fake.openSession() === null, 2_000, 'the batch to let go');
    expect(fake.sessions.opened).toHaveLength(1);
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
    expect(ledger.read()).toEqual([]);
  });

  it('upstream analyses that run the scorer on the card (as claude-cli ones do) load the scorer\'s model once for the batch', async () => {
    await wire();
    const rig = makeRig(lanes);
    // The scorer stage's own calls, on the server's card.
    rig.media.analyze = analysisThatCalls(['qwen3.5-9b']);
    const ids = ['v1', 'v2'].map((v) => rig.qm.addJob(analyzeJob(v, 'claude:claude-sonnet-5')));
    await until(() => ids.every((id) => rig.qm.getJob(id)?.status === 'completed'));
    expect(rig.qm.getJob(ids[1])).toMatchObject({ lane: 'gpu:mac' });
    expect(fake.jobs.map((j) => [j.type, j.model])).toEqual([['load-model', 'qwen3.5-9b']]);
    await until(() => fake.openSession() === null, 2_000, 'the batch to let go');
    expect(fake.sessions.opened).toHaveLength(1);
  });

  it('a task placed with another model lets the batch go and starts its own', async () => {
    await wire();
    const rig = makeRig(lanes);
    rig.media.analyze = (videoId) => analysisThatCalls([videoId === 'v2' ? 'qwen3.5-4b' : 'qwen3.5-9b'])();
    const first = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-9b'));
    const second = rig.qm.addJob(analyzeJob('v2', 'local:qwen3.5-4b'));
    await until(() => [first, second].every((id) => rig.qm.getJob(id)?.status === 'completed'));
    expect(fake.jobs.map((j) => j.model)).toEqual(['qwen3.5-9b', 'qwen3.5-4b']);
    await until(() => fake.openSession() === null, 2_000, 'the batch to let go');
    expect(fake.sessions.closed.map((x) => x.sessionId)).toEqual(['ses-1', 'ses-2']);
  });

  it('a task that fails lets the batch go before its failure is reported, and the next task starts clean', async () => {
    await wire();
    const rig = makeRig(lanes);
    rig.media.analyze = async (videoId) => {
      const result = await analysisThatCalls(['qwen3.5-9b'])();
      return videoId === 'v1' ? { success: false, error: 'the transcript is missing' } : result;
    };
    const failed = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-9b'));
    await until(() => rig.qm.getJob(failed)?.status === 'failed');
    expect(fake.openSession()).toBeNull();
    expect(ledger.read()).toEqual([]);
    const next = rig.qm.addJob(analyzeJob('v2', 'local:qwen3.5-9b'));
    await until(() => rig.qm.getJob(next)?.status === 'completed');
    expect(fake.sessions.opened.map((x) => x.sessionId)).toEqual(['ses-1', 'ses-2']);
    rig.qm.onModuleDestroy();
  });

  it('with nothing started on the lane after it, the batch lets go after its grace', async () => {
    await wire();
    lanes.batchGraceMs = 50;
    await lanes.runAdmitted(admission(), ok);
    expect(fake.openSession()).toMatchObject({ sessionId: 'ses-1' });
    await until(() => fake.openSession() === null, 2_000, 'the grace to run out');
    expect(ledger.read()).toEqual([]);
  });

  it('on a Mac a transcribe runs beside the batch (an asr job never touches the resident model), and the next analysis finds the model loaded', async () => {
    await wire();
    await lanes.runAdmitted(admission(), ok);
    let during: string | null = null;
    await lanes.runJobAdmitted({ server: 'mac', type: 'transcribe', signal: new AbortController().signal }, async () => {
      during = fake.openSession()?.sessionId ?? null;
      return { success: true, data: {} };
    });
    expect(during).toBe('ses-1');
    await lanes.runAdmitted(admission(), ok);
    expect(fake.jobs.map((j) => j.model)).toEqual(['qwen3.5-9b']);
    expect(fake.sessions.opened).toHaveLength(1);
    lanes.releaseIdleBatches(new Set());
    await until(() => fake.openSession() === null, 2_000, 'the batch to let go');
  });

  it('on a card (cuda-linux) a transcribe, and anywhere an alignment, runs only after the batch has let go', async () => {
    await fake.close();
    fake = await startFakeCrucible({ models: [{ id: 'qwen3.5-9b', paramsB: 9 }], backend: 'cuda-linux' });
    await wire();
    const job = (type: string) => lanes.runJobAdmitted({ server: 'mac', type, signal: new AbortController().signal }, async () => fake.openSession());
    await lanes.runAdmitted(admission(), ok);
    expect(await job('transcribe')).toBeNull();
    await fake.close();
    fake = await startFakeCrucible({ models: [{ id: 'qwen3.5-9b', paramsB: 9 }] });
    await wire();
    await lanes.runAdmitted(admission(), ok);
    expect(await job('align-words')).toBeNull();
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
  });

  it('between two tasks the batch is in nobody\'s way: a run opening a session there (an Ask answer on another model) takes the server', async () => {
    await wire();
    const release = gate<void>();
    let entered = false;
    const running = lanes.runAdmitted(admission(), async () => {
      entered = true;
      await release.promise;
      return { success: true, data: {} };
    });
    await until(() => entered);
    expect(chat.otherRunsOn('mac')).toEqual([{ model: 'qwen3.5-9b', yields: false }]);
    release.resolve();
    await running;
    expect(chat.otherRunsOn('mac')).toEqual([{ model: 'qwen3.5-9b', yields: true }]);
    await chat.withRun(() => chat.chat({ model: 'qwen3.5-4b', prompt: 'ask' }));
    expect(fake.sessions.closed.map((x) => x.sessionId)).toEqual(['ses-1', 'ses-2']);
    // The next task finds no batch and starts its own.
    await lanes.runAdmitted(admission(), ok);
    expect(fake.sessions.opened).toHaveLength(3);
    lanes.releaseIdleBatches(new Set());
    await until(() => fake.openSession() === null, 2_000, 'the batch to let go');
  });

  it('a task still unwinding in the batch (the stall watchdog freed its lane) is not joined: the next one waits behind it in a batch of its own', async () => {
    await wire();
    const release = gate<void>();
    let entered = false;
    const stalled = lanes.runAdmitted(admission(), async () => {
      entered = true;
      await release.promise;
      return { success: false, error: 'Stalled' };
    });
    await until(() => entered);
    let ran = false;
    const next = lanes.runAdmitted(admission(), async () => {
      ran = true;
      return { success: true, data: {} };
    });
    await tick(50);
    expect(ran).toBe(false);
    release.resolve();
    await stalled;
    await next;
    expect(ran).toBe(true);
    expect(fake.sessions.opened.map((x) => x.sessionId)).toEqual(['ses-1', 'ses-2']);
    expect(fake.sessions.closed[0]).toEqual({ sessionId: 'ses-1', reason: 'client' });
    lanes.releaseIdleBatches(new Set());
    await until(() => fake.openSession() === null, 2_000, 'the batch to let go');
  });
});

describe('parking against the fake', () => {
  it("parks on the holder's sentence when another app has the card, and starts by itself when it frees", async () => {
    await wire();
    fake.inject({ serverBusy: BUSY });
    const rig = makeRig(lanes);
    rig.media.analyze = analysisThatCalls(['qwen3.5-9b']);
    const id = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-9b'));
    await until(() => rig.qm.getJob(id)?.parkedReason !== undefined);
    expect(rig.qm.getJob(id)).toMatchObject({ status: 'pending', parkedReason: 'Crucible is busy: bookforge, tts 40% done' });
    expect(fake.jobs).toHaveLength(0); // the preflight saved a doomed load
    expect(rig.qm.hasActiveTasks()).toBe(false);
    fake.inject({});
    lanes.forgetActivity();
    reask(rig);
    await until(() => rig.qm.getJob(id)?.status === 'completed');
    expect(rig.events.some((e) => e.name === 'task.failed')).toBe(false);
  });

  it("a session taken out of Crucible's line parks with the reason", async () => {
    await wire();
    fake.inject({ queueLine: { positions: [1], then: { removed: 'expired' } } });
    const rig = makeRig(lanes);
    const id = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-9b'));
    await until(() => rig.qm.getJob(id)?.parkedReason !== undefined);
    expect(rig.qm.getJob(id)?.parkedReason).toMatch(/Crucible ended the wait for a session \(expired\)/);
    expect(rig.qm.getLanePool().size).toBe(0);
    expect(rig.media.started('analyze')).toHaveLength(0);
    rig.qm.onModuleDestroy();
  });

  it("a session Crucible refuses FAILS the task with the server's reason: never parked, never asked again", async () => {
    await wire();
    const message = 'cannot give qwen3.5-9b a KV cache at 16384 tokens: ... This card affords 14_247 tokens';
    fake.inject({ queueLine: { positions: [1], then: { refused: { code: 'context_unaffordable', message } } } });
    const rig = makeRig(lanes);
    const id = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-9b'));
    await until(() => rig.qm.getJob(id)?.status === 'failed');
    expect(rig.qm.getJob(id)?.parkedReason).toBeUndefined();
    expect(rig.qm.getJob(id)?.error).toBe(`Crucible "mac" refused the session: ${message}`);
    expect(rig.events.find((e) => e.name === 'task.failed')).toBeDefined();
    expect(rig.media.started('analyze')).toHaveLength(0);
    expect(rig.qm.getLanePool().size).toBe(0);
    rig.qm.onModuleDestroy();
  });

  it('a busy card met INSIDE the run (a second model) parks the task, closes its session, and keeps nothing', async () => {
    await wire();
    const rig = makeRig(lanes);
    let runs = 0;
    rig.media.analyze = async () => {
      runs++;
      return analysisThatCalls(['qwen3.5-9b', 'qwen3.5-4b'], {
        between: () => { if (runs === 1) fake.inject({ serverBusy: BUSY }); },
      })();
    };
    const id = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-9b'));
    await until(() => rig.qm.getJob(id)?.parkedReason !== undefined);
    // The door's own sentence (the SDK's busyLine for the 409 on the second load).
    expect(rig.qm.getJob(id)).toMatchObject({ status: 'pending', parkedReason: expect.stringMatching(/bookforge.*tts.*40% done/) });
    expect(rig.events.some((e) => e.name === 'task.failed')).toBe(false);
    expect(fake.openSession()).toBeNull();
    expect(ledger.read()).toEqual([]);
    fake.inject({});
    lanes.forgetActivity();
    reask(rig);
    await until(() => rig.qm.getJob(id)?.status === 'completed');
    expect(runs).toBe(2);
  });

  it("an unreachable server parks with \"isn't answering\"", async () => {
    await wire(await unusedLoopbackUrl());
    const rig = makeRig(lanes);
    const id = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-9b'));
    await until(() => rig.qm.getJob(id)?.parkedReason !== undefined);
    expect(rig.qm.getJob(id)?.parkedReason).toBe("Crucible on mac isn't answering.");
    rig.qm.onModuleDestroy();
  });
});

describe('REGRESSION: a load whose event stream is lost', () => {
  it('parks the lane task ("isn\'t answering") instead of failing the analysis', async () => {
    await wire();
    chat.loadStreamRetry = { firstMs: 10, maxMs: 20, budgetMs: 60 };
    fake.faults.resetAfterBytes = [{ match: { method: 'GET', path: /\/v1\/jobs\/[^/]+\/events$/ }, afterBytes: 0 }];
    const rig = makeRig(lanes);
    const id = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-9b'));
    await until(() => rig.qm.getJob(id)?.parkedReason !== undefined || rig.qm.getJob(id)?.status === 'failed');
    expect(rig.qm.getJob(id)).toMatchObject({ status: 'pending', parkedReason: "Crucible on mac isn't answering." });
    rig.qm.onModuleDestroy();
  });
});

describe('cancel against the fake', () => {
  it('cancelling a running lane task aborts its chat, closes its session and empties the ledger', async () => {
    await wire();
    fake.inject({ chatDelayMs: 5_000 });
    const rig = makeRig(lanes);
    const cancelled = gate<void>();
    // ai-analysis's own wiring: job.cancel-requested aborts the run's signal.
    const controller = new AbortController();
    rig.emitter.on('job.cancel-requested', () => controller.abort());
    rig.media.analyze = async () => {
      const result = await analysisThatCalls(['qwen3.5-9b'], { signal: controller.signal })();
      cancelled.resolve();
      return result;
    };
    const id = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-9b'));
    await until(() => fake.chatBodies().length === 1);
    expect(ledger.read()).toHaveLength(1);
    const active = rig.qm.getLanePool().get(id)!;
    rig.qm.cancelJob(id);
    expect(active.abort!.signal.aborted).toBe(true);
    await until(() => fake.openSession() === null, 2_000, 'the session to be closed');
    expect(rig.qm.getJob(id)?.status).toBe('cancelled');
    await cancelled.promise;
    await until(() => ledger.read().length === 0);
  }, 15_000);
});

describe('the lane strip', () => {
  it('draws the selected server\'s GPU lane and the cloud lane; a busy server keeps its work waiting there, and only selecting another server moves it', async () => {
    await wire();
    h.registry.add({ name: 'pc', url: 'http://127.0.0.1:9', token: 'tok-pc-0000000000000000' });
    fake.inject({ serverBusy: BUSY });
    const rig = makeRig(lanes);
    rig.qm.onModuleInit();
    let status = await rig.qm.getLanesStatus();
    expect(status.lanes.map((l) => [l.id, l.label, l.state, l.width])).toEqual([
      ['gpu:mac', 'GPU · mac', 'busy', 1],
      ['cloud', 'Cloud', 'ready', 2],
    ]);
    expect(status.lanes[0].detail).toBe('Crucible is busy: bookforge, tts 40% done');

    const id = rig.qm.addJob(analyzeJob('v1', 'local:qwen3.5-9b'));
    await until(() => rig.qm.getJob(id)?.parkedReason !== undefined);
    // Busy: it waits for mac. pc is registered, answers nothing, and is never tried.
    expect(rig.qm.getJob(id)?.venue).toBe('mac');
    status = await rig.qm.getLanesStatus();
    expect(status.lanes[0]).toMatchObject({ id: 'gpu:mac', waiting: 1 });

    h.registry.select('pc');
    await until(() => /Crucible on pc isn't answering/.test(rig.qm.getJob(id)?.parkedReason ?? ''));
    status = await rig.qm.getLanesStatus();
    expect(status.lanes.map((l) => l.id)).toEqual(['gpu:pc', 'cloud']);
    rig.qm.onModuleDestroy();
  });

  it('with no server registered there are no lanes to draw (and nothing else runs AI)', async () => {
    await wire();
    h.registry.remove('mac');
    const rig = makeRig(lanes);
    expect(await rig.qm.getLanesStatus()).toMatchObject({ lanes: [expect.objectContaining({ id: 'cloud' })] });
  });
});

describe('startup and quit sweeps through the lanes service', () => {
  it('startup gives back what a killed run left before any lane admits; quit gives back what a run still holds', async () => {
    await wire();
    const client = await h.factory.clientFor('mac');
    fake.setResident('qwen3.5-9b');
    const left = await client.session({ act: 'analysis' });
    ledger.record({ server: 'mac', kind: 'session', id: left.id, jobType: 'session', model: 'qwen3.5-9b', localId: 'old' });
    lanes.onModuleInit();
    await lanes.ready;
    expect(fake.openSession()).toBeNull();
    expect(ledger.read()).toEqual([]);

    fake.setResident('qwen3.5-4b');
    const held = await (await h.factory.clientFor('mac')).session({ act: 'analysis' });
    ledger.record({ server: 'mac', kind: 'session', id: held.id, jobType: 'session', model: 'qwen3.5-4b', localId: 'q' });
    await lanes.beforeApplicationShutdown();
    expect(fake.openSession()).toBeNull();
    expect(ledger.read()).toEqual([]);
  });
});

describe('REGRESSION: the quit sweep runs once', () => {
  it('beforeApplicationShutdown asked twice (two shutdown paths) sweeps once', async () => {
    await wire();
    const sweep = jest.spyOn(lanes, 'sweep');
    await Promise.all([lanes.beforeApplicationShutdown(), lanes.beforeApplicationShutdown()]);
    await lanes.beforeApplicationShutdown();
    expect(sweep.mock.calls.filter(([reason]) => reason === 'quitting')).toHaveLength(1);
  });
});

describe('REGRESSION: downloads, imports and processing are untouched', () => {
  async function run(rig: Rig): Promise<{ ms: number; ids: string[] }> {
    rig.media.delayMs = 15;
    const started = Date.now();
    const ids = Array.from({ length: 20 }, (_, i) => rig.qm.addJob(downloadJob(`https://example.com/v${i}`, 'local:qwen3.5-9b')));
    await until(() => ids.every((id) => rig.qm.getJob(id)?.currentTaskIndex === 2), 10_000, 'every download and import');
    return { ms: Date.now() - started, ids };
  }

  it('20 queued downloads with Crucible unreachable finish at the main pool’s 5-wide concurrency, and their analyses park with a reason', async () => {
    await wire(await unusedLoopbackUrl());
    // A startup sweep still running must not hold the main pool.
    let sweepDone!: () => void;
    lanes.ready = new Promise<void>((resolve) => { sweepDone = resolve; });
    const unreachable = new StubReadiness();
    unreachable.set({ state: 'unreachable', reason: "Crucible on mac isn't answering.", action: 'connect', server: null });
    const crucibleRig = makeRig(lanes, unreachable);
    const withCrucible = await run(crucibleRig);
    expect(crucibleRig.media.maxDownloads).toBe(5);
    expect(crucibleRig.media.started('download')).toHaveLength(20);
    expect(crucibleRig.media.started('import')).toHaveLength(20);

    // The same downloads with no AI task at all: the same concurrency, and no new waits.
    const plainRig = makeRig(lanes, unreachable);
    plainRig.media.delayMs = 15;
    const t0 = Date.now();
    const plain = Array.from({ length: 20 }, (_, i) => plainRig.qm.addJob(downloadJob(`https://example.com/p${i}`)));
    await until(() => plain.every((id) => plainRig.qm.getJob(id)?.status === 'completed'), 10_000, 'every plain download');
    const plainMs = Date.now() - t0;
    expect(plainRig.media.maxDownloads).toBe(5);
    expect(withCrucible.ms).toBeLessThan(plainMs * 2 + 200);

    // Now let the lanes run: every analysis parks, none fails, none runs.
    sweepDone();
    await until(() => withCrucible.ids.every((id) => crucibleRig.qm.getJob(id)?.parkedReason !== undefined), 10_000, 'every analysis to park');
    for (const id of withCrucible.ids) {
      expect(crucibleRig.qm.getJob(id)).toMatchObject({ status: 'pending', parkedReason: "Crucible on mac isn't answering." });
    }
    expect(crucibleRig.media.started('analyze')).toHaveLength(0);
    expect(crucibleRig.events.some((e) => e.name === 'task.failed')).toBe(false);
    crucibleRig.qm.onModuleDestroy();
    plainRig.qm.onModuleDestroy();
  }, 30_000);

  it('non-AI tasks (normalize, process-video) never ask for a venue and run in the main pool; a transcribe parks on Crucible, never elsewhere', async () => {
    await wire(await unusedLoopbackUrl());
    const place = jest.spyOn(lanes, 'place');
    const rig = makeRig(lanes);
    const ids = ['normalize-audio', 'process-video'].map((type) =>
      rig.qm.addJob({ videoId: `v-${type}`, tasks: [{ type, options: {} } as never] }));
    const transcribe = rig.qm.addJob({ videoId: 'v-t', tasks: [{ type: 'transcribe', options: {} } as never] });
    await until(() => ids.every((id) => rig.qm.getJob(id)?.status === 'completed'));
    await until(() => rig.qm.getJob(transcribe)?.parkedReason !== undefined);
    await tick(20);
    expect(place).not.toHaveBeenCalled();
    expect(rig.media.started('transcribe')).toHaveLength(0);
    expect(rig.qm.getJob(transcribe)).toMatchObject({ status: 'pending', parkedReason: expect.stringMatching(/isn't answering/) });
    expect([...rig.qm.getMainPool().values()]).toHaveLength(0);
    rig.qm.onModuleDestroy();
  });
});
