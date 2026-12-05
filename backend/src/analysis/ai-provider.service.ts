// backend/src/analysis/ai-provider.service.ts
import { Injectable, Logger } from '@nestjs/common';
import {
  AITaskKind,
  temperatureForTask,
  estimateNumCtx,
  stripThinkTags,
} from './model-utils';
import { AnalysisCancelledError, ensureNotCancelled } from './cancellation';
import { CrucibleChatService, isToolsRefusal, OLLAMA_CONTEXT_VERSION, type CrucibleChatResult } from '../crucible/llm/crucible-chat.service';
import { CrucibleUnreachable } from '@crucible/client';
import { CrucibleFieldMissing } from '../crucible/errors';
import { CrucibleBusyError, CrucibleChatCancelled, CrucibleChatError, CrucibleNoVenueError, CrucibleParkedError } from '../crucible/llm/errors';
import { crucibleUnavailableCause } from '../crucible/transport-failure';
import { crucibleTargetOf, storedChoice, type CrucibleTarget } from '../crucible/llm/target';
import { ClaudeCliError, ClaudeCliService, claudeCliModelOf } from '../claude-cli/claude-cli.service';
import { CLOUD_CONTEXT_TOKENS, fitContext, type FittedContext } from '../crucible/llm/context-fit';
import { claudeCliTransport, crucibleTransport } from '../video-chat/video-chat-transport';
import { toolFormatFor, type ToolFormat } from '../video-chat/tool-format';
import type { ChatTransport } from '../tool-harness';

/**
 * A Crucible busy with someone else's work, OUTSIDE a queue-admitted run (the
 * library's insights, a Test button, a standalone analysis): asked again every
 * 10 s for up to 30 min. Inside a run the queue admitted (P4), a busy card is
 * never waited out in the task: the run throws `CrucibleParkedError` and the
 * queue parks the task on the holder's sentence, freeing its lane.
 */
export const CRUCIBLE_BUSY_RETRY_MS = 10_000;
export const CRUCIBLE_BUSY_WAIT_MS = 30 * 60_000;

/**
 * A stored model choice: `local` is a model in the Crucible server's own
 * catalog; `claude`, `openai` and `ollama` are that server's upstreams
 * (crucible/llm/target.ts). There are no keys and no endpoints here: both are
 * the serving Crucible's.
 */
export interface AIProviderConfig {
  provider: 'local' | 'ollama' | 'claude' | 'openai' | 'claude-cli';
  model: string;
}

export interface AIResponse {
  text: string;
  tokensUsed?: number;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCost?: number;
  provider: string;
  model: string;
  /**
   * The chat door's `finish_reason`. 'length' means the generation was CUT OFF
   * at the token ceiling, so the text is a fragment — callers that need a
   * complete answer (a verbatim quote, a JSON object) must treat it as a failed
   * call rather than parse the fragment.
   */
  doneReason?: string;
}

/**
 * Per-call overrides. They exist for stages that make a RUN of near-identical
 * calls and need them to behave identically; target.ts decides which of them
 * cross for a given target (cloud upstreams get none of the sampling ones).
 */
