import { PIPELINE_STEPS, PipelineStepType } from './stores/pipeline-presets.service';

/**
 * The recipe: the steps a video goes through, in the order they run. The
 * same cards everywhere a recipe is chosen (the Add sheet, the inspector, a
 * queued item). These are its pure parts: which steps a host shows, how they
 * are numbered, and the hint beside each.
 */

/** Where a recipe is shown, for which steps it offers. */
export type RecipeHost = 'add' | 'library' | 'queued';

/**
 * The steps a host offers, in run order. Align Words is only for videos
 * transcribed before word timings were kept, so a new download never gets it
 * (its transcription keeps its words), and the library only offers it to a
 * selection that has such a video. `only`, when given, narrows to those steps
 * (one video's inspector shows just the steps it has not had).
 */
export function recipeSteps(host: RecipeHost, opts: { offerAlignWords?: boolean; only?: readonly PipelineStepType[] | null } = {}): PipelineStepType[] {
  return PIPELINE_STEPS.map(s => s.type).filter(type => {
    if (opts.only && !opts.only.includes(type)) return false;
    if (type === 'align-words') return host !== 'add' && opts.offerAlignWords === true;
    return true;
  });
}

/**
 * The number on each card: its place in the recipe, counting from `first`
 * (2 when a Trim card comes first), or "+" where the cards are steps to add
 * to what a video has had.
 */
export function recipeNumbers(steps: readonly PipelineStepType[], numbered: boolean, first = 1): string[] {
  return steps.map((_, i) => (numbered ? String(first + i) : '+'));
}

/**
 * The quiet hint on a step for a selection of `total` videos, `need` of which
 * still need it: "3 of 5 already transcribed", "2 need it", "none need it".
 * Nothing for one video (its inspector only offers steps it needs), nor when
 * every video needs it.
 */
export function recipeHint(type: PipelineStepType, total: number, need: number | undefined): string | null {
  if (need === undefined || total <= 1) return null;
  const done = total - need;
  if (type === 'transcribe') return done > 0 ? `${done} of ${total} already transcribed` : null;
  if (type === 'ai-analyze') return done > 0 ? `${done} of ${total} already analyzed` : null;
  if (need >= total) return null;
  return need === 0 ? 'none need it' : `${need} need it`;
}

/** "16:9 · strip black bars": a fix-aspect step's settings, for its card. */
export function aspectSummary(config: Record<string, unknown>): string {
  const ratio = String(config['targetRatio'] ?? '16:9');
  const label = ratio === 'auto' ? 'Auto' : ratio;
  return config['stripBlackBars'] === true ? `${label} · strip black bars` : label;
}

/** "−14 LUFS": a normalize step's target, with a true minus sign. */
export function loudnessSummary(config: Record<string, unknown>): string {
  const level = Number(config['targetLevel'] ?? -14);
  return `${level < 0 ? '−' : ''}${Math.abs(level)} LUFS`;
}
