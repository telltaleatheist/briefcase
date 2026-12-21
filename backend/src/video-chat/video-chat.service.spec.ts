import { afterEach, beforeAll, describe, expect, it } from '@jest/globals';
import { HttpException, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CrucibleBusyError, CrucibleChatCancelled } from '../crucible/llm/errors';

/**
 * Ask end to end on a real library database: threads, a question answered
 * through a scripted chat, its markers proposed then applied into
 * custom_markers under a set, and the answer written to the library the
 * question was asked in. The model is a fake CrucibleChatService.
 *
 * Needs a better-sqlite3 built for this Node (see ranker-migration.spec.ts);
 * without one the suite skips. It runs under Electron's Node:
 *   ELECTRON_RUN_AS_NODE=1 ../node_modules/.bin/electron node_modules/jest/bin/jest.js src/video-chat
 */
let Database: any = null;
try {
  Database = require('better-sqlite3');
  new Database(':memory:').close();
} catch {
  Database = null;
}
const suite = Database ? describe : describe.skip;

const SRT = [
  '1\n00:00:00,000 --> 00:00:04,000\nWelcome back to the show, everybody.',
  '2\n00:00:04,000 --> 00:00:09,000\nToday we start with the budget fight in Congress.',
  '3\n00:10:00,000 --> 00:10:06,000\nThen Trump posted about the ruling late last night.',
  '4\n00:10:06,000 --> 00:10:12,000\nHe called the judges a disgrace to the country.',
].join('\n\n');

/**
 * CrucibleChatService.keepRun as a spec sees it: what ran in it, and its
 * release (told to the holder as the real one tells it).
 */
function fakeKept(onReleased?: (reason: string) => void) {
  const log = { runs: 0, released: [] as string[] };
  let released = false;
  const kept = {
    get released() { return released; },
    busy: false,
    held: () => (log.runs > 0 ? [{ server: 'mac', model: 'qwen3.5-9b' }] : []),
    run: async (fn: () => Promise<unknown>) => {
      if (released) throw new Error('released');
      log.runs += 1;
      return fn();
    },
    release: async (reason: string) => {
      if (released) return;
      released = true;
      log.released.push(reason);
      onReleased?.(reason);
    },
  };
  return { kept, log };
}

const trumpCall = `<tool_use>\n${JSON.stringify({ name: 'add_marker', arguments: { title: 'Trump on the ruling', first_words: 'Then Trump posted about the ruling', last_words: 'a disgrace to the country', note: 'He attacks the judges.' } })}\n</tool_use>`;