export interface AIGenerateOverrides {
  /**
   * Fixed context window for the whole run, instead of per-call estimation.
   * Sent only to an `ollama/` upstream (as `context_tokens`, Ollama's num_ctx):
   * Ollama fully reloads the model on any num_ctx change, so a stage whose
   * prompts vary slightly in size sizes ONCE from its largest prompt.
   */
  numCtx?: number;
  /**
   * Structured output: `'json'` (json_object) or a JSON Schema object
   * (json_schema), for local models and `ollama/`. The schema form is strictly
   * stronger: besides guaranteeing the parse, it collapses a thinking model's
   * output from thousands of reasoning tokens to the answer itself.
   */
  format?: 'json' | Record<string, unknown>;
  /**
   * Sampling temperature for THIS call, overriding the per-task default.
   *
   * `temperatureForTask` is per TASK, but one task can contain calls that want
   * different settling: the description task makes a hook call that wants a
   * little life (the task default, 0.4) and a body call that wants near-greedy
   * prose (0.2) — see docs/youtube-metadata-spec.md §5. Rather than splitting the
   * task kind in two (which would fragment `taskModels` routing users already
   * configure), the odd call out passes its own value.
   *
   * Applies to local models and `ollama/`. Cloud upstreams are sent NO
   * sampling params at all (newer Claude/OpenAI models 400 on them).
   */
  temperature?: number;
  /**
   * Cancellation for THIS call, owned by the caller (one signal per analysis
   * job — see ai-analysis.service's run registry).
   *
   * Honoured for every target. When it fires, the call rejects with AnalysisCancelledError
   * rather than a provider error, so no catch block upstream mistakes a
   * cancellation for a failure worth retrying, recording, or degrading around.
   */
  signal?: AbortSignal;
  /**
   * The output ceiling for THIS call. Sent to a Crucible catalog model only
   * (as max_tokens); cloud upstreams are never sent one (target.ts), and
   * absent, the model's manifest default applies.
   */
  maxTokens?: number;
  /**
   * Thinking on or off for THIS call. Sent to a Crucible catalog model only
   * (chat_template_kwargs.enable_thinking); absent, the manifest's default.
   */
  thinking?: boolean;
}

/**
 * EVERY LLM CALL BRIEFCASE MAKES, through Crucible's chat door (P3, and since
 * P7 the only road: the direct Claude/OpenAI/Ollama providers and the bundled
 * llama runtime are gone). A stored `provider:model` choice is read into a
 * Crucible model string by crucible/llm/target.ts; keys live on the serving
 * Crucible, never here.
 */
@Injectable()
export class AIProviderService {
  private readonly logger = new Logger(AIProviderService.name);

  constructor(
    private readonly crucibleChat: CrucibleChatService,
    // TEMPORARY (claude-cli): the user's exception to Crucible-only AI.
    private readonly claudeCli: ClaudeCliService = new ClaudeCliService(),
  ) {}

  /**
   * Run a multi-call job (one analysis) as ONE Crucible run: each local model
   * it uses is loaded once and leased until `fn` settles, then released.
   */
  async withRun<T>(fn: () => Promise<T>): Promise<T> {
    return this.crucibleChat.withRun(fn);
  }

  /**
   * The Crucible model an `ollama:<tag>` choice runs as (ollama-map.ts), or
   * null when it stays on the `ollama/` upstream. The same decision chat()
   * makes at call time, so analysis sizes its chunks for the model that will
   * actually answer.
   */
  async crucibleOllamaStandIn(model: string): Promise<string | null> {
    return (await this.crucibleOllamaStandInChoice(model))?.model ?? null;
  }

  /** {@link crucibleOllamaStandIn}, with the context the stand-in is loaded at when it is loaded larger than its default. */
  async crucibleOllamaStandInChoice(model: string): Promise<{ model: string; loadContext?: number } | null> {
    try {
      const chosen = await this.crucibleChat.effectiveTarget(crucibleTargetOf('ollama', model));
      if (chosen.mappedFrom === null) return null;
      return { model: chosen.target.model, ...(chosen.loadContext === undefined ? {} : { loadContext: chosen.loadContext }) };
    } catch {
      return null;
    }
  }

  /**
   * True when an `ollama:<tag>` choice reaches Ollama through a Crucible that
   * forwards the window (`context_tokens` → options.num_ctx, 1.0.24+). False
   * on an older server, where Ollama runs at its 4096 default
   * (CRUCIBLE_OLLAMA_CONTEXT).
   */
  async crucibleOllamaTakesContext(model: string): Promise<boolean> {
    try {
      const target = crucibleTargetOf('ollama', model);
      const venue = await this.crucibleChat.venueFor(target);
      return await this.crucibleChat.serverAtLeast(venue, OLLAMA_CONTEXT_VERSION);
    } catch {
      return false;
    }
  }

