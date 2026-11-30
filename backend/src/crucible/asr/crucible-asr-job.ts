/**
 * ONE CRUCIBLE MEDIA JOB, END TO END: upload → submit → follow events → fetch
 * its artifact. The `asr` job (migration plan §6.6, P5: the video in,
 * `transcript.json` out) and the `align` job (one audio window per input,
 * `alignment.json` out: crucible-align.ts) both run here, through
 * {@link runCrucibleJob}; {@link runAsrJob} is the asr job's shape of it.
 *
 * Salvaged from the reference branch's `crucible-job.ts` (bbb7ef6, itself cut
 * down from BookForge's electron/crucible/job.ts). Kept: uploads streamed from
 * disk, never held whole (node:http from a file stream, stream-upload.ts: the
 * SDK's fetch upload kept every byte in memory and stalled at 2.63 GB of a
 * 6.9 GB video); a submit whose answer never came
 * (CrucibleUnreachable: refused before connecting, OR admitted and the answer
 * lost) is looked up by its `client_ref` before it is sent again, so a lost
 * answer never becomes a second job on the card; cancel is a `DELETE`, not a
 * hang-up (abandoning the stream leaves the job running and holding the
 * lane); a dropped event stream is re-opened above the last event seen
 * (`Last-Event-ID`) on a stated budget, and past it the job is DELETEd (this
 * side owns the hold it created).
 *
 * Changed for Briefcase: every way it ends is one of FOUR outcomes the queue
 * acts on differently, instead of the reference's "refused by name":
 *
 *   CrucibleParkedError       the card is busy (409 server_busy / leased at the
 *                             submit): the queue PARKS the task (P4's rule).
 *   CrucibleAsrUnavailable    Crucible could not take or finish the work for an
 *                             infrastructure reason (unreachable, no asr, the
 *                             model not offered, the token refused, the stream
 *                             lost past its budget): the queue PARKS the
 *                             task until Crucible answers (P7: no other
 *                             transcriber).
 *   CrucibleAsrCancelled      ours or the server's cancel. Never retried.
 *   CrucibleAsrJobFailed      the server admitted the job, ran it, and it
 *                             failed (a bad window, a decode error): the task
 *                             fails with the server's own message.
 *
 * And P4's in-flight ledger: the job is written down the moment it is
 * admitted and settled when it ends, so a hard kill mid-transcription leaves a
 * row the startup sweep DELETEs.
 */
import * as fs from 'fs';
import {
  CrucibleAuthError,
  CrucibleBusy,
  CrucibleSessionHeld,
  CrucibleNotACrucible,
  CrucibleProtocolError,
  CrucibleRefused,
  CrucibleUnreachable,
  CrucibleVersionError,
} from '@crucible/client';
import type { CrucibleClient, JobEvent, UploadResult } from '@crucible/client';
import { EngineResolveError } from '../engine-resolve';
import { CrucibleRegistryError } from '../errors';
import { QUEUE_HEARTBEAT_MS, cardWaitOf } from '../crucible-queue';
import { BUSY_REFUSAL_CODES, CrucibleParkedError } from '../llm/errors';
import { crucibleUnavailableCause } from '../transport-failure';

/** Crucible could not take or finish the job for an infrastructure reason. The queue parks the task. */
export class CrucibleAsrUnavailable extends Error {
  constructor(readonly code: string, readonly server: string, message: string) {
    super(message);
    this.name = 'CrucibleAsrUnavailable';
  }
}

/** The server ran the job and it failed. Not retried: time was spent and the server said why. */
export class CrucibleAsrJobFailed extends Error {
  constructor(
    readonly server: string,
    readonly jobId: string,
    readonly code: string,
    readonly serverMessage: string,
    /** What the server could not do, as a sentence's verb phrase. */
    failedTo = 'transcribe this video',
  ) {
    super(`Crucible on ${server} could not ${failedTo} (${code}): ${serverMessage}`);
    this.name = 'CrucibleAsrJobFailed';
  }
}

