/**
 * EVERY LLM CALL BRIEFCASE MAKES THROUGH CRUCIBLE (migration plan §6.1, P3).
 *
 *   chat({server?, model, messages | prompt, responseFormat?, maxTokens?, temperature?, signal})
 *   withModel(server | undefined, model, fn)   hold one model, in a session, for a multi-call run
 *   withRun(fn)                                 the same, with the model(s) taken lazily per call
 *
 * VENUE. An explicit `server`, else the server a surrounding run already holds
 * the model on, else the SELECTED server (Settings › Crucible Servers) when it
 * answers. It is asked even when it can't serve the target, so the refusal the
 * user sees is the server's own sentence ("anthropic has no key") rather than
 * a guess. Work never moves to another server on its own.
 *
 * LOCAL MODELS are made resident with a `load-model` job (its events followed
 * to the end). Inside a run, the server is held with a QUEUE SESSION
 * (Crucible 1.0.76, docs/QUEUE.md; leases are gone): one per server per run,
 * opened before the first local call. It waits its turn in Crucible's line
 * (the task told its place), and once open nothing from another app runs on
 * that server until it closes. Every request this client sends is an item of
 * it (Crucible matches on the client name), so loads, chats and decides need
 * no change. It is touched every 30 s, so a run waiting on a cloud model is
 * not closed as idle, and closed when the run settles. A session the server
 * ends (idle, the operator, a restart) is opened again by the next call. A
 * chat that meets `409 model_not_resident` re-ensures once and retries. A
 * load refused busy, or a session taken out of the line, is a typed
 * {@link CrucibleBusyError} carrying the reason; the caller may ask to wait it
 * out (`busyWait`), and a queue run parks on it.
 *
 * `503 chat_queue_full` is retried after the server's `Retry-After`, which is
 * read from the raw response: SDK `chat()` drops it, so the chat door is
 * called through {@link CrucibleClientFactory.engineFetch}, the factory's one
 * raw door, and the token stays in the factory.
 *
 * UPSTREAMS (`anthropic/`, `openai/`, `ollama/`) are forwarded by the server
 * with no load and no session. The body rules (no sampling to cloud, ever) live
 * in target.ts.
 *
 * THE LARGEST (`local:largest`, target.ts) is a model the serving Crucible
 * picks: its own choice for the `generate` verb with no size cap (Crucible
 * 2.0.1+, `chat.verbs`), asked of `GET /v1/resolve`. Inside a run the run's
 * session on that server is OPENED with that model by name (act `generate`),
 * and the model is sent by name in every chat of the run: chats do not inherit
 * a session's model. The context the session reports its model loaded at
 * (Crucible 2.0.19+, which may load it under its stated context to fit the
 * card) is the run's chunk size (EffectiveTarget.context); an older server is
 * refused before the open. A run whose session is already open, and a call
 * outside any run, take the resolve's answer alone (nothing loaded). Either way
 * the choice is said in the log and on the task, and kept for the rest of the
 * run. A refusal is an error by its code; nothing else is tried.
 *
 * AN OLLAMA CHOICE runs on the server's own model when it has one
 * ({@link CrucibleChatService.effectiveTarget}, rule in ollama-map.ts): the
 * first ranked server that answers and has a match serves it as a local model
 * (loaded in the run's session like any other); only with no match anywhere does it go to
 * the `ollama/` upstream. Decided per call, fixed for the rest of a run, and
 * said in the log once per model.
 *
 * A LOAD'S EVENT STREAM that drops is followed again after the last event seen
 * (`Last-Event-ID`): first after 5 s, the waits doubling to 30 s, for up to
 * 5 minutes from the drop (BookForge's stream-reconnect). Past that, and for
 * any other "not now" from the server on the local path (unreachable, a 5xx,
 * a socket that died), the call fails as `unreachable`, which a queue-admitted
 * run PARKS on rather than failing the analysis (P4).
 *
 * CANCEL. The caller's `signal` aborts the open fetch, cancels an in-flight
 * load job, takes a waiting session out of the line, and ends any busy or
 * queue-full wait at once. A run's session is closed in its `finally`.
 *
 * A KEPT RUN ({@link CrucibleChatService.keepRun}) is a run left open between
 * calls, so its model stays loaded for the next one (the Ask chat's hold
 * between questions, the queue's batch of analyses): its sessions stay open,
 * touched, until its holder releases it. Each call into it brings its own
 * task's options (heartbeat, waiting line, ledger id, parking) and its own
 * park state; the sessions, the held models and the run's choices are shared.
 * It never makes other work wait: Crucible allows one session per client on a
 * server (a second waits behind the first), so any run about to open a session
 * on a server first has every other kept run holding that server give it up,
 * an idle one at once and one with a call in flight right after that call. A
 * run that opens no session there (a cloud model, another server) leaves it
 * alone. A holder may ask for a short idle_s (the Ask chat does), so a backend
 * that dies leaves nothing held for long, and the quit releases every kept run.
 */
import { AsyncLocalStorage } from 'async_hooks';
import { Inject, Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import {
  CrucibleBusy,
  CrucibleRefused,
  CrucibleSessionClosed,
  CrucibleSessionHeld,
  CrucibleUnreachable,
  type CrucibleClient,
  type CrucibleSession,
  type JobEvent,
  type ModelInfo,
} from '@crucible/client';
import { crucibleUnavailableCause } from '../transport-failure';
import { CrucibleFieldMissing } from '../errors';
import { CrucibleClientFactory } from '../client-factory';
import { CrucibleServersService } from '../crucible-servers.service';
import { CrucibleProbeService, compareVersions } from '../probe';
import { QUEUE_HEARTBEAT_MS, cardWaitLine, cardWaitOf } from '../crucible-queue';
import type { InFlightLedger } from '../in-flight-ledger';
import { CRUCIBLE_IN_FLIGHT_LEDGER } from '../crucible.constants';
import {
  CrucibleBusyError,
  CrucibleChatCancelled,
  CrucibleChatError,
  CrucibleNoVenueError,
  BUSY_REFUSAL_CODES,
  parseRetryAfter,
} from './errors';
import { LARGEST_VERB, LARGEST_WORDS, buildChatBody, crucibleTargetOf, type ChatBodyInput, type ChatBodyMessage, type ChatToolCall, type CrucibleTarget, type UpstreamName } from './target';
import { CRUCIBLE_ANALYSIS_CONTEXT, crucibleChoiceForOllama, isPageReader, servedContextOf, type MappableModel } from './ollama-map';

/**
 * Capability class sent as `X-Crucible-Act` and as the act of a session opened
 * for a named model. The largest's session and chats use {@link LARGEST_VERB}.
 */
export const BRIEFCASE_ACT = 'analysis';

/** The first Crucible that picks a model for a verb (`GET /v1/resolve`), by its `/v1/info` feature. */
export const VERB_PICK_FEATURE = 'chat.verbs';

/**
 * The first Crucible whose queue session reports the context its model was
 * loaded at (`context`): the largest's session is opened only on it, since
 * the pick may be loaded under its stated context and the run is sized to what
 * actually loaded.
 */
export const SESSION_CONTEXT_VERSION = '2.0.19';

/** Refusals of a verb's pick, said as such. */
export const PICK_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'unknown_verb', 'verb_not_for_chat', 'capability_undecided', 'nothing_fits',
]);
/**
 * How often an open session is touched. Crucible closes a session after its
 * idleS (default 300 s) with nothing in flight; work on this side (a cloud
 * model call, an ffmpeg step) is invisible to it, so the run says it is here.
 */
export const HEARTBEAT_MS = 30_000;
/** How long a local chat may wait in Crucible's line before the server ends it as `removed_from_queue`. */
export const CHAT_QUEUE_WAIT_S = 600;
/** How long a cancelled run waits for the server's answer to its session open, so it can close what it opened. */
export const OPEN_ANSWER_GRACE_MS = 2_000;
export const LOAD_STREAM_RETRY: Readonly<{ firstMs: number; maxMs: number; budgetMs: number }> = { firstMs: 5_000, maxMs: 30_000, budgetMs: 5 * 60_000 };
/** Queue-full retries before the call gives up. */
export const MAX_QUEUE_FULL_RETRIES = 30;
const DEFAULT_RETRY_AFTER_MS = 2_000;
const MAX_RETRY_AFTER_MS = 60_000;
/** 10 minutes for an upstream (a cloud or Ollama model). */
export const UPSTREAM_TIMEOUT_MS = 600_000;
/** A local call: 120 s plus 5 ms per prompt character (the scorer's measured rule). */
export function localTimeoutMs(promptChars: number): number {
  return 120_000 + 5 * promptChars;
}
/**
 * A model Briefcase can give a transcript to. The catalog also serves page
 * readers (dots-ocr) through the same llm door; those are never offered for
 * analysis or picked for placement. BY CAPABILITY CLASS, NOT MODALITY: a page
 * reader is what the server's `pages` class selected (`pageReaders`, from
 * {@link CrucibleChatService.pageReadersOn}). The `-vl` aliases of 1.0.24
 * (`qwen3.5-9b-vl`) are text+image too and CAN analyse, so an image modality
 * alone never excludes a model. Only when the server gave no class record does
 * ollama-map's modality rule (image-capable and not an alias) stand in.
 */
export function isAnalysisModel(
  model: Pick<MappableModel, 'id' | 'modalities' | 'weightsOf' | 'classes'>,
  pageReaders: Iterable<string> | null,
): boolean {
  if (!model.modalities.includes('text')) return false;
  const readers = pageReaders === null ? null : new Set(pageReaders);
  return !isPageReader(model, readers);
}

/** The first Crucible whose chat door takes `context_tokens` for an `ollama/` model (PHASE15-HOST §3.4a). */
export const OLLAMA_CONTEXT_VERSION = '1.0.24';

const SETTINGS_CACHE_MS = 30_000;
const MODELS_CACHE_MS = 15_000;

/**
 * The first Crucible whose chat door takes native `tools` and answers with
 * structured `tool_calls` for every route (local models in their trained
 * format, anthropic/, openai/, ollama/), and passes a stray native call back
 * as content when no tools were sent.
 */
export const NATIVE_TOOLS_VERSION = '2.0.30';