  /**
   * The context window a Crucible local model is sized for in an analysis:
   * the context this run loads it at (`loadContext`, ollama-map rule 4); else,
   * for the largest, whose pick the run's queue session was opened with, the
   * context that session REPORTS its model loaded at (EffectiveTarget.context:
   * Crucible 2.0.19 may load it under its stated context when the card can't
   * hold that); else what the server STATES (CrucibleChatService.statedLocalContext:
   * the row's served context, or this host's ceiling, which chat() then loads
   * it at). NOT capped: the window is what is actually loaded, so a chapter
   * is read whole up to it (the 32K cap cut a long chapter's tail off once the
   * 35B ran at 200K-1M; the user, 2026-12-05). The 32K stays only where
   * Briefcase picks a LOAD context (ollama-map rule 4, statedLocalContext's
   * host-ceiling fallback), where bigger costs memory. Never a guessed number: a server that states none of them is
   * refused by name (CrucibleFieldMissing); a model it does not list is
   * refused as unknown; a server that can't be read parks or fails as a chat would.
   */
  async crucibleContextWindow(model: string, loadContext?: number): Promise<number> {
    if (loadContext !== undefined) return loadContext;
    let target = crucibleTargetOf('local', model);
    let venue: string | null = null;
    let stated: { tokens: number } | null;
    let listed: boolean;
    try {
      // The largest (local:largest) sizes as the model the server picks for it, on the server it picked it on.
      const chosen = await this.crucibleChat.effectiveTarget(target);
      if (chosen.context !== undefined) return chosen.context;
      target = chosen.target;
      venue = chosen.server ?? await this.crucibleChat.venueFor(target);
      listed = (await this.crucibleChat.modelsOn(venue)).some((m) => m.id === target.model);
      stated = listed ? await this.crucibleChat.statedLocalContext(venue, target.model) : null;
    } catch (error) {
      throw this.crucibleFailure(error, venue, 'sizing the analysis');
    }
    if (!listed) {
      throw new CrucibleChatError(404, 'unknown_model',
        `"${target.model}" is not a model Crucible "${venue}" knows. Pick one from its catalog in Settings › AI.`, venue);
    }
    if (stated === null || !(stated.tokens > 0)) {
      throw new CrucibleFieldMissing(venue,
        `a context for ${target.model} (maxModelLen / contextDefault on GET /v1/models, or its context_ceilings row on GET /v1/capability)`,
        'size the analysis chunks for it');
    }
    return stated.tokens;
  }

  // Pricing per 1M tokens (as of May 2025)
  private readonly PRICING: Record<'claude' | 'openai', Record<string, { input: number; output: number }>> = {
    claude: {
      'claude-sonnet-4': { input: 3.00, output: 15.00 },
      'claude-haiku-4': { input: 0.80, output: 4.00 },
      'claude-opus-4': { input: 15.00, output: 75.00 },
      'claude-3-7-sonnet': { input: 3.00, output: 15.00 },
      'claude-3-5-sonnet': { input: 3.00, output: 15.00 },
      'claude-3-5-haiku': { input: 0.80, output: 4.00 },
      'claude-3-opus': { input: 15.00, output: 75.00 },
      'claude-3-sonnet': { input: 3.00, output: 15.00 },
      'claude-3-haiku': { input: 0.25, output: 1.25 },
    },
    openai: {
      'gpt-4o': { input: 2.50, output: 10.00 },
      'gpt-4o-mini': { input: 0.15, output: 0.60 },
      'gpt-4.1': { input: 2.00, output: 8.00 },
      'gpt-4.1-mini': { input: 0.40, output: 1.60 },
      'gpt-4.1-nano': { input: 0.10, output: 0.40 },
      'gpt-4-turbo': { input: 10.00, output: 30.00 },
      'gpt-4': { input: 30.00, output: 60.00 },
      'gpt-3.5-turbo': { input: 0.50, output: 1.50 },
      'o3-mini': { input: 1.10, output: 4.40 },
    },
  };

