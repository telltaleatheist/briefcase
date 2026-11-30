/**
 * THE QUEUE'S CRUCIBLE LANES (migration plan §7, P4).
 *
 * Every AI task runs on a lane (the AI pool of one, and the direct road it
 * served, are gone since P7):
 *
 *   gpu:<server>   one per ENABLED registered server, width 1: an analysis
 *                  whose model is a local model on that server. The card holds
 *                  one resident model, so one task at a time, holding one queue
 *                  session for its whole run (a video is atomic on its card).
 *   cloud          one, width 2: an analysis whose model is an upstream
 *                  (`anthropic/…`, `openai/…`, `ollama/…`) and that makes
 *                  no chapters. It holds no card; rate limits come back as
 *                  429 + Retry-After. An upstream analysis that makes
 *                  chapters runs the scorer stage on its server's card, so
 *                  it takes that server's GPU lane (see {@link runsScorerStage}).
 *
 * The main pool (5) is not touched: downloads, imports and every other non-AI
 * task never read anything in this file. A `transcribe` (P5) is placed here
 * too: a GPU lane on the server the transcription setting chose (its reservation is the
 * asr submit), or, when no server can take it, it PARKS with the reason. So is
 * an `align-words` (the words of a transcript placed by the `align` job).
 *
 * This service DECIDES; the queue (queue-manager.service.ts) holds the slots.
 *
 *   place(target, scorer)    venue-decision.ts: which lane, or wait/fail
 *   preflight(server, target) a read of /v1/activity (cached 2 s): the
 *                            holder's sentence when someone else holds the
 *                            card, else null. A display and a preflight, never
 *                            permission: the door decides (a 409 at the
 *                            reservation parks the task too).
 *   residentOn(server)       what is on the card, for the same-model preference
 *   runAdmitted(...)         the reservation: one Crucible run (withRun) that
 *                            opens a queue session on the chosen server (its
 *                            turn in Crucible's line) and loads the task's model
 *                            in it BEFORE the task's own work starts, holds it
 *                            (touched) across every call, and closes it when
 *                            the task settles. A busy card, a silent
 *                            server or no server anywhere in the run throws
 *                            `CrucibleParkedError`, which the queue parks on.
 *   sweep(...)               in-flight-sweep.ts over the ledger, at startup
 *                            (awaited by the lanes, never by the main pool) and
 *                            at quit (8 s deadline).
 */