/** The job was cancelled (ours, or somebody's DELETE on the server). Carries the structural cancel marker. */
export class CrucibleAsrCancelled extends Error {
  readonly code = 'cancelled';
  readonly cancelled = true;
  constructor(readonly server: string, readonly jobId: string | null, message: string) {
    super(message);
    this.name = 'AbortError';
  }
}

export function isAsrUnavailable(err: unknown): err is CrucibleAsrUnavailable {
  return err instanceof CrucibleAsrUnavailable;
}

/**
 * An SDK error at the door (upload, submit) as one of the outcomes above.
 * Anything that is not the SDK's comes back unchanged.
 */
export function classifyAsrRefusal(err: unknown, server: string, verb: string): unknown {
  const at = `Crucible on ${server}`;
  if (err instanceof CrucibleBusy) return new CrucibleParkedError(server, err.busyLine);
  if (err instanceof CrucibleSessionHeld) return new CrucibleParkedError(server, err.serverMessage);
  const down = crucibleUnavailableCause(err);
  if (down !== null) return new CrucibleAsrUnavailable('crucible_unreachable', server, `${at} could not be reached for ${verb} (${down}).`);
  if (err instanceof CrucibleAuthError) {
    return new CrucibleAsrUnavailable(err.code, server, `${at} refused this computer's token (${err.serverMessage}). Pair it again in Settings › Crucible Servers.`);
  }
  if (err instanceof CrucibleVersionError) {
    return new CrucibleAsrUnavailable(err.code, server, `${at} speaks a different API version (${err.serverMessage}).`);
  }
  if (err instanceof CrucibleNotACrucible) return new CrucibleAsrUnavailable('crucible_not_a_crucible', server, `${at} is not a Crucible.`);
  if (err instanceof CrucibleProtocolError) {
    return new CrucibleAsrUnavailable('crucible_protocol', server, `${at} answered ${verb} with something API v1 does not describe: ${err.detail}.`);
  }
  if (err instanceof CrucibleRefused && BUSY_REFUSAL_CODES.has(err.code)) return new CrucibleParkedError(server, err.serverMessage);
  if (err instanceof CrucibleRefused) {
    return new CrucibleAsrUnavailable(err.code, server, `${at} refused ${verb} (${err.code}): ${err.serverMessage}`);
  }
  // The server was removed since the task was placed, or its address leads to no engine.
  if (err instanceof CrucibleRegistryError || err instanceof EngineResolveError) {
    return new CrucibleAsrUnavailable(err.code, server, `${at} can't be used (${err.message}).`);
  }
  return err;
}

/** Retry budgets. Before admission a dead server should fall back soon; a running job is worth waiting for. */
export const DOOR_DELAYS_MS: readonly number[] = [1_000, 3_000];
export const STREAM_DELAYS_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000, 20_000, 30_000, 45_000];
/**
 * An upload in flight reports this often. A big video to a remote server can
 * take longer than the lane's stall watchdog (15 min; 10 inline) allows a
 * task to be silent, and the server says nothing until the last byte lands.
 */
export const UPLOAD_TICK_MS = 5_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

/** Progress as the server reported it, already sorted by stage. */
export type AsrJobProgress =
  /** `sentBytes` is null when this runtime can't count them (the beat still comes). */
  | { readonly kind: 'uploading'; readonly sentBytes: number | null; readonly totalBytes: number }
  | { readonly kind: 'queued'; readonly position: number | null }
  /** 1.0.82+: first in line, waiting for a process Crucible does not own to free the card (`line` is the task's line). */
  | { readonly kind: 'waiting-card'; readonly line: string }
  /** `message`: the engine's readiness line, or null when the frame carried none. */
  | { readonly kind: 'warming'; readonly message: string | null }
  | { readonly kind: 'decoding'; readonly processedS: number | null; readonly totalS: number | null; readonly message: string | null }
  /**
   * The job's own work (transcribing, aligning). `fraction`: the server's own,
   * or where it last put it when a frame states none (0 before any).
   * `processedS`/`totalS`: seconds of media, when the frame states them;
   * `processed`/`total`: pieces of work (an align job's windows), when it does.
   */
  | {
    readonly kind: 'working';
    readonly fraction: number;
    readonly processedS: number | null;
    readonly totalS: number | null;
    readonly processed: number | null;
    readonly total: number | null;
    readonly message: string | null;
  };

