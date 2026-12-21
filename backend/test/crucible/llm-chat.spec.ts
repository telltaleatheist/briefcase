/**
 * CrucibleChatService against the fake Crucible: venue by rank, load-model,
 * the run's queue session (open, touch, close), model_not_resident recovery, chat_queue_full
 * with Retry-After, the typed busy error on 409, cancel mid-request and
 * mid-load, and exactly what each body carried.
 */
import { Logger } from '@nestjs/common';
import { CRUCIBLE_CLIENT_NAME } from '../../src/crucible/client-factory';
import { CrucibleServersService } from '../../src/crucible/crucible-servers.service';
import { CrucibleFieldMissing } from '../../src/crucible/errors';
import { CrucibleChatService, isToolsRefusal, NATIVE_TOOLS_VERSION } from '../../src/crucible/llm/crucible-chat.service';
import { CrucibleBusyError, CrucibleChatCancelled, CrucibleChatError, CrucibleNoVenueError } from '../../src/crucible/llm/errors';
import { CLOUD_FORBIDDEN_KEYS, crucibleTargetOf } from '../../src/crucible/llm/target';
import { startFakeCrucible, unusedLoopbackUrl, type FakeCrucible, type FakeCrucibleOptions } from '../fake-crucible/fake-crucible';
import { harness, type Harness } from './harness';

function chatService(h: Harness): CrucibleChatService {
  const servers = new CrucibleServersService(h.registry, h.factory);
  const chat = new CrucibleChatService(servers, h.factory, h.probes);
  chat.heartbeatMs = 40;
  return chat;
}

const MODELS: FakeCrucibleOptions['models'] = [
  { id: 'qwen3.5-9b', paramsB: 9 },
  { id: 'qwen3.5-4b', paramsB: 4 },
  { id: 'qwen3.8-27b', paramsB: 27, installed: false },
];