  /**
   * Calculate estimated cost based on token usage
   * Uses prefix matching so date-suffixed models (e.g. claude-sonnet-4-20250514) still match
   */
  private calculateCost(
    provider: 'claude' | 'openai',
    model: string,
    inputTokens: number,
    outputTokens: number,
  ): number {
    const providerPricing = this.PRICING[provider];
    if (!providerPricing) return 0;

    // Try exact match first
    let pricing = providerPricing[model];

    // Fallback: find a key that the model starts with (handles date suffixes like -20250514)
    if (!pricing) {
      const matchingKey = Object.keys(providerPricing)
        .sort((a, b) => b.length - a.length) // Longest match first
        .find(key => model.startsWith(key));
      if (matchingKey) {
        pricing = providerPricing[matchingKey];
      }
    }

    // Fallback: find a key that starts with the same base (handles -latest suffix)
    if (!pricing) {
      const modelBase = model.replace(/-latest$/, '').replace(/-\d{8}$/, '');
      const matchingKey = Object.keys(providerPricing)
        .find(key => key === modelBase || modelBase.startsWith(key));
      if (matchingKey) {
        pricing = providerPricing[matchingKey];
      }
    }

    if (!pricing) {
      this.logger.warn(`No pricing data for ${provider}:${model}`);
      return 0;
    }

    // Cost per 1M tokens, so divide by 1,000,000
    const inputCost = (inputTokens / 1_000_000) * pricing.input;
    const outputCost = (outputTokens / 1_000_000) * pricing.output;

    return inputCost + outputCost;
  }

  /**
   * The context a tool-using stage gets for calls that need `needed` tokens
   * (crucible/llm/context-fit.ts, the Ask chat's sizing): a cloud model's or
   * claude-cli's large window; an `ollama/` num_ctx; a local model's loaded or
   * stated context, widened (a load at a bigger context, up to its maximum)
   * when the calls need more. Call it inside the run the calls are made in.
   */
  async fitToolContext(config: AIProviderConfig, options: { promptChars: number; needed: number; reserveTokens: number; signal?: AbortSignal }): Promise<FittedContext> {
    if (claudeCliModelOf(config.provider, config.model) !== null) return { tokens: CLOUD_CONTEXT_TOKENS };
    let target: CrucibleTarget;
    try {
      const stored = storedChoice(config);
      target = crucibleTargetOf(stored.provider, stored.model);
    } catch (error) {
      throw new Error(`Crucible: ${(error as Error).message}`);
    }
    try {
      return await fitContext(this.crucibleChat, target, { ...options, log: (message) => this.logger.log(message) });
    } catch (error) {
      if (options.signal?.aborted) throw new AnalysisCancelledError('Crucible request cancelled: job was cancelled');
      throw this.crucibleFailure(error, null, 'sizing the flag stage');
    }
  }