/** The asr params (asr-models.ts asrParamsFor): the three the server requires. */
export type { AsrParams } from './asr-models';
import type { AsrParams } from './asr-models';

/**
 * Where an upload is kept between runs of one task, so a task parked after
 * its upload (the lane busy at the submit) sends the video once, not once per
 * park. A job consumes the blob it names, so it is dropped at admission.
 */
export interface AsrBlobCache {
  /** The SDK's own upload answer: `blobId` is load-bearing; `sha256`/`bytes` are informational (null when unstated). */
  get(): Pick<UploadResult, 'blobId' | 'sha256'> | null;
  set(upload: UploadResult): void;
  drop(): void;
}

/** The server no longer has the blob we named: never held (a restart cleaned uploads/), or already taken by a job. */
function isStaleBlob(err: unknown): boolean {
  return err instanceof CrucibleRefused && (err.code === 'unknown_blob' || err.code === 'blob_consumed');
}

export interface AsrJobLedger {
  record(jobId: string): void;
  settle(jobId: string): void;
}

/** One input of a job: a file on disk, sent under `filename`. */
export interface CrucibleJobInput {
  readonly file: string;
  /**
   * Its name on the server, which is also the input's key. The extension is
   * load-bearing: ffmpeg reads the container off it (and an align window's
   * name is `<index>.<ext>`).
   */
  readonly filename: string;
  /** An earlier run's upload of this file on this server, reused when the server still has it. */
  readonly blobCache?: AsrBlobCache;
}

/** How the job's sentences name what it does (`The transcription was cancelled`, `could not transcribe this video`). */
export interface CrucibleJobWords {
  /** The work, as a noun: "transcription", "word alignment". */
  readonly work: string;
  /** What the server could not do: "transcribe this video". */
  readonly failedTo: string;
  /** While the server did it: "while it transcribed". */
  readonly during: string;
  /** What the input files are: "video", "audio". */
  readonly media: string;
}

export const ASR_JOB_WORDS: CrucibleJobWords = {
  work: 'transcription',
  failedTo: 'transcribe this video',
  during: 'while it transcribed',
  media: 'video',
};

/** What every job run takes, whatever its type. */
export interface CrucibleJobRunOptions {
  readonly client: CrucibleClient;
  /** The registry name, for every sentence and the ledger. */
  readonly server: string;
  readonly model: string;
  /**
   * Names this submission on the server. Make it unique per call: a submit
   * whose answer was lost is found again by it (`GET /v1/activity`, then each
   * candidate's `client_ref`), and so is our own job named by a refusal.
   */
  readonly clientRef?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: AsrJobProgress) => void;
  readonly onLog?: (line: string) => void;
  readonly ledger?: AsrJobLedger;
  /**
   * Uploads a file streamed from disk (CrucibleClientFactory.uploadFile,
   * stream-upload.ts): the way every real job uploads. Absent, the SDK's
   * upload, which holds the whole body in memory and stalls on a multi-GB
   * video; only specs that call this directly go that way.
   */
  readonly uploadFile?: (file: string, filename: string, options: { signal?: AbortSignal; onBytes: (n: number) => void }) => Promise<UploadResult>;
  /** Only a spec overrides these. */
  readonly doorDelaysMs?: readonly number[];
  readonly streamDelaysMs?: readonly number[];
  /** How often an upload in flight reports (bytes sent, or at least that it is alive). */
  readonly uploadTickMs?: number;
}