/** A chat message: text, or an assistant's native calls and the `tool` messages answering them (target.ts). */
export type CrucibleChatMessage = ChatBodyMessage;

/**
 * True when Crucible refused a chat's `tools` for its model by name: a local
 * model whose manifest declares no tool format (`tools_unsupported`), or an
 * upstream that cannot carry them (`upstream_field_unsupported` naming them).
 */
export function isToolsRefusal(error: unknown): boolean {
  if (!(error instanceof CrucibleChatError)) return false;
  if (error.code === 'tools_unsupported') return true;
  if (error.code !== 'upstream_field_unsupported') return false;
  const fields = (error.details as { fields?: unknown } | null)?.fields;
  return Array.isArray(fields) && fields.some((field) => typeof field === 'string' && /tool/.test(field));
}

export interface BusyWait {
  /** How often to ask again. */
  everyMs: number;
  /** How long to keep asking before failing with the busy error. */
  forMs: number;
  /** Told the holder's sentence each time it waits. */
  onWait?: (busyLine: string, server: string) => void;
}

export interface CrucibleChatRequest {
  server?: string;
  /** A Crucible model (`qwen3.5-9b`, `anthropic/…`) or a Briefcase `provider:model`. */
  model: string;
  /** Briefcase's provider label for `model`, when it came separately. */
  provider?: string;
  messages?: CrucibleChatMessage[];
  prompt?: string;
  /** 'json', a JSON Schema object, or nothing. Mapped per target (target.ts). */
  responseFormat?: 'json' | Record<string, unknown>;
  schemaName?: string;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  /** Overrides the per-route timeout. */
  timeoutMs?: number;
  busyWait?: BusyWait;
  /** `X-Crucible-Act`: the capability class this chat is. Default {@link BRIEFCASE_ACT}. */
  act?: string;
  /** Local models only: state `enable_thinking` (target.ts). Absent: the manifest's default. */
  thinking?: boolean;
  /**
   * `ollama/` only: the window the call needs, sent as `context_tokens` (Ollama's
   * num_ctx) when the server is 1.0.24 or newer; an older server is sent nothing.
   */
  contextTokens?: number;
  /** Local models only: the context the model must be loaded with at least (load-model `params.context`). */
  loadContext?: number;
  /**
   * Native tools (OpenAI function definitions), for every route; the reply's
   * calls come back as `toolCalls`. Only to a server at
   * {@link NATIVE_TOOLS_VERSION} or newer ({@link nativeToolsFor}). Never with
   * a responseFormat.
   */
  tools?: Array<Record<string, unknown>>;
  /** OpenAI `tool_choice`; 'auto' when tools are sent and none is said. */
  toolChoice?: string | Record<string, unknown>;
}

/** A chat's `usage`, each count null where the server did not state it (never an invented 0). */
export interface CrucibleChatUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface CrucibleChatResult {
  /** The reply's text; '' when it wrote none (`content: null`, as a reply that only calls tools may). */
  text: string;
  /** The reply's native tool calls (`tool_calls`), in order; always an array, empty when it made none. */
  toolCalls: ChatToolCall[];
  /** The model string that was sent. */
  model: string;
  target: CrucibleTarget;
  server: string;
  /** The reply's `finish_reason`, always stated (a reply without one is refused). */
  finishReason: string;
  usage: CrucibleChatUsage | null;
  /** `X-Crucible-Sampling`, parsed: where each sampling value came from. */
  sampling: Record<string, string> | null;
  /** True when `content` was empty and the structured answer was read from `reasoning`. */
  fromReasoning: boolean;
  /** Chat attempts, including queue-full retries. */
  attempts: number;
  /** `X-Crucible-Context`, parsed: the num_ctx an `ollama/` chat was sent with and where it came from. */
  context: Record<string, unknown> | null;
}

/** A model made resident on a server inside a run's session. */
interface Held {
  server: string;
  model: string;
  /** The context it was loaded with when a caller asked for one; null: whatever was resident. */
  context: number | null;
  /** The session it was made resident in: a later session checks it again. */
  sessionId: string;
  /** Said not resident since (someone's load evicted it): made resident again by the next call. */
  lost: boolean;
}

/** A run's queue session on one server. */
interface OpenSession {
  server: string;
  session: CrucibleSession;
  /** The touch timer. */
  beat: NodeJS.Timeout | null;
  /** The server ended it (idle, the operator, a restart): the next call opens another. */
  ended: boolean;
  /** Closed by the run: the touch stops. */
  stopped: boolean;
}

/** What a Briefcase model choice runs as on Crucible, and where (see effectiveTarget). */
export interface EffectiveTarget {
  target: CrucibleTarget;
  /** The server the mapping was decided on; null when the target was taken as it is. */
  server: string | null;
  /** The `ollama/<tag>` this target stands in for, or null when it was not mapped. */
  mappedFrom: string | null;
  /**
   * The context the mapped model is loaded with, when its default is under the
   * analysis window but this host can serve it there (ollama-map.ts rule 4).
   */
  loadContext?: number;
  /** `X-Crucible-Act` for this target's chats when it is not {@link BRIEFCASE_ACT} (the largest's {@link LARGEST_VERB}). */
  act?: string;
  /**
   * The context, in tokens, the run's queue session loaded this model at, when
   * the session was opened with it (the largest's pick): what the server
   * reports (`QueueSessionState.context`, Crucible 2.0.19+), which may be under
   * the catalog's stated context when the card could not hold that. Work is
   * sized to this, never to the catalog, while it is set.
   */
  context?: number;
}

/** How the queue asks for a run (P4). Every field is optional; a bare `withRun(fn)` is P3's run. */
export interface RunOptions {
  /**
   * The queue admitted this run to a lane. A busy card inside it is NOT waited
   * out in the task: the caller throws `CrucibleParkedError` and the queue
   * parks the task, freeing the lane (migration plan §7.2 step 4).
   */
  parkOnBusy?: boolean;
  /** Told whenever the run makes headway (a chat answered, a load moved): the stall watchdog's heartbeat. */
  onActivity?: () => void;
  /** A line for the task while a load waits in Crucible's queue ("Waiting in Crucible's queue on mac (2 of 3)"). */
  onWaiting?: (message: string) => void;
  /** Briefcase's id for the work, written on every ledger row. */
  localId?: string;
  /**
   * How long the run's session may wait in Crucible's line to open, in seconds
   * (the session's `maxWaitS`, 10..86400). Absent: the server's default, an
   * hour. Past it the server ends the wait, which is a {@link CrucibleBusyError}.
   * For interactive work (the Ask chat) that must answer, not wait.
   */
  maxWaitS?: number;
  /**
   * The run's sessions close after this many seconds with nothing in flight
   * and no touch (the session's `idleS`, 10..86400). Absent: the server's
   * default, 300. The touch keeps a live run's open; a kept run asks for a
   * short one, so a backend that died does not hold the card for long.
   */
  idleS?: number;
}

/** A run left open between calls ({@link CrucibleChatService.keepRun}). */
export interface KeptRun {
  /**
   * Run `fn` inside the kept run: its sessions, the models it holds. `call`
   * is this call's own options over the kept run's (a queue task's heartbeat,
   * waiting line, ledger id and parking), and a park chosen inside it is this
   * call's alone. Refused once released.
   */
  run<T>(fn: () => Promise<T>, call?: RunOptions): Promise<T>;
  /** Close its sessions (the card is given back); settles once closed. Idempotent. */
  release(reason: string): Promise<void>;
  /** Give the card back to other work: released now when idle, else as its call in flight settles. */
  yieldTo(reason: string): Promise<void>;
  /** Released, or being released: {@link run} is refused. */
  readonly released: boolean;
  /** A call is in flight inside it. */
  readonly busy: boolean;
  /** The models it holds now, by server. */
  held(): Array<{ server: string; model: string }>;
}

/** A kept run's {@link run} after its release. */
export class KeptRunReleased extends Error {
  constructor(readonly reason: string) {
    super(`The kept Crucible run was released (${reason}).`);
    this.name = 'KeptRunReleased';
  }
}

/** What a run holds on its servers. Every call of a kept run shares it. */
interface RunScope {
  /** One resident model per server (one card each). */
  held: Map<string, Held>;
  /** The run's queue session on each server it touched. */
  sessions: Map<string, OpenSession>;
  /** Servers a session is being opened on right now (waiting in Crucible's line, or its answer awaited). */
  opening: Set<string>;
  /** How the run's sessions are opened (maxWaitS, idleS). */
  options: RunOptions;
  /** The server each model was placed on in this run, so a run never moves mid-way (not even when the user switches servers). */
  placed: Map<string, string>;
  /** What each `ollama/` choice was decided to run as in this run, so it never flips mid-way. */
  mapped: Map<string, EffectiveTarget>;
  /** Serialises acquisitions inside the run. */
  lock: Promise<unknown>;
}

/**
 * One piece of work inside a run: a plain run has one, a kept run one per
 * {@link KeptRun.run}. What a queue task is told (heartbeat, waiting line,
 * ledger id) and whether a call of it chose to park belong to the task, not to
 * the run it shares.
 */
interface RunCall {
  scope: RunScope;
  options: RunOptions;
  /** Set when a call inside it chose to park: the queue reads it after the task returns. */
  parked: { server: string | null; reason: string } | null;
}

function newScope(options: RunOptions): RunScope {
  return { held: new Map(), sessions: new Map(), opening: new Set(), placed: new Map(), mapped: new Map(), lock: Promise.resolve(), options };
}

/** A kept run as this service holds it: the handle, and the scope its calls share. */
type KeptHandle = KeptRun & { readonly scope: RunScope };

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CrucibleChatCancelled());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new CrucibleChatCancelled());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** The wait that keeps asking longer (a caller's own, or the reload's). */
function longerWait(a: BusyWait | undefined, b: BusyWait): BusyWait {
  return a !== undefined && a.forMs >= b.forMs ? a : b;
}

/**
 * A reply's `tool_calls`, flattened: each entry's id, function name and
 * arguments (a JSON string, as the chat format carries it; an object some
 * engine sent instead is written back as one). Absent or null: none. An entry
 * without an id or a name is refused by name, never guessed: its result could
 * not be sent back to it.
 */