  /**
   * A tool-harness transport for a stage that uses tools (the flag stage's
   * add_marker), and the tool-call format the model is given
   * (video-chat/tool-format.ts): Claude's own for claude-cli, native tools on a
   * Crucible that takes them (2.0.30+), plain tags otherwise. Failures come
   * out as analysis sees them: a cancel as AnalysisCancelledError, a busy or
   * silent Crucible inside a queue run as a park; a refusal of native tools as
   * it is (the caller answers with tags instead). Each call's tokens go to
   * `onTokens`.
   */
  async toolChat(
    config: AIProviderConfig,
    options: {
      /** Local models only: the reply's ceiling, thinking, and the context to load at. */
      maxTokens?: number;
      thinking?: boolean;
      loadContext?: number;
      /** `ollama/` only: num_ctx. */
      contextTokens?: number;
      temperature?: number;
      signal?: AbortSignal;
      onTokens?: (response: { inputTokens?: number; outputTokens?: number; estimatedCost?: number }) => void;
    },
  ): Promise<{ transport: ChatTransport; format: ToolFormat }> {
    const cliModel = claudeCliModelOf(config.provider, config.model);
    const signal = options.signal;
    if (cliModel !== null) {
      const inner = claudeCliTransport(this.claudeCli, cliModel);
      const transport: ChatTransport = async (messages, opts) => {
        ensureNotCancelled(signal, 'a flag stage call');
        try {
          const reply = await inner(messages, { ...opts, ...(signal === undefined ? {} : { signal }) });
          const usage = reply.usage as { inputTokens?: number; outputTokens?: number } | null | undefined;
          options.onTokens?.({ inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0 });
          return reply;
        } catch (error) {
          if (signal?.aborted || (error instanceof ClaudeCliError && error.code === 'cancelled')) {
            throw new AnalysisCancelledError('Claude Code request cancelled: job was cancelled');
          }
          throw error;
        }
      };
      return { transport, format: toolFormatFor({ claudeCli: true, nativeTools: false }) };
    }
    let target: CrucibleTarget;
    let stored: AIProviderConfig;
    try {
      stored = storedChoice(config);
      target = crucibleTargetOf(stored.provider, stored.model);
    } catch (error) {
      throw new Error(`Crucible: ${(error as Error).message}`);
    }
    let nativeTools: boolean;
    try {
      nativeTools = await this.crucibleChat.nativeToolsFor(target, undefined, signal);
    } catch (error) {
      if (signal?.aborted) throw new AnalysisCancelledError('Crucible request cancelled: job was cancelled');
      throw this.crucibleFailure(error, null, 'the flag stage');
    }
    const inner = crucibleTransport(this.crucibleChat, {
      provider: stored.provider,
      model: stored.model,
      ...(options.contextTokens === undefined ? {} : { contextTokens: options.contextTokens }),
      ...(options.loadContext === undefined ? {} : { loadContext: options.loadContext }),
      ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
      ...(options.thinking === undefined ? {} : { thinking: options.thinking }),
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
    });
    const transport: ChatTransport = async (messages, opts) => {
      ensureNotCancelled(signal, 'a flag stage call');
      try {
        const reply = await inner(messages, { ...opts, ...(signal === undefined ? {} : { signal }) });
        const usage = reply.usage as { promptTokens?: number | null; completionTokens?: number | null } | null | undefined;
        options.onTokens?.({ inputTokens: usage?.promptTokens ?? 0, outputTokens: usage?.completionTokens ?? 0 });
        return reply;
      } catch (error) {
        if (signal?.aborted) throw new AnalysisCancelledError('Crucible request cancelled: job was cancelled');
        if (isToolsRefusal(error)) throw error;
        throw this.crucibleFailure(error, null, 'the flag stage');
      }
    };
    return { transport, format: toolFormatFor({ claudeCli: false, nativeTools }) };
  }

  /**
   * Generate text using the specified AI provider
   */
  async generateText(
    prompt: string,
    config: AIProviderConfig,
    task?: AITaskKind,
    overrides?: AIGenerateOverrides,
  ): Promise<AIResponse> {
    // Last gate before a request is ISSUED. Aborting the open call is only half
    // a cancellation; the other half is never starting the next one.
    ensureNotCancelled(overrides?.signal, `a ${task ?? 'generation'} call`);

    // TEMPORARY (claude-cli): a claude-cli choice runs on the local Claude Code
    // CLI, a user-requested exception to Crucible-only AI. It never touches
    // Crucible, and nothing ever picks it unless the user did.
    const cliModel = claudeCliModelOf(config.provider, config.model);
    if (cliModel !== null) return this.generateViaClaudeCli(prompt, config, cliModel, task, overrides);

    // Per-task default, unless this particular call asked for its own.
    const temperature = overrides?.temperature ?? temperatureForTask(task);

    return this.generateViaCrucible(prompt, config, temperature, task, overrides);
  }