import { BeforeApplicationShutdown, Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import type { Activity } from '@crucible/client';
import { CRUCIBLE_CLIENT_NAME, CrucibleClientFactory } from '../crucible/client-factory';
import { CRUCIBLE_IN_FLIGHT_LEDGER } from '../crucible/crucible.constants';
import { CrucibleServersService } from '../crucible/crucible-servers.service';
import { InFlightLedger } from '../crucible/in-flight-ledger';
import {
  QUIT_SWEEP_DEADLINE_MS,
  QUIT_UNWIND_MS,
  STARTUP_SWEEP_DEADLINE_MS,
  sweepCrucibleInFlight,
  type SweepReport,
  type SweepTiming,
} from '../crucible/in-flight-sweep';
import { CrucibleChatService } from '../crucible/llm/crucible-chat.service';
import { CrucibleBusyError, CrucibleChatError, CrucibleParkedError } from '../crucible/llm/errors';
import { crucibleTargetOf, storedChoice, type CrucibleTarget } from '../crucible/llm/target';
import { CrucibleProbeService } from '../crucible/probe';
import { queuesWork } from '../crucible/crucible-queue';
import { CrucibleRegistryService } from '../crucible/registry.service';
import { decideVenue, type VenueAnswer } from '../crucible/venue-decision';
import type { ServerReach } from '../crucible/wire/settings-wire';
import type { Task } from '../common/interfaces/task.interface';
import { CrucibleTranscriptionService } from '../crucible/asr/crucible-transcription.service';
import { SCORER_LOAD_CONTEXT, SCORER_PREFERRED_MODEL } from '../scorer/crucible-scorer.service';
import { claudeCliModelOf, claudeCliTarget, isClaudeCliTarget } from '../claude-cli/claude-cli.service';
import { partsToMake, resolveAnalysisParts } from '../analysis/analysis-parts';

export const GPU_LANE_WIDTH = 1;
export const CLOUD_LANE_WIDTH = 2;
export const CLOUD_LANE = 'cloud';
/** §7.2: /v1/activity is read at most this often per server. */
export const ACTIVITY_CACHE_MS = 2_000;
/** §7.5: a Crucible task with no progress, no load event and no answered chat for this long is stalled. */
export const LANE_STALL_MS = 15 * 60_000;
/** §7.3: past this, a waiting task goes first whatever its model, so nothing starves. */
export const STARVATION_MS = 10 * 60_000;
/** §7.2 step 4: a parked task is asked again after 5 s, doubling to 60 s. */
export const PARK_FIRST_MS = 5_000;
export const PARK_MAX_MS = 60_000;

/** The task types that go to lanes: every task that needs Crucible. */
export const LANE_TASK_TYPES: ReadonlySet<string> = new Set(['analyze', 'analyze-webpage', 'transcribe', 'align-words']);

/**
 * The lane tasks that run ONE Crucible media job (`asr`, `align`) and reserve
 * with its submit: a 409 there parks them, and they never load a model or
 * open a session first (the server loads its own model for the job).
 */
export const JOB_TASK_TYPES: ReadonlySet<string> = new Set(['transcribe', 'align-words']);

/** The model a transcribe or align-words placement names (the asr model, the aligner), in the shape the lanes carry every target in. */
export function asrTarget(model: string): CrucibleTarget {
  return { model, route: 'local', upstream: null, bareModel: model };
}

export type TranscribePlaceAnswer =
  | { kind: 'lane'; placement: LanePlacement }
  | { kind: 'wait'; reason: string };

/**
 * Whether an AI task runs the scorer stage, which loads the scorer model on
 * its server's card inside the task's queue session. It runs iff the analysis
 * makes chapters (analysis-parts.ts `partsToMake`): asked for, or made first
 * for metadata on a video with no stored chapters. `hasStoredChapters` is
 * asked only in that last case.
 *
 * The lane follows from it, whatever writes the text: a task that holds the
 * card must not run beside other work on that card. Every request Briefcase
 * sends carries the same client name, so a transcribe running alongside joins
 * the analysis's queue session and waits behind the resident scorer, while the
 * session's own next call waits behind the transcribe (seen on the PC,
 * 2026-11-01: deadlocked until the call's 600 s max_wait). Throws the parts'
 * named error for a request the pipeline cannot run.
 */
export function runsScorerStage(task: Task, hasStoredChapters: () => boolean): boolean {
  if (task.type !== 'analyze') return false;
  const asked = resolveAnalysisParts((task.options as { parts?: unknown } | undefined)?.parts);
  const readsStored = asked.has('metadata') && !asked.has('chapters');
  return partsToMake(asked, readsStored && hasStoredChapters()).made.includes('chapters');
}

export function gpuLaneOf(server: string): string {
  return `gpu:${server}`;
}

export function parkDelayMs(parkCount: number): number {
  return Math.min(PARK_MAX_MS, PARK_FIRST_MS * 2 ** Math.max(0, parkCount - 1));
}

export interface LanePlacement {
  lane: string;
  server: string;
  target: CrucibleTarget;
}

export type PlaceAnswer =
  | { kind: 'lane'; placement: LanePlacement }
  | { kind: 'wait'; reason: string }
  | { kind: 'fail'; reason: string };

/** One running task, as a lane row shows it. */
export interface LaneTaskView {
  jobId: string;
  title: string;
  model: string;
  lane: string;
}

/** One lane, as the queue tab's lane strip draws it (SYSTEM_STATUS lanes / `queue.lanes`). */
export interface LaneView {
  id: string;
  kind: 'gpu' | 'cloud';
  label: string;
  server: string | null;
  state: 'ready' | 'busy' | 'unreachable' | 'unavailable';
  /** The holder's sentence while busy, or why the server is unavailable. */
  detail: string | null;
  residentModel: string | null;
  width: number;
  running: LaneTaskView[];
  /** Tasks parked or waiting for this lane. */
  waiting: number;
}

export interface LanesStatus {
  lanes: LaneView[];
  timestamp: string;
}

function shortClient(client: string | null | undefined): string {
  if (!client) return 'another app';
  return client.split(/\s+/)[0] || client;
}

/**
 * The engine claim as a busy sentence, or null when there is none or it is
 * ours. ANY other claim is busy: a streaming session, and Crucible's own
 * settlement clearing the card after a lapsed lease ("the settlement clearing
 * the card") — so admission waits for it instead of starting into a refusal.
 * The holder is said whole: it is a sentence, not a client id.
 */
export function claimBusyLine(activity: Activity): string | null {
  const heldBy = activity.claim?.heldBy?.trim();
  if (!heldBy || /^briefcase\b/i.test(heldBy)) return null;
  return `Crucible is busy: the card is held by ${heldBy}`;
}

/** ` 40% done`, or nothing when the server did not state the job's progress. */
function percentDone(progress: number | null): string {
  return progress === null ? '' : ` ${Math.round(progress * 100)}% done`;
}

/**
 * The holder's sentence when someone OTHER than us has the server's JOB lane
 * (a job running or queued, a claim, a streaming session), else null. PURE.
 *
 * For an `asr` job. The door still decides: a 409 at the submit parks (on a
 * server with a queue, the job waits in line instead).
 */
export function busyLineForJob(activity: Activity, ours: ReadonlySet<string>): string | null {
  const job = [...activity.running, ...activity.queued].find((j) => !ours.has(j.jobId));
  if (job !== undefined) {
    return `Crucible is busy: ${shortClient(job.client)}, ${job.type}${percentDone(job.progress)}`;
  }
  const claimed = claimBusyLine(activity);
  if (claimed !== null) return claimed;
  if (activity.streaming !== null) return 'Crucible is busy: a streaming session holds the card';
  return null;
}

/**
 * The holder's sentence when someone OTHER than us holds `server`'s card in a
 * way that a load of `target` would be refused, else null. PURE.
 *
 * A lease on the model we want is not in the way: the chat door serves the
 * resident model to anyone, and the reservation chats under that lease (P3).
 */
export function busyLineFor(activity: Activity, ours: ReadonlySet<string>, target: CrucibleTarget): string | null {
  const job = [...activity.running, ...activity.queued].find((j) => !ours.has(j.jobId));
  if (job !== undefined) {
    return `Crucible is busy: ${shortClient(job.client)}, ${job.type}${percentDone(job.progress)}`;
  }
  const claimed = claimBusyLine(activity);
  if (claimed !== null) return claimed;
  if (activity.streaming !== null) return 'Crucible is busy: a streaming session holds the card';
  const session = activity.session;
  if (session !== null && session.status === 'open' && !ours.has(session.sessionId) && session.client !== CRUCIBLE_CLIENT_NAME) {
    return `Crucible is busy: ${shortClient(session.client)} holds the machine for ${session.act}`;
  }
  return null;
}

@Injectable()
export class CrucibleLanesService implements OnModuleInit, BeforeApplicationShutdown {
  private readonly logger = new Logger('CrucibleLanes');
  private readonly activityCache = new Map<string, { at: number; activity: Activity | null }>();

  /** Settles when the startup sweep has run. The lanes await it; the main pool never does. */
  ready: Promise<void> = Promise.resolve();

  /** Replaceable by a spec: the clock, the sweep's per-server timing. */
  now: () => number = Date.now;
  sweepTiming: SweepTiming | undefined;
  startupDeadlineMs = STARTUP_SWEEP_DEADLINE_MS;
  quitDeadlineMs = QUIT_SWEEP_DEADLINE_MS;
  /** Of that deadline, how long the aborted runs may take to unwind before the sweep. */
  quitUnwindMs = QUIT_UNWIND_MS;

  constructor(
    private readonly servers: CrucibleServersService,
    private readonly probes: CrucibleProbeService,
    private readonly chat: CrucibleChatService,
    private readonly factory: CrucibleClientFactory,
    private readonly registry: CrucibleRegistryService,
    private readonly transcription: CrucibleTranscriptionService,
    @Optional() @Inject(CRUCIBLE_IN_FLIGHT_LEDGER) private readonly ledger?: InFlightLedger,
  ) {
    registry.onChange((change) => {
      if (change.server !== null) this.activityCache.delete(change.server);
      else this.activityCache.clear();
    });
  }

  onModuleInit(): void {
    this.ready = this.sweep('startup: giving back what the last run left on a Crucible card', this.startupDeadlineMs)
      .then(() => undefined, () => undefined);
  }

  /**
   * The quit sweep, ONCE per process however many shutdown paths ask
   * (graceful-shutdown.ts is the one path now; this keeps a second from
   * spending the kill deadline sweeping again).
   */
  beforeApplicationShutdown(): Promise<void> {
    this.quitSweep ??= this.quit().then(() => undefined, () => undefined);
    return this.quitSweep;
  }

  /**
   * The runs were aborted by the destroy hooks (the queue's onModuleDestroy)
   * that Nest runs before this one. Let them unwind first, bounded: each
   * releases what it holds in its own finally, including a lease the server
   * granted after the quit began, which is in no ledger row the sweep could
   * have read. Then sweep what is still listed, in what is left of the
   * deadline.
   */
  private async quit(): Promise<void> {
    const started = Date.now();
    if (!await this.chat.runsSettled(Math.min(this.quitUnwindMs, this.quitDeadlineMs))) {
      this.logger.warn(`Crucible runs still unwinding after ${this.quitUnwindMs} ms; sweeping what the ledger lists`);
    }
    await this.sweep('quitting', Math.max(1_000, this.quitDeadlineMs - (Date.now() - started)));
  }
  private quitSweep: Promise<void> | null = null;

  /** Subscribe to registry changes (add, remove, select): parked work is asked again at once. */
  onServersChanged(listener: () => void): () => void {
    return this.registry.onChange(() => listener());
  }

  /** The Crucible target of an AI task's primary model. Throws a named error for a model that is not one. */
  targetOf(task: Task): CrucibleTarget {
    const options = (task.options ?? {}) as { aiModel?: string; aiProvider?: string };
    // TEMPORARY (claude-cli): the local Claude Code CLI is not a Crucible model (the user's exception).
    const cliModel = claudeCliModelOf(options.aiProvider, options.aiModel);
    if (cliModel !== null) return claudeCliTarget(cliModel);
    const stored = storedChoice({ provider: options.aiProvider ?? '', model: options.aiModel ?? '' });
    return crucibleTargetOf(stored.provider || undefined, stored.model);
  }

  widthOf(lane: string): number {
    return lane === CLOUD_LANE ? CLOUD_LANE_WIDTH : GPU_LANE_WIDTH;
  }

  /**
   * Which lane a task on `chosen` runs on. A local model runs on its server's
   * GPU lane. An upstream runs on the cloud lane unless the task runs the
   * scorer stage (`scorer`, from {@link runsScorerStage}): the scorer holds the
   * card of the server the venue rule chose, so the task takes that server's
   * GPU lane and is serialised with every other task on the card.
   */
  async place(chosen: CrucibleTarget, scorer: boolean): Promise<PlaceAnswer> {
    // An ollama/ choice the server has a model of its own for runs on the
    // GPU lane as that model (ollama-map.ts), leased like any local model.
    // A size ceiling stays a ceiling: the run's session is opened with it
    // (runAdmitted → withModel), and the server's pick is read there.
    // TEMPORARY (claude-cli): a claude-cli analysis needs no upstream on the
    // server; it still needs a Crucible that answers when it runs the scorer
    // stage, so the selected server's reach decides, and its lane follows
    // `scorer` like any upstream's.
    const cli = isClaudeCliTarget(chosen);
    const target = cli || chosen.ceilingB !== undefined ? chosen : (await this.chat.effectiveTarget(chosen)).target;
    const answer: VenueAnswer = await decideVenue(target, {
      selected: () => this.servers.selected(),
      reach: async (server) => {
        const probe = await this.probes.reach(server);
        return { reach: probe.reach, message: probe.probe.outcome === 'ok' ? undefined : probe.probe.message };
      },
      canServe: (server, t) => (cli ? Promise.resolve(true) : this.chat.canServe(server, t)),
    });
    if (answer.kind !== 'venue') return answer;
    const lane = target.route === 'upstream' && !scorer ? CLOUD_LANE : gpuLaneOf(answer.server);
    return { kind: 'lane', placement: { lane, server: answer.server, target } };
  }

  /**
   * Where a transcribe task runs (P5): the GPU lane of the server the venue
   * rule chose, or 'wait' (the task parks) with why no server can take it.
   */
  async placeTranscribe(): Promise<TranscribePlaceAnswer> {
    const route = await this.transcription.route();
    if (route.kind === 'none') return { kind: 'wait', reason: route.reason };
    return { kind: 'lane', placement: { lane: gpuLaneOf(route.server), server: route.server, target: asrTarget(route.model) } };
  }

  /**
   * Where an align-words task runs: the GPU lane of the selected server when
   * it has the aligner, or 'wait' (the task parks) with why not. Reserved,
   * like a transcription, by its submit.
   */
  async placeAlignWords(): Promise<TranscribePlaceAnswer> {
    const route = await this.transcription.alignRoute();
    if (route.kind === 'none') return { kind: 'wait', reason: route.reason };
    return { kind: 'lane', placement: { lane: gpuLaneOf(route.server), server: route.server, target: asrTarget(route.model) } };
  }

  /**
   * The holder's sentence when another client has `server`'s job lane, else
   * null (the asr preflight). A server with a queue (1.0.71+) is never busy
   * here: the submit waits in its line instead.
   */
  async preflightJob(server: string): Promise<string | null> {
    const activity = await this.activity(server);
    if (activity === null || queuesWork(activity)) return null;
    return busyLineForJob(activity, this.ledger?.idsOn(server) ?? new Set());
  }

  /** `/v1/activity` on `server`, cached {@link ACTIVITY_CACHE_MS}; null when it cannot be read. */
  async activity(server: string): Promise<Activity | null> {
    const cached = this.activityCache.get(server);
    if (cached !== undefined && this.now() - cached.at < ACTIVITY_CACHE_MS) return cached.activity;
    let activity: Activity | null = null;
    try {
      const client = await this.factory.clientFor(server, { timeoutMs: 5_000 });
      activity = await client.activity();
    } catch {
      activity = null;
    }
    this.activityCache.set(server, { at: this.now(), activity });
    return activity;
  }

  forgetActivity(server?: string): void {
    if (server === undefined) this.activityCache.clear();
    else this.activityCache.delete(server);
  }

  /**
   * The holder's sentence when another client holds the card, else null (§7.2
   * step 2). A server with a queue (1.0.71+) is never busy here: the task's
   * load waits in Crucible's line, and on 1.0.74+ so does its lease on a
   * resident model; an older one refuses that lease busy at the reservation,
   * which parks the task.
   */
  async preflight(server: string, target: CrucibleTarget): Promise<string | null> {
    const activity = await this.activity(server);
    if (activity === null || queuesWork(activity)) return null;
    return busyLineFor(activity, this.ledger?.idsOn(server) ?? new Set(), target);
  }

  async residentOn(server: string): Promise<string | null> {
    return (await this.activity(server))?.resident?.id ?? null;
  }

  /**
   * THE RESERVATION, then the task. One Crucible run: load + lease the
   * target on `server` (a local model), pin the venue, run `fn` inside it,
   * release in the run's finally. Anything that means "not now" becomes
   * `CrucibleParkedError`: a busy card at the reservation, a server that stops
   * answering, and a park chosen by a call inside the task (which the task
   * reports as an unsuccessful result, since media-ops turns errors into
   * results).
   */
  async runAdmitted<T>(
    admission: LanePlacement & { signal: AbortSignal; localId: string; onActivity: () => void; onWaiting?: (message: string) => void },
    fn: () => Promise<T>,
  ): Promise<T> {
    const { server, target, signal } = admission;
    return this.chat.withRun(async () => {
      let reserved = false;
      const held = async (): Promise<T> => {
        reserved = true;
        const result = await fn();
        const parked = this.chat.parkedInRun();
        const ok = typeof result === 'object' && result !== null && (result as { success?: unknown }).success === true;
        if (parked !== null && !ok) throw new CrucibleParkedError(parked.server ?? server, parked.reason);
        return result;
      };
      try {
        // TEMPORARY (claude-cli): the local Claude Code CLI has nothing to load or hold on a server.
        if (isClaudeCliTarget(target)) return await held();
        return await this.chat.withModel(server, target.model, held, {
          signal,
          // The analysis engine reads its decisions from this same model at
          // SCORER_LOAD_CONTEXT. Reserved at its default window it is loaded
          // twice, once here and again for the engine (measured on the PC,
          // 2026-09-27: 1.5 minutes each); reserved at the engine's window, once.
          ...(target.route === 'local' && target.model === SCORER_PREFERRED_MODEL ? { loadContext: SCORER_LOAD_CONTEXT } : {}),
        });
      } catch (err) {
        if (!reserved && err instanceof CrucibleBusyError) throw new CrucibleParkedError(err.server, err.busyLine);
        if (!reserved && err instanceof CrucibleChatError && err.code === 'unreachable') {
          throw new CrucibleParkedError(server, `Crucible on ${server} isn't answering.`);
        }
        throw err;
      } finally {
        this.activityCache.delete(server);
      }
    }, { parkOnBusy: true, onActivity: admission.onActivity, onWaiting: admission.onWaiting, localId: admission.localId });
  }

  /** Give back what the ledger lists. Never throws. */
  async sweep(reason: string, deadlineMs: number, server?: string): Promise<SweepReport | null> {
    if (this.ledger === undefined) return null;
    try {
      return await sweepCrucibleInFlight({
        ledger: this.ledger,
        clientFor: (name) => this.factory.clientFor(name, { timeoutMs: 5_000 }),
        log: (line) => this.logger.log(line),
      }, { reason, deadlineMs, ...(server === undefined ? {} : { server }), ...(this.sweepTiming ? { timing: this.sweepTiming } : {}) });
    } catch (err) {
      this.logger.warn(`The Crucible sweep failed: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Every lane as the queue tab draws it: the selected server's GPU lane (and
   * another server's only while work started there before a switch is still
   * running), then the cloud lane. `running` and `waiting` come from the queue.
   */
  async lanesStatus(running: LaneTaskView[], waitingByLane: Map<string, number>): Promise<LanesStatus> {
    const lanes: LaneView[] = [];
    {
      let view: { servers: Array<{ name: string; selected: boolean }> } = { servers: [] };
      try {
        view = this.servers.routing();
      } catch {
        view = { servers: [] };
      }
      for (const row of view.servers) {
        const id = gpuLaneOf(row.name);
        const onIt = running.filter((t) => t.lane === id);
        if (!row.selected && onIt.length === 0) continue;
        let state: LaneView['state'];
        let detail: string | null = null;
        let residentModel: string | null = null;
        const probe = await this.probes.reach(row.name).catch(() => null);
        const reach: ServerReach = probe?.reach ?? 'unreachable';
        if (reach === 'ready' || reach === 'busy') {
          const activity = await this.activity(row.name);
          residentModel = activity?.resident?.id ?? null;
          const ours = this.ledger?.idsOn(row.name) ?? new Set<string>();
          const busy = activity === null ? null : busyLineFor(activity, ours, { model: '', route: 'upstream', upstream: null, bareModel: '' });
          state = busy === null ? 'ready' : 'busy';
          detail = busy;
        } else {
          state = reach === 'unreachable' ? 'unreachable' : 'unavailable';
          detail = probe !== null && probe.probe.outcome !== 'ok' ? probe.probe.message : `Crucible on ${row.name} isn't answering.`;
        }
        if (!row.selected) detail = 'Finishing work started before you switched servers.';
        lanes.push({
          id, kind: 'gpu', label: `GPU · ${row.name}`, server: row.name, state, detail, residentModel,
          width: GPU_LANE_WIDTH, running: onIt, waiting: row.selected ? waitingByLane.get(id) ?? 0 : 0,
        });
      }
      lanes.push({
        id: CLOUD_LANE, kind: 'cloud', label: 'Cloud', server: null, state: 'ready', detail: null, residentModel: null,
        width: CLOUD_LANE_WIDTH, running: running.filter((t) => t.lane === CLOUD_LANE), waiting: waitingByLane.get(CLOUD_LANE) ?? 0,
      });
    }
    return { lanes, timestamp: new Date(this.now()).toISOString() };
  }
}