export interface RunCrucibleJobOptions extends CrucibleJobRunOptions {
  /** The job type: `asr`, `align`. */
  readonly jobType: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** Every input, uploaded in order; at least one. */
  readonly inputs: readonly CrucibleJobInput[];
  /** The artifact a done job is read for: `transcript.json`, `alignment.json`. */
  readonly artifact: string;
  readonly words: CrucibleJobWords;
}

export interface CrucibleJobOutcome {
  readonly jobId: string;
  /** The artifact's bytes, as the server wrote them. */
  readonly bytes: Uint8Array;
}

export interface RunAsrJobOptions extends CrucibleJobRunOptions {
  readonly params: AsrParams;
  /** The media file. Any container ffmpeg reads; the server windows it. */
  readonly file: string;
  /** Its name on the server. The extension is load-bearing: ffmpeg reads the container off it. */
  readonly filename: string;
  /** An earlier run's upload of this file on this server, reused when the server still has it. */
  readonly blobCache?: AsrBlobCache;
}

export interface AsrJobOutcome {
  readonly jobId: string;
  /** `transcript.json`, JSON-parsed. */
  readonly transcript: unknown;
}

/** `fs.openAsBlob` typed as the optional it is on older runtimes. */
const openAsBlob: ((p: string) => Promise<Blob>) | undefined =
  (fs as unknown as { openAsBlob?: (p: string) => Promise<Blob> }).openAsBlob;

/**
 * The file as a blob-like whose stream counts the bytes read from it as the
 * request body pulls them (under backpressure, so: roughly bytes sent). A
 * plain object and not a Blob subclass on purpose: FormData re-wraps a Blob
 * (subclass or not) in a fresh File, which reads the file itself and bypasses
 * any override, while a blob-LIKE is wrapped by delegation. Null when this
 * runtime's FormData refuses one: the upload then goes as the plain blob and
 * the progress beat carries no byte count.
 */
function countingBlob(blob: Blob, filename: string, onBytes: (n: number) => void): Blob | null {
  const like = {
    size: blob.size,
    type: blob.type,
    name: filename,
    lastModified: Date.now(),
    [Symbol.toStringTag]: 'File',
    arrayBuffer: () => blob.arrayBuffer(),
    text: () => blob.text(),
    slice: (start?: number, end?: number, type?: string) => blob.slice(start, end, type),
    stream: (): ReadableStream<Uint8Array> => {
      const reader = (blob.stream() as ReadableStream<Uint8Array>).getReader();
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          onBytes(value.byteLength);
          controller.enqueue(value);
        },
        cancel(reason) {
          return reader.cancel(reason);
        },
      });
    },
  };
  try {
    new FormData().append('probe', like as unknown as Blob, filename);
    return like as unknown as Blob;
  } catch {
    return null;
  }
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A warming line without the engine's log tail (Crucible appends it after an em dash); null when the frame carried none. */
export function warmingHeadline(message: string | null): string | null {
  if (message === null) return null;
  const cut = message.indexOf(' — ');
  return cut < 0 ? message : message.slice(0, cut);
}

/** The job a submit refusal names: the lane's holder (`server_busy`), or the job that took our blob (`blob_consumed`). */
function jobNamedBy(err: unknown): string | null {
  if (err instanceof CrucibleBusy) return err.jobId;
  if (err instanceof CrucibleRefused && err.code === 'blob_consumed') {
    const details = err.details as { job_id?: unknown } | null;
    return typeof details?.job_id === 'string' ? details.job_id : null;
  }
  return null;
}

async function isOurs(client: CrucibleClient, jobId: string, clientRef: string): Promise<boolean> {
  try {
    return (await client.job(jobId)).clientRef === clientRef;
  } catch {
    return false;
  }
}

/**
 * An admitted job of `jobType` carrying `clientRef`, or null. Crucible has no
 * lookup by client_ref, so the lane's running and queued jobs are read from
 * `/v1/activity` and each such job's own record is asked. Any failure is "not
 * found": the resend's refusal gets a second look (jobNamedBy).
 */