  /**
   * TEMPORARY (claude-cli): one call on the local Claude Code CLI. No sampling
   * parameter and no token ceiling cross (the CLI has no flag for either); a
   * schema goes to `--json-schema`, 'json' is asked for in the prompt.
   */
  private async generateViaClaudeCli(
    prompt: string,
    config: AIProviderConfig,
    model: string,
    task: AITaskKind | undefined,
    overrides: AIGenerateOverrides | undefined,
  ): Promise<AIResponse> {
    const signal = overrides?.signal;
    this.logger.log(`Generating via Claude Code CLI: ${model}, task: ${task ?? 'unspecified'}`);
    let result;
    try {
      result = await this.claudeCli.complete({
        model,
        messages: [{ role: 'user', content: prompt }],
        ...(overrides?.format === undefined ? {} : { format: overrides.format }),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      if (signal?.aborted || (error instanceof ClaudeCliError && error.code === 'cancelled')) {
        throw new AnalysisCancelledError('Claude Code request cancelled: job was cancelled');
      }
      throw error;
    }
    const inputTokens = result.usage?.inputTokens ?? 0;
    const outputTokens = result.usage?.outputTokens ?? 0;
    return {
      text: stripThinkTags(result.text),
      tokensUsed: inputTokens + outputTokens,
      inputTokens,
      outputTokens,
      estimatedCost: result.costUsd ?? 0,
      provider: config.provider,
      model: config.model,
      doneReason: result.stopReason === 'max_tokens' ? 'length' : 'stop',
    };
  }

  /**
   * A Crucible failure as analysis sees it. Inside a queue-admitted run, a card
   * someone else holds, a server that stopped answering, or no server at all
   * PARKS the task (P4, §7.2, §11): never a failure, never a wait inside the
   * task. Everything else keeps its name.
   */
  private crucibleFailure(error: unknown, server: string | null, what: string): Error {
    if (error instanceof CrucibleChatCancelled) return new AnalysisCancelledError(`Crucible request cancelled: job was cancelled`);
    if (error instanceof CrucibleFieldMissing) return error;
    const chat = this.crucibleChat;
    if (chat.parksOnBusy()) {
      const unreachable = error instanceof CrucibleUnreachable || (!(error instanceof CrucibleChatError) && crucibleUnavailableCause(error) !== null);
      const parked = error instanceof CrucibleBusyError ? new CrucibleParkedError(error.server, error.busyLine)
        : error instanceof CrucibleNoVenueError ? new CrucibleParkedError(null, error.message)
          : error instanceof CrucibleChatError && error.code === 'unreachable' ? new CrucibleParkedError(error.server, `Crucible on ${error.server ?? 'the server'} isn't answering.`)
            : unreachable ? new CrucibleParkedError(server, `Crucible on ${server ?? 'the server'} isn't answering.`)
              : null;
      if (parked !== null) {
        chat.markParked(parked.server, parked.reason);
        this.logger.log(`[Crucible] parking ${what}: ${parked.reason}`);
        return parked;
      }
    }
    if (error instanceof CrucibleBusyError) {
      return new Error(`Crucible "${error.server}" stayed busy for ${Math.round(CRUCIBLE_BUSY_WAIT_MS / 60_000)} min (${error.busyLine}).`);
    }
    if (error instanceof CrucibleChatError) {
      this.logger.error(`Crucible chat error (${error.server ?? 'no server'}): ${error.code}: ${error.message}`);
      return new Error(`Crucible ${error.code}: ${error.message}`);
    }
    if (error instanceof CrucibleNoVenueError) return new Error(`Crucible: ${error.message}`);
    return new Error(`Crucible error: ${(error as Error).message}`);
  }

  /**
   * THE ROAD (P3). What crosses the wire is decided in crucible/llm/target.ts: cloud upstreams get no sampling
   * parameters at all, ollama/ and local models keep the per-task temperature,
   * 'json' and schemas become response_format where the target takes one.
   * Keys are the serving Crucible's, so `config.apiKey` is not read here.
   */
  private async generateViaCrucible(
    prompt: string,
    config: AIProviderConfig,
    temperature: number,
    task: AITaskKind | undefined,
    overrides: AIGenerateOverrides | undefined,
  ): Promise<AIResponse> {
    const chat = this.crucibleChat;
    const signal = overrides?.signal;
    let target: CrucibleTarget;
    try {
      const stored = storedChoice(config);
      target = crucibleTargetOf(stored.provider, stored.model);
    } catch (error) {
      throw new Error(`Crucible: ${(error as Error).message}`);
    }
    this.logger.log(`Generating via Crucible: ${target.model} (from ${config.provider}:${config.model}), task: ${task ?? 'unspecified'}`);

    const parkOnBusy = chat.parksOnBusy();
    // An ollama/ upstream gets a window sent as num_ctx (bucketed by the
    // prompt, capped per model); the chat service sends it
    // only to a server that forwards it (1.0.24+). Other targets ignore it.
    const contextTokens = target.upstream === 'ollama'
      ? overrides?.numCtx ?? estimateNumCtx(prompt.length, target.bareModel, 2048)
      : undefined;
    let result: CrucibleChatResult;
    try {
      result = await chat.chat({
        model: target.model,
        prompt,
        temperature,
        responseFormat: overrides?.format,
        schemaName: task ?? 'answer',
        ...(overrides?.maxTokens !== undefined ? { maxTokens: overrides.maxTokens } : {}),
        ...(overrides?.thinking !== undefined ? { thinking: overrides.thinking } : {}),
        contextTokens,
        signal,
        busyWait: parkOnBusy ? undefined : {
          everyMs: CRUCIBLE_BUSY_RETRY_MS,
          forMs: CRUCIBLE_BUSY_WAIT_MS,
          onWait: (line, server) => this.logger.log(`[Crucible] ${server} is busy (${line}); waiting to run ${task ?? 'the call'}`),
        },
      });
    } catch (error) {
      if (signal?.aborted) throw new AnalysisCancelledError(`Crucible request cancelled: job was cancelled`);
      throw this.crucibleFailure(error, null, task ?? 'the call');
    }

    if (result.sampling) this.logger.debug(`[Crucible] ${result.server} sampling sources: ${JSON.stringify(result.sampling)}`);
    if (result.fromReasoning) this.logger.debug(`[Crucible] structured answer read from the reasoning field (empty content)`);
    if (result.finishReason === 'length') {
      this.logger.warn(`[Crucible] ${target.model} stopped at its token limit on ${task ?? 'a call'} (finish_reason=length)`);
      if (!result.text.trim()) {
        throw new Error('The model spent its whole token budget thinking and returned no answer. Turn thinking off for this model on the Crucible server, or pick another model.');
      }
    }

    const text = stripThinkTags(result.text);
    // Informational (cost and log): a count the server did not state adds
    // nothing to the tally and reads "?" in the log, as it did with no usage.
    const statedIn = result.usage?.promptTokens ?? null;
    const statedOut = result.usage?.completionTokens ?? null;
    const inputTokens = statedIn ?? 0;
    const outputTokens = statedOut ?? 0;
    const pricedAs = target.upstream === 'anthropic' ? 'claude' : target.upstream === 'openai' ? 'openai' : null;
    const estimatedCost = pricedAs === null ? 0 : this.calculateCost(pricedAs, target.bareModel, inputTokens, outputTokens);
    target = result.target ?? target;
    this.logger.log(
      `Crucible (${result.server}) ${target.model}: ${statedIn ?? '?'} input + ${statedOut ?? '?'} output tokens`
        + `${pricedAs ? ` (≈$${estimatedCost.toFixed(4)})` : ''}${result.attempts > 1 ? `, ${result.attempts} attempts` : ''}`,
    );
    return {
      text,
      tokensUsed: inputTokens + outputTokens,
      inputTokens,
      outputTokens,
      estimatedCost,
      provider: config.provider,
      model: config.model,
      doneReason: result.finishReason,
    };
  }

  /**
   * Test if an AI provider is accessible and configured correctly
   */
  async testProvider(config: AIProviderConfig): Promise<{ success: boolean; error?: string }> {
    const chat = this.crucibleChat;
    // TEMPORARY (claude-cli): the local Claude Code CLI is there when its binary is.
    if (claudeCliModelOf(config.provider, config.model) !== null) {
      return this.claudeCli.available() ? { success: true } : { success: false, error: 'The Claude Code CLI (claude) was not found on this computer.' };
    }
    try {
      const stored = storedChoice(config);
      const chosen = await chat.effectiveTarget(crucibleTargetOf(stored.provider, stored.model));
      const target = chosen.target;
      const venue = chosen.server ?? await chat.venueFor(target);
      if (target.upstream !== null) {
        const configured = await chat.upstreamsConfigured(venue);
        if (!configured[target.upstream]) return { success: false, error: `"${venue}" has no ${target.upstream} configured. Add it in Settings › AI.` };
        return { success: true };
      }
      const info = (await chat.modelsOn(venue, true)).find((m) => m.id === target.model);
      if (!info) return { success: false, error: `"${target.model}" is not in the catalog of "${venue}".` };
      if (info.installed === false) return { success: false, error: `"${target.model}" is not downloaded on "${venue}".` };
      return info.loadable || info.resident ? { success: true } : { success: false, error: info.reason ?? `"${target.model}" can't load on "${venue}" right now.` };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  }
}
