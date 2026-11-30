import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { ErrorSurface } from '../../../core/error-surface.service';
import { LibraryService } from '../../../services/library.service';
import { AiModelOptionsService } from '../../../services/ai-model-options.service';
import { AiModelSelectComponent } from '../../../components/ai-model-select/ai-model-select.component';
import { UiButtonComponent } from '../../../ui/button/ui-button.component';
import { UiIconComponent } from '../../../ui/icon/ui-icon.component';
import { UiRecipeStepComponent } from '../../../ui/recipe/ui-recipe-step.component';
import { UiTimecodeInputComponent } from '../../../ui/timecode-input/ui-timecode-input.component';
import { RecipeHost, aspectSummary, loudnessSummary, recipeHint, recipeNumbers, recipeSteps } from '../../../core/recipe';
import { formatHms } from '../../../core/format';
import { CrucibleReadinessService, taskNeedsCrucible } from '../../../services/crucible-readiness.service';
import {
  ANALYSIS_PARTS,
  ANALYSIS_PART_DEFS,
  AnalysisPart,
  analysisPartsOf,
  describeAnalysisParts,
} from '../../../models/analysis-parts';
import {
  PIPELINE_STEPS,
  PipelinePreset,
  PipelinePresetsService,
  PipelineStep,
  PipelineStepType,
  sortPipelineSteps,
  withoutRetiredKeys,
} from '../../../core/stores/pipeline-presets.service';

/** One row from GET /database/custom-instructions-history. */
interface InstructionHistoryItem {
  id: number;
  instruction_text: string;
  used_at: string;
}

/**
 * The recipe: the steps a video goes through, as numbered cards in the order
 * they run, with presets along the top. The same recipe is chosen in the Add
 * sheet ("After download"), in the inspector for the library selection, and
 * for a job waiting in the queue ("Recipe for this item"). Each card is a
 * ui-recipe-step: the whole card ticks the step, its chevron opens the step's
 * settings.
 *
 * Selection counts in via inputs, intents out via outputs. The steps that need
 * Crucible (transcribe, align words, AI analyze) read CrucibleReadinessService:
 * while it is not ready they show disabled and unchecked with the reason and
 * the one door, and are left out of the composed pipeline, so a download or
 * processing job still goes through without them. The user's choice stays
 * sticky, so they come back on when Crucible does. Sticky last-used state
 * restores from PipelinePresetsService.
 *
 * `host` picks which steps it offers (recipe.ts): Align Words never in Add.
 * `only` narrows to the steps one video has not had. A queued item's recipe
 * leads with its Trim card (`trimEnabled`), whose amounts are two-way models.
 */