export async function findByClientRef(client: CrucibleClient, clientRef: string, jobType = 'asr'): Promise<string | null> {
  try {
    const activity = await client.activity();
    for (const job of [...activity.running, ...activity.queued]) {
      if (job.type === jobType && await isOurs(client, job.jobId, clientRef)) return job.jobId;
    }
  } catch {
    // Not found is the safe reading: the resend is still checked.
  }
  return null;
}

/** One `asr` job: the video in, `transcript.json` (parsed) out. */
export async function runAsrJob(options: RunAsrJobOptions): Promise<AsrJobOutcome> {
  const { file, filename, blobCache, params, ...run } = options;
  const outcome = await runCrucibleJob({
    ...run,
    jobType: 'asr',
    params: { ...params },
    inputs: [{ file, filename, ...(blobCache === undefined ? {} : { blobCache }) }],
    artifact: 'transcript.json',
    words: ASR_JOB_WORDS,
  });
  let transcript: unknown;
  try {
    transcript = JSON.parse(Buffer.from(outcome.bytes).toString('utf-8'));
  } catch (err) {
    throw new CrucibleAsrJobFailed(options.server, outcome.jobId, 'crucible_asr_transcript_unreadable', `transcript.json is not JSON (${(err as Error).message})`);
  }
  return { jobId: outcome.jobId, transcript };
}