function readToolCalls(raw: unknown, refuse: (field: string) => Error): ChatToolCall[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw refuse('choices[0].message.tool_calls as a list');
  return raw.map((entry: unknown, i) => {
    const at = `choices[0].message.tool_calls[${i}]`;
    const call = entry !== null && typeof entry === 'object' ? entry as Record<string, unknown> : null;
    const fn = call?.['function'] !== null && typeof call?.['function'] === 'object' ? call['function'] as Record<string, unknown> : null;
    if (call === null || typeof call['id'] !== 'string' || call['id'] === '') throw refuse(`${at}.id`);
    if (fn === null || typeof fn['name'] !== 'string' || fn['name'] === '') throw refuse(`${at}.function.name`);
    const args = fn['arguments'];
    return {
      id: call['id'],
      name: fn['name'],
      arguments: typeof args === 'string' ? args : args === undefined || args === null ? '' : JSON.stringify(args),
    };
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CrucibleChatCancelled();
}

/** The "card is briefly someone else's" codes live in ./errors (shared with asr); re-exported for this file's callers. */
export { BUSY_REFUSAL_CODES };

function busyLineOfRefusal(err: unknown): string | null {
  if (err instanceof CrucibleBusy) return err.busyLine;
  if (err instanceof CrucibleSessionHeld) return err.serverMessage;
  if (err instanceof CrucibleRefused && BUSY_REFUSAL_CODES.has(err.code)) return err.serverMessage;
  return null;
}

/**
 * How long a reload after `model_not_resident` waits out a busy card when the
 * caller set no wait of its own: the eviction usually IS a settlement that
 * clears within seconds (`engine_in_use`, "held by the settlement clearing the
 * card"). Past it, the busy error goes up: a queue run parks on it.
 */
export const RELOAD_BUSY_WAIT: Readonly<BusyWait> = { everyMs: 2_000, forMs: 60_000 };

@Injectable()
export class CrucibleChatService implements OnModuleDestroy {
  private readonly logger = new Logger('CrucibleChat');
  private readonly runs = new AsyncLocalStorage<RunCall>();
  private readonly settingsCache = new Map<string, { at: number; configured: Record<UpstreamName, boolean> }>();
  private readonly modelsCache = new Map<string, { at: number; models: ModelInfo[] }>();
  private readonly pagesCache = new Map<string, { at: number; readers: string[] | null; ceilings: Map<string, number> | null }>();
  /** Each model's largest loadable context per server ({@link maxLocalContext}), from the raw models rows. */
  private readonly maxContextCache = new Map<string, { at: number; byModel: Map<string, number | null> }>();
  /** `server\nollama/<tag>` already said in the log (once per model per process). */
  private readonly mappingNoted = new Set<string>();
  /** `server\nollama/<tag>` whose `X-Crucible-Context` was already logged. */
  private readonly contextNoted = new Set<string>();
  /** `server\nmodel` whose native `tools` that server refused by name ({@link isToolsRefusal}), for this process. */
  private readonly toolsRefused = new Set<string>();

  /** The clock and the sleeper, replaceable by a spec. */
  now: () => number = Date.now;
  /** How often an open session is touched ({@link HEARTBEAT_MS}). */
  heartbeatMs = HEARTBEAT_MS;
  /**
   * Re-following a load's dropped event stream (BookForge's stream-reconnect):
   * the first wait, the cap the waits double up to, and the budget from the
   * drop (reset by any event) after which the server counts as unreachable.
   */
  loadStreamRetry = { ...LOAD_STREAM_RETRY };
  /** The bounded wait of a reload after `model_not_resident` ({@link RELOAD_BUSY_WAIT}). */
  reloadBusyWait: BusyWait = { ...RELOAD_BUSY_WAIT };

  constructor(
    private readonly servers: CrucibleServersService,
    private readonly factory: CrucibleClientFactory,
    private readonly probes: CrucibleProbeService,
    /** P4: every load job and session is written here the moment the server admits it. */
    @Optional() @Inject(CRUCIBLE_IN_FLIGHT_LEDGER) private readonly ledger?: InFlightLedger,
  ) {}

  // ── the run scope ──────────────────────────────────────────────────────

  /**
   * Run `fn` as ONE run: every server a local call inside it needs is held
   * with one queue session (opened in Crucible's line, touched, closed when
   * `fn` settles: success, failure or cancel), and each local model is loaded
   * once in it. Nested calls join the outer run.
   */
  async withRun<T>(fn: () => Promise<T>, options: RunOptions = {}): Promise<T> {
    if (this.runs.getStore() !== undefined) return fn();
    const scope = newScope(options);
    this.liveScopes.add(scope);
    const run = (async () => {
      try {
        return await this.runs.run({ scope, options, parked: null }, fn);
      } finally {
        await this.releaseScope(scope);
        this.liveScopes.delete(scope);
      }
    })();
    const settled = run.then(() => undefined, () => undefined);
    this.openRuns.add(settled);
    void settled.then(() => this.openRuns.delete(settled));
    return run;
  }

  /**
   * A run kept open between calls, so its model stays loaded for the next
   * (see the header): sessions opened in it stay open, touched, until
   * {@link KeptRun.release}. Yields to any other run about to open a session
   * on a server it holds: released at once when idle, else as its call
   * settles. `onReleased` is told why, however it was released.
   */
  keepRun(options: RunOptions = {}, onReleased?: (reason: string) => void): KeptRun {
    const scope = newScope(options);
    this.liveScopes.add(scope);
    let settle: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    this.openRuns.add(settled);
    void settled.then(() => this.openRuns.delete(settled));
    let releasing: Promise<void> | null = null;
    let inFlight = 0;
    let yieldReason: string | null = null;
    const kept: KeptHandle = {
      scope,
      get released() { return releasing !== null; },
      get busy() { return inFlight > 0; },
      held: () => [...scope.held.values()].filter((h) => !h.lost).map(({ server, model }) => ({ server, model })),
      run: async <T>(fn: () => Promise<T>, call: RunOptions = {}): Promise<T> => {
        if (releasing !== null) throw new KeptRunReleased(yieldReason ?? 'released');
        inFlight += 1;
        try {
          return await this.runs.run({ scope, options: { ...options, ...call }, parked: null }, fn);
        } finally {
          inFlight -= 1;
          if (inFlight === 0 && yieldReason !== null) void kept.release(yieldReason);
        }
      },
      release: (reason: string): Promise<void> => {
        releasing ??= (async () => {
          yieldReason ??= reason;
          this.keptRuns.delete(scope);
          try {
            await this.releaseScope(scope);
          } finally {
            this.liveScopes.delete(scope);
            settle();
            this.logger.log(`kept run released: ${reason}`);
            try {
              onReleased?.(reason);
            } catch {
              // A listener never breaks a release.
            }
          }
        })();
        return releasing;
      },
      // Idle: released now. A call in flight: released as it settles.
      yieldTo: (reason: string): Promise<void> => {
        if (inFlight === 0) return kept.release(reason);
        yieldReason ??= reason;
        return Promise.resolve();
      },
    };
    this.keptRuns.set(scope, kept);
    return kept;
  }

  /** Kept runs not yet released, by the scope their calls share. */
  private readonly keptRuns = new Map<RunScope, KeptHandle>();

  /**
   * Every kept run other than `mine` that holds `server` (an open session
   * there, or one being opened) gives it back: an idle one now, a busy one
   * when its call settles. Crucible keeps one session per client on a server
   * and a second waits behind the first, so a run about to open one there
   * would otherwise wait on a kept run that is only holding the model.
   */
  private async yieldKeptRunsOn(server: string, mine: RunScope, reason: string): Promise<void> {
    const holding = [...this.keptRuns.values()].filter((kept) => kept.scope !== mine
      && (kept.scope.opening.has(server) || kept.scope.sessions.get(server)?.ended === false));
    await Promise.all(holding.map((kept) => kept.yieldTo(reason)));
  }

  /** The quit: kept runs are released, so {@link runsSettled} sees their sessions closed. */
  onModuleDestroy(): void {
    for (const kept of [...this.keptRuns.values()]) void kept.release('Briefcase is quitting');
  }

  /** Every top-level run not yet settled (its release included). */
  private readonly openRuns = new Set<Promise<void>>();
  /** The scopes of those runs, for {@link otherRunsOn}. */
  private readonly liveScopes = new Set<RunScope>();

  /**
   * The runs other than the caller's own that hold an open queue session on
   * `server`, each with the model it holds there (null: none yet, or work that
   * loads none). Crucible counts every request from this client as an item of
   * an open session of this client's (same-client membership), so a call made
   * beside one of these runs lands inside its session: a different local model
   * loaded by it would evict the run's. `yields`: a kept run with no call in
   * flight, which gives the server up as soon as another run opens a session
   * there, so it is in nobody's way.
   */
  otherRunsOn(server: string): Array<{ model: string | null; yields: boolean }> {
    const mine = this.runs.getStore()?.scope;
    const out: Array<{ model: string | null; yields: boolean }> = [];
    for (const scope of this.liveScopes) {
      if (scope === mine) continue;
      const open = scope.sessions.get(server);
      if (open === undefined || open.ended) continue;
      const held = scope.held.get(server);
      const kept = this.keptRuns.get(scope);
      out.push({ model: held !== undefined && !held.lost ? held.model : null, yields: kept !== undefined && !kept.busy });
    }
    return out;
  }

  /**
   * Wait, at most `ms`, for every open run to settle, its own release
   * included. The quit path aborts the runs first and then calls this, so a
   * session the server opens AFTER the quit began (a request already in
   * flight) is closed by its run before the process exits. True when all settled.
   */
  async runsSettled(ms: number): Promise<boolean> {
    if (this.openRuns.size === 0) return true;
    let timer: NodeJS.Timeout | undefined;
    const settled = await Promise.race([
      Promise.all([...this.openRuns]).then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); timer.unref?.(); }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    return settled;
  }

  /**
   * Hold `model` (in the run's session, if local) for the whole of `fn`. `server` pins the
   * venue; undefined picks one. `fn` is told where it landed.
   */
  async withModel<T>(
    server: string | undefined,
    model: string,
    fn: (held: { server: string; model: string; target: CrucibleTarget }) => Promise<T>,
    options: { signal?: AbortSignal; busyWait?: BusyWait; provider?: string; loadContext?: number } = {},
  ): Promise<T> {
    return this.withRun(async () => {
      const chosen = await this.effectiveTarget(crucibleTargetOf(options.provider, model), server, options.signal);
      const target = chosen.target;
      const scope = this.runs.getStore()!.scope;
      const venue = server ?? scope.placed.get(target.model) ?? chosen.server ?? await this.venueFor(target);
      scope.placed.set(target.model, venue);
      if (target.route === 'local') await this.ensureLocal(venue, target.model, options.signal, options.busyWait, options.loadContext ?? chosen.loadContext);
      return fn({ server: venue, model: target.model, target });
    });
  }

  /**
   * Inside a run, make `model` held on `server` again after the server said it
   * is not resident (someone else's load evicted it): the hold is forgotten and
   * re-taken, loading at `loadContext` when given. For a door the chat service
   * does not proxy (the scorer's `/v1/decide`).
   */
  async reacquire(server: string, model: string, signal?: AbortSignal, loadContext?: number): Promise<void> {
    this.forgetHold(server, model);
    await this.ensureLocal(server, model, signal, this.reloadBusyWait, loadContext);
  }

  /** The Crucible release a server reports (the probe's, cached 10 s), or null when it can't be read. */
  async serverVersion(server: string): Promise<string | null> {
    try {
      const answer = await this.probes.reach(server);
      return answer.probe.outcome === 'ok' ? answer.probe.facts.version : null;
    } catch {
      return null;
    }
  }

  /**
   * True when a chat with `target` may send native tools: the server it runs
   * on is {@link NATIVE_TOOLS_VERSION} or newer, and has not refused tools for
   * that model by name. A refusal is a robustness fallback, not a band-aid:
   * a model with no tool format in its manifest (or an upstream that can't
   * carry them) is a fact of that server, so the caller uses the prompt-level
   * tag format for it, and the refusal is remembered (in memory, per server
   * and model) so later chats don't ask again. Inside a run, the server is the
   * one the run placed the model on.
   */
  async nativeToolsFor(target: CrucibleTarget, server?: string, signal?: AbortSignal): Promise<boolean> {
    const chosen = await this.effectiveTarget(target, server, signal);
    const venue = server ?? this.runs.getStore()?.scope.placed.get(chosen.target.model) ?? chosen.server ?? await this.venueFor(chosen.target);
    if (this.toolsRefused.has(`${venue}\n${chosen.target.model}`)) return false;
    return this.serverAtLeast(venue, NATIVE_TOOLS_VERSION);
  }

  /** True when `server` is at least `version` (a server whose version can't be read is not). */
  async serverAtLeast(server: string, version: string): Promise<boolean> {
    const running = await this.serverVersion(server);
    return running !== null && compareVersions(running, version) >= 0;
  }

  /** True inside a run the queue admitted: a busy card parks the task instead of being waited out. */
  parksOnBusy(): boolean {
    return this.runs.getStore()?.options.parkOnBusy === true;
  }

  /** Note, on the current run's task, that a call chose to park it. The queue reads it back with {@link parkedInRun}. */
  markParked(server: string | null, reason: string): void {
    const call = this.runs.getStore();
    if (call !== undefined && call.parked === null) call.parked = { server, reason };
  }

  parkedInRun(): { server: string | null; reason: string } | null {
    return this.runs.getStore()?.parked ?? null;
  }

  /** A door this service does not proxy made headway (the scorer's decide): the stall watchdog's heartbeat. */
  noteActivity(): void {
    this.touch();
  }

  private touch(): void {
    try {
      this.runs.getStore()?.options.onActivity?.();
    } catch {
      // A heartbeat listener never breaks a call.
    }
  }

  private localId(): string {
    return this.runs.getStore()?.options.localId ?? 'briefcase';
  }

  /** What the current run holds, for a log line or a spec. */
  heldInRun(): Array<{ server: string; model: string; sessionId: string | null }> {
    const scope = this.runs.getStore()?.scope;
    if (scope === undefined) return [];
    return [...scope.held.values()].map(({ server, model }) => ({ server, model, sessionId: scope.sessions.get(server)?.session.id ?? null }));
  }


  // ── chat ───────────────────────────────────────────────────────────────

  async chat(request: CrucibleChatRequest): Promise<CrucibleChatResult> {
    const signal = request.signal;
    throwIfAborted(signal);
    const chosen = await this.effectiveTarget(crucibleTargetOf(request.provider, request.model), request.server, signal);
    const target = chosen.target;
    const messages: CrucibleChatMessage[] = request.messages ?? (request.prompt !== undefined ? [{ role: 'user', content: request.prompt }] : []);
    if (messages.length === 0) throw new CrucibleChatError(400, 'invalid_request', 'A chat needs a prompt or messages.');

    const scope = this.runs.getStore()?.scope;
    const server = request.server ?? scope?.placed.get(target.model) ?? chosen.server ?? await this.venueFor(target);
    scope?.placed.set(target.model, server);

    // Ollama's num_ctx crosses only to a server that forwards it (1.0.24+); an
    // older one would pass an unknown key to its OpenAI shim for nothing.
    const contextTokens = target.upstream === 'ollama' && request.contextTokens !== undefined
      && await this.serverAtLeast(server, OLLAMA_CONTEXT_VERSION) ? request.contextTokens : undefined;
    const body = buildChatBody(target, {
      messages,
      temperature: request.temperature,
      maxTokens: request.maxTokens,
      format: request.responseFormat,
      schemaName: request.schemaName,
      thinking: request.thinking,
      contextTokens,
      tools: request.tools,
      toolChoice: request.toolChoice,
    } satisfies ChatBodyInput);
    const promptChars = messages.reduce((sum, m) => sum + m.content.length + (m.toolCalls ?? []).reduce((n, c) => n + c.arguments.length, 0), 0);
    // A local chat may wait in Crucible's line (the default since 1.0.79):
    // behind another app's session when it is outside ours. Its wait is
    // bounded on the server, so a long one ends as a clean
    // `removed_from_queue` (busy) rather than as our read timeout, which is
    // then sized for the wait AND the answer. Inside our session it waits for
    // nobody, so the bound costs nothing there.
    if (target.route === 'local') body['queue'] = { max_wait_s: CHAT_QUEUE_WAIT_S };
    const timeoutMs = request.timeoutMs
      ?? (target.route === 'local' ? localTimeoutMs(promptChars) + CHAT_QUEUE_WAIT_S * 1000 : UPSTREAM_TIMEOUT_MS);

    // A row that states no served context is loaded at the host's stated
    // ceiling (statedLocalContext), so the window it was sized for is real. A
    // catalog that can't be read here is read again by the load, which
    // reports the failure in its own terms.
    const loadContext = request.loadContext ?? chosen.loadContext
      ?? (target.route === 'local' ? (await this.statedLocalContext(server, target.model).catch(() => null))?.loadAt : undefined);
    if (target.route === 'local') await this.ensureLocal(server, target.model, signal, request.busyWait, loadContext);

    let attempts = 0;
    let reloaded = false;
    for (;;) {
      throwIfAborted(signal);
      attempts += 1;
      const response = await this.post(server, body, timeoutMs, signal, request.act ?? chosen.act);
      if (response.ok) {
        const result = await this.readReply(response, target, server, request.responseFormat !== undefined);
        if (result.context !== null && !this.contextNoted.has(`${server}\n${target.model}`)) {
          this.contextNoted.add(`${server}\n${target.model}`);
          this.logger.log(`[${server}] ${target.model} runs with ${JSON.stringify(result.context)} (X-Crucible-Context)`);
        }
        this.touch();
        return { ...result, attempts };
      }
      const failure = await this.failureOf(response, server);
      if (failure.code === 'chat_queue_full' && attempts <= MAX_QUEUE_FULL_RETRIES) {
        const wait = Math.min(MAX_RETRY_AFTER_MS, Math.max(250, failure.retryAfterMs ?? DEFAULT_RETRY_AFTER_MS));
        this.logger.log(`[${server}] chat queue full; retrying in ${Math.round(wait / 100) / 10}s (attempt ${attempts})`);
        await sleep(wait, signal);
        continue;
      }
      // Its bounded wait ran out (or the operator took it out of the line):
      // nothing reached the engine. Busy, never a failure.
      if (failure.code === 'removed_from_queue') {
        throw new CrucibleBusyError(server, `the chat waited past ${CHAT_QUEUE_WAIT_S} s in Crucible's line: ${failure.message}`);
      }
      if (failure.code === 'model_not_resident' && target.route === 'local' && !reloaded) {
        reloaded = true;
        this.logger.warn(`[${server}] ${target.model} is no longer resident (${failure.message}); loading it again`);
        this.forgetHold(server, target.model);
        await this.ensureLocal(server, target.model, signal, longerWait(request.busyWait, this.reloadBusyWait), loadContext);
        continue;
      }
      // The chat door refusing because the card is someone else's right now
      // (a claim, another app's session): busy, the same as at the load. Never a failure.
      if (BUSY_REFUSAL_CODES.has(failure.code)) throw new CrucibleBusyError(server, failure.message);
      // Tools refused for this model by name: remembered, so nativeToolsFor answers the tag format for it from now on.
      if (request.tools !== undefined && request.tools.length > 0 && isToolsRefusal(failure)) {
        this.toolsRefused.add(`${server}\n${target.model}`);
        this.logger.log(`[${server}] ${target.model} takes no native tools (${failure.code}: ${failure.message}); its tools go in the prompt from now on`);
      }
      throw failure;
    }
  }

  private async post(server: string, body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal, act: string = BRIEFCASE_ACT): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    try {
      return await this.factory.engineFetch(server, '/v1/openai/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: combined,
        act,
      });
    } catch (err) {
      if (signal?.aborted) throw new CrucibleChatCancelled();
      if (timeout.aborted) {
        throw new CrucibleChatError(0, 'timeout', `Crucible "${server}" did not finish the answer within ${Math.round(timeoutMs / 1000)} s.`, server);
      }
      throw new CrucibleChatError(0, 'unreachable', `Crucible "${server}" isn't answering (${(err as Error).message}).`, server);
    }
  }

  private async failureOf(response: Response, server: string): Promise<CrucibleChatError> {
    const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'), this.now);
    let code = `http_${response.status}`;
    let message = `Crucible "${server}" answered HTTP ${response.status}.`;
    let details: unknown = null;
    const text = await response.text().catch(() => '');
    try {
      const parsed = JSON.parse(text) as { error?: { code?: unknown; message?: unknown; details?: unknown } };
      if (typeof parsed?.error?.code === 'string') code = parsed.error.code;
      if (typeof parsed?.error?.message === 'string') message = parsed.error.message;
      details = parsed?.error?.details ?? null;
    } catch {
      if (text.trim()) message = `${message} ${text.trim().slice(0, 200)}`;
    }
    if (code === 'upstream_unconfigured') {
      message = `${message} Add it on "${server}" in Settings › AI.`;
    }
    if (code === 'tools_unsupported') {
      message = `${message} (Crucible "${server}" has no tool-call format for that model.)`;
    }
    if (code === 'upstream_field_unsupported') {
      // 1.0.24's Ollama translation refuses a field it cannot carry to /api/chat by name.
      message = `${message} (Crucible "${server}" cannot carry that field to Ollama.)`;
    }
    return new CrucibleChatError(response.status, code, message, server, retryAfterMs, details);
  }

  private async readReply(response: Response, target: CrucibleTarget, server: string, structured: boolean): Promise<Omit<CrucibleChatResult, 'attempts'>> {
    const raw = await response.text();
    let doc: Record<string, unknown>;
    try {
      doc = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new CrucibleChatError(502, 'protocol_error', `Crucible "${server}" answered a chat with something that is not JSON.`, server);
    }
    // Load-bearing (the SDK's rule too): the first choice, its message, its
    // content and its finish_reason. Each is refused BY NAME when absent,
    // never defaulted: an empty answer or a 'stop' nobody said would hide a
    // broken reply or a truncated one. `content: null` is the chat format's
    // own "no text" and reads as '' (a reply that only calls tools,
    // finish_reason `tool_calls`, has none); its `tool_calls` are read too.
    const refuse = (field: string): CrucibleChatError => new CrucibleChatError(502, 'protocol_error',
      `Crucible "${server}" answered a chat without ${field}, which Briefcase needs to read the reply.`, server);
    const choices = doc['choices'];
    if (!Array.isArray(choices) || choices.length === 0) throw refuse('choices[0]');
    const first = choices[0] as unknown;
    if (first === null || typeof first !== 'object') throw refuse('choices[0]');
    const choice = first as Record<string, unknown>;
    const rawMessage = choice['message'];
    if (rawMessage === null || typeof rawMessage !== 'object') throw refuse('choices[0].message');
    const message = rawMessage as Record<string, unknown>;
    const content = message['content'];
    if (content !== null && typeof content !== 'string') throw refuse('choices[0].message.content');
    const finishReason = choice['finish_reason'];
    if (typeof finishReason !== 'string') throw refuse('choices[0].finish_reason');
    const toolCalls = readToolCalls(message['tool_calls'], refuse);
    let text = content ?? '';
    let fromReasoning = false;
    // A reasoning model under a grammar can put the whole object in its
    // reasoning channel and leave content empty. Crucible returns `reasoning`
    // untouched on the local door (PHASE2-LLM.md §5), so read it when
    // structured output was asked for, content is empty and reasoning is not.
    if (!text.trim() && structured) {
      const reasoning = typeof message['reasoning'] === 'string' ? message['reasoning']
        : typeof message['reasoning_content'] === 'string' ? message['reasoning_content'] : '';
      if (reasoning.trim()) {
        text = reasoning;
        fromReasoning = true;
      }
    }
    const usageDoc = doc['usage'];
    const count = (key: string): number | null => {
      const value = (usageDoc as Record<string, unknown>)[key];
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
    };
    let usage: CrucibleChatUsage | null = null;
    if (usageDoc !== null && typeof usageDoc === 'object') {
      const promptTokens = count('prompt_tokens');
      const completionTokens = count('completion_tokens');
      const stated = count('total_tokens');
      usage = {
        promptTokens,
        completionTokens,
        totalTokens: stated ?? (promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null),
      };
    }
    let sampling: Record<string, string> | null = null;
    const header = response.headers.get('x-crucible-sampling');
    if (header) {
      try { sampling = JSON.parse(header) as Record<string, string>; } catch { sampling = null; }
    }
    let context: Record<string, unknown> | null = null;
    const contextHeader = response.headers.get('x-crucible-context');
    if (contextHeader) {
      try {
        const parsed = JSON.parse(contextHeader) as unknown;
        context = parsed !== null && typeof parsed === 'object' ? parsed as Record<string, unknown> : { value: parsed };
      } catch {
        context = { value: contextHeader };
      }
    }
    return {
      text,
      toolCalls,
      model: target.model,
      target,
      server,
      finishReason,
      usage,
      sampling,
      fromReasoning,
      context,
    };
  }

  // ── an ollama choice, on Crucible's own model ─────────────────────────

  /**
   * What `target` runs as. Anything but `ollama/<tag>` is itself. An Ollama
   * tag is looked up on `server` (when the caller pinned one), else on the
   * selected server when it answers; a matching local model there
   * (ollama-map.ts) serves it as that model. No match: the `ollama/` upstream,
   * as chosen. The largest is the model the server picks for it
   * ({@link largestChoice}). Inside a run the answer is kept, so a run
   * never switches models between calls.
   */
  async effectiveTarget(target: CrucibleTarget, server?: string, signal?: AbortSignal): Promise<EffectiveTarget> {
    if (target.largest === true) return this.largestChoice(target, server, signal);
    if (target.upstream !== 'ollama') return { target, server: null, mappedFrom: null };
    const scope = this.runs.getStore()?.scope;
    const key = `${server ?? ''}\n${target.model}`;
    const kept = scope?.mapped.get(key);
    if (kept !== undefined) return kept;

    let candidates: string[];
    if (server !== undefined) {
      candidates = [server];
    } else {
      candidates = [];
      try {
        const selected = this.servers.selected();
        const answer = await this.probes.reach(selected);
        if (answer.reach === 'ready' || answer.reach === 'busy') candidates.push(selected);
      } catch {
        candidates = [];
      }
    }
    let chosen: EffectiveTarget = { target, server: null, mappedFrom: null };
    for (const name of candidates) {
      let local: ReturnType<typeof crucibleChoiceForOllama>;
      try {
        const [models, facts] = await Promise.all([this.modelsOn(name), this.classFactsOn(name)]);
        local = crucibleChoiceForOllama(target.bareModel, models, { pageReaders: facts.readers, ceilings: facts.ceilings });
      } catch {
        continue;
      }
      if (local === null) continue;
      chosen = {
        target: { model: local.id, route: 'local', upstream: null, bareModel: local.id },
        server: name,
        mappedFrom: target.model,
        ...(local.loadContext === undefined ? {} : { loadContext: local.loadContext }),
      };
      break;
    }
    const note = `${chosen.server ?? '*'}\n${target.model}`;
    if (!this.mappingNoted.has(note)) {
      this.mappingNoted.add(note);
      if (chosen.mappedFrom !== null) {
        this.logger.log(`[${chosen.server}] ${target.model} runs as ${chosen.target.model}, this server's own copy of that model`
          + (chosen.loadContext === undefined ? '' : `, loaded at ${chosen.loadContext} tokens`));
      }
      else this.logger.log(`${target.model}: the selected Crucible server has no model of its own for it, so it goes to Ollama through Crucible`);
    }
    scope?.mapped.set(key, chosen);
    return chosen;
  }

  /**
   * The model the serving Crucible picks as the largest, on `server` (else the
   * run's venue for it, else the selected server): `GET /v1/resolve` for
   * {@link LARGEST_VERB}, no size cap. Inside a run whose session on that
   * server is not open yet, the session is OPENED with that model by name. Kept
   * for the rest of the run, said once in the log, and told to the task.
   */
  private async largestChoice(target: CrucibleTarget, server?: string, signal?: AbortSignal): Promise<EffectiveTarget> {
    const scope = this.runs.getStore()?.scope;
    const venue = server ?? scope?.placed.get(target.model) ?? await this.venueFor(target);
    const key = `${venue}\n${target.model}`;
    const kept = scope?.mapped.get(key);
    if (kept !== undefined) return kept;

    let model: string;
    let how: 'session' | 'resolve';
    /** The context the run's session loaded the pick at; undefined when no session was opened with it. */
    let context: number | undefined;
    try {
      if (scope === undefined) {
        model = await this.resolveLargest(venue);
        how = 'resolve';
      } else {
        // Serialised with the run's other acquisitions, so two calls open one session.
        const run = scope.lock.then(async (): Promise<{ model: string; how: 'session' | 'resolve'; context?: number }> => {
          const again = scope.mapped.get(key);
          if (again !== undefined) return { model: again.target.model, how: 'resolve', ...(again.context === undefined ? {} : { context: again.context }) };
          const pick = await this.resolveLargest(venue);
          const open = scope.sessions.get(venue);
          if (open !== undefined && !open.ended) return { model: pick, how: 'resolve' };
          await this.requireSessionContext(venue);
          const opened = await this.sessionFor(scope, venue, signal, { act: LARGEST_VERB, model: pick });
          if (opened.session.model === null) {
            throw new CrucibleChatError(502, 'protocol_error',
              `Crucible "${venue}" opened a session for ${pick} without naming the model it loaded.`, venue);
          }
          return { model: opened.session.model, how: 'session', context: await this.sessionContext(opened, venue) };
        });
        scope.lock = run.catch(() => undefined);
        ({ model, how, context } = await run);
      }
    } catch (err) {
      throw this.pickRefusal(err, venue);
    }

    const chosen: EffectiveTarget = {
      target: { model, route: 'local', upstream: null, bareModel: model },
      server: venue,
      mappedFrom: target.model,
      act: LARGEST_VERB,
      ...(context === undefined ? {} : { context }),
    };
    if (scope !== undefined) {
      scope.placed.set(target.model, venue);
      scope.mapped.set(key, chosen);
      this.waiting(`Crucible on ${venue} chose ${model} (${LARGEST_WORDS})`);
    }
    const note = `${venue}\n${target.model}\n${model}`;
    if (!this.mappingNoted.has(note)) {
      this.mappingNoted.add(note);
      this.logger.log(`[${venue}] ${target.model}: Crucible chose ${model}, ${LARGEST_WORDS}`
        + (how === 'session' ? ` (opened the run's session with it, loaded at ${context} tokens)` : ' (GET /v1/resolve)'));
    }
    return chosen;
  }

  /** `GET /v1/resolve` for the largest: the model the chat door would pick for {@link LARGEST_VERB}, nothing loaded. */
  private async resolveLargest(server: string): Promise<string> {
    await this.requireVerbPick(server);
    const client = await this.servers.clientFor(server);
    let preview;
    try {
      preview = await client.resolve({ verb: LARGEST_VERB });
    } catch (err) {
      throw this.asUnreachable(this.mapRefusal(err, server), server);
    }
    if (preview.refused !== null) {
      throw new CrucibleChatError(preview.refused.status, preview.refused.code, preview.refused.message, server, null, preview.refused.details);
    }
    if (preview.model === null) {
      throw new CrucibleChatError(502, 'protocol_error', `Crucible "${server}" answered GET /v1/resolve for ${LARGEST_WORDS} without a model.`, server);
    }
    return preview.model;
  }

  /** A server older than 2.0.1 picks no model for a verb: refused by name, never sent a guess. */
  private async requireVerbPick(server: string): Promise<void> {
    let supported: boolean;
    try {
      supported = await (await this.servers.clientFor(server)).has(VERB_PICK_FEATURE);
    } catch (err) {
      throw this.asUnreachable(this.mapRefusal(err, server), server);
    }
    if (!supported) {
      throw new CrucibleChatError(409, 'verb_pick_unsupported',
        `Crucible "${server}" is too old to pick ${LARGEST_WORDS} (it needs Crucible 2.0.1 or newer). Update it, or pick a specific model in Settings › AI.`, server);
    }
  }

  /**
   * A server older than {@link SESSION_CONTEXT_VERSION} does not say the context
   * a session loaded its model at, so a run could not be sized to what loaded:
   * refused by name before the session is opened, never sized from the catalog.
   */
  private async requireSessionContext(server: string): Promise<void> {
    const version = await this.serverVersion(server);
    if (version !== null && compareVersions(version, SESSION_CONTEXT_VERSION) >= 0) return;
    throw new CrucibleChatError(409, 'session_context_unsupported',
      `Crucible "${server}" ${version === null ? 'did not say its release, so it can\'t be trusted' : `is ${version}, too old`} to say the context it loads ${LARGEST_WORDS} at`
        + ` (it needs Crucible ${SESSION_CONTEXT_VERSION} or newer). Update it, or pick a specific model in Settings › AI.`, server);
  }

  /**
   * The context the session's model was loaded at (`GET /v1/queue/sessions/{id}`,
   * `context`). A session open on a text model always states it; one that does
   * not is refused by name, never sized by a guess.
   */
  private async sessionContext(open: OpenSession, server: string): Promise<number> {
    let context: number | null;
    try {
      context = (await open.session.state()).context;
    } catch (err) {
      throw this.asUnreachable(this.mapRefusal(err, server), server);
    }
    if (context === null || !(context > 0)) {
      throw new CrucibleFieldMissing(server,
        `context on its queue session ${open.session.id} (GET /v1/queue/sessions/{id}), opened with ${open.session.model ?? 'no model'}`,
        'size the analysis chunks for the model the session loaded');
    }
    return context;
  }

  /** A refusal of the largest as a sentence that says so; anything else as it came. */
  private pickRefusal(err: unknown, server: string): unknown {
    if (!(err instanceof CrucibleChatError) || !PICK_REFUSAL_CODES.has(err.code)) return err;
    return new CrucibleChatError(err.status, err.code,
      `Crucible "${server}" could not pick ${LARGEST_WORDS} (${err.code}): ${err.message} Pick a specific model in Settings › AI, or free the card.`, server, err.retryAfterMs, err.details);
  }

  /**
   * The page readers on a server, by capability class: what its `pages` class
   * selected (cached with the models). Null when the record can't be read, so
   * the mapping falls back to its modality rule.
   */
  async pageReadersOn(server: string): Promise<string[] | null> {
    return (await this.classFactsOn(server)).readers;
  }

  /**
   * One read of a server's capability record (cached with the models): its page
   * readers (the `pages` class's selection) and each model's context ceiling
   * (the `generate` class's `context_ceilings`, 1.0.24+). Nulls when the record
   * can't be read or carries no ceilings.
   */
  async classFactsOn(server: string): Promise<{ readers: string[] | null; ceilings: Map<string, number> | null }> {
    const cached = this.pagesCache.get(server);
    if (cached !== undefined && this.now() - cached.at < MODELS_CACHE_MS) return cached;
    let readers: string[] | null;
    let ceilings: Map<string, number> | null = null;
    try {
      const client = await this.servers.clientFor(server);
      const record = await client.capability({ timeoutMs: 5_000 });
      readers = record.classes.filter((row) => row.capability === 'pages' && row.selected !== '').map((row) => row.selected);
      const generate = record.classes.find((row) => row.capability === 'generate');
      if (generate?.contextCeilings) {
        // A row that names no model or states no tokens (both informational
        // since 1.0.25) is no ceiling at all: left out, never guessed.
        ceilings = new Map();
        for (const c of generate.contextCeilings) if (c.model !== null && c.tokens !== null) ceilings.set(c.model, c.tokens);
      }
    } catch {
      readers = null;
    }
    const entry = { at: this.now(), readers, ceilings };
    this.pagesCache.set(server, entry);
    return entry;
  }

  // ── venue ──────────────────────────────────────────────────────────────

  /** Every registered server's name, in the order they were added. */
  registeredServers(): string[] {
    return this.servers.list().map((row) => row.name);
  }

  /**
   * The selected server, when it answers. It is returned even when it can't
   * serve `target`, so its own refusal names the fix. Never another server.
   */
  async venueFor(_target: CrucibleTarget): Promise<string> {
    let selected: string;
    try {
      selected = this.servers.selected();
    } catch (err) {
      throw new CrucibleNoVenueError((err as Error).message);
    }
    const answer = await this.probes.reach(selected);
    if (answer.reach === 'ready' || answer.reach === 'busy') return selected;
    throw new CrucibleNoVenueError(
      `Crucible on ${selected} isn't answering (${answer.reach.replace(/_/g, ' ')}). Check it is running, or select another server in Settings › Crucible Servers.`,
    );
  }

  async canServe(server: string, target: CrucibleTarget): Promise<boolean> {
    try {
      if (target.largest === true) {
        await this.resolveLargest(server);
        return true;
      }
      if (target.route === 'upstream') {
        const configured = await this.upstreamsConfigured(server);
        return configured[target.upstream!] === true;
      }
      const models = await this.modelsOn(server);
      // Resident is strict and settles it; otherwise only a STATED backend
      // support and install count (null since 1.0.25 = the server did not say).
      return models.some((m) => m.id === target.model && (m.resident || (m.backendSupported === true && m.installed === true)));
    } catch {
      return false;
    }
  }

  /** Which upstreams a server has configured (cached 30 s). */
  async upstreamsConfigured(server: string): Promise<Record<UpstreamName, boolean>> {
    const cached = this.settingsCache.get(server);
    if (cached !== undefined && this.now() - cached.at < SETTINGS_CACHE_MS) return cached.configured;
    const client = await this.servers.clientFor(server);
    const doc = await client.settings();
    // A null card is an upstream this server does not offer (SettingsDocument.upstreams): not configured.
    const configured = {
      anthropic: doc.upstreams.anthropic?.configured === true,
      openai: doc.upstreams.openai?.configured === true,
      ollama: doc.upstreams.ollama?.configured === true,
    };
    this.settingsCache.set(server, { at: this.now(), configured });
    return configured;
  }

  /**
   * The context a local model is served at on `server`, from what the server
   * STATES, never a guess: the row's served context (`maxModelLen` /
   * `contextDefault`); else, when the row states neither, this host's ceiling
   * for it (the `generate` class's `context_ceilings`, the per-host
   * max_context), capped at the analysis window and returned as `loadAt` — the
   * call must then LOAD it at that context (load-model `params.context`), since
   * a model loaded without one serves a default nobody stated. Null when the
   * server states none of them, or does not list the model.
   */
  async statedLocalContext(server: string, model: string): Promise<{ tokens: number; loadAt?: number } | null> {
    const info = (await this.modelsOn(server)).find((m) => m.id === model);
    if (info === undefined) return null;
    const served = servedContextOf(info);
    if (served !== null) return { tokens: served };
    const ceiling = (await this.classFactsOn(server)).ceilings?.get(model);
    if (ceiling === undefined) return null;
    const tokens = Math.min(ceiling, CRUCIBLE_ANALYSIS_CONTEXT);
    return { tokens, loadAt: tokens };
  }

  /**
   * The largest context `model` can be LOADED at on `server`, which may be far
   * over the context it loads at by default: the row's `max_context.tokens`
   * (the manifest's max_context, or what the weights allow), never past its
   * `card_affords` (what this card's memory holds). The SDK's ModelInfo does
   * not carry `max_context`, so the raw `GET /v1/models` row is read (cached
   * with the models). Null when the row states none (an older Crucible, a
   * model with one context), or the server does not list the model.
   */
  async maxLocalContext(server: string, model: string): Promise<number | null> {
    let rows = this.maxContextCache.get(server);
    if (rows === undefined || this.now() - rows.at >= MODELS_CACHE_MS) {
      const response = await this.factory.engineFetch(server, '/v1/models', { method: 'GET', headers: { Accept: 'application/json' } });
      if (!response.ok) throw new CrucibleChatError(response.status, `http_${response.status}`, `Crucible "${server}" answered GET /v1/models with HTTP ${response.status}.`, server);
      const body = await response.json() as unknown;
      const byModel = new Map<string, number | null>();
      for (const row of Array.isArray(body) ? body : []) {
        if (row === null || typeof row !== 'object' || typeof (row as { id?: unknown }).id !== 'string') continue;
        const max = (row as { max_context?: unknown }).max_context as { tokens?: unknown; card_affords?: unknown } | null | undefined;
        const stated = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : null);
        const tokens = stated(max?.tokens);
        const affords = stated(max?.card_affords);
        byModel.set((row as { id: string }).id, tokens === null ? null : Math.min(tokens, affords ?? tokens));
      }
      rows = { at: this.now(), byModel };
      this.maxContextCache.set(server, rows);
    }
    return rows.byModel.get(model) ?? null;
  }

  /** `GET /v1/models` on a server (cached 15 s; a load or a settings change drops it). */
  async modelsOn(server: string, fresh = false): Promise<ModelInfo[]> {
    const cached = this.modelsCache.get(server);
    if (!fresh && cached !== undefined && this.now() - cached.at < MODELS_CACHE_MS) return cached.models;
    const client = await this.servers.clientFor(server);
    const models = await client.models();
    this.modelsCache.set(server, { at: this.now(), models });
    return models;
  }

  /** Forget cached settings and models (a settings save, a spec). */
  forgetCaches(server?: string): void {
    if (server === undefined) {
      this.settingsCache.clear();
      this.modelsCache.clear();
      this.pagesCache.clear();
      this.maxContextCache.clear();
      return;
    }
    this.settingsCache.delete(server);
    this.modelsCache.delete(server);
    this.pagesCache.delete(server);
    this.maxContextCache.delete(server);
  }

  // ── residency and sessions ─────────────────────────────────────────────

  /**
   * Make `model` resident on `server`. Inside a run, in the run's queue
   * session on that server (opened first), so nothing else evicts it until
   * the run ends. Outside a run it is only loaded.
   */
  private async ensureLocal(server: string, model: string, signal?: AbortSignal, busyWait?: BusyWait, loadContext?: number): Promise<void> {
    const started = this.now();
    for (;;) {
      try {
        await this.ensureLocalOnce(server, model, signal, loadContext);
        return;
      } catch (err) {
        if (!(err instanceof CrucibleBusyError) || busyWait === undefined) throw err;
        if (this.now() - started + busyWait.everyMs > busyWait.forMs) throw err;
        busyWait.onWait?.(err.busyLine, server);
        this.logger.log(`[${server}] busy (${err.busyLine}); asking again in ${Math.round(busyWait.everyMs / 1000)} s`);
        await sleep(busyWait.everyMs, signal);
      }
    }
  }

  private async ensureLocalOnce(server: string, model: string, signal?: AbortSignal, loadContext?: number): Promise<void> {
    const scope = this.runs.getStore()?.scope;
    if (scope === undefined) {
      await this.makeResident(server, model, signal, loadContext).catch((err: unknown) => { throw this.asUnreachable(err, server); });
      return;
    }
    const run = scope.lock.then(async () => {
      const open = await this.sessionFor(scope, server, signal);
      const held = scope.held.get(server);
      if (held !== undefined && held.model === model && !held.lost && held.sessionId === open.session.id) {
        // Held already; a caller that needs a bigger window than it was taken at gets a reload.
        if (loadContext === undefined || (held.context !== null && held.context >= loadContext)) return;
        if (!(await this.residentTooSmall(server, model, loadContext))) {
          held.context = loadContext;
          return;
        }
      }
      scope.held.delete(server);
      await this.makeResident(server, model, signal, loadContext).catch((err: unknown) => { throw this.asUnreachable(err, server); });
      scope.held.set(server, { server, model, context: loadContext ?? null, sessionId: open.session.id, lost: false });
      // The session's row names the model it now holds: a sweep after a kill
      // may unload only a model one of our rows names.
      this.ledger?.record({ server, kind: 'session', id: open.session.id, jobType: 'session', model, localId: this.localId() });
    });
    scope.lock = run.catch(() => undefined);
    await run;
  }

  /**
   * The run's open session on `server`, opened (waiting its turn in Crucible's
   * line) when it has none or the server ended it. The open itself answers at
   * once (queued or open), so a quit that lands in it leaves at most a session
   * the server opened after we stopped listening; with nothing in it, the
   * server closes it on its own after its idleS (300 s). While it waits, the task is
   * told its place and the stall watchdog that it is alive. A cancel takes it
   * out of the line. Taken out by anyone else (expired, the operator, a
   * restart), or refused because another app's session holds the server: busy,
   * so a queue run parks.
   */
  private async sessionFor(
    scope: RunScope,
    server: string,
    signal?: AbortSignal,
    opening: { act: string; model?: string } = { act: BRIEFCASE_ACT },
  ): Promise<OpenSession> {
    const existing = scope.sessions.get(server);
    if (existing !== undefined && !existing.ended) return existing;
    if (existing !== undefined) this.stopSession(existing);
    throwIfAborted(signal);
    scope.opening.add(server);
    try {
      // Crucible keeps one session per client on a server, and a second waits
      // behind the first: a kept run holding this server gives it up first.
      await this.yieldKeptRunsOn(server, scope, 'other Briefcase work wants Crucible');
      return await this.openSession(scope, server, signal, opening);
    } finally {
      scope.opening.delete(server);
    }
  }

  /** {@link sessionFor}'s open: asked for, waited for in Crucible's line, recorded, and touched from then on. */
  private async openSession(
    scope: RunScope,
    server: string,
    signal: AbortSignal | undefined,
    opening: { act: string; model?: string },
  ): Promise<OpenSession> {
    const client = await this.servers.clientFor(server);
    let waited = false;
    // The open is not aborted mid-request: a session the server opened after we
    // stopped listening could not be closed (its id never reaches us). A cancel
    // before the server has answered lets the answer come (bounded), then the
    // session is closed; one already in the line leaves it at once.
    const wait = new AbortController();
    let cancelledEarly = false;
    const onAbort = (): void => {
      if (waited) {
        wait.abort(signal?.reason);
        return;
      }
      cancelledEarly = true;
      setTimeout(() => wait.abort(signal?.reason), OPEN_ANSWER_GRACE_MS).unref?.();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const alive = setInterval(() => this.touch(), QUEUE_HEARTBEAT_MS);
    let session: CrucibleSession;
    try {
      session = await client.session({
        act: opening.act,
        ...(opening.model === undefined ? {} : { model: opening.model }),
        ...(scope.options.maxWaitS === undefined ? {} : { maxWaitS: scope.options.maxWaitS }),
        ...(scope.options.idleS === undefined ? {} : { idleS: scope.options.idleS }),
        // 1.0.83: opening, but the card is held by a process Crucible does not own.
        onWaiting: (wait) => {
          waited = true;
          this.touch();
          this.waiting(cardWaitLine(server, wait.message));
        },
        onQueue: ({ position, of }) => {
          waited = true;
          if (cancelledEarly) {
            wait.abort(signal?.reason);
            return;
          }
          this.touch();
          this.waiting(`Waiting in Crucible's queue on ${server} (${position} of ${of})`);
        },
        signal: wait.signal,
      });
    } catch (err) {
      if (signal?.aborted) throw new CrucibleChatCancelled();
      if (err instanceof CrucibleSessionClosed) {
        // A session opened with a model (the largest's) whose load failed: a failure, not a wait.
        if (err.reason === 'load_failed') {
          throw new CrucibleChatError(500, 'load_failed', `Crucible "${server}" could not load the model for the session: ${err.serverMessage}`, server, null, err.details);
        }
        // The server's admission said no (a model whose KV cache this card cannot
        // afford, ...). Crucible keeps a "not yet" (a busy card) waiting in its own
        // line, so a session it ends `refused` would be refused again: a failure.
        if (err.reason === 'refused') {
          throw new CrucibleChatError(409, 'refused', `Crucible "${server}" refused the session: ${err.serverMessage}`, server, null, err.details);
        }
        // Taken out of the line (it waited too long, an operator, a restart): not now, never no.
        throw new CrucibleBusyError(server, `Crucible ended the wait for a session (${err.reason}): ${err.serverMessage}`);
      }
      throw this.asUnreachable(this.mapRefusal(err, server), server);
    } finally {
      clearInterval(alive);
      signal?.removeEventListener('abort', onAbort);
    }
    if (signal?.aborted) {
      await session.close().catch(() => undefined);
      this.logger.log(`[${server}] session ${session.id} opened as the run was cancelled; closed it`);
      throw new CrucibleChatCancelled();
    }
    this.ledger?.record({ server, kind: 'session', id: session.id, jobType: 'session', model: null, localId: this.localId() });
    // Opened with a model (the largest's pick): the card changed, so a cached
    // catalog no longer says what is resident.
    if (session.model !== null) this.modelsCache.delete(server);
    if (waited) this.waiting(`Starting on ${server}...`);
    this.logger.log(`[${server}] session ${session.id} open (act ${session.act}${session.model === null ? '' : `, with ${session.model}`})`);
    const open: OpenSession = { server, session, beat: null, ended: false, stopped: false };
    void session.closed.then((end) => {
      open.ended = true;
      if (open.stopped) return;
      this.stopSession(open);
      this.ledger?.settle(server, 'session', session.id);
      this.modelsCache.delete(server);
      this.logger.warn(`[${server}] Crucible ended session ${session.id} (${end.reason}): ${end.message}; the next call opens another`);
    });
    open.beat = setInterval(() => {
      void session.touch().catch((err: unknown) => {
        if (err instanceof CrucibleSessionClosed) open.ended = true;
        else this.logger.warn(`[${server}] touching session ${session.id} failed: ${(err as Error).message}`);
      });
    }, this.heartbeatMs);
    open.beat.unref?.();
    scope.sessions.set(server, open);
    return open;
  }

  private stopSession(open: OpenSession): void {
    open.stopped = true;
    if (open.beat !== null) clearInterval(open.beat);
    open.beat = null;
  }

  /** True when `model` is resident on `server` at a context under `loadContext` (a reload would be needed). */
  private async residentTooSmall(server: string, model: string, loadContext: number): Promise<boolean> {
    try {
      const info = (await this.modelsOn(server, true)).find((m) => m.id === model);
      return info !== undefined && info.resident && (info.maxModelLen ?? 0) < loadContext;
    } catch {
      return false;
    }
  }

  /** Resident, by a `load-model` job when it is not (inside a run's session, nothing else then evicts it). */
  private async makeResident(server: string, model: string, signal: AbortSignal | undefined, loadContext?: number): Promise<void> {
    throwIfAborted(signal);
    const client = await this.servers.clientFor(server);
    const models = await this.modelsOn(server, true);
    const info = models.find((m) => m.id === model);
    if (info === undefined) {
      throw new CrucibleChatError(404, 'unknown_model',
        `"${model}" is not a model Crucible "${server}" knows. Pick one from its catalog in Settings › AI.`, server);
    }
    // Resident at a smaller context than this run needs: a same-id reload with
    // `context` (1.0.24 load-time context), never a request past its window.
    if (info.resident && loadContext !== undefined && (info.maxModelLen ?? 0) < loadContext) {
      this.logger.log(`[${server}] ${model} is resident at ${info.maxModelLen ?? '?'} tokens; reloading it at ${loadContext}`);
      await this.load(client, server, model, signal, loadContext);
      return;
    }
    if (info.resident) return;
    // Refused here only on what the server STATED (false). Unstated (null,
    // 1.0.25+) goes to the load, and the server's own refusal names the cause.
    if (info.backendSupported === false || info.installed === false) {
      const unsupported = info.installed !== false;
      throw new CrucibleChatError(409, unsupported ? 'unsupported_model' : 'model_not_installed',
        `"${model}" ${unsupported ? `can't run on "${server}"` : `isn't downloaded on "${server}"`}`
          + `${info.reason ? ` (${info.reason})` : ''}. Pick another model, or download it in Settings › AI.`, server);
    }
    await this.load(client, server, model, signal, loadContext);
  }

  private async load(client: CrucibleClient, server: string, model: string, signal: AbortSignal | undefined, context?: number): Promise<void> {
    let loadId: string;
    try {
      // The SDK submits a load with `queue`: inside our session it runs ahead
      // of the line; outside one, a busy card puts it in the line (QUEUE.md).
      loadId = await client.loadModel(model, context === undefined ? undefined : { context });
    } catch (err) {
      throw this.mapRefusal(err, server);
    }
    // The ledger row goes down the moment the server has admitted the job
    // (after, never before: BookForge's rule), so a kill mid-load leaves the
    // startup sweep something to cancel.
    this.ledger?.record({ server, kind: 'job', id: loadId, jobType: 'load-model', model, localId: this.localId() });
    this.logger.log(`[${server}] loading ${model}${context === undefined ? '' : ` at ${context} tokens`} (job ${loadId})`);
    let settled = false;
    const onAbort = (): void => {
      void client.cancel(loadId).then(() => this.ledger?.settle(server, 'job', loadId), () => undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    let terminal: JobEvent | null = null;
    try {
      terminal = await this.followLoad(client, server, model, loadId, signal);
      settled = true;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (settled) this.ledger?.settle(server, 'job', loadId);
    }
    if (terminal.event === 'failed') {
      // Failed at the front of the line because the card is busy after all
      // (another process holds its memory): busy, not a failure.
      if (BUSY_REFUSAL_CODES.has(terminal.data.error.code)) throw new CrucibleBusyError(server, terminal.data.error.message);
      throw new CrucibleChatError(500, terminal.data.error.code, `Loading ${model} on "${server}" failed: ${terminal.data.error.message}`, server);
    }
    // Taken out of Crucible's queue before it ran (it waited past its limit,
    // the operator removed it, the server restarted): not run, not failed.
    // Busy, so a queue run parks and asks again later.
    if (terminal.event === 'removed') {
      if (signal?.aborted) throw new CrucibleChatCancelled();
      throw new CrucibleBusyError(server, `the load of ${model} was taken out of Crucible's queue (${terminal.data.reason}): ${terminal.data.message}`);
    }
    if (terminal.event === 'cancelled') {
      if (signal?.aborted) throw new CrucibleChatCancelled();
      throw new CrucibleChatError(409, 'load_cancelled', `Loading ${model} on "${server}" was cancelled on the server.`, server);
    }
    this.modelsCache.delete(server);
    // A cancel that lands as the load finishes leaves the model on the card
    // with nothing using it: Crucible never clears a load's own result, so this
    // side asks for the unload it would otherwise never get.
    if (signal?.aborted) {
      await this.unloadOrphanLoad(client, server, model);
      throw new CrucibleChatCancelled();
    }
  }

  /**
   * A load job's events to its terminal one. A stream that drops for weather
   * is opened again after the last event seen; lost past the budget, the load
   * is cancelled best-effort (the ledger keeps its row for the sweep when the
   * server can't be told) and the call is `unreachable`.
   */
  private async followLoad(client: CrucibleClient, server: string, model: string, loadId: string, signal: AbortSignal | undefined): Promise<JobEvent> {
    const { firstMs, maxMs, budgetMs } = this.loadStreamRetry;
    let lastEventId = 0;
    let droppedAt: number | null = null;
    let wait = firstMs;
    // While the load waits in Crucible's queue the stream is quiet between
    // moves. Waiting in line is headway: the stall watchdog is told so.
    let inLine: NodeJS.Timeout | null = null;
    /** The task was told it waits (its place, or the card): the next event says the load goes on. */
    let shownWait = false;
    const leaveLine = (): void => {
      if (inLine !== null) clearInterval(inLine);
      inLine = null;
    };
    try {
      for (;;) {
        try {
          for await (const event of client.events(loadId, lastEventId > 0 ? { lastEventId } : {})) {
            this.touch();
            lastEventId = event.id;
            droppedAt = null;
            wait = firstMs;
            const card = cardWaitOf(event, server);
            // Position 0 is "not waiting" (every job's first frame before 1.0.71).
            if (event.event === 'queued' && event.data.position > 0) {
              const of = event.data.of;
              this.waiting(`Waiting in Crucible's queue on ${server} (${event.data.position}${of !== null ? ` of ${of}` : ''})`);
              inLine ??= setInterval(() => this.touch(), QUEUE_HEARTBEAT_MS);
              shownWait = true;
            } else if (card !== null) {
              // First in line, waiting for a process Crucible does not own to
              // let go of the card; repeated every 60 s (each one touched above).
              this.waiting(card);
              leaveLine();
              shownWait = true;
            } else if (shownWait) {
              leaveLine();
              shownWait = false;
              this.waiting(`Loading ${model} on ${server}...`);
            }
            if (event.event === 'failed' || event.event === 'cancelled' || event.event === 'done' || event.event === 'removed') return event;
          }
          throw new CrucibleUnreachable('', `the event stream for load ${loadId} ended with no terminal event`);
        } catch (err) {
          if (signal?.aborted) throw new CrucibleChatCancelled();
          const wire = crucibleUnavailableCause(err);
          if (wire === null) throw this.mapRefusal(err, server);
          const now = this.now();
          droppedAt ??= now;
          if (now - droppedAt + wait > budgetMs) {
            void client.cancel(loadId).then(() => this.ledger?.settle(server, 'job', loadId), () => undefined);
            throw new CrucibleChatError(0, 'unreachable',
              `Crucible "${server}" isn't answering (lost the load of ${model} for ${Math.round((now - droppedAt) / 1000)} s: ${wire}).`, server);
          }
          this.logger.warn(`[${server}] the event stream of load ${loadId} dropped (${wire}); following it again after event ${lastEventId} in ${Math.round(wait / 100) / 10} s`);
          await sleep(wait, signal);
          wait = Math.min(wait * 2, maxMs);
        }
      }
    } finally {
      leaveLine();
    }
  }

  /** Tell the run's task what it is waiting for. Never breaks a call. */
  private waiting(message: string): void {
    try {
      this.runs.getStore()?.options.onWaiting?.(message);
    } catch {
      // A display line never breaks a load.
    }
  }

  /** A "not now" from the server (unreachable, 5xx, a dead socket) as the chat error a queue run parks on. */
  private asUnreachable(err: unknown, server: string): unknown {
    if (err instanceof CrucibleChatError || err instanceof CrucibleChatCancelled || err instanceof CrucibleBusyError) return err;
    const wire = crucibleUnavailableCause(err);
    if (wire === null) return err;
    return new CrucibleChatError(0, 'unreachable', `Crucible "${server}" isn't answering (${wire}).`, server);
  }

  /** Unload what a cancelled load put on the card. Refused (someone else is using it): theirs now, left alone. */
  private async unloadOrphanLoad(client: CrucibleClient, server: string, model: string): Promise<void> {
    try {
      const jobId = await client.unloadModel(model);
      this.modelsCache.delete(server);
      this.logger.log(`[${server}] the load of ${model} was cancelled as it finished; asked Crucible to unload it (job ${jobId})`);
    } catch (err) {
      this.logger.warn(`[${server}] unloading ${model} after a cancelled load was refused: ${(err as Error).message}`);
    }
  }

  private mapRefusal(err: unknown, server: string): Error {
    const line = busyLineOfRefusal(err);
    if (line !== null) return new CrucibleBusyError(server, line);
    if (err instanceof CrucibleRefused) return new CrucibleChatError(err.status, err.code, err.serverMessage, server, null, err.details);
    return err instanceof Error ? err : new Error(String(err));
  }

  private forgetHold(server: string, model: string): void {
    const scope = this.runs.getStore()?.scope;
    const held = scope?.held.get(server);
    if (held !== undefined && held.model === model) held.lost = true;
  }

  /** Close every session the run opened (the server forgets a session it already ended). */
  private async releaseScope(scope: RunScope): Promise<void> {
    await scope.lock.catch(() => undefined);
    scope.held.clear();
    for (const open of [...scope.sessions.values()]) {
      this.stopSession(open);
      scope.sessions.delete(open.server);
      try {
        const end = await open.session.close();
        this.ledger?.settle(open.server, 'session', open.session.id);
        this.logger.log(`[${open.server}] closed session ${open.session.id} (${end.reason}, ${end.itemsRun ?? '?'} item(s))`);
      } catch (err) {
        // Kept in the ledger: the quit or startup sweep closes it (or it idles out on its own).
        this.logger.warn(`[${open.server}] closing session ${open.session.id} failed: ${(err as Error).message} (it closes itself when idle)`);
      }
    }
  }

}