suite('VideoChatService on a library database', () => {
  let dir = '';
  beforeAll(() => Logger.overrideLogger(false));
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  type Reply = string | { text: string; toolCalls: Array<{ id: string; name: string; arguments: string }> };
  async function setup(replies: Array<Reply | Error | ((req: any) => Reply)> = [], chatExtras: Record<string, unknown> = {}, extra: { readiness?: unknown; claudeCli?: unknown; srt?: string } = {}) {
    const { DatabaseService } = await import('../database/database.service');
    const { VideoChatService } = await import('./video-chat.service');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefcase-ask-'));
    const database = new DatabaseService({ setLibraryPath: () => undefined } as any);
    const libraryPath = path.join(dir, 'library.db');
    database.initializeDatabase(libraryPath);
    database.insertVideo({ id: 'v1', filename: 'budget night.mp4', fileHash: 'h1', currentPath: path.join(dir, 'v1.mp4') });
    database.insertVideo({ id: 'v2', filename: 'silent.mp4', fileHash: 'h2', currentPath: path.join(dir, 'v2.mp4') });
    database.insertTranscript({ videoId: 'v1', plainText: '', srtFormat: extra.srt ?? SRT });
    const requests: any[] = [];
    const chat = {
      async chat(req: any) {
        requests.push(req);
        const next = replies[requests.length - 1];
        if (next === undefined) throw new Error(`no reply ${requests.length}`);
        if (next instanceof Error) throw next;
        const reply = typeof next === 'function' ? next(req) : next;
        const shaped = typeof reply === 'string' ? { text: reply, toolCalls: [] } : reply;
        return { ...shaped, usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 }, finishReason: shaped.toolCalls.length > 0 ? 'tool_calls' : 'stop' };
      },
      // A Crucible before native tools unless a spec says otherwise: the tag format.
      nativeToolsFor: async () => false,
      registeredServers: () => ['mac', 'pc'],
      ...chatExtras,
    };
    const phases: string[] = [];
    const service = new VideoChatService(
      database,
      chat as any,
      (extra.readiness ?? { assertReadyNow: () => undefined }) as any,
      { emitVideoChatStatus: (p: { phase: string; detail?: string }) => phases.push(p.detail === undefined ? p.phase : `${p.phase}: ${p.detail}`) } as any,
      undefined,
      ...(extra.claudeCli === undefined ? [] : [extra.claudeCli as any]),
    );
    return { database, service, requests, phases, libraryPath };
  }

  const refusal = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      return { status: (error as HttpException).getStatus(), ...((error as HttpException).getResponse() as { code: string; message: string }) };
    }
    throw new Error('expected a refusal');
  };

  it('threads: created, named by the first question, listed newest first, read back, deleted', async () => {
    const { service } = await setup(['An answer.', 'Another.']);
    const a = service.createThread('v1', 'claude:claude-sonnet-4-5');
    expect(a).toMatchObject({ videoId: 'v1', title: '', model: 'claude:claude-sonnet-4-5' });
    const b = service.createThread('v1', null);
    await service.ask(b.id, 'What is this video about, in one long sentence that goes on and on and on?', 'claude:claude-sonnet-4-5');
    await new Promise((r) => setTimeout(r, 5));
    await service.ask(a.id, 'Budget?', 'claude:claude-sonnet-4-5');
    expect(service.listThreads('v1').map((t) => t.id)).toEqual([a.id, b.id]);
    expect(service.getThread(b.id).thread.title).toBe('What is this video about, in one long sentence that goes on…');
    expect(service.listThreads('v2')).toEqual([]);
    expect(service.deleteThread(a.id)).toEqual({ ok: true });
    expect(service.listThreads('v1').map((t) => t.id)).toEqual([b.id]);
    expect((await refusal(Promise.resolve().then(() => service.getThread(a.id)))).code).toBe('thread_not_found');
  });

  it('a question: the answer, its markers proposed, and the trace replayed in the next question', async () => {
    const { service, requests, phases } = await setup([`Yes, there is. ${trumpCall}`, 'Yes: "Trump on the ruling".', 'It was late last night.']);
    const thread = service.createThread('v1', null);
    const sent = await service.ask(thread.id, 'Is there a section about Trump?', 'claude:claude-sonnet-4-5');
    expect(sent.userMessage).toMatchObject({ role: 'user', content: 'Is there a section about Trump?', markers: [] });
    expect(sent.assistantMessage).toMatchObject({ role: 'assistant', content: 'Yes, there is.\n\nYes: "Trump on the ruling".', model: 'claude:claude-sonnet-4-5' });
    expect(sent.assistantMessage.markers).toEqual([
      expect.objectContaining({ title: 'Trump on the ruling', note: 'He attacks the judges.', startSeconds: 600, endSeconds: 612, status: 'proposed', customMarkerId: null, messageId: sent.assistantMessage.id }),
    ]);
    expect(phases).toEqual(['thinking', 'placing-markers', 'thinking', 'done']);
    // The model string crosses as the stored choice; no response_format, no temperature decision here (target.ts makes it).
    expect(requests[0]).toMatchObject({ provider: 'claude', model: 'claude-sonnet-4-5' });
    expect(requests[0].responseFormat).toBeUndefined();
    expect(requests[0].messages[0].content).not.toMatch(/\d{2}:\d{2}:\d{2}/);

    await service.ask(thread.id, 'When was that posted?', 'claude:claude-sonnet-4-5');
    const third = requests[2].messages.map((m: any) => [m.role, m.content]);
    expect(third.slice(1)).toEqual([
      ['user', 'Is there a section about Trump?'],
      ['assistant', `Yes, there is. ${trumpCall}`],
      ['user', '<tool_result>\nplaced "Trump on the ruling" at 00:10:00–00:10:12\n</tool_result>\nRead so far: all 4 sentences.'],
      ['assistant', 'Yes: "Trump on the ruling".'],
      ['user', 'When was that posted?'],
    ]);
    expect(service.getThread(thread.id).messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  // TEMPORARY (claude-cli): the local Claude Code CLI, the user's exception to Crucible-only AI.
  it('a claude-cli model answers through the CLI: Crucible is never touched, and its readiness is not required', async () => {
    const touched: string[] = [];
    const cliCalls: any[] = [];
    const claudeCli = {
      complete: async (req: any) => {
        cliCalls.push(req);
        return { text: cliCalls.length === 1 ? `Found it. ${trumpCall}` : 'It is "Trump on the ruling".', usage: { inputTokens: 100, outputTokens: 10 }, costUsd: 0.01, stopReason: 'end_turn' };
      },
    };
    const refuse = (name: string) => () => { touched.push(name); throw new Error(`Crucible ${name} was called`); };
    const { service, requests } = await setup([], {
      effectiveTarget: refuse('effectiveTarget'), venueFor: refuse('venueFor'), keepRun: refuse('keepRun'), withModel: refuse('withModel'),
    }, { readiness: { assertReadyNow: refuse('readiness') }, claudeCli });
    const thread = service.createThread('v1', null);
    const sent = await service.ask(thread.id, 'Is there a section about Trump?', 'claude-cli:claude-haiku-5-5');
    expect(touched).toEqual([]);
    expect(requests).toEqual([]);
    expect(cliCalls).toHaveLength(2);
    expect(cliCalls[0].model).toBe('claude-haiku-5-5');
    expect(cliCalls[0].messages[0].role).toBe('system');
    expect(cliCalls[1].messages.map((m: any) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    // Claude's own tool format (tool-format.ts): the tools in the prompt as <function_calls>, results as <function_results>.
    expect(cliCalls[0].messages[0].content).toContain('<function_calls>\n<invoke name="$FUNCTION_NAME">');
    expect(cliCalls[1].messages[3].content).toMatch(/^<function_results>\n<result>\n<tool_name>add_marker<\/tool_name>/);
    expect(sent.assistantMessage).toMatchObject({ content: 'Found it.\n\nIt is "Trump on the ruling".', model: 'claude-cli:claude-haiku-5-5' });
    expect(sent.assistantMessage.markers).toEqual([expect.objectContaining({ title: 'Trump on the ruling', startSeconds: 600, endSeconds: 612 })]);
  });

  it('a claude-cli failure is refused by its own code; a Crucible model still needs readiness', async () => {
    const { ClaudeCliError } = await import('../claude-cli/claude-cli.service');
    const claudeCli = { complete: async () => { throw new ClaudeCliError('not_installed', 'The Claude Code CLI (claude) was not found on this computer.'); } };
    const readiness = { assertReadyNow: () => { throw new HttpException({ code: 'crucible_required', message: 'Ask needs Crucible.' }, 409); } };
    const { service } = await setup([], {}, { readiness, claudeCli });
    const thread = service.createThread('v1', null);
    expect(await refusal(service.ask(thread.id, 'Hello?', 'claude-cli:claude-sonnet-5-5'))).toMatchObject({ status: 503, code: 'claude_cli_missing' });
    expect(await refusal(service.ask(thread.id, 'Hello?', 'claude:claude-sonnet-4-5'))).toMatchObject({ status: 409, code: 'crucible_required' });
  });

  // ── native tools (Crucible 2.0.30+) ──────────────────────────────────────
  const trumpArgs = { title: 'Trump on the ruling', first_words: 'Then Trump posted about the ruling', last_words: 'a disgrace to the country', note: 'He attacks the judges.' };
  const nativeTrump = { text: 'Yes, there is.', toolCalls: [{ id: 'toolu_01', name: 'add_marker', arguments: JSON.stringify(trumpArgs) }] };

  it('native tools: add_marker goes as a definition, the structured call places the marker, its result goes back by id', async () => {
    const { service, requests } = await setup([nativeTrump, 'Yes: "Trump on the ruling".'], { nativeToolsFor: async () => true });
    const thread = service.createThread('v1', null);
    const sent = await service.ask(thread.id, 'Is there a section about Trump?', 'claude:claude-sonnet-4-5');
    expect(requests[0].tools.map((t: any) => t.function.name)).toEqual(['outline', 'search', 'read', 'add_marker']);
    expect(requests[0].toolChoice).toBe('auto');
    expect(requests[0].messages[0].content).not.toMatch(/# Tools|<tool_use>/);
    expect(requests[1].messages.slice(-2)).toEqual([
      { role: 'assistant', content: 'Yes, there is.', toolCalls: nativeTrump.toolCalls },
      { role: 'tool', toolCallId: 'toolu_01', content: 'placed "Trump on the ruling" at 00:10:00–00:10:12\n\nRead so far: all 4 sentences.' },
    ]);
    expect(sent.assistantMessage).toMatchObject({ content: 'Yes, there is.\n\nYes: "Trump on the ruling".' });
    expect(sent.assistantMessage.markers).toEqual([expect.objectContaining({ title: 'Trump on the ruling', startSeconds: 600, endSeconds: 612 })]);
  });

  it('a model Crucible refuses tools for by name: the answer starts over in the tag format', async () => {
    const { CrucibleChatError } = await import('../crucible/llm/errors');
    const { service, requests } = await setup(
      [new CrucibleChatError(400, 'tools_unsupported', 'qwen-x declares no tool-call format', 'mac'), `Yes, there is. ${trumpCall}`, 'Done.'],
      { nativeToolsFor: async () => true },
    );
    const thread = service.createThread('v1', null);
    const sent = await service.ask(thread.id, 'Is there a section about Trump?', 'claude:claude-sonnet-4-5');
    expect(requests[0].tools).toHaveLength(4);
    expect(requests[1].tools).toBeUndefined();
    expect(requests[1].messages[0].content).toMatch(/# Tools/);
    expect(sent.assistantMessage.markers).toHaveLength(1);
  });

  it('a thread answered in the tag format replays into a native answer as structured calls and tool results, no tags', async () => {
    let native = false;
    const { service, requests } = await setup([`Yes, there is. ${trumpCall}`, 'Yes: "Trump on the ruling".', 'It was late last night.'], { nativeToolsFor: async () => native });
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Is there a section about Trump?', 'claude:claude-sonnet-4-5');
    native = true;
    await service.ask(thread.id, 'When was that posted?', 'claude:claude-sonnet-4-5');
    expect(requests[2].messages.slice(1)).toEqual([
      { role: 'user', content: 'Is there a section about Trump?' },
      { role: 'assistant', content: 'Yes, there is.', toolCalls: [{ id: 'replay_0_0', name: 'add_marker', arguments: JSON.stringify(trumpArgs) }] },
      { role: 'tool', toolCallId: 'replay_0_0', content: 'placed "Trump on the ruling" at 00:10:00–00:10:12\n\nRead so far: all 4 sentences.' },
      { role: 'assistant', content: 'Yes: "Trump on the ruling".' },
      { role: 'user', content: 'When was that posted?' },
    ]);
  });

  it('a failure keeps the question, refuses by code, and the unanswered question is not replayed', async () => {
    const { service, requests, phases } = await setup([new CrucibleBusyError('mac', 'another app holds the card'), 'Fine now.']);
    const thread = service.createThread('v1', null);
    const busy = await refusal(service.ask(thread.id, 'First?', 'claude:claude-sonnet-4-5'));
    expect(busy).toMatchObject({ status: 503, code: 'crucible_busy' });
    expect(phases).toEqual(['thinking', 'error']);
    expect(service.getThread(thread.id).messages.map((m) => [m.role, m.content])).toEqual([['user', 'First?']]);
    await service.ask(thread.id, 'Second?', 'claude:claude-sonnet-4-5');
    expect(requests[1].messages.slice(1).map((m: any) => m.content)).toEqual(['Second?']);
  });

  it('no transcript: 422 no_transcript, the question kept', async () => {
    const { service } = await setup();
    const thread = service.createThread('v2', null);
    expect(await refusal(service.ask(thread.id, 'Anything?', 'claude:claude-sonnet-4-5'))).toMatchObject({ status: 422, code: 'no_transcript' });
    expect(service.getThread(thread.id).messages).toHaveLength(1);
  });

  it('a context that can\'t hold even the prompt without the transcript and room to read: 422 context_too_small naming the model, nothing sent', async () => {
    const local = { target: { model: 'qwen3.5-9b', route: 'local', upstream: null, bareModel: 'qwen3.5-9b' }, server: null, mappedFrom: null };
    const { service, requests } = await setup([], {
      effectiveTarget: async () => local,
      venueFor: async () => 'mac',
      otherRunsOn: () => [],
      keepRun: () => fakeKept().kept,
      statedLocalContext: async () => ({ tokens: 2048 }),
      // A server that states no maximum: the context it loads at is the limit.
      maxLocalContext: async () => null,
    });
    const thread = service.createThread('v1', null);
    const tooSmall = await refusal(service.ask(thread.id, 'Summarise?', 'local:qwen3.5-9b'));
    expect(tooSmall).toMatchObject({ status: 422, code: 'context_too_small' });
    expect(tooSmall.message).toContain('local:qwen3.5-9b');
    expect(tooSmall.message).toContain('(2,048)');
    expect(requests).toHaveLength(0);
  });

  /** A local model in a run of its own: what withModel was asked to load it at, and what each chat carried. */
  function localModel(stated: number, max: number | null, extras: Record<string, unknown> = {}) {
    const local = { target: { model: 'qwen4-35b-a3b', route: 'local', upstream: null, bareModel: 'qwen4-35b-a3b' }, server: null, mappedFrom: null };
    const held: Array<{ loadContext?: number }> = [];
    const askedMax: string[] = [];
    return {
      held,
      askedMax,
      extras: {
        effectiveTarget: async () => local,
        venueFor: async () => 'mac',
        otherRunsOn: () => [],
        keepRun: () => fakeKept().kept,
        withModel: (_server: unknown, _model: string, fn: () => Promise<unknown>, options: { loadContext?: number }) => {
          held.push({ loadContext: options.loadContext });
          return fn();
        },
        statedLocalContext: async () => ({ tokens: stated }),
        maxLocalContext: async (_server: string, model: string) => { askedMax.push(model); return max; },
        modelsOn: async () => [{ id: 'qwen4-35b-a3b', resident: false, maxModelLen: stated }],
        ...extras,
      },
    };
  }

  it('a need that fits the context the model loads at: no reload, its maximum not even asked', async () => {
    const model = localModel(32768, 131072);
    const { service, requests, phases } = await setup(['There.'], model.extras);
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Budget?', 'local:qwen4-35b-a3b');
    expect(model.held).toEqual([{ loadContext: undefined }]);
    expect(requests[0].loadContext).toBeUndefined();
    expect(model.askedMax).toEqual([]);
    expect(phases).toEqual(['loading-model', 'thinking', 'done']);
  });

  it('a need over the loaded context but under the model\'s maximum: loaded bigger in the run, with room for follow-ups', async () => {
    const model = localModel(2048, 131072);
    const { service, requests, phases } = await setup(['There.'], model.extras);
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Budget?', 'local:qwen4-35b-a3b');
    const loadContext = model.held[0].loadContext!;
    // The need here is about 10K tokens (a short transcript, four tools, the reply's room and a few rounds'): +8K, in steps of 4096.
    expect(loadContext).toBe(20480);
    expect(requests[0].loadContext).toBe(loadContext);
    expect(model.askedMax).toEqual(['qwen4-35b-a3b']);
    expect(phases[0]).toBe('loading-model');
  });

  it('a maximum under even the paged need: 422 naming that maximum, suggesting a larger model or a new conversation, nothing loaded', async () => {
    const model = localModel(2048, 4096);
    const { service, requests } = await setup([], model.extras);
    const thread = service.createThread('v1', null);
    const tooSmall = await refusal(service.ask(thread.id, 'Summarise?', 'local:qwen4-35b-a3b'));
    expect(tooSmall).toMatchObject({ status: 422, code: 'context_too_small' });
    expect(tooSmall.message).toMatch(/more than local:qwen4-35b-a3b can take at most \(4,096\)\. Pick a model with a larger context, or start a new conversation\./);
    expect(model.held).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it('a model already resident at a context that holds the need: used as it is, no reload', async () => {
    const model = localModel(2048, 131072, { modelsOn: async () => [{ id: 'qwen4-35b-a3b', resident: true, maxModelLen: 49152 }] });
    const { service, requests } = await setup(['There.'], model.extras);
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Budget?', 'local:qwen4-35b-a3b');
    expect(model.held).toEqual([{ loadContext: 49152 }]);
    expect(requests[0].loadContext).toBe(49152);
  });

  // ── any length ──────────────────────────────────────────────────────────
  /** A two-hour-plus video: 2,000 sentences, one every 4 s, about 200K characters; every hundredth names Trump. */
  const LONG_SRT = Array.from({ length: 2000 }, (_u, i) => {
    const t = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')},000`;
    const text = i % 100 === 50 ? `Then Trump posted about ruling number ${i} late last night, and everybody in the room reacted at once.` : `This is sentence ${i} of a very long show about the budget, the weather and the news of the day.`;
    return `${i + 1}\n${t(i * 4)} --> ${t(i * 4 + 4)}\n${text}`;
  }).join('\n\n');
  const toolTag = (name: string, args: unknown) => `<tool_use>\n${JSON.stringify({ name, arguments: args })}\n</tool_use>`;

  it('a transcript that fits: in the system prompt as numbered sentences, and coverage starts all read', async () => {
    const model = localModel(32768, 32768);
    const { service, requests } = await setup([toolTag('search', { pattern: 'Trump' }), 'There is one.'], model.extras);
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Trump?', 'local:qwen4-35b-a3b');
    expect(requests[0].messages[0].content).toContain('TRANSCRIPT:\n[1] Welcome back to the show, everybody.\n[2] Today we start');
    const results = requests[1].messages[requests[1].messages.length - 1].content;
    expect(results).toContain('[3] 00:10:00 Then Trump posted about the ruling late last night.');
    expect(results).toMatch(/Read so far: all 4 sentences\.$/);
  });

  it('a transcript that does not fit a 32K model: no 422; the prompt carries none, and the model outlines, reads, searches and marks', async () => {
    const model = localModel(32768, 32768);
    const trump = { title: 'Trump on ruling 50', first_words: 'Then Trump posted about ruling number 50', last_words: 'everybody in the room reacted at once', sentence: 51 };
    const { service, requests, phases } = await setup([
      toolTag('outline', {}),
      toolTag('read', { from: 1 }),
      toolTag('search', { pattern: 'Trump' }),
      toolTag('add_marker', trump),
      'Marked "Trump on ruling 50".',
    ], model.extras, { srt: LONG_SRT });
    const thread = service.createThread('v1', null);
    const sent = await service.ask(thread.id, 'Where does Trump come up first?', 'local:qwen4-35b-a3b');
    // Loaded as it is: the paged need (about 24K) fits the 32,768 it loads at.
    expect(model.held).toEqual([{ loadContext: undefined }]);
    const system = requests[0].messages[0].content;
    expect(system).not.toContain('TRANSCRIPT:');
    expect(system).toContain('2 hours 13 minutes long, and its transcript has 2000 numbered sentences');
    expect(system).toMatch(/Begin with outline/);
    const resultOf = (n: number) => requests[n].messages[requests[n].messages.length - 1].content as string;
    expect(resultOf(1)).toContain('This video has no chapters; here it is in ten-minute parts');
    expect(resultOf(1)).toMatch(/Read so far: none of the 2000 sentences\. Unread: 1–2000\.$/);
    expect(resultOf(2)).toContain('[1] 00:00:00 This is sentence 0 of a very long show');
    expect(resultOf(2)).toMatch(/Read so far: sentences 1–\d+ \(00:00:00–\d{2}:\d{2}:\d{2}\) of 2000\. Unread: \d+–2000\./);
    expect(resultOf(3)).toContain('"Trump" (case-insensitive) matches 20 sentences.');
    expect(resultOf(4)).toContain('placed "Trump on ruling 50" at 00:03:20–00:03:24');
    expect(sent.assistantMessage.markers).toEqual([expect.objectContaining({ title: 'Trump on ruling 50', startSeconds: 200, endSeconds: 204 })]);
    // Every request within the 32K context less the reply's room.
    for (const req of requests) expect(req.messages.reduce((n: number, m: any) => n + m.content.length, 0) / 3.5).toBeLessThanOrEqual(32768 - 4096);
    expect(phases).toEqual([
      'loading-model', 'thinking', 'reading: the outline', expect.stringMatching(/^reading: 00:00:00–\d{2}:\d{2}:\d{2}$/), 'searching: Trump', 'placing-markers', 'thinking', 'done',
    ]);
    // The stored trace keeps the pages only as the dropped note: the next question starts lean.
    const stored = JSON.stringify(service.getThread(thread.id));
    expect(stored).not.toContain('This is sentence 0 of a very long show');
  });

  it('a long read-through on a 32K model: old pages are dropped to fit, never a request over the budget', async () => {
    const model = localModel(32768, 32768);
    // Read the whole video page by page (about twenty pages), then answer.
    let next = 1;
    const reader = (req: any) => {
      const last = req.messages[req.messages.length - 1]?.content as string;
      const more = /continue with read from (\d+)|Next: read from (\d+)/.exec(last ?? '');
      if (next === 1) { next = 2; return toolTag('read', { from: 1 }); }
      if (more) return toolTag('read', { from: Number(more[1] ?? more[2]) });
      return 'It is a show about the budget, all the way through.';
    };
    // The usage a server reports: the prompt as Briefcase's estimate counts it (the fake's fixed 10 tokens would hide the growth).
    const requests: any[] = [];
    const chat = async (req: any) => {
      requests.push(req);
      const promptTokens = Math.ceil(req.messages.reduce((n: number, m: any) => n + m.content.length, 0) / 3.5);
      return { text: reader(req), toolCalls: [], usage: { promptTokens, completionTokens: 20, totalTokens: promptTokens + 20 }, finishReason: 'stop' };
    };
    const { service } = await setup([], { ...model.extras, chat }, { srt: LONG_SRT });
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Summarise the whole video.', 'local:qwen4-35b-a3b');
    expect(requests.length).toBeGreaterThan(15);
    for (const req of requests) expect(req.messages.reduce((n: number, m: any) => n + m.content.length, 0) / 3.5).toBeLessThanOrEqual(32768 - 4096);
    const last = requests[requests.length - 1].messages.map((m: any) => m.content).join('\n');
    expect(last).toContain('[Earlier pages were dropped to fit; read them again if you need them.]');
    expect(last).toContain('Read so far: all 2000 sentences.');
  });

  it('the server picker: a question pins its whole answer to the server it names; an unknown one is refused', async () => {
    const pinned: Record<string, unknown[]> = { effectiveTarget: [], withModel: [], nativeToolsFor: [], statedLocalContext: [] };
    const model = localModel(32768, 131072);
    const { service, requests } = await setup(['There.'], {
      ...model.extras,
      effectiveTarget: async (target: { model: string }, server?: string) => {
        pinned.effectiveTarget.push(server);
        return { target: { model: target.model, route: 'local', upstream: null, bareModel: target.model }, server: null, mappedFrom: null };
      },
      venueFor: async () => { throw new Error('the selected server was asked'); },
      withModel: (server: string | undefined, _model: string, fn: () => Promise<unknown>) => { pinned.withModel.push(server); return fn(); },
      nativeToolsFor: async (_target: unknown, server?: string) => { pinned.nativeToolsFor.push(server); return false; },
      statedLocalContext: async (server: string) => { pinned.statedLocalContext.push(server); return { tokens: 32768 }; },
    });
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Budget?', 'local:qwen4-35b-a3b', { server: 'pc' });
    expect(pinned).toEqual({ effectiveTarget: ['pc', 'pc'], withModel: ['pc'], nativeToolsFor: ['pc'], statedLocalContext: ['pc'] });
    expect(requests[0].server).toBe('pc');
    expect(await refusal(service.ask(thread.id, 'Budget?', 'local:qwen4-35b-a3b', { server: 'nas' }))).toMatchObject({ status: 400, code: 'unknown_server' });
    service.onModuleDestroy();
  });

  it('chatLoadContext: the need plus a quarter (at least 8K), in steps of 4096, never past the maximum', async () => {
    const { chatLoadContext } = await import('./video-chat.service');
    expect(chatLoadContext(37513, 131072)).toBe(49152);
    expect(chatLoadContext(6000, 131072)).toBe(16384);
    expect(chatLoadContext(120000, 131072)).toBe(131072);
  });

  it('Stop: the answer in flight is aborted, its request refused 499 cancelled, and the thread is as it was before the question', async () => {
    let seen: AbortSignal | undefined;
    const { service } = await setup(['Fine.'], {
      async chat(req: { signal?: AbortSignal }) {
        seen = req.signal;
        return new Promise((_resolve, reject) => {
          req.signal?.addEventListener('abort', () => reject(new CrucibleChatCancelled()), { once: true });
        });
      },
    });
    const thread = service.createThread('v1', 'claude:claude-sonnet-4-5');
    const before = service.getThread(thread.id).thread;
    const asked = refusal(service.ask(thread.id, 'What about the budget?', 'claude:claude-sonnet-4-5'));
    await new Promise((r) => setTimeout(r, 5));
    expect(service.getThread(thread.id).messages).toHaveLength(1);
    expect(await service.cancel(thread.id)).toEqual({ ok: true });
    expect(seen?.aborted).toBe(true);
    expect(await asked).toMatchObject({ status: 499, code: 'cancelled' });
    expect(service.getThread(thread.id)).toEqual({ thread: before, messages: [] });
    // Nothing in flight: a no-op.
    expect(await service.cancel(thread.id)).toEqual({ ok: true });
  });

  it('Stop releases the thread: the next question is answered, with nothing of the stopped one replayed', async () => {
    let calls = 0;
    const sent: any[] = [];
    const { service } = await setup([], {
      async chat(req: any) {
        sent.push(req);
        if ((calls += 1) === 1) {
          return new Promise((_resolve, reject) => {
            req.signal?.addEventListener('abort', () => reject(new CrucibleChatCancelled()), { once: true });
          });
        }
        return { text: 'Answered.', usage: null, finishReason: 'stop' };
      },
    });
    const thread = service.createThread('v1', null);
    const stopped = refusal(service.ask(thread.id, 'First?', 'claude:claude-sonnet-4-5'));
    await new Promise((r) => setTimeout(r, 5));
    await service.cancel(thread.id);
    await stopped;
    await service.ask(thread.id, 'Second?', 'claude:claude-sonnet-4-5');
    expect(sent[1].messages.slice(1).map((m: any) => m.content)).toEqual(['Second?']);
    expect(service.getThread(thread.id).messages.map((m) => m.content)).toEqual(['Second?', 'Answered.']);
    expect(service.getThread(thread.id).thread.title).toBe('Second?');
  });

  /** Local models in Ask's hold: every kept run opened, and every model withModel was asked to hold. */
  function heldModels() {
    const kepts: Array<ReturnType<typeof fakeKept>> = [];
    const holds: string[] = [];
    return {
      kepts,
      holds,
      extras: {
        effectiveTarget: async (target: { model: string }) => ({ target: { model: target.model, route: 'local', upstream: null, bareModel: target.model }, server: null, mappedFrom: null }),
        venueFor: async () => 'mac',
        otherRunsOn: () => [],
        keepRun: (_options: unknown, onReleased: (reason: string) => void) => {
          const k = fakeKept(onReleased);
          kepts.push(k);
          return k.kept;
        },
        withModel: (_server: unknown, model: string, fn: () => Promise<unknown>) => { holds.push(model); return fn(); },
        statedLocalContext: async () => ({ tokens: 32768 }),
        maxLocalContext: async () => 131072,
        modelsOn: async () => [],
      },
    };
  }

  it('the hold: the next question on the same model runs in the same kept run, without loading it again', async () => {
    const held = heldModels();
    const { service, phases } = await setup(['One.', 'Two.', 'Three.'], held.extras);
    const a = service.createThread('v1', null);
    const b = service.createThread('v1', null);
    await service.ask(a.id, 'Budget?', 'local:qwen3.5-9b');
    await service.ask(a.id, 'And then?', 'local:qwen3.5-9b');
    // Another conversation on the same model shares it.
    await service.ask(b.id, 'Trump?', 'local:qwen3.5-9b');
    expect(held.kepts).toHaveLength(1);
    expect(held.kepts[0].log).toEqual({ runs: 3, released: [] });
    expect(phases).toEqual(['loading-model', 'thinking', 'done', 'thinking', 'done', 'thinking', 'done']);
    service.onModuleDestroy();
  });

  it('the hold is let go after its idle window, and the next question opens another', async () => {
    const held = heldModels();
    const { service } = await setup(['One.', 'Two.'], held.extras);
    service.holdIdleMs = 10;
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Budget?', 'local:qwen3.5-9b');
    expect(held.kepts[0].log.released).toEqual([]);
    await new Promise((r) => setTimeout(r, 40));
    expect(held.kepts[0].log.released).toEqual(['no question for 0 s']);
    await service.ask(thread.id, 'And then?', 'local:qwen3.5-9b');
    expect(held.kepts).toHaveLength(2);
    service.onModuleDestroy();
  });

  it('the hold yields when the queue opens a session on its server: let go at once, and the next question opens another', async () => {
    const held = heldModels();
    const { service } = await setup(['One.', 'Two.'], held.extras);
    service.holdIdleMs = 30;
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Budget?', 'local:qwen3.5-9b');
    // What CrucibleChatService does to an idle kept run before another run opens a session on its server.
    await held.kepts[0].kept.release('other Briefcase work wants Crucible');
    await new Promise((r) => setTimeout(r, 50));
    // Its idle clock was stopped with it: nothing is released twice.
    expect(held.kepts[0].log.released).toEqual(['other Briefcase work wants Crucible']);
    await service.ask(thread.id, 'And then?', 'local:qwen3.5-9b');
    expect(held.kepts).toHaveLength(2);
    expect(held.kepts[1].log.runs).toBe(1);
    service.onModuleDestroy();
    expect(held.kepts[1].log.released).toEqual(['Briefcase is quitting']);
  });

  it('a question for a different model lets the held one go before it runs', async () => {
    const held = heldModels();
    const { service } = await setup(['One.', 'Two.', 'Three.'], held.extras);
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Budget?', 'local:qwen3.5-9b');
    await service.ask(thread.id, 'And then?', 'local:qwen3.5-4b');
    expect(held.kepts).toHaveLength(2);
    expect(held.kepts[0].log).toEqual({ runs: 1, released: ['a question needs another model'] });
    expect(held.holds).toEqual(['qwen3.5-9b', 'qwen3.5-4b']);
    // A cloud model needs no card: the held one goes too.
    await service.ask(thread.id, 'Cloud?', 'claude:claude-sonnet-4-5');
    expect(held.kepts[1].log.released).toEqual(['a question needs another model']);
  });

  it('a local model on a server another Briefcase run holds with a different model: 503 crucible_busy, nothing loaded', async () => {
    const local = { target: { model: 'qwen3.5-9b', route: 'local', upstream: null, bareModel: 'qwen3.5-9b' }, server: null, mappedFrom: null };
    let ran = false;
    const { service } = await setup([], {
      effectiveTarget: async () => local,
      venueFor: async () => 'mac',
      otherRunsOn: () => [{ model: 'qwen3.6-27b' }],
      keepRun: () => { ran = true; return fakeKept().kept; },
    });
    const thread = service.createThread('v1', null);
    const busy = await refusal(service.ask(thread.id, 'Where is the budget?', 'local:qwen3.5-9b'));
    expect(busy).toMatchObject({ status: 503, code: 'crucible_busy' });
    expect(busy.message).toContain('qwen3.6-27b');
    expect(ran).toBe(false);
  });

  it('a local model on a server where only the queue\'s batch sits between two tasks: the answer runs in its own run (the batch gives the server up)', async () => {
    const model = localModel(32768, 131072, { otherRunsOn: () => [{ model: 'qwen3.5-9b', yields: true }] });
    const { service } = await setup(['There.'], model.extras);
    const thread = service.createThread('v1', null);
    const sent = await service.ask(thread.id, 'Budget?', 'local:qwen4-35b-a3b');
    expect(sent.assistantMessage.content).toBe('There.');
    // Loaded in its own run, which is what takes the server from the batch.
    expect(model.held).toEqual([{ loadContext: undefined }]);
  });

  it('one answer at a time per thread: a second send while answering is 409 thread_busy', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { service } = await setup([], {
      async chat() {
        await gate;
        return { text: 'Done.', usage: null, finishReason: 'stop' };
      },
    });
    const thread = service.createThread('v1', null);
    const first = service.ask(thread.id, 'One?', 'claude:claude-sonnet-4-5');
    expect(await refusal(service.ask(thread.id, 'Two?', 'claude:claude-sonnet-4-5'))).toMatchObject({ status: 409, code: 'thread_busy' });
    release();
    await expect(first).resolves.toMatchObject({ assistantMessage: { content: 'Done.' } });
  });

  it('a library switched mid-answer: the answer is written to the library it was asked in', async () => {
    let switchTo: () => void = () => undefined;
    const { service, database, libraryPath } = await setup([() => { switchTo(); return 'Answered.'; }]);
    const other = path.join(dir, 'other.db');
    switchTo = () => database.initializeDatabase(other);
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Hello?', 'claude:claude-sonnet-4-5');
    expect(database.getCurrentDbPath()).toBe(other);
    const count = (file: string) => {
      const db = new Database(file, { readonly: true });
      try {
        return db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE role = 'assistant'").get().n;
      } finally {
        db.close();
      }
    };
    expect(count(libraryPath)).toBe(1);
    expect(count(other)).toBe(0);
  });

  it('apply: proposals become custom markers in the named set, marked applied; dismissing and its limits', async () => {
    const { service, database } = await setup([`${trumpCall}`, 'There.']);
    const thread = service.createThread('v1', null);
    const { assistantMessage } = await service.ask(thread.id, 'Trump?', 'claude:claude-sonnet-4-5');
    const markerId = assistantMessage.markers[0].id;

    expect(service.setMarkerStatus(markerId, 'dismissed').status).toBe('dismissed');
    expect(service.setMarkerStatus(markerId, 'proposed').status).toBe('proposed');

    const applied = service.apply(thread.id, [markerId], '  Trump moments ');
    expect(applied.markers).toEqual([expect.objectContaining({ id: markerId, status: 'applied', customMarkerId: expect.any(String) })]);
    expect(applied.customMarkers).toEqual([
      expect.objectContaining({
        id: applied.markers[0].customMarkerId, video_id: 'v1', start_seconds: 600, end_seconds: 612,
        timestamp_text: '00:10:00 - 00:10:12', title: 'Trump on the ruling', description: 'He attacks the judges.',
        category: 'custom', marker_set: 'Trump moments',
      }),
    ]);
    // Applying again keeps the one custom marker.
    expect(service.apply(thread.id, [markerId], 'Again').markers[0].customMarkerId).toBe(applied.markers[0].customMarkerId);
    expect(database.getCustomMarkers('v1')).toHaveLength(1);

    expect(await refusal(Promise.resolve().then(() => service.setMarkerStatus(markerId, 'dismissed')))).toMatchObject({ status: 409, code: 'marker_applied' });
    expect(await refusal(Promise.resolve().then(() => service.apply(thread.id, ['nope'], 'Set')))).toMatchObject({ status: 404, code: 'marker_not_found' });
    expect(await refusal(Promise.resolve().then(() => service.apply(thread.id, [], 'Set')))).toMatchObject({ status: 400 });

    // Deleting the conversation leaves the applied custom marker.
    service.deleteThread(thread.id);
    expect(database.getCustomMarkers('v1')).toHaveLength(1);
  });

  const call = (args: Record<string, string>) => `<tool_use>\n${JSON.stringify({ name: 'add_marker', arguments: args })}\n</tool_use>`;
  const budget = { title: 'The budget fight', first_words: 'Today we start with the budget', last_words: 'budget fight in Congress' };
  const trump = { title: 'Trump on the ruling', first_words: 'Then Trump posted about the ruling', last_words: 'a disgrace to the country' };

  it('set names: one per answer, the first set the model gave across its rounds, tidied; none given, the thread title\'s', async () => {
    const { service } = await setup([
      // Round one names no set, round two does, and a later call's other name loses.
      `${call(budget)}`,
      `${call({ ...trump, set: ' political  fights. ' })} ${call({ title: 'The welcome', first_words: 'Welcome back to the show', last_words: 'the show, everybody', set: 'Other' })}`,
      'Both are marked.',
      `${call(trump)}`,
      'Marked.',
    ]);
    const thread = service.createThread('v1', null);
    const first = (await service.ask(thread.id, 'Mark the fights?', 'claude:claude-sonnet-4-5')).assistantMessage;
    expect(first.markers.map((m) => m.setName)).toEqual(['Political fights', 'Political fights', 'Political fights']);
    // No set: the thread's title (its first question) without the asking.
    const second = (await service.ask(thread.id, 'And Trump?', 'claude:claude-sonnet-4-5')).assistantMessage;
    expect(second.markers.map((m) => m.setName)).toEqual(['Fights']);
    expect(service.getThread(thread.id).messages[1].markers[0].setName).toBe('Political fights');
  });

  it('apply with no set name: each marker goes into its own answer\'s set; one given still names the set for all', async () => {
    const { service } = await setup([
      `${call({ ...trump, set: 'Trump mentions' })}`, 'There.',
      `${call({ ...budget, set: 'Budget talk' })}`, 'There.',
      `${call({ ...budget, title: 'Budget again' })}`, 'There.',
    ]);
    const thread = service.createThread('v1', null);
    const a = (await service.ask(thread.id, 'Trump?', 'claude:claude-sonnet-4-5')).assistantMessage.markers[0];
    const b = (await service.ask(thread.id, 'Budget?', 'claude:claude-sonnet-4-5')).assistantMessage.markers[0];
    const c = (await service.ask(thread.id, 'Budget once more?', 'claude:claude-sonnet-4-5')).assistantMessage.markers[0];
    const applied = service.apply(thread.id, [a.id, b.id], undefined);
    expect(applied.markers.map((m) => m.status)).toEqual(['applied', 'applied']);
    expect(applied.customMarkers).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Trump on the ruling', marker_set: 'Trump mentions' }),
      expect.objectContaining({ title: 'The budget fight', marker_set: 'Budget talk' }),
    ]));
    expect(service.apply(thread.id, [c.id], 'Chosen').customMarkers).toEqual([expect.objectContaining({ title: 'Budget again', marker_set: 'Chosen' })]);
  });

  it('migration 32: a library from before set_name gets the column on open; its markers take the thread title\'s set', async () => {
    const { service, database, libraryPath } = await setup([`${trumpCall}`, 'There.']);
    const thread = service.createThread('v1', null);
    await service.ask(thread.id, 'Is there a section where Trump is discussed?', 'claude:claude-sonnet-4-5');
    database.closeDatabase();
    const raw = new Database(libraryPath);
    raw.exec('ALTER TABLE chat_markers DROP COLUMN set_name');
    raw.close();
    database.initializeDatabase(libraryPath);
    const [marker] = service.getThread(thread.id).messages[1].markers;
    expect(marker.setName).toBe('Section where Trump is discussed');
    expect(service.apply(thread.id, [marker.id]).customMarkers).toEqual([expect.objectContaining({ marker_set: 'Section where Trump is discussed' })]);
  });

  it('migration 31: a library from before marker_set gets the column on open; hand-made markers have none', async () => {
    const { database, libraryPath } = await setup();
    database.closeDatabase();
    const raw = new Database(libraryPath);
    raw.exec('ALTER TABLE custom_markers DROP COLUMN marker_set');
    raw.close();
    database.initializeDatabase(libraryPath);
    database.insertCustomMarker({ id: 'm1', videoId: 'v1', startSeconds: 1, endSeconds: 2, title: 'By hand' });
    expect(database.getCustomMarkers('v1')).toEqual([expect.objectContaining({ id: 'm1', marker_set: null })]);
  });
});