describe('CrucibleChatService: one server', () => {
  let fake: FakeCrucible;
  let h: Harness;
  let chat: CrucibleChatService;

  async function start(options: FakeCrucibleOptions = {}): Promise<void> {
    fake = await startFakeCrucible({ models: MODELS, upstreams: { anthropic: { key: 'sk-ant-9999' }, openai: { key: 'sk-oa-8888' }, ollama: { url: 'http://127.0.0.1:11434' } }, ...options });
    h = harness();
    h.registry.add({ name: 'mac', url: fake.url, token: fake.token });
    chat = chatService(h);
  }
  afterEach(() => fake.close());

  it('an upstream is forwarded as is: no load, no session, the act header, usage and the sampling audit', async () => {
    await start();
    const result = await chat.chat({ model: 'claude:claude-sonnet-5', prompt: 'hello', temperature: 0.4, maxTokens: 50, responseFormat: 'json' });
    expect(result).toMatchObject({ text: '{"ok":true}', server: 'mac', model: 'anthropic/claude-sonnet-5', finishReason: 'stop' });
    expect(result.usage).toEqual({ promptTokens: 11, completionTokens: 7, totalTokens: 18 });
    expect(result.sampling?.['max_tokens']).toBe('upstream default 4096');
    const [body] = fake.chatBodies();
    for (const key of CLOUD_FORBIDDEN_KEYS) expect(body).not.toHaveProperty(key);
    expect(body).not.toHaveProperty('response_format');
    expect(fake.requestsTo('/v1/openai/chat/completions')[0].headers['x-crucible-act']).toBe('analysis');
    expect(fake.jobs).toHaveLength(0);
    expect(fake.sessions.opened).toHaveLength(0);
  });

  it('an unconfigured upstream is a clear error naming the fix', async () => {
    await start({ upstreams: {} });
    const failure = await chat.chat({ model: 'openai/gpt-5.1', prompt: 'x' }).catch((e) => e);
    expect(failure).toBeInstanceOf(CrucibleChatError);
    expect(failure).toMatchObject({ code: 'upstream_unconfigured', status: 409 });
    expect(failure.message).toMatch(/Settings › AI/);
  });

  it('a local model that is not resident is loaded first (outside a run: no session)', async () => {
    await start();
    const result = await chat.chat({ model: 'local:qwen3.5-9b', prompt: 'x', temperature: 0.15, responseFormat: 'json' });
    expect(result.text).toBe('{"ok":true}');
    expect(fake.jobs.map((j) => [j.type, j.model, j.params])).toEqual([['load-model', 'qwen3.5-9b', {}]]);
    expect(fake.resident()).toBe('qwen3.5-9b');
    // Beside a response format, thinking is stated off (Qwen4 thinks by default).
    expect(fake.chatBodies()[0]).toMatchObject({ model: 'qwen3.5-9b', temperature: 0.15, response_format: { type: 'json_object' }, chat_template_kwargs: { enable_thinking: false } });
  });

  // ── the largest (local:largest): the server picks, the run names its pick ──
  const PC_35B: FakeCrucibleOptions['models'] = [
    { id: 'qwen3.5-9b', paramsB: 9 },
    { id: 'qwen4-35b-a3b', paramsB: 35, contextDefault: 16384, maxModelLen: 16384 },
    { id: 'qwen5-70b', paramsB: 70, installed: false },
  ];
  /** The largest's session is opened only on a Crucible that reports the context it loaded the pick at. */
  const SESSION_CONTEXT = '2.0.19';

  it('the largest in a run: resolve (verb generate, no cap) picks, the session opens with act generate + that model, and every chat names it', async () => {
    await start({ models: PC_35B, version: SESSION_CONTEXT });
    const logged: string[] = [];
    const spy = jest.spyOn(Logger.prototype, 'log').mockImplementation(function (this: unknown, message: unknown) { logged.push(String(message)); });
    const told: string[] = [];
    try {
      await chat.withRun(async () => {
        const first = await chat.chat({ model: 'local:largest', prompt: 'one' });
        const second = await chat.chat({ model: 'local:largest', prompt: 'two' });
        expect([first.model, second.model]).toEqual(['qwen4-35b-a3b', 'qwen4-35b-a3b']);
        expect(first.target).toMatchObject({ model: 'qwen4-35b-a3b', route: 'local' });
      }, { onWaiting: (line) => told.push(line) });
    } finally {
      spy.mockRestore();
    }
    expect(fake.requestsTo('/v1/resolve', 'GET').map((r) => r.query)).toEqual(['verb=generate']);
    expect(fake.requestsTo('/v1/queue/sessions', 'POST').map((r) => r.body)).toEqual([{ act: 'generate', model: 'qwen4-35b-a3b' }]);
    expect(fake.sessions.opened).toEqual([{ sessionId: 'ses-1', client: CRUCIBLE_CLIENT_NAME, act: 'generate', model: 'qwen4-35b-a3b', context: 16384 }]);
    // Loaded by the session's open, so no load job; chats do not inherit it, so each names it.
    expect(fake.jobs).toHaveLength(0);
    expect(fake.chatBodies().map((b) => b['model'])).toEqual(['qwen4-35b-a3b', 'qwen4-35b-a3b']);
    expect(fake.chatBodies().some((b) => 'max_params_b' in b || 'verb' in b)).toBe(false);
    expect(fake.requestsTo('/v1/openai/chat/completions').map((r) => r.headers['x-crucible-act'])).toEqual(['generate', 'generate']);
    // The pick is said in the log (once) and on the task.
    expect(logged.filter((m) => /largest: Crucible chose qwen4-35b-a3b/.test(m))).toHaveLength(1);
    // With the context the session reports it loaded the pick at.
    expect(logged.filter((m) => /Crucible chose qwen4-35b-a3b.*loaded at 16384 tokens/.test(m))).toHaveLength(1);
    expect(told).toContain('Crucible on mac chose qwen4-35b-a3b (the largest model Crucible offers)');
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
  });

  it('the largest outside a run asks GET /v1/resolve with no cap, loads the pick by name and chats with it', async () => {
    await start({ models: PC_35B });
    const result = await chat.chat({ model: 'largest', provider: 'local', prompt: 'x' });
    expect(result.model).toBe('qwen4-35b-a3b');
    const [resolve] = fake.requestsTo('/v1/resolve', 'GET');
    expect(resolve.query).toBe('verb=generate');
    expect(fake.jobs.map((j) => [j.type, j.model])).toEqual([['load-model', 'qwen4-35b-a3b']]);
    expect(fake.chatBodies()[0]).toMatchObject({ model: 'qwen4-35b-a3b' });
    expect(fake.sessions.opened).toHaveLength(0);
  });

  it('a legacy local:max-27b is the largest: no cap is sent', async () => {
    await start({ models: PC_35B });
    const result = await chat.chat({ model: 'local:max-27b', prompt: 'x' });
    expect(result.model).toBe('qwen4-35b-a3b');
    expect(fake.requestsTo('/v1/resolve', 'GET').map((r) => r.query)).toEqual(['verb=generate']);
  });

  it('the largest whose run already holds a session asks resolve, and loads the pick in that session', async () => {
    await start({ models: PC_35B });
    await chat.withRun(async () => {
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'a' });
      await chat.chat({ model: 'local:largest', prompt: 'b' });
    });
    expect(fake.requestsTo('/v1/queue/sessions', 'POST').map((r) => r.body)).toEqual([{ act: 'analysis' }]);
    expect(fake.requestsTo('/v1/resolve', 'GET')).toHaveLength(1);
    expect(fake.jobs.map((j) => j.model)).toEqual(['qwen3.5-9b', 'qwen4-35b-a3b']);
    expect(fake.chatBodies().map((b) => b['model'])).toEqual(['qwen3.5-9b', 'qwen4-35b-a3b']);
  });

  it('nothing to pick: an error by its code naming the server, and nothing else is tried', async () => {
    await start({ models: PC_35B, picks: { pick: () => null }, version: SESSION_CONTEXT });
    const inRun = await chat.withRun(() => chat.chat({ model: 'local:largest', prompt: 'x' })).catch((e) => e);
    expect(inRun).toBeInstanceOf(CrucibleChatError);
    expect(inRun).toMatchObject({ code: 'nothing_fits', server: 'mac' });
    expect(inRun.message).toMatch(/Crucible "mac" could not pick the largest model Crucible offers \(nothing_fits\)/);
    const outside = await chat.chat({ model: 'local:largest', prompt: 'x' }).catch((e) => e);
    expect(outside).toMatchObject({ code: 'nothing_fits' });
    expect(fake.chatBodies()).toHaveLength(0);
    expect(fake.jobs).toHaveLength(0);
    expect(fake.requestsTo('/v1/queue/sessions', 'POST')).toHaveLength(0);
  });

  it('a server too old to pick for a verb (no chat.verbs) is refused by name, before anything is sent', async () => {
    await start({ models: PC_35B, picks: false });
    const failure = await chat.withRun(() => chat.chat({ model: 'local:largest', prompt: 'x' })).catch((e) => e);
    expect(failure).toMatchObject({ code: 'verb_pick_unsupported' });
    expect(failure.message).toMatch(/2\.0\.1/);
    expect(fake.requestsTo('/v1/queue/sessions', 'POST')).toHaveLength(0);
    expect(fake.chatBodies()).toHaveLength(0);
  });

  it('the largest in a run on a Crucible older than 2.0.19 (no session context) is refused by name, before a session is opened', async () => {
    await start({ models: PC_35B, version: '2.0.18' });
    const failure = await chat.withRun(() => chat.chat({ model: 'local:largest', prompt: 'x' })).catch((e) => e);
    expect(failure).toBeInstanceOf(CrucibleChatError);
    expect(failure).toMatchObject({ code: 'session_context_unsupported', server: 'mac' });
    expect(failure.message).toMatch(/2\.0\.18, too old.*2\.0\.19/);
    expect(fake.requestsTo('/v1/queue/sessions', 'POST')).toHaveLength(0);
    expect(fake.chatBodies()).toHaveLength(0);
  });

  it('the largest\'s session that opens with its model but states no context is refused by name, never sized from the catalog', async () => {
    await start({ models: PC_35B, version: SESSION_CONTEXT, sessionContext: () => null });
    const failure = await chat.withRun(() => chat.chat({ model: 'local:largest', prompt: 'x' })).catch((e) => e);
    expect(failure).toBeInstanceOf(CrucibleFieldMissing);
    expect(failure.message).toMatch(/context on its queue session ses-1/);
    expect(fake.chatBodies()).toHaveLength(0);
    expect(fake.sessions.closed.map((x) => x.sessionId)).toEqual(['ses-1']);
  });

  it('withModel on the largest (the queue reservation) opens the session with its pick and holds it', async () => {
    await start({ models: PC_35B, version: SESSION_CONTEXT });
    await chat.withModel('mac', 'largest', async (held) => {
      expect(held).toMatchObject({ server: 'mac', model: 'qwen4-35b-a3b', target: { model: 'qwen4-35b-a3b', route: 'local' } });
      await chat.chat({ model: 'local:largest', prompt: 'x' });
      expect(chat.heldInRun()).toEqual([{ server: 'mac', model: 'qwen4-35b-a3b', sessionId: 'ses-1' }]);
    });
    expect(fake.sessions.opened).toHaveLength(1);
    expect(fake.sessions.opened[0]).toMatchObject({ act: 'generate', model: 'qwen4-35b-a3b' });
    expect(fake.jobs).toHaveLength(0);
    expect(fake.chatBodies().map((b) => b['model'])).toEqual(['qwen4-35b-a3b']);
  });

  it('the largest\'s pick, needed bigger than its session loaded it: reloaded in the session at that context, and kept there', async () => {
    await start({
      models: [{ id: 'qwen4-35b-a3b', paramsB: 35, contextDefault: 12288, maxModelLen: 12288, maxContext: { tokens: 131072, cardAffords: 375595 } }],
      version: SESSION_CONTEXT,
    });
    await chat.withRun(async () => {
      expect(await chat.maxLocalContext('mac', 'qwen4-35b-a3b')).toBe(131072);
      await chat.withModel(undefined, 'largest', async () => {
        await chat.chat({ model: 'local:largest', prompt: 'x', loadContext: 49152 });
      }, { provider: 'local', loadContext: 49152 });
    });
    expect(fake.sessions.opened).toEqual([expect.objectContaining({ act: 'generate', model: 'qwen4-35b-a3b', context: 12288 })]);
    // One reload, of the pick, at the bigger context; the chat finds it held there.
    expect(fake.jobs.map((j) => [j.type, j.model, j.params])).toEqual([['load-model', 'qwen4-35b-a3b', { context: 49152 }]]);
    expect((await chat.modelsOn('mac', true)).find((m) => m.id === 'qwen4-35b-a3b')?.maxModelLen).toBe(49152);
  });

  it('maxLocalContext: max_context.tokens, never past card_affords; null for a row that states none', async () => {
    await start({
      models: [
        { id: 'qwen3.8-27b-8bit', paramsB: 27, maxContext: { tokens: 131072, cardAffords: 90000 } },
        { id: 'qwen3.5-9b', paramsB: 9 },
      ],
    });
    expect(await chat.maxLocalContext('mac', 'qwen3.8-27b-8bit')).toBe(90000);
    expect(await chat.maxLocalContext('mac', 'qwen3.5-9b')).toBeNull();
    expect(await chat.maxLocalContext('mac', 'nope')).toBeNull();
  });

  it('a concrete model id is that one model, never the server\'s pick', async () => {
    await start({ models: [{ id: 'qwen3.5-9b', paramsB: 9 }, { id: 'qwen4-35b-a3b', paramsB: 35 }] });
    await chat.chat({ model: 'local:qwen3.5-9b', prompt: 'x' });
    expect(fake.chatBodies()[0]).toMatchObject({ model: 'qwen3.5-9b' });
    expect(fake.requestsTo('/v1/resolve', 'GET')).toHaveLength(0);
  });

  it('withModel: opens one queue session, loads in it, touches it, closes it when the run ends', async () => {
    await start();
    await chat.withModel(undefined, 'qwen3.5-9b', async (held) => {
      expect(held).toMatchObject({ server: 'mac', model: 'qwen3.5-9b' });
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'one' });
      await new Promise((r) => setTimeout(r, 130));
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'two' });
      expect(chat.heldInRun()).toEqual([{ server: 'mac', model: 'qwen3.5-9b', sessionId: 'ses-1' }]);
    });
    expect(fake.sessions.opened).toEqual([{ sessionId: 'ses-1', client: CRUCIBLE_CLIENT_NAME, act: 'analysis' }]);
    expect(fake.requestsTo('/v1/queue/sessions', 'POST')[0].body).toEqual({ act: 'analysis' });
    expect(fake.jobs).toHaveLength(1);
    expect(fake.jobs[0].params).toEqual({});
    expect(fake.sessions.touches.length).toBeGreaterThanOrEqual(2);
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
    expect(fake.openSession()).toBeNull();
  });

  it('a kept run: its session stays open between calls (idle_s asked), the model loads once, and its release closes it', async () => {
    await start();
    const reasons: string[] = [];
    const kept = chat.keepRun({ idleS: 90, maxWaitS: 120 }, (reason) => reasons.push(reason));
    const ask = () => kept.run(() => chat.withModel(undefined, 'qwen3.5-9b', () => chat.chat({ model: 'qwen3.5-9b', prompt: 'q' })));
    await ask();
    expect(fake.sessions.closed).toEqual([]);
    expect(kept.held()).toEqual([{ server: 'mac', model: 'qwen3.5-9b' }]);
    await ask();
    expect(fake.requestsTo('/v1/queue/sessions', 'POST').map((r) => r.body)).toEqual([{ act: 'analysis', idle_s: 90, max_wait_s: 120 }]);
    expect(fake.jobs.map((j) => j.model)).toEqual(['qwen3.5-9b']);
    expect(fake.chatBodies()).toHaveLength(2);
    expect(fake.openSession()).not.toBeNull();
    await kept.release('done asking');
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
    expect(reasons).toEqual(['done asking']);
    await expect(ask()).rejects.toThrow(/released/);
    expect(await chat.runsSettled(100)).toBe(true);
  });

  it('a kept run yields to a new run (the queue\'s task): an idle one is closed before that run opens its session', async () => {
    await start();
    const reasons: string[] = [];
    const kept = chat.keepRun({}, (reason) => reasons.push(reason));
    await kept.run(() => chat.withModel(undefined, 'qwen3.5-9b', async () => undefined));
    await chat.withRun(async () => {
      // Nothing is given up until this run needs the server...
      expect(kept.released).toBe(false);
      await chat.chat({ model: 'qwen3.5-4b', prompt: 'task' });
      // ...and the kept run's session was closed before this one's was asked for.
      expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
      expect(fake.sessions.opened.map((x) => x.sessionId)).toEqual(['ses-1', 'ses-2']);
    });
    expect(kept.released).toBe(true);
    expect(reasons).toEqual(['other Briefcase work wants Crucible']);
    expect(fake.sessions.opened.map((x) => x.sessionId)).toEqual(['ses-1', 'ses-2']);
  });

  it('a kept run with a call in flight yields as that call settles (the new run\'s session waits behind it); the quit releases any left', async () => {
    await start();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const kept = chat.keepRun();
    const inFlight = kept.run(() => chat.withModel(undefined, 'qwen3.5-9b', () => gate));
    await new Promise((r) => setTimeout(r, 50));
    expect(kept.busy).toBe(true);
    let ran = false;
    const task = chat.withRun(async () => {
      await chat.chat({ model: 'qwen3.5-4b', prompt: 'task' });
      ran = true;
    });
    await new Promise((r) => setTimeout(r, 50));
    // Crucible keeps one session per client: the task's waits in line behind the kept run's.
    expect(ran).toBe(false);
    expect(kept.released).toBe(false);
    release();
    await inFlight;
    await task;
    expect(kept.released).toBe(true);
    expect(fake.sessions.closed.map((x) => x.sessionId)).toEqual(['ses-1', 'ses-2']);

    const other = chat.keepRun();
    await other.run(() => chat.withModel(undefined, 'qwen3.5-9b', async () => undefined));
    chat.onModuleDestroy();
    expect(await chat.runsSettled(1_000)).toBe(true);
    expect(other.released).toBe(true);
  });

  it('a kept run is left alone by a run that opens no session on its server (a cloud model needs no card)', async () => {
    await start();
    const kept = chat.keepRun();
    await kept.run(() => chat.withModel(undefined, 'qwen3.5-9b', async () => undefined));
    await chat.withRun(() => chat.chat({ model: 'claude:claude-sonnet-5', prompt: 'cloud' }));
    expect(kept.released).toBe(false);
    expect(fake.sessions.closed).toEqual([]);
    expect(chat.otherRunsOn('mac')).toEqual([{ model: 'qwen3.5-9b', yields: true }]);
    await kept.release('done');
  });

  it('each call of a kept run brings its own heartbeat, ledger id and park state; the session and the loaded model are shared', async () => {
    await start();
    const kept = chat.keepRun();
    const beats: string[] = [];
    const task = (id: string) => kept.run(async () => {
      await chat.withModel(undefined, 'qwen3.5-9b', () => chat.chat({ model: 'qwen3.5-9b', prompt: id }));
      expect(chat.parksOnBusy()).toBe(true);
      expect(chat.parkedInRun()).toBeNull();
      if (id === 'one') chat.markParked('mac', 'chose to park');
      return chat.parkedInRun();
    }, { parkOnBusy: true, localId: id, onActivity: () => beats.push(id) });
    expect(await task('one')).toEqual({ server: 'mac', reason: 'chose to park' });
    // The first call's park is its own: the second starts with none.
    expect(await task('two')).toBeNull();
    expect(new Set(beats)).toEqual(new Set(['one', 'two']));
    expect(fake.sessions.opened).toHaveLength(1);
    expect(fake.jobs.map((j) => j.model)).toEqual(['qwen3.5-9b']);
    await kept.release('done');
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
  });

  it('an already-resident model is used in the session without a load', async () => {
    await start({ resident: 'qwen3.5-9b' });
    await chat.withRun(() => chat.chat({ model: 'qwen3.5-9b', prompt: 'x' }));
    expect(fake.jobs).toHaveLength(0);
    expect(fake.sessions.opened.map((x) => x.sessionId)).toEqual(['ses-1']);
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
  });

  it('a run that switches models loads the second in the same session', async () => {
    await start();
    await chat.withRun(async () => {
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'a' });
      await chat.chat({ model: 'qwen3.5-4b', prompt: 'b' });
    });
    expect(fake.jobs.map((j) => j.model)).toEqual(['qwen3.5-9b', 'qwen3.5-4b']);
    expect(fake.sessions.opened).toHaveLength(1);
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
  });

  it('model_not_resident mid-run (another load evicted it): re-load once, retry, and carry on', async () => {
    await start();
    await chat.withRun(async () => {
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'a' });
      fake.setResident('qwen3.5-4b'); // someone else's load
      const again = await chat.chat({ model: 'qwen3.5-9b', prompt: 'b' });
      expect(again.text).toBe('{"ok":true}');
    });
    expect(fake.jobs.map((j) => j.model)).toEqual(['qwen3.5-9b', 'qwen3.5-9b']);
    expect(fake.requestsTo('/v1/openai/chat/completions').map((r) => r.fault ?? 'ok')).toHaveLength(3);
  });

  it('a session the server ends mid-run (idle, the operator) is opened again by the next call, and the model checked in it', async () => {
    await start();
    await chat.withRun(async () => {
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'a' });
      fake.endSession('operator');
      await new Promise((r) => setTimeout(r, 50));
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'b' });
      expect(chat.heldInRun()).toEqual([{ server: 'mac', model: 'qwen3.5-9b', sessionId: 'ses-2' }]);
    });
    expect(fake.sessions.opened.map((x) => x.sessionId)).toEqual(['ses-1', 'ses-2']);
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'operator' }, { sessionId: 'ses-2', reason: 'client' }]);
    // Still resident: no second load.
    expect(fake.jobs).toHaveLength(1);
  });

  it('a touch that fails for weather keeps the session: the run carries on and closes it at the end', async () => {
    await start({ faults: { refuse: [{ match: { method: 'POST', path: /\/touch$/ }, status: 503, code: 'engine_unavailable', times: 1 }] } });
    await chat.withRun(async () => {
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'a' });
      await new Promise((r) => setTimeout(r, 120));
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'b' });
      expect(chat.heldInRun()).toEqual([{ server: 'mac', model: 'qwen3.5-9b', sessionId: 'ses-1' }]);
    });
    expect(fake.requestsTo('/v1/queue/sessions/ses-1/touch').map((r) => r.fault ?? 'ok')[0]).toBe('503 engine_unavailable');
    expect(fake.sessions.opened).toHaveLength(1);
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
  });

  it('another app\'s open session: ours waits in line until theirs closes, then the run goes on', async () => {
    await start({ resident: 'qwen3.5-9b' });
    fake.sessionAsOther('bookforge', 'translate');
    setTimeout(() => fake.endSession('client'), 60);
    await chat.withRun(() => chat.chat({ model: 'qwen3.5-9b', prompt: 'x' }));
    expect(fake.sessions.opened.map((x) => x.client)).toEqual(['bookforge', CRUCIBLE_CLIENT_NAME]);
    expect(fake.chatBodies()).toHaveLength(1);
  });

  it('503 chat_queue_full is retried after the server\'s Retry-After, read from the raw response', async () => {
    await start({ resident: 'qwen3.5-9b', faults: { refuse: [{ match: { method: 'POST', path: '/v1/openai/chat/completions' }, status: 503, code: 'chat_queue_full', retryAfter: 0.3, times: 2 }] } });
    const began = Date.now();
    const result = await chat.chat({ model: 'qwen3.5-9b', prompt: 'x' });
    expect(result.attempts).toBe(3);
    expect(Date.now() - began).toBeGreaterThanOrEqual(550);
    expect(fake.requestsTo('/v1/openai/chat/completions').map((r) => r.fault ?? 'ok')).toEqual(['503 chat_queue_full', '503 chat_queue_full', 'ok']);
  });

  it('a 429 from the provider passes through with its Retry-After (no retry here)', async () => {
    await start({ faults: { refuse: [{ match: { path: '/v1/openai/chat/completions' }, status: 429, code: 'upstream_rate_limited', retryAfter: 7, times: 1 }] } });
    const failure = await chat.chat({ model: 'anthropic/claude-x', prompt: 'x' }).catch((e) => e);
    expect(failure).toMatchObject({ code: 'upstream_rate_limited', status: 429, retryAfterMs: 7000 });
  });

  it('409 server_busy on the load is a typed busy error with the holder\'s sentence', async () => {
    await start();
    fake.inject({ serverBusy: { client: 'bookforge', type: 'tts', progress: 0.42 } });
    const failure = await chat.chat({ model: 'qwen3.5-9b', prompt: 'x' }).catch((e) => e);
    expect(failure).toBeInstanceOf(CrucibleBusyError);
    expect(failure.server).toBe('mac');
    expect(failure.busyLine).toMatch(/bookforge/);
  });

  it('busyWait asks again until the card frees, telling the caller each time', async () => {
    await start();
    fake.inject({ serverBusy: { client: 'bookforge', type: 'tts', progress: 0.5 } });
    setTimeout(() => fake.inject({}), 150);
    const waits: string[] = [];
    const result = await chat.chat({ model: 'qwen3.5-9b', prompt: 'x', busyWait: { everyMs: 50, forMs: 5_000, onWait: (line) => waits.push(line) } });
    expect(result.text).toBe('{"ok":true}');
    expect(waits.length).toBeGreaterThanOrEqual(1);
  });

  it('outside a run, a local chat waits for another app\'s open session to close (1.0.79: waiting is the default)', async () => {
    await start({ resident: 'qwen3.5-9b' });
    fake.sessionAsOther('bookforge');
    setTimeout(() => fake.endSession('client'), 60);
    const result = await chat.chat({ model: 'qwen3.5-9b', prompt: 'x' });
    expect(result.text).toBe('{"ok":true}');
    // Its wait is bounded on the server, so a long one ends cleanly (removed_from_queue), not on our timeout.
    expect(fake.chatBodies()[0]).toMatchObject({ queue: { max_wait_s: 600 } });
  });

  it('a local chat whose bounded wait ran out (removed_from_queue) is busy, never a failure', async () => {
    await start({ resident: 'qwen3.5-9b', faults: { refuse: [{ match: { method: 'POST', path: '/v1/openai/chat/completions' }, status: 409, code: 'removed_from_queue', times: 1 }] } });
    const failure = await chat.chat({ model: 'qwen3.5-9b', prompt: 'x' }).catch((e) => e);
    expect(failure).toBeInstanceOf(CrucibleBusyError);
    expect((failure as CrucibleBusyError).busyLine).toMatch(/waited past 600 s in Crucible's line/);
  });

  it('an upstream chat carries no queue bound (it never waits for the card)', async () => {
    await start();
    await chat.chat({ model: 'claude:claude-sonnet-5', prompt: 'x' });
    expect(fake.chatBodies()[0]).not.toHaveProperty('queue');
  });

  it('a model not downloaded on the server fails by name, without a load', async () => {
    await start();
    const failure = await chat.chat({ model: 'qwen3.8-27b', prompt: 'x' }).catch((e) => e);
    expect(failure).toMatchObject({ code: 'model_not_installed' });
    expect(fake.jobs).toHaveLength(0);
  });

  it('a failed load is an error with the server\'s words', async () => {
    await start();
    fake.inject({ failLoadWith: { code: 'engine_failed', message: 'out of memory' } });
    await expect(chat.chat({ model: 'qwen3.5-9b', prompt: 'x' })).rejects.toThrow(/out of memory/);
  });

  it('cancel mid-request aborts the open chat at once, and the run still closes its session', async () => {
    await start();
    const controller = new AbortController();
    const began = Date.now();
    const run = chat.withRun(async () => {
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'warm' });
      fake.inject({ chatDelayMs: 5_000 });
      setTimeout(() => controller.abort(), 50);
      return chat.chat({ model: 'qwen3.5-9b', prompt: 'long', signal: controller.signal });
    });
    await expect(run).rejects.toBeInstanceOf(CrucibleChatCancelled);
    expect(Date.now() - began).toBeLessThan(2_000);
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
  });

  it('cancel mid-load cancels the load job on the server', async () => {
    await start({ loadMs: 3_000 });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 80);
    await expect(chat.chat({ model: 'qwen3.5-9b', prompt: 'x', signal: controller.signal })).rejects.toBeInstanceOf(CrucibleChatCancelled);
    expect(fake.requestsTo('/v1/jobs/job-1', 'DELETE')).toHaveLength(1);
    expect(fake.jobs[0].status).toBe('cancelled');
    expect(fake.chatBodies()).toHaveLength(0);
  });

  it('REGRESSION: a cancel landing as a load finishes in a run unloads the model and closes the session', async () => {
    await start({ loadMs: 100 });
    const controller = new AbortController();
    const touch = (chat as unknown as { touch: () => void }).touch.bind(chat);
    (chat as unknown as { touch: () => void }).touch = () => {
      if (fake.jobs[0]?.status === 'done') controller.abort();
      touch();
    };
    const run = chat.withRun(() => chat.chat({ model: 'qwen3.5-9b', prompt: 'x', signal: controller.signal }));
    await expect(run).rejects.toBeInstanceOf(CrucibleChatCancelled);
    expect(fake.jobs.map((j) => j.type)).toEqual(['load-model', 'unload-model']);
    expect(fake.sessions.closed).toEqual([{ sessionId: 'ses-1', reason: 'client' }]);
    expect(fake.chatBodies()).toHaveLength(0);
  });

  it('REGRESSION: a cancel landing as a load finishes outside a run unloads the model it put on the card', async () => {
    await start({ loadMs: 100 });
    const controller = new AbortController();
    const touch = (chat as unknown as { touch: () => void }).touch.bind(chat);
    (chat as unknown as { touch: () => void }).touch = () => {
      if (fake.jobs[0]?.status === 'done') controller.abort();
      touch();
    };
    await expect(chat.chat({ model: 'qwen3.5-9b', prompt: 'x', signal: controller.signal })).rejects.toBeInstanceOf(CrucibleChatCancelled);
    expect(fake.jobs.map((j) => j.type)).toEqual(['load-model', 'unload-model']);
    expect(fake.sessions.opened).toHaveLength(0);
    expect(fake.chatBodies()).toHaveLength(0);
  });

  it('REGRESSION: a load whose event stream drops is followed again after the last event seen (Last-Event-ID)', async () => {
    await start({ loadMs: 200 });
    chat.loadStreamRetry = { firstMs: 10, maxMs: 20, budgetMs: 2_000 };
    fake.faults.resetAfterBytes = [{ match: { method: 'GET', path: /\/v1\/jobs\/[^/]+\/events$/ }, afterBytes: 45, times: 1 }];
    const result = await chat.withRun(() => chat.chat({ model: 'qwen3.5-9b', prompt: 'x' }));
    expect(result.text).toBe('{"ok":true}');
    const streams = fake.requestsTo(`/v1/jobs/${fake.jobs[0].jobId}/events`, 'GET');
    expect(streams.length).toBeGreaterThanOrEqual(2);
    expect(streams[0].fault).toMatch(/reset/);
    expect(Number(streams[1].headers['last-event-id'])).toBeGreaterThan(0);
    expect(fake.jobs).toHaveLength(1);
  });

  it('REGRESSION: a load stream lost past its budget is "unreachable" (the queue parks on it), and the load is cancelled', async () => {
    await start({ loadMs: 200 });
    chat.loadStreamRetry = { firstMs: 10, maxMs: 20, budgetMs: 60 };
    fake.faults.resetAfterBytes = [{ match: { method: 'GET', path: /\/v1\/jobs\/[^/]+\/events$/ }, afterBytes: 0 }];
    const failure = await chat.withRun(() => chat.chat({ model: 'qwen3.5-9b', prompt: 'x' })).catch((e) => e);
    expect(failure).toBeInstanceOf(CrucibleChatError);
    expect(failure).toMatchObject({ code: 'unreachable', server: 'mac' });
    expect(fake.requestsTo(`/v1/jobs/${fake.jobs[0].jobId}/events`, 'GET').length).toBeGreaterThanOrEqual(2);
    await new Promise((r) => setTimeout(r, 20));
    expect(fake.requestsTo(`/v1/jobs/${fake.jobs[0].jobId}`, 'DELETE')).toHaveLength(1);
  });

  it('an already-aborted signal sends nothing', async () => {
    await start();
    const controller = new AbortController();
    controller.abort();
    await expect(chat.chat({ model: 'anthropic/claude-x', prompt: 'x', signal: controller.signal })).rejects.toBeInstanceOf(CrucibleChatCancelled);
    expect(fake.chatBodies()).toHaveLength(0);
  });

  it('P6: an ollama/ chat states its window as context_tokens on 1.0.24, and the server\'s X-Crucible-Context comes back', async () => {
    await start();
    const result = await chat.chat({ model: 'ollama:qwen3:14b', prompt: 'hello', temperature: 0.15, contextTokens: 16384 });
    expect(fake.chatBodies().at(-1)).toMatchObject({ model: 'ollama/qwen3:14b', context_tokens: 16384 });
    expect(result.context).toEqual({ num_ctx: 16384, source: 'request' });
    // Never on a local model or a cloud upstream.
    await chat.chat({ model: 'local:qwen3.5-9b', prompt: 'hello', contextTokens: 16384 });
    await chat.chat({ model: 'claude:claude-sonnet-5', prompt: 'hello', contextTokens: 16384 });
    expect(fake.chatBodies().slice(1).some((b) => 'context_tokens' in b)).toBe(false);
  });

  it('P6 version gate: a Crucible older than 1.0.24 is sent no context_tokens', async () => {
    await start({ version: '1.0.23' });
    const result = await chat.chat({ model: 'ollama:qwen3:14b', prompt: 'hello', contextTokens: 16384 });
    expect(fake.chatBodies().at(-1)).not.toHaveProperty('context_tokens');
    expect(result.context).toBeNull();
  });

  it('P6: 400 upstream_field_unsupported is an error by name, saying Ollama cannot take the field', async () => {
    await start({ faults: { refuse: [{ match: { path: '/v1/openai/chat/completions' }, status: 400, code: 'upstream_field_unsupported', message: 'seed cannot cross to /api/chat' }] } });
    const err = await chat.chat({ model: 'ollama:qwen3:14b', prompt: 'hello' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CrucibleChatError);
    expect(err).toMatchObject({ code: 'upstream_field_unsupported' });
    expect((err as Error).message).toMatch(/cannot carry that field to Ollama/);
  });

  it('P6: a chat names its act, and states thinking only for a local model', async () => {
    await start();
    await chat.chat({ model: 'local:qwen3.5-9b', prompt: 'outline', act: 'generate', thinking: false, maxTokens: 64, temperature: 0 });
    const req = fake.requestsTo('/v1/openai/chat/completions', 'POST').at(-1)!;
    expect(req.headers['x-crucible-act']).toBe('generate');
    expect(req.body).toMatchObject({ chat_template_kwargs: { enable_thinking: false }, max_tokens: 64, temperature: 0 });
    await chat.chat({ model: 'ollama:qwen3:14b', prompt: 'x', thinking: false });
    expect(fake.chatBodies().at(-1)).not.toHaveProperty('chat_template_kwargs');
    expect(fake.requestsTo('/v1/openai/chat/completions', 'POST').at(-1)!.headers['x-crucible-act']).toBe('analysis');
  });

  it('P6: loadContext loads at that context, and a resident model under it is reloaded larger (never chatted past its window)', async () => {
    await start({ resident: 'qwen3.5-9b', models: [{ id: 'qwen3.5-9b', paramsB: 9, contextDefault: 16384, maxModelLen: 16384 }] });
    await chat.withModel('mac', 'local:qwen3.5-9b', async () => {
      await chat.chat({ model: 'local:qwen3.5-9b', prompt: 'x', loadContext: 32768 });
      // Held at 32K now: a second call needs no reload.
      await chat.chat({ model: 'local:qwen3.5-9b', prompt: 'y', loadContext: 32768 });
    });
    const loads = fake.jobs.filter((j) => j.type === 'load-model');
    expect(loads.map((j) => j.params['context'])).toEqual([32768]);
    expect(fake.residentContext()).toBe(32768);
    expect(fake.sessions.closed.map((x) => x.sessionId)).toEqual(fake.sessions.opened.map((x) => x.sessionId));
  });

  it('P6: a load context over the host ceiling is refused by name before anything is evicted', async () => {
    await start({ contextCeilings: { 'qwen3.5-9b': 65536 } });
    const err = await chat.withModel('mac', 'local:qwen3.5-9b', async () => undefined, { loadContext: 131072 }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'context_over_limit' });
    expect(fake.resident()).toBeNull();
  });

  // ── native tools (2.0.30) ───────────────────────────────────────────────
  const TOOLS = [{ type: 'function', function: { name: 'add_marker', description: 'Mark it.', parameters: { type: 'object', properties: {} } } }];

  it('native tools: tools cross, and a reply of only calls reads as toolCalls with empty text (content null, finish tool_calls)', async () => {
    await start({
      version: NATIVE_TOOLS_VERSION,
      chatReplies: { 'anthropic/claude-sonnet-5': { toolCalls: [{ id: 'toolu_01', name: 'add_marker', arguments: '{"title":"A"}' }, { id: 'toolu_02', name: 'add_marker', arguments: '{}' }] } },
    });
    const result = await chat.chat({
      model: 'claude:claude-sonnet-5',
      messages: [{ role: 'user', content: 'Mark it.' }, { role: 'assistant', content: '', toolCalls: [{ id: 'toolu_00', name: 'add_marker', arguments: '{}' }] }, { role: 'tool', toolCallId: 'toolu_00', content: 'placed' }],
      tools: TOOLS,
      toolChoice: 'auto',
    });
    expect(result).toMatchObject({ text: '', finishReason: 'tool_calls' });
    expect(result.toolCalls).toEqual([{ id: 'toolu_01', name: 'add_marker', arguments: '{"title":"A"}' }, { id: 'toolu_02', name: 'add_marker', arguments: '{}' }]);
    const [body] = fake.chatBodies();
    expect(body).toMatchObject({ tools: TOOLS, tool_choice: 'auto' });
    expect((body['messages'] as unknown[]).slice(1)).toEqual([
      { role: 'assistant', content: null, tool_calls: [{ id: 'toolu_00', type: 'function', function: { name: 'add_marker', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'toolu_00', content: 'placed' },
    ]);
  });

  it('a reply with no calls reads toolCalls as an empty list; a call without an id is refused by name', async () => {
    await start({ chatReplies: { 'anthropic/claude-a': 'Plain.', 'anthropic/claude-b': { toolCalls: [{ id: '', name: 'add_marker', arguments: '{}' }] } } });
    expect((await chat.chat({ model: 'anthropic/claude-a', prompt: 'x' })).toolCalls).toEqual([]);
    const failure = await chat.chat({ model: 'anthropic/claude-b', prompt: 'x', tools: TOOLS }).catch((e) => e);
    expect(failure).toMatchObject({ code: 'protocol_error' });
    expect(failure.message).toMatch(/tool_calls\[0\]\.id/);
  });

  it('version gate: native tools on 2.0.30+, for local and upstream models alike; the tag format below it', async () => {
    await start({ version: '2.0.29' });
    expect(await chat.nativeToolsFor(crucibleTargetOf('local', 'qwen3.5-9b'))).toBe(false);
    expect(await chat.nativeToolsFor(crucibleTargetOf('claude', 'claude-sonnet-5'))).toBe(false);
    fake.close();
    await start({ version: NATIVE_TOOLS_VERSION });
    expect(await chat.nativeToolsFor(crucibleTargetOf('local', 'qwen3.5-9b'))).toBe(true);
    expect(await chat.nativeToolsFor(crucibleTargetOf('claude', 'claude-sonnet-5'))).toBe(true);
    expect(await chat.nativeToolsFor(crucibleTargetOf('ollama', 'llama3:8b'))).toBe(true);
  });

  it('tools refused for a model by name: the error says so, and that model (only) is the tag format from then on', async () => {
    await start({ version: NATIVE_TOOLS_VERSION, resident: 'qwen3.5-9b', toolsUnsupported: ['qwen3.5-9b'] });
    const spy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const failure = await chat.chat({ model: 'local:qwen3.5-9b', prompt: 'x', tools: TOOLS }).catch((e) => e);
      expect(failure).toMatchObject({ code: 'tools_unsupported', status: 400 });
      expect(isToolsRefusal(failure)).toBe(true);
    } finally {
      spy.mockRestore();
    }
    expect(await chat.nativeToolsFor(crucibleTargetOf('local', 'qwen3.5-9b'))).toBe(false);
    expect(await chat.nativeToolsFor(crucibleTargetOf('local', 'qwen3.5-4b'))).toBe(true);
    // Without tools the same model chats as ever.
    expect((await chat.chat({ model: 'local:qwen3.5-9b', prompt: 'x' })).text).toBe('{"ok":true}');
  });

  it('isToolsRefusal: tools_unsupported, or upstream_field_unsupported naming a tool field; nothing else', () => {
    expect(isToolsRefusal(new CrucibleChatError(400, 'tools_unsupported', 'x'))).toBe(true);
    expect(isToolsRefusal(new CrucibleChatError(400, 'upstream_field_unsupported', 'x', 'mac', undefined, { fields: ['tools'] }))).toBe(true);
    expect(isToolsRefusal(new CrucibleChatError(400, 'upstream_field_unsupported', 'x', 'mac', undefined, { fields: ['seed'] }))).toBe(false);
    expect(isToolsRefusal(new CrucibleChatError(400, 'tools_with_response_format', 'x'))).toBe(false);
    expect(isToolsRefusal(new Error('tools_unsupported'))).toBe(false);
  });

  it('structured output from a reasoning channel: content empty, reasoning carries the object', async () => {
    await start({ resident: 'qwen3.5-9b', chatReplies: { 'qwen3.5-9b': { content: '', reasoning: '{"quote":"here"}' } } });
    const structured = await chat.chat({ model: 'qwen3.5-9b', prompt: 'x', responseFormat: 'json' });
    expect(structured).toMatchObject({ text: '{"quote":"here"}', fromReasoning: true });
    const prose = await chat.chat({ model: 'qwen3.5-9b', prompt: 'x' });
    expect(prose).toMatchObject({ text: '', fromReasoning: false });
  });
});