@Component({
  selector: 'app-process-config',
  standalone: true,
  imports: [FormsModule, AiModelSelectComponent, UiButtonComponent, UiIconComponent, UiRecipeStepComponent, UiTimecodeInputComponent],
  templateUrl: './process-config.component.html',
  styleUrls: ['./process-config.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProcessConfigComponent {
  private presetsService = inject(PipelinePresetsService);
  private destroyRef = inject(DestroyRef);
  private library = inject(LibraryService);
  readonly modelOptions = inject(AiModelOptionsService);
  readonly readiness = inject(CrucibleReadinessService);
  private errorSurface = inject(ErrorSurface);

  selectionCount = input(0);
  /** How many of the selected videos still need each step: the cards' "3 need it" hints. */
  needs = input<Partial<Record<PipelineStepType, number>>>({});
  /** Where the recipe is: which steps it offers (recipe.ts). */
  host = input<RecipeHost>('library');
  /** Offer Align Words (a selected video has a transcript whose words have no times). */
  offerAlignWords = input(false);
  /** Only these steps (one video's inspector: the steps it has not had); null offers them all. */
  only = input<readonly PipelineStepType[] | null>(null);
  /** Number the cards in run order; off, each is a "+" (steps to add to what a video has had). */
  numbered = input(true);
  /** The recipe's heading ("After download", "Recipe for this item"); empty for none. */
  heading = input('');
  /** Said in place of the cards when the recipe offers no steps. */
  emptyNote = input('No steps to offer.');

  /**
   * A queued item's Trim card, first in the recipe: seconds cut off the start,
   * and the amount cut off the end (not a timecode). Two-way: the host reads
   * them back at its save. `trimOn` is the card's tick.
   */
  trimEnabled = input(false);
  trimOn = model(false);
  trimStart = model<number | null>(null);
  trimEnd = model<number | null>(null);
  private trimStartInvalid = signal(false);
  private trimEndInvalid = signal(false);
  trimExpanded = signal(false);

  /**
   * Per-job mode. When non-null, this panel edits ONE already-staged job's
   * pipeline rather than composing a fresh one: enabled steps + configs are
   * seeded from these steps (merged over defaults), and every global side
   * effect (sticky persistence, enableSteps channel) is suppressed so editing
   * one pending job never mutates shared defaults.
   * Null = the normal compose mode (library selection).
   */
  initialSteps = input<PipelineStep[] | null>(null);
  /**
   * Whether toggles/option changes persist to the sticky last-used state and
   * global defaults. False in per-job mode. Also gates submit's rememberSteps().
   */
  persistSticky = input(true);
  /** Submit button label. "Add to Queue" (compose) vs "Save changes". */
  submitLabel = input('Add to Queue');
  /**
   * A second, primary action beside submit ("Run now": stage and start). Empty
   * for none. It submits the same steps through `runSteps`.
   */
  runLabel = input('');
  /**
   * The summary-and-buttons footer. The Add sheet hides it: it has its own
   * footer, and reads the composed steps via composedSteps() at its submit.
   */
  showFooter = input(true);
  /**
   * An external reason to block submit (shown in the footer, disables the
   * button). The queue-page trim block sets this when a trim time is invalid.
   */
  submitBlockedReason = input<string | null>(null);

  submitSteps = output<PipelineStep[]>();
  /** The run action (see runLabel): the same steps, to stage and start. */
  runSteps = output<PipelineStep[]>();
  /** A step's Crucible door was pressed (the action it took), so a host overlay can close before navigating. */
  doorOpened = output<string | null>();

  readonly stepDefs = PIPELINE_STEPS;
  presets = this.presetsService.presets;

  /** Enabled state per step type. */
  private enabled = signal<Record<PipelineStepType, boolean>>(this.restoreEnabled());
  /** Per-step config (createQueueTask options). */
  private configs = signal<Record<PipelineStepType, Record<string, unknown>>>(this.restoreConfigs());

  /** Per-step options accordion — each enabled step expands independently. */
  private expandedSteps = signal<Partial<Record<PipelineStepType, boolean>>>({});

  /** Inline save-as-preset mode. */
  savingPreset = signal(false);
  presetName = signal('');

  /** Last enableSteps() token this instance handled (see PipelinePresetsService). */
  private lastSeenEnableToken = this.presetsService.enableStepsRequest().token;

  constructor() {
    // Per-job mode: (re)seed enabled/configs from the selected job's steps
    // whenever the input changes (selection moving to a different job re-seeds
    // in place, no component recreation). Merged over defaults so a job saved
    // before a step gained new option fields never surfaces undefined.
    effect(() => {
      const steps = this.initialSteps();
      if (steps === null) return;
      untracked(() => this.seedFromSteps(steps));
    }, { allowSignalWrites: true });

    // Live-enable steps requested from elsewhere (e.g. the cascade's Run
    // Analysis / View Transcript). A freshly-mounted instance instead picks the
    // steps up from the already-updated sticky lastSteps, so it treats the
    // construction-time token as already seen and only reacts to later bumps.
    // Ignored entirely in per-job mode — enableSteps is a compose-mode concept.
    effect(() => {
      const req = this.presetsService.enableStepsRequest();
      if (req.token === this.lastSeenEnableToken) return;
      this.lastSeenEnableToken = req.token;
      if (this.initialSteps() !== null) return;
      untracked(() => this.applyEnableSteps(req.types));
    }, { allowSignalWrites: true });

    // AI-analyze options (model list, instruction history) load once the step
    // is both enabled and Crucible is ready.
    effect(() => {
      if (this.isEnabled('ai-analyze')) {
        untracked(() => this.ensureAiData());
      }
    }, { allowSignalWrites: true });

    // A preset apply or stale sticky state can leave ai-analyze without a
    // model; once the options are known, seed the empty picker in preference
    // order — last chosen, then the configured default. A non-empty value
    // short-circuits, so the user's own pick / a job's saved model wins.
    effect(() => {
      const seed = this.preferredSeedModel();
      if (!seed || !this.isEnabled('ai-analyze')) return;
      if (String(this.configs()['ai-analyze']['aiModel'] ?? '')) return;
      untracked(() => this.setOption('ai-analyze', 'aiModel', seed));
    }, { allowSignalWrites: true });
  }

  private applyEnableSteps(types: PipelineStepType[]): void {
    if (types.length === 0) return;
    this.enabled.update(state => {
      const next = { ...state };
      for (const type of types) next[type] = true;
      return next;
    });
    this.persistStickyState();
  }

  /**
   * Per-job mode seeding: turn on exactly the steps present in `steps` and merge
   * each one's config over the step defaults (task types outside the four
   * pipeline steps are ignored — they're preserved separately on save). No
   * sticky/global writes: editing one pending job must not mutate defaults.
   */
  private seedFromSteps(steps: PipelineStep[]): void {
    const enabled = { ...this.blankEnabled() };
    const configs = { ...this.defaultConfigs() };
    for (const step of steps.map(withoutRetiredKeys)) {
      if (!(step.type in enabled)) continue;
      enabled[step.type] = true;
      configs[step.type] = { ...configs[step.type], ...step.config };
    }
    this.enabled.set(enabled);
    this.configs.set(configs);
    this.expandedSteps.set({});
    this.trimExpanded.set(false);
    this.trimStartInvalid.set(false);
    this.trimEndInvalid.set(false);
  }

  isExpanded(type: PipelineStepType): boolean {
    return this.expandedSteps()[type] === true;
  }

  /**
   * The step needs Crucible and Crucible is not ready: shown disabled and
   * unchecked with the reason. In per-job mode a staged job's own AI steps are
   * kept (checked, locked) instead: editing a job never silently drops them.
   */
  aiLocked(type: PipelineStepType): boolean {
    return taskNeedsCrucible(type) && !this.readiness.ready();
  }

  isEnabled(type: PipelineStepType): boolean {
    if (!this.enabled()[type]) return false;
    return !this.aiLocked(type) || this.initialSteps() !== null;
  }

  openDoor(): void {
    const action = this.readiness.action();
    void this.readiness.openDoor();
    this.doorOpened.emit(action);
  }

  /** Only steps with options get the chevron: transcribe has none (its model is Settings › Transcription's), nor has align words. */
  hasOptions(type: PipelineStepType): boolean {
    return type !== 'transcribe' && type !== 'align-words';
  }

  config(type: PipelineStepType): Record<string, unknown> {
    return this.configs()[type];
  }

  /** The steps this recipe offers, in run order. */
  readonly offered = computed(() =>
    recipeSteps(this.host(), { offerAlignWords: this.offerAlignWords(), only: this.only() })
  );

  /** The offered steps' cards: definition, number, the line about their settings, and the hint. */
  readonly cards = computed(() => {
    const offered = this.offered();
    const holder = this.analyzeHolder();
    // Align Words has no card of its own: it sits in Analyze's settings. When
    // Analyze itself isn't offered (one video, already analyzed), its card is
    // still shown, unticked and locked, to hold Align Words.
    const shown = this.stepDefs
      .filter(def => def.type !== 'align-words' && (offered.includes(def.type) || (def.type === 'ai-analyze' && holder)));
    const numbers = recipeNumbers(shown.map(def => def.type), this.numbered(), this.trimEnabled() ? 2 : 1);
    const total = this.selectionCount();
    const needs = this.needs();
    return shown.map((def, i) => {
      const isHolder = def.type === 'ai-analyze' && holder;
      const hint = isHolder ? 'Words not timed yet' : recipeHint(def.type, total, needs[def.type]);
      return { def, number: numbers[i], hint, holder: isHolder };
    });
  });

  /** Align Words is offered, inside Analyze's settings. */
  readonly alignOffered = computed(() => this.offered().includes('align-words'));
  /** Analyze's card is shown only to hold Align Words (Analyze itself is not offered). */
  readonly analyzeHolder = computed(() => this.alignOffered() && !this.offered().includes('ai-analyze'));
  /** "2 need it" on the Align words option, for a selection. */
  readonly alignHint = computed(() => recipeHint('align-words', this.selectionCount(), this.needs()['align-words']));

  /** A card's settings can open: it has options and is ticked, or it is Analyze holding Align Words. */
  canOpen(type: PipelineStepType): boolean {
    if (type === 'ai-analyze' && this.alignOffered()) return true;
    return this.isEnabled(type) && this.hasOptions(type);
  }

  /** The line under a card's name: what its settings are. */
  stepSub(type: PipelineStepType): string {
    const config = this.config(type);
    switch (type) {
      case 'fix-aspect-ratio': return aspectSummary(config);
      case 'normalize-audio': return loudnessSummary(config);
      case 'transcribe': return 'On Crucible, words timed for snapping';
      case 'align-words': return 'So highlights snap to the words';
      case 'ai-analyze': {
        const model = this.aiModelValue();
        const name = model.includes(':') ? model.slice(model.indexOf(':') + 1) : model;
        const base = this.isEnabled(type) && name ? `${this.partsSummary()} · ${name}` : this.partsSummary();
        if (!this.alignOffered() || !this.isEnabled('align-words')) return base;
        return this.isEnabled(type) ? `Align words, then ${base.charAt(0).toLowerCase()}${base.slice(1)}` : 'Align words only';
      }
    }
  }

  /** The composed pipeline, in canonical run order: the offered steps that are ticked. */
  steps = computed<PipelineStep[]>(() => {
    const configs = this.configs();
    const offered = this.offered();
    return this.stepDefs
      .filter(def => offered.includes(def.type) && this.isEnabled(def.type))
      .map(def => {
        const config = { ...configs[def.type] };
        // Queued in its Crucible spelling: a legacy stored value goes as the option it resolved to.
        if (def.type === 'ai-analyze' && typeof config['aiModel'] === 'string') config['aiModel'] = this.modelOptions.canonical(config['aiModel']);
        return { type: def.type, config };
      });
  });

  /**
   * Host-facing read of the composed pipeline, sorted into canonical run order
   * — for embedders (the Add popover) that own their own submit button and read
   * the steps directly via a viewChild reference instead of the submitSteps
   * output. Mirrors what submit() emits.
   */
  composedSteps(): PipelineStep[] {
    return sortPipelineSteps(this.steps());
  }

  // ── AI analyze options: custom instructions, model picker ─────────────────
  // Loaded lazily (once) when the analyze step is enabled and Crucible is ready.

  private aiDataLoaded = false;

  private ensureAiData(): void {
    if (this.aiDataLoaded) return;
    this.aiDataLoaded = true;
    void this.loadDefaultAiModel();
    void this.loadInstructionsHistory();
  }

  // THE DETECTION-SENSITIVITY SLIDER USED TO BE HERE, AND IS GONE ON PURPOSE.
  //
  // It was a 1-5 dial that changed what an analysis DID. Under the operator's
  // 2026-08-25 ruling the analysis always captures everything and stores every
  // verdict, and the dial became a display filter in the video editor's analysis
  // panel. The operator then removed the run-side control outright: "not sure we
  // need the 1-5 run slider anymore after we've turned it into a filter."
  //
  // So this surface no longer sets `analysisGranularity` at all — it is not sent
  // with the job, and the field survives in the request models only as an
  // optional one for API compatibility. The stored `defaultGranularity` in
  // app-config.json is config-file-only. There is no UI in front of it anywhere.

  // Parts: metadata / chapters / analysis ------------------------------------
  // Each is its own set of calls on Crucible; the job carries exactly the
  // ones checked (`parts` on the step's config, models/analysis-parts.ts).

  readonly partDefs = ANALYSIS_PART_DEFS;

  /** The checked parts (a config from before parts existed: all three). */
  readonly aiParts = computed(() => analysisPartsOf(this.config('ai-analyze')));

  hasPart(part: AnalysisPart): boolean {
    return this.aiParts().includes(part);
  }

  togglePart(part: AnalysisPart): void {
    const current = this.aiParts();
    const next = current.includes(part) ? current.filter(p => p !== part) : [...current, part];
    this.setOption('ai-analyze', 'parts', ANALYSIS_PARTS.filter(p => next.includes(p)));
  }

  /** The step card's sub-line: what the analysis will run. */
  readonly partsSummary = computed(() => {
    const parts = this.aiParts();
    return parts.length === 0 ? 'Nothing checked to run' : describeAnalysisParts(parts);
  });

  /** Said under the parts when a choice depends on what the video already has. */
  readonly partsHint = computed<string | null>(() => {
    const parts = this.aiParts();
    if (parts.includes('metadata') && !parts.includes('chapters')) {
      return "Metadata is written from the video's chapters. A video without chapters gets them made first.";
    }
    return null;
  });

  // Custom instructions + history --------------------------------------------

  instructionsHistory = signal<InstructionHistoryItem[]>([]);
  instructionsHistoryLoading = signal(false);
  instructionsHistoryError = signal(false);
  showInstructionsDropdown = signal(false);

  async loadInstructionsHistory(): Promise<void> {
    this.instructionsHistoryLoading.set(true);
    this.instructionsHistoryError.set(false);
    try {
      const response = await firstValueFrom(this.library.getCustomInstructionsHistory());
      this.instructionsHistory.set(response.success ? response.history : []);
    } catch {
      this.instructionsHistoryError.set(true);
    } finally {
      this.instructionsHistoryLoading.set(false);
    }
  }

  toggleInstructionsDropdown(): void {
    this.showInstructionsDropdown.update(v => !v);
  }

  selectHistoryItem(text: string): void {
    this.setOption('ai-analyze', 'customInstructions', text);
    this.showInstructionsDropdown.set(false);
  }

  truncateInstruction(text: string, maxLength = 60): string {
    return text.length <= maxLength ? text : text.substring(0, maxLength) + '…';
  }

  onTextOption(type: PipelineStepType, key: string, event: Event): void {
    this.setOption(type, key, (event.target as HTMLTextAreaElement).value);
  }

  // AI model picker ----------------------------------------------------------
  // The options are the connected Crucible's (AiModelOptionsService, drawn by
  // <app-ai-model-select>); a stored value is shown as the option it is.

  /** The configured default ("provider:model") as stored, or ''. */
  defaultAiModel = signal('');

  /** The step's chosen model, as stored in its config. */
  readonly aiModelValue = computed(() => String(this.config('ai-analyze')['aiModel'] ?? ''));

  /** The chosen model can't run on the connected server: why (blocks submit while the step is on). */
  readonly aiModelUnavailable = computed(() => this.modelOptions.unavailable(this.aiModelValue()));

  isCurrentModelDefault = computed(() => {
    const current = this.modelOptions.canonical(this.aiModelValue());
    return current.length > 0 && current === this.modelOptions.canonical(this.defaultAiModel());
  });

  /** The configured default drives the "This is your default model" note and seeding. */
  async loadDefaultAiModel(): Promise<void> {
    try {
      const saved = await firstValueFrom(this.library.getDefaultAI());
      const value = saved.success && saved.defaultAI ? `${saved.defaultAI.provider}:${saved.defaultAI.model}` : '';
      this.defaultAiModel.set(value);
      this.modelOptions.use([value, this.presetsService.lastChosenAiModel()]);
    } catch {
      this.defaultAiModel.set('');
      this.modelOptions.use([this.presetsService.lastChosenAiModel()]);
    }
  }

  /** Persist the chosen model, in its Crucible spelling, as the global default (POST). */
  saveAiAsDefault(): void {
    const value = this.modelOptions.canonical(this.aiModelValue());
    const firstColon = value.indexOf(':');
    if (firstColon < 0) return;
    const provider = value.slice(0, firstColon);
    const model = value.slice(firstColon + 1);
    this.library
      .saveDefaultAI(provider, model)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => this.defaultAiModel.set(value),
        error: error => this.errorSurface.surfaceError("Couldn't save default AI model", error),
      });
  }

  /**
   * The AI model picker's change handler. Applies the pick like any option, and
   * ALSO records it as the user's remembered last model — a personal preference,
   * so it's written in every host including per-job mode (the other per-job
   * suppressions stand; this isn't job config). Seeding never routes through
   * here, so only real user picks are remembered.
   */
  onAiModelValue(value: string): void {
    this.setOption('ai-analyze', 'aiModel', value);
    this.presetsService.rememberAiModel(value);
  }

  /**
   * Preferred value to seed an EMPTY ai-analyze picker, in order: the last model
   * the user chose (when it is one of the server's options) → the configured
   * server-side default → none. Seeded in its Crucible spelling. Reads
   * signals, so effects that call it re-run as options and defaults load.
   */
  private preferredSeedModel(): string {
    for (const candidate of [this.presetsService.lastChosenAiModel(), this.defaultAiModel()]) {
      const option = this.modelOptions.optionFor(candidate);
      if (option) return option;
    }
    return '';
  }

  // Normalize-audio target loudness ------------------------------------------

  audioLevelValue = computed(() => Number(this.config('normalize-audio')['targetLevel'] ?? -14));
  audioLevelDescription = computed(() => this.getAudioLevelDescription(this.audioLevelValue()));

  getAudioLevelDescription(level: number): string {
    if (level <= -22) return 'Very quiet - suitable for background music or ambient content';
    if (level <= -19) return 'Quiet - similar to traditional broadcast standards (EBU R128)';
    if (level <= -17) return 'Moderate - good for podcasts and general web content';
    if (level <= -15) return 'Standard - typical for streaming platforms';
    if (level <= -13) return 'Loud - matches YouTube reference level';
    if (level <= -11) return 'Very loud - louder than most YouTube uploads';
    return 'Maximum - heavily limited, reduces dynamic range';
  }

  summary = computed(() => {
    const stepCount = this.steps().length + (this.trimEnabled() && this.trimOn() ? 1 : 0);
    const videos = this.selectionCount();
    if (stepCount === 0) return 'Pick at least one step';
    const stepsText = `${stepCount} step${stepCount === 1 ? '' : 's'}`;
    const videosText = `${videos} video${videos === 1 ? '' : 's'}`;
    return `${stepsText} for ${videosText}`;
  });

  /** Why Start is disabled, when it is (honest and actionable). */
  blockReason = computed<string | null>(() => {
    const external = this.submitBlockedReason();
    if (external) return external;
    if (this.trimProblem()) return this.trimProblem();
    if (this.selectionCount() === 0) return 'Select at least one video';
    if (this.steps().length === 0 && !(this.trimEnabled() && this.trimOn())) return 'Pick at least one step';
    return this.aiModelProblem();
  });

  // ── The Trim card (a queued item's) ───────────────────────────────────────

  /** A trim amount the timecode boxes could not read. */
  readonly trimProblem = computed<string | null>(() =>
    this.trimEnabled() && this.trimOn() && (this.trimStartInvalid() || this.trimEndInvalid())
      ? 'Fix the trim: minutes and seconds go up to 59'
      : null
  );

  /** "cut 00:03:10 off the start": the Trim card's line. */
  readonly trimSub = computed(() => {
    const start = this.trimStart() ?? 0;
    const end = this.trimEnd() ?? 0;
    const parts: string[] = [];
    if (start > 0) parts.push(`${formatHms(start)} off the start`);
    if (end > 0) parts.push(`${formatHms(end)} off the end`);
    return parts.length ? `Cut ${parts.join(', ')}` : 'Cut an amount off the start or the end';
  });

  toggleTrim(): void {
    this.trimOn.update(on => !on);
  }

  setTrimStartInvalid(invalid: boolean): void {
    this.trimStartInvalid.set(invalid);
  }

  setTrimEndInvalid(invalid: boolean): void {
    this.trimEndInvalid.set(invalid);
  }

  /**
   * AI Analyze is on and can't be queued as set (no part checked, or its model
   * is missing or can't run on the connected server): why. Hosts with their
   * own submit (the Add popover) read it too.
   */
  readonly aiModelProblem = computed<string | null>(() => {
    if (!this.isEnabled('ai-analyze') || !this.readiness.ready()) return null;
    if (this.aiParts().length === 0) return 'Check at least one part of AI Analyze to run';
    // The picker says why a model can't run; this only says what to do.
    if (!this.aiModelValue() || this.aiModelUnavailable()) return 'Pick an AI model for AI Analyze';
    return null;
  });

  canSubmit = computed(() => this.blockReason() === null);

  /** A preset chip highlights when it matches the current composition. */
  isPresetActive(preset: PipelinePreset): boolean {
    const current = this.steps();
    if (current.length !== preset.steps.length) return false;
    return preset.steps.every(ps => {
      const step = current.find(s => s.type === ps.type);
      return !!step && JSON.stringify(step.config) === JSON.stringify(ps.config);
    });
  }

  toggleStep(type: PipelineStepType): void {
    if (this.aiLocked(type)) {
      this.readiness.requireReady();
      return;
    }
    this.enabled.update(state => ({ ...state, [type]: !state[type] }));
    if (!this.enabled()[type] && !(type === 'ai-analyze' && this.alignOffered())) {
      this.expandedSteps.update(state => ({ ...state, [type]: false }));
    }
    this.persistStickyState();
  }

  toggleExpanded(type: PipelineStepType): void {
    this.expandedSteps.update(state => ({ ...state, [type]: !state[type] }));
  }

  setOption(type: PipelineStepType, key: string, value: unknown): void {
    this.configs.update(state => ({
      ...state,
      [type]: { ...state[type], [key]: value },
    }));
    this.persistStickyState();
  }

  /**
   * Options are sticky: every toggle/option change persists the current
   * composition immediately (not just on submit). Persisted from the raw
   * enabled set: a step waiting on Crucible is remembered, not silently
   * dropped. No-op in per-job mode (persistSticky = false), so
   * editing one staged job never rewrites the shared last-used state.
   */
  private persistStickyState(): void {
    if (!this.persistSticky()) return;
    const enabled = this.enabled();
    const configs = this.configs();
    const raw = this.stepDefs
      .filter(def => enabled[def.type])
      .map(def => ({ type: def.type, config: { ...configs[def.type] } }));
    this.presetsService.rememberSteps(raw);
  }

  onSelectOption(type: PipelineStepType, key: string, event: Event): void {
    this.setOption(type, key, (event.target as HTMLSelectElement).value);
  }

  onNumberOption(type: PipelineStepType, key: string, event: Event): void {
    this.setOption(type, key, Number((event.target as HTMLSelectElement).value));
  }

  onCheckboxOption(type: PipelineStepType, key: string, event: Event): void {
    this.setOption(type, key, (event.target as HTMLInputElement).checked);
  }

  applyPreset(preset: PipelinePreset): void {
    const enabled = { ...this.blankEnabled() };
    const configs = { ...this.defaultConfigs() };
    for (const step of preset.steps) {
      enabled[step.type] = true;
      // Merge over defaults — presets saved before a step gained new option
      // fields would otherwise resurface those fields as undefined.
      configs[step.type] = { ...configs[step.type], ...step.config };
    }
    this.enabled.set(enabled);
    this.configs.set(configs);
    this.expandedSteps.set({});
    this.persistStickyState();
  }

  deletePreset(id: string): void {
    this.presetsService.deletePreset(id);
  }

  startSavePreset(): void {
    this.savingPreset.set(true);
    this.presetName.set('');
  }

  confirmSavePreset(): void {
    const name = this.presetName().trim();
    if (!name || this.steps().length === 0) return;
    this.presetsService.savePreset(name, this.steps());
    this.savingPreset.set(false);
  }

  cancelSavePreset(): void {
    this.savingPreset.set(false);
  }

  onPresetNameInput(event: Event): void {
    this.presetName.set((event.target as HTMLInputElement).value);
  }

  submit(): void {
    const steps = this.submittable();
    if (steps) this.submitSteps.emit(steps);
  }

  /** The run action: the same steps, to stage and start. */
  run(): void {
    const steps = this.submittable();
    if (steps) this.runSteps.emit(steps);
  }

  /** The steps to submit, remembered as the last used; null when they can't go. */
  private submittable(): PipelineStep[] | null {
    if (!this.canSubmit()) return null;
    const steps = sortPipelineSteps(this.steps());
    if (steps.length === 0 && !(this.trimEnabled() && this.trimOn())) return null;
    if (this.persistSticky()) {
      this.presetsService.rememberSteps(steps);
    }
    return steps;
  }

  // ── Initial state: restore the last-used combination ──────────────────────

  private blankEnabled(): Record<PipelineStepType, boolean> {
    return {
      'fix-aspect-ratio': false,
      'normalize-audio': false,
      transcribe: false,
      'align-words': false,
      'ai-analyze': false,
    };
  }

  private defaultConfigs(): Record<PipelineStepType, Record<string, unknown>> {
    const configs = {} as Record<PipelineStepType, Record<string, unknown>>;
    for (const def of this.stepDefs) {
      configs[def.type] = { ...def.defaultConfig };
    }
    return configs;
  }

  private restoreEnabled(): Record<PipelineStepType, boolean> {
    const enabled = this.blankEnabled();
    const last = this.presetsService.lastSteps();
    if (last.length === 0) {
      // Sensible first-run default: the user's daily double.
      enabled.transcribe = true;
      enabled['ai-analyze'] = true;
      return enabled;
    }
    for (const step of last) {
      enabled[step.type] = true;
    }
    return enabled;
  }

  private restoreConfigs(): Record<PipelineStepType, Record<string, unknown>> {
    const configs = this.defaultConfigs();
    for (const step of this.presetsService.lastSteps()) {
      configs[step.type] = { ...configs[step.type], ...step.config };
    }
    return configs;
  }
}
