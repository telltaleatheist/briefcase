/**
 * The queue's align-words task: Crucible's `align` job over a transcript's
 * text. Refused at the door BY NAME when Crucible could never run it; placed
 * on its server's GPU lane like a transcription and reserved by its submit (no
 * model load, no session); parked when no server has the aligner or Crucible
 * stops answering, never run some other way; a failure the server stated
 * fails the task.
 */
import { CrucibleAsrUnavailable } from '../../src/crucible/asr/crucible-asr-job';
import { CrucibleTranscriptionService } from '../../src/crucible/asr/crucible-transcription.service';
import { CrucibleServersService } from '../../src/crucible/crucible-servers.service';
import { InFlightLedger } from '../../src/crucible/in-flight-ledger';
import { CrucibleChatService } from '../../src/crucible/llm/crucible-chat.service';
import { CrucibleRequiredError } from '../../src/crucible/readiness.service';
import type { TaskResult } from '../../src/common/interfaces/task.interface';
import type { WhisperRoute } from '../../src/media/whisper.service';
import { CrucibleLanesService } from '../../src/queue/crucible-lanes';
import { startFakeCrucible, stockedForBriefcase, unusedLoopbackUrl } from '../fake-crucible/fake-crucible';
import { harness } from '../crucible/harness';
import { alignWordsJob, gate, makeRig, StubLanes, StubReadiness, transcribeJob, until, type Gate } from './queue-rig';

describe('the readiness gate at the door', () => {
  it('Crucible not installed: an align-words job is refused by name (409 crucible_required), nothing queued', () => {
    const readiness = new StubReadiness();
    readiness.set({ state: 'not-installed', reason: 'Crucible is not installed.', action: 'install', server: null });
    const rig = makeRig(new StubLanes(), readiness);
    let caught: unknown;
    try {
      rig.qm.addJob(alignWordsJob('v1'));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CrucibleRequiredError);
    expect((caught as CrucibleRequiredError).getStatus()).toBe(409);
    expect((caught as CrucibleRequiredError).getResponse()).toMatchObject({
      code: 'crucible_required', message: 'Word alignment needs Crucible. Crucible is not installed.',
    });
    expect(rig.qm.getAllJobs()).toHaveLength(0);
    rig.qm.onModuleDestroy();
  });
});

describe('a GPU lane, reserved by the align submit', () => {
  it('takes the aligner’s server lane with a crucible route, never loads a model, and completes', async () => {
    const lanes = new StubLanes();
    const rig = makeRig(lanes);
    const held: Array<{ route: WhisperRoute | undefined; gate: Gate<TaskResult> }> = [];
    rig.media.align = (_id, _taskId, route) => {
      const g = gate<TaskResult>();
      held.push({ route, gate: g });
      return g.promise;
    };
    const id = rig.qm.addJob(alignWordsJob('v1'));
    await until(() => held.length === 1);
    expect(held[0].route).toMatchObject({ kind: 'crucible', server: 'mac', model: 'qwen3-aligner' });
    expect(held[0].route?.signal).toBeInstanceOf(AbortSignal);
    expect(lanes.admitted).toEqual([]); // the submit is the reservation
    expect([...rig.qm.getLanePool().values()]).toEqual([expect.objectContaining({ jobId: id, lane: 'gpu:mac', model: 'qwen3-aligner', type: 'align-words' })]);
    expect(rig.qm.getMainPool().size).toBe(0);
    held[0].gate.resolve({ success: true, data: { wordCount: 3 } });
    await until(() => rig.qm.getJob(id)?.status === 'completed');
    expect(rig.events.find((e) => e.name === 'task.completed')?.data).toMatchObject({ videoId: 'v1', type: 'align-words' });
    rig.qm.onModuleDestroy();
  });

  it('shares its server’s lane with a transcription: one at a time', async () => {
    const lanes = new StubLanes();
    const rig = makeRig(lanes);
    rig.media.gated.add('transcribe');
    rig.media.gated.add('align-words');
    const t = rig.qm.addJob(transcribeJob('v1'));
    const a = rig.qm.addJob(alignWordsJob('v2'));
    await until(() => rig.media.gates.size === 1);
    expect(rig.media.gates.has(`transcribe:${t}`)).toBe(true);
    rig.media.release('transcribe', t);
    await until(() => rig.media.gates.has(`align-words:${a}`));
    rig.media.release('align-words', a);
    await until(() => rig.qm.getJob(a)?.status === 'completed');
    rig.qm.onModuleDestroy();
  });
});