export async function runCrucibleJob(options: RunCrucibleJobOptions): Promise<CrucibleJobOutcome> {
  const { client, server, signal, jobType, words } = options;
  const log = options.onLog ?? ((): void => undefined);
  const doorDelays = options.doorDelaysMs ?? DOOR_DELAYS_MS;
  const streamDelays = options.streamDelaysMs ?? STREAM_DELAYS_MS;
  const Media = words.media.charAt(0).toUpperCase() + words.media.slice(1);
  const cancelledBeforeSubmit = (): CrucibleAsrCancelled =>
    new CrucibleAsrCancelled(server, null, `The ${words.work} was cancelled before it reached Crucible.`);

  if (signal?.aborted) throw cancelledBeforeSubmit();
  if (options.inputs.length === 0) throw new Error(`A ${jobType} job needs at least one input.`);
  const sizes: number[] = options.inputs.map((input) => {
    let size: number;
    try {
      size = fs.statSync(input.file).size;
    } catch {
      throw new Error(`${Media} file not found: ${input.file}`);
    }
    if (size === 0) throw new Error(`The ${words.media} file is empty: ${input.file}`);
    return size;
  });
  const totalBytes = sizes.reduce((a, b) => a + b, 0);
  if (options.uploadFile === undefined && openAsBlob === undefined) {
    throw new CrucibleAsrUnavailable('crucible_runtime_too_old', server,
      `uploading to Crucible needs fs.openAsBlob (Node 19.8+), which this runtime (${process.versions.node}) lacks.`);
  }

  // ── Upload. A re-upload is harmless (a second blob), so weather is retried. ──
  // Bytes are counted across every input: one bar for the whole send.
  let sentBefore = 0;
  const upload = async (at: number): Promise<string> => {
    const input = options.inputs[at]!;
    let uploaded: UploadResult | undefined;
    for (let attempt = 0; uploaded === undefined; attempt++) {
      // Reported at once, then every tick until the server answers: bytes sent
      // when they can be counted, and a beat for the stall watchdog either way.
      let sent = 0;
      // Bytes sent are known when the stream counts them: always on the
      // streamed upload, and on the SDK's only when its FormData takes the
      // counting blob-like.
      let counting = true;
      const send = async (): Promise<UploadResult> => {
        if (options.uploadFile !== undefined) {
          return options.uploadFile(input.file, input.filename, {
            ...(signal === undefined ? {} : { signal }),
            onBytes: (n) => { sent += n; },
          });
        }
        const blob = await openAsBlob!(input.file);
        const counted = countingBlob(blob, input.filename, (n) => { sent += n; });
        counting = counted !== null;
        return client.upload(counted ?? blob, { filename: input.filename });
      };
      const report = (): void => options.onProgress?.({
        kind: 'uploading',
        sentBytes: counting ? Math.min(sentBefore + Math.min(sent, sizes[at]!), totalBytes) : null,
        totalBytes,
      });
      report();
      const ticker = setInterval(report, options.uploadTickMs ?? UPLOAD_TICK_MS);
      ticker.unref?.();
      try {
        uploaded = await send();
        report();
      } catch (err) {
        // A cancel during the retry wait wakes the sleep early; the attempt that
        // follows must not turn it into "unreachable", which would fall back.
        if (signal?.aborted) throw cancelledBeforeSubmit();
        const classified = classifyAsrRefusal(err, server, 'the upload');
        if (classified instanceof CrucibleAsrUnavailable && classified.code === 'crucible_unreachable'
          && attempt < doorDelays.length && !signal?.aborted) {
          log(`upload to ${server} failed (${classified.message}); trying again in ${doorDelays[attempt]! / 1000}s`);
          await sleep(doorDelays[attempt]!, signal);
          if (signal?.aborted) throw cancelledBeforeSubmit();
          continue;
        }
        throw classified;
      } finally {
        clearInterval(ticker);
      }
    }
    sentBefore = Math.min(totalBytes, sentBefore + sizes[at]!);
    input.blobCache?.set(uploaded);
    return uploaded.blobId;
  };

  // A parked task's earlier uploads, where there are any: the server is asked
  // for them by name at the submit, and a refusal saying one is gone uploads
  // those once more.
  const blobIds: string[] = [];
  const reusing: boolean[] = [];
  for (let at = 0; at < options.inputs.length; at++) {
    const input = options.inputs[at]!;
    const cached = input.blobCache?.get() ?? null;
    reusing.push(cached !== null);
    if (cached !== null) {
      blobIds.push(cached.blobId);
      sentBefore = Math.min(totalBytes, sentBefore + sizes[at]!);
      log(`reusing the earlier upload of this ${words.media} on ${server} (blob ${cached.blobId}, sha256 ${cached.sha256?.slice(0, 12) ?? 'not stated'})`);
    } else {
      blobIds.push(await upload(at));
    }
    if (signal?.aborted) throw cancelledBeforeSubmit();
  }
  const inputsOnServer = (): Record<string, { blobId: string }> =>
    Object.fromEntries(options.inputs.map((input, at) => [input.filename, { blobId: blobIds[at]! }]));

  // ── Submit: THE RESERVATION. ──
  // A submit that got no answer may still have been admitted (the answer, not
  // the request, was lost). Before it is sent again the job is looked for by
  // its client_ref, and a refusal on the resend that names a job (the lane
  // busy with it, or our blob consumed by it) is checked the same way: finding
  // our own job means adopting it, never a second job on the card.
  const clientRef = options.clientRef;
  let unanswered = false;
  let jobId: string | undefined;
  for (let attempt = 0; jobId === undefined; attempt++) {
    try {
      jobId = await client.submit({
        type: jobType,
        model: options.model,
        params: { ...options.params },
        inputs: inputsOnServer(),
        ...(clientRef === undefined ? {} : { clientRef }),
        // No `queue`: since 1.0.79 waiting in Crucible's line is the default
        // (a busy card holds the job instead of refusing it, QUEUE.md).
      });
    } catch (err) {
      if (signal?.aborted) throw cancelledBeforeSubmit();
      if (unanswered && clientRef !== undefined) {
        const named = jobNamedBy(err);
        if (named !== null && await isOurs(client, named, clientRef)) {
          log(`${server} named ${jobType} job ${named} as ours (${clientRef}); the earlier unanswered submit was admitted`);
          jobId = named;
          break;
        }
      }
      if (reusing.some(Boolean) && isStaleBlob(err)) {
        log(`${server} no longer holds an earlier upload (${(err as CrucibleRefused).code}); uploading again`);
        for (let at = 0; at < options.inputs.length; at++) {
          if (!reusing[at]) continue;
          reusing[at] = false;
          options.inputs[at]!.blobCache?.drop();
          sentBefore = Math.max(0, sentBefore - sizes[at]!); // counted as reused; it is sent now
          blobIds[at] = await upload(at);
          if (signal?.aborted) throw cancelledBeforeSubmit();
        }
        attempt -= 1; // the re-upload is not a door retry
        continue;
      }
      if (err instanceof CrucibleUnreachable) {
        unanswered = true;
        if (clientRef !== undefined) {
          const found = await findByClientRef(client, clientRef, jobType);
          if (found !== null) {
            log(`${server} had admitted the unanswered ${jobType} submit as job ${found} (${clientRef}); following it`);
            jobId = found;
            break;
          }
        }
        if (attempt < doorDelays.length) {
          log(`${server} did not answer the ${jobType} submit (${err.message}); asking again in ${doorDelays[attempt]! / 1000}s`);
          await sleep(doorDelays[attempt]!, signal);
          if (signal?.aborted) throw cancelledBeforeSubmit();
          continue;
        }
      }
      throw classifyAsrRefusal(err, server, `the ${jobType} job`);
    }
  }
  const admitted = jobId;
  // The job took the blobs (an upload is moved into the job that names it).
  for (const input of options.inputs) input.blobCache?.drop();
  options.ledger?.record(admitted);
  log(`${server} admitted ${jobType} job ${admitted} (${options.model})`);

  // ── Cancel is a DELETE. ──
  let cancelAsked = false;
  let cancelAccepted = false;
  const cancel = async (why: string): Promise<void> => {
    if (cancelAsked) return;
    cancelAsked = true;
    log(`cancelling ${jobType} job ${admitted} on ${server} (${why})`);
    try {
      const result = await client.cancel(admitted);
      cancelAccepted = true;
      log(`${jobType} job ${admitted} on ${server} is ${result.status}`);
    } catch (err) {
      log(`the cancel of ${jobType} job ${admitted} on ${server} was not accepted: ${(err as Error)?.message ?? err}`);
    }
  };
  const onAbort = (): void => { void cancel('cancel requested'); };
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const cancelledByUs = (): CrucibleAsrCancelled =>
    new CrucibleAsrCancelled(server, admitted, `The ${words.work} was cancelled (Crucible job ${admitted} on ${server}).`);

  // ── Follow the events, re-opening above the last one on weather. ──
  let terminal: JobEvent | null = null;
  let lastEventId = 0;
  let lastFraction = 0;
  let failures = 0;
  // In Crucible's line the stream is quiet between moves: the place is said
  // again every QUEUE_HEARTBEAT_MS, so the task never reads as stalled.
  let inLine: NodeJS.Timeout | null = null;
  const leaveLine = (): void => {
    if (inLine !== null) clearInterval(inLine);
    inLine = null;
  };
  try {
    while (terminal === null) {
      try {
        const resume = lastEventId > 0 ? { lastEventId } : {};
        for await (const event of client.events(admitted, resume)) {
          failures = 0;
          if (event.id > lastEventId) lastEventId = event.id;
          const card = cardWaitOf(event, server);
          if (event.event !== 'queued') leaveLine();
          if (card !== null) {
            // Repeated by the server every 60 s while the holder stays: each is a heartbeat.
            options.onProgress?.({ kind: 'waiting-card', line: card });
          } else if (event.event === 'queued') {
            const place = { kind: 'queued' as const, position: event.data.position };
            options.onProgress?.(place);
            // Position 0 is "not waiting" (every job's first frame before 1.0.71).
            if (inLine !== null) clearInterval(inLine);
            if (event.data.position > 0) inLine = setInterval(() => options.onProgress?.(place), QUEUE_HEARTBEAT_MS);
          } else if (event.event === 'warming') {
            options.onProgress?.({ kind: 'warming', message: warmingHeadline(event.data.message) });
          } else if (event.event === 'progress') {
            const extra = event.data.extra ?? {};
            const processedS = numOrNull(extra['processed_s']);
            const totalS = numOrNull(extra['total_s']);
            if (extra['stage'] === 'decoding') {
              options.onProgress?.({ kind: 'decoding', processedS, totalS, message: event.data.message });
            } else {
              // A frame that states no fraction leaves it where the server last put it.
              if (event.data.fraction !== null) lastFraction = event.data.fraction;
              options.onProgress?.({
                kind: 'working',
                fraction: lastFraction,
                processedS,
                totalS,
                processed: numOrNull(extra['processed']),
                total: numOrNull(extra['total']),
                message: event.data.message,
              });
            }
          } else if (event.event === 'done' || event.event === 'failed' || event.event === 'cancelled' || event.event === 'removed') {
            terminal = event;
          }
        }
        if (terminal === null) throw new CrucibleUnreachable('', `the event stream for ${admitted} ended with no terminal event`);
      } catch (err) {
        const wire = crucibleUnavailableCause(err);
        if (cancelAsked) throw cancelledByUs();
        if (wire === null) {
          // Not weather (a protocol or auth error on the stream): the job is
          // still admitted and holding the card. DELETE it before the task
          // parks, or a retry and the orphan run the same work at once.
          await cancel(`the event stream failed: ${(err as Error)?.message ?? err}`);
          throw classifyAsrRefusal(err, server, `the events of ${jobType} job ${admitted}`);
        }
        if (failures >= streamDelays.length) {
          await cancel('event stream lost past its budget');
          throw new CrucibleAsrUnavailable('crucible_stream_lost', server,
            `Lost the connection to Crucible on ${server} ${words.during} (${wire}); the job was cancelled rather than left holding the card.`);
        }
        const wait = streamDelays[failures]!;
        failures += 1;
        log(`the event stream for ${admitted} on ${server} dropped (${wire}); re-opening after event ${lastEventId} in ${wait / 1000}s`);
        await sleep(wait, signal);
      }
    }
  } finally {
    leaveLine();
    signal?.removeEventListener('abort', onAbort);
    // A job that reached a terminal event, or whose DELETE the server took, holds nothing.
    if (terminal !== null || cancelAccepted) options.ledger?.settle(admitted);
  }

  const ended = terminal as JobEvent;
  // Taken out of Crucible's queue before it ran (waited past its limit, the
  // operator removed it, a restart): not run, not failed. The task parks.
  if (ended.event === 'removed') {
    if (cancelAsked) throw cancelledByUs();
    throw new CrucibleParkedError(server, `Crucible on ${server} took the ${words.work} out of its queue (${ended.data.reason}): ${ended.data.message}`);
  }
  if (ended.event === 'cancelled') {
    throw cancelAsked
      ? cancelledByUs()
      : new CrucibleAsrCancelled(server, admitted, `Crucible on ${server} cancelled the ${words.work} (job ${admitted}).`);
  }
  if (ended.event === 'failed') {
    // Failed at the front of the line because the card is busy after all
    // (another process holds its memory): not run, so the task parks.
    if (BUSY_REFUSAL_CODES.has(ended.data.error.code)) throw new CrucibleParkedError(server, ended.data.error.message);
    throw new CrucibleAsrJobFailed(server, admitted, ended.data.error.code, ended.data.error.message, words.failedTo);
  }

  // ── Fetch the artifact, retrying weather on the long budget. ──
  let bytes: Uint8Array | undefined;
  for (let attempt = 0; bytes === undefined; attempt++) {
    try {
      bytes = await client.artifact(admitted, options.artifact);
    } catch (err) {
      const wire = crucibleUnavailableCause(err);
      if (wire !== null && attempt < streamDelays.length) {
        log(`fetching ${options.artifact} of ${admitted} failed (${wire}); trying again in ${streamDelays[attempt]! / 1000}s`);
        await sleep(streamDelays[attempt]!);
        continue;
      }
      throw classifyAsrRefusal(err, server, `fetching ${options.artifact} of job ${admitted}`);
    }
  }
  log(`${jobType} job ${admitted} on ${server} done`);
  return { jobId: admitted, bytes };
}