describe('CrucibleChatService: venue is the selected server', () => {
  const fakes: FakeCrucible[] = [];
  afterEach(async () => { await Promise.all(fakes.splice(0).map((f) => f.close())); });

  it('an unreachable selected server is a no-venue error naming it; the work never moves to another server', async () => {
    const pc = await startFakeCrucible({ models: MODELS, name: 'pc' });
    fakes.push(pc);
    const h = harness();
    h.registry.add({ name: 'gone', url: await unusedLoopbackUrl(), token: 'tok-gone-000000000000' });
    h.registry.add({ name: 'pc', url: pc.url, token: pc.token });
    const failure = await chatService(h).chat({ model: 'qwen3.5-9b', prompt: 'x' }).catch((e) => e);
    expect(failure).toBeInstanceOf(CrucibleNoVenueError);
    expect(failure.message).toMatch(/gone/);
    expect(pc.chatBodies()).toHaveLength(0);
  });

  it('an upstream the selected server lacks is asked of it anyway (its refusal names the fix), never of a server that has it', async () => {
    const mac = await startFakeCrucible({ models: MODELS, name: 'mac' });
    const pc = await startFakeCrucible({ models: MODELS, name: 'pc', upstreams: { anthropic: { key: 'sk-ant-1234' } } });
    fakes.push(mac, pc);
    const h = harness();
    h.registry.add({ name: 'mac', url: mac.url, token: mac.token });
    h.registry.add({ name: 'pc', url: pc.url, token: pc.token });
    await chatService(h).chat({ model: 'anthropic/claude-x', prompt: 'x' }).catch(() => undefined);
    expect(pc.chatBodies()).toHaveLength(0);
  });

  it('work moves only when the user selects another server', async () => {
    const mac = await startFakeCrucible({ models: MODELS, name: 'mac' });
    const pc = await startFakeCrucible({ models: MODELS, name: 'pc' });
    fakes.push(mac, pc);
    const h = harness();
    h.registry.add({ name: 'mac', url: mac.url, token: mac.token });
    h.registry.add({ name: 'pc', url: pc.url, token: pc.token });
    const chat = chatService(h);
    expect((await chat.chat({ model: 'qwen3.5-9b', prompt: 'x' })).server).toBe('mac');
    h.registry.select('pc');
    expect((await chat.chat({ model: 'qwen3.5-4b', prompt: 'x' })).server).toBe('pc');
  });

  it('nothing answering is a no-venue error that names the server', async () => {
    const h = harness();
    h.registry.add({ name: 'gone', url: await unusedLoopbackUrl(), token: 'tok-gone-000000000000' });
    const failure = await chatService(h).chat({ model: 'qwen3.5-9b', prompt: 'x' }).catch((e) => e);
    expect(failure).toBeInstanceOf(CrucibleNoVenueError);
    expect(failure.message).toMatch(/gone/);
  });

  it('a run keeps its model on the server it started on', async () => {
    const mac = await startFakeCrucible({ models: MODELS, name: 'mac' });
    const pc = await startFakeCrucible({ models: MODELS, name: 'pc' });
    fakes.push(mac, pc);
    const h = harness();
    h.registry.add({ name: 'mac', url: mac.url, token: mac.token });
    h.registry.add({ name: 'pc', url: pc.url, token: pc.token });
    const chat = chatService(h);
    await chat.withRun(async () => {
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'a' });
      h.registry.select('pc');
      await chat.chat({ model: 'qwen3.5-9b', prompt: 'b' });
    });
    expect(mac.chatBodies()).toHaveLength(2);
    expect(pc.chatBodies()).toHaveLength(0);
  });
});