describe('parked, never run some other way', () => {
  it('no server with the aligner: PARKS with the reason, holding no slot, and runs once one has it', async () => {
    const lanes = new StubLanes();
    lanes.alignTo = { wait: 'Crucible on mac has not downloaded qwen3-aligner (the word aligner) yet.' };
    const rig = makeRig(lanes);
    const id = rig.qm.addJob(alignWordsJob('v1'));
    await until(() => rig.qm.getJob(id)?.parkedReason !== undefined);
    expect(rig.qm.getJob(id)).toMatchObject({ status: 'pending', parkedReason: 'Crucible on mac has not downloaded qwen3-aligner (the word aligner) yet.' });
    expect(rig.media.started('align-words')).toEqual([]);
    expect(rig.qm.hasActiveTasks()).toBe(false);
    lanes.alignTo = { server: 'mac', model: 'qwen3-aligner' };
    lanes.offset += 6_000;
    (rig.qm as any).processQueue();
    await until(() => rig.qm.getJob(id)?.status === 'completed');
    expect(rig.media.started('align-words')).toEqual([id]);
    rig.qm.onModuleDestroy();
  });

  it('Crucible stops answering mid-run: PARKED with the reason and asked again, never failed', async () => {
    const lanes = new StubLanes();
    const rig = makeRig(lanes);
    let calls = 0;
    rig.media.align = async () => {
      calls++;
      if (calls === 1) throw new CrucibleAsrUnavailable('crucible_unreachable', 'mac', 'Crucible on mac could not be reached for the upload (connection refused).');
      return { success: true, data: { wordCount: 3 } };
    };
    const id = rig.qm.addJob(alignWordsJob('v1'));
    await until(() => rig.qm.getJob(id)?.parkedReason !== undefined);
    expect(rig.qm.getJob(id)).toMatchObject({ status: 'pending', parkedReason: 'Crucible on mac could not be reached for the upload (connection refused).' });
    lanes.offset += 6_000;
    (rig.qm as any).processQueue();
    await until(() => rig.qm.getJob(id)?.status === 'completed');
    expect(calls).toBe(2);
    rig.qm.onModuleDestroy();
  });

  it('a window the server could not align fails the task with its stretch', async () => {
    const rig = makeRig(new StubLanes());
    rig.media.align = async () => ({ success: false, error: 'Crucible on mac could not align the words of the stretch 00:04:20 to 00:04:25 (no speech found). No words were kept.' });
    const id = rig.qm.addJob(alignWordsJob('v1'));
    await until(() => rig.qm.getJob(id)?.status === 'failed');
    expect(rig.qm.getJob(id)?.error).toMatch(/00:04:20 to 00:04:25/);
    rig.qm.onModuleDestroy();
  });
});

describe('the real lanes against the fake Crucible', () => {
  async function realLanes(url?: string, fakeOptions: Parameters<typeof startFakeCrucible>[0] = {}) {
    const fake = await startFakeCrucible({ ...stockedForBriefcase(), ...fakeOptions });
    const h = harness();
    h.registry.add({ name: 'mac', url: url ?? fake.url, token: fake.token });
    const ledger = InFlightLedger.inDir(h.dir, () => undefined);
    const servers = new CrucibleServersService(h.registry, h.factory);
    const transcription = new CrucibleTranscriptionService(servers, h.probes, h.factory, ledger);
    const chat = new CrucibleChatService(servers, h.factory, h.probes, ledger);
    const lanes = new CrucibleLanesService(servers, h.probes, chat, h.factory, h.registry, transcription, ledger);
    return { fake, lanes };
  }

  it('placeAlignWords: a server with the aligner is its GPU lane, with the aligner', async () => {
    const { fake, lanes } = await realLanes();
    try {
      expect(await lanes.placeAlignWords()).toEqual({
        kind: 'lane', placement: { lane: 'gpu:mac', server: 'mac', target: { model: 'qwen3-aligner', route: 'local', upstream: null, bareModel: 'qwen3-aligner' } },
      });
    } finally {
      await fake.close();
    }
  });

  it('placeAlignWords: a server without the align job, or not answering, is a wait with the reason', async () => {
    const stocked = stockedForBriefcase();
    const noAlign = await realLanes(undefined, { installedJobTypes: stocked.installedJobTypes.filter((t) => t !== 'align') });
    try {
      expect(await noAlign.lanes.placeAlignWords()).toEqual({ kind: 'wait', reason: 'Crucible on mac has no word aligner (the align job is not installed).' });
    } finally {
      await noAlign.fake.close();
    }
    const down = await realLanes(await unusedLoopbackUrl());
    try {
      expect(await down.lanes.placeAlignWords()).toEqual({ kind: 'wait', reason: "Crucible on mac isn't answering." });
    } finally {
      await down.fake.close();
    }
  });
});
