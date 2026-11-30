/**
 * WORDS FOR A TRANSCRIPT THAT HAS NONE: its SRT's own text placed in time by
 * Crucible's `align` job (Qwen3-ForcedAligner, `qwen3-aligner`).
 *
 * A video transcribed before words were kept (database/transcript-words.ts)
 * has an SRT and no words. The aligner takes known text and short audio
 * (each window at most 300 s, QWEN3_MAX_AUDIO_S on the server, a refusal and
 * never a split) and says where each of its own tokens is heard. So:
 *
 *  1. planAlignWindows: the SRT's cues are gathered into windows of at most
 *     {@link ALIGN_WINDOW_MAX_S} of cue time, cut only between cues (a cue is
 *     never split: its text would have to be cut where nobody knows the words
 *     fall). A single cue longer than that fails by name; it is never split
 *     silently.
 *  2. Each window's audio is cut locally (16 kHz mono FLAC) with
 *     {@link ALIGN_PAD_S} of pad each side, so a word the SRT's cue time
 *     clipped is still heard; all windows go in ONE align job.
 *  3. windowWords: a window's items (seconds from its audio's start) are moved
 *     to the video's time and given the window's punctuated text exactly as an
 *     asr job's words are (alignWordsToText, cueWords), so aligned words and
 *     asr words read the same.
 *  4. alignmentToWords: every window must have placed its text. One failed
 *     window fails the whole run, naming its stretch; no partial words are
 *     stored, since words with holes would snap edits to nothing there.
 */
import type { Alignment, AlignItem } from '@crucible/client';
import { alignWordsToText, cueWords, type TranscriptWord } from './crucible-transcript';
import { hms } from './crucible-transcription.service';

/**
 * The most cue time one window holds. The server refuses audio over 300 s;
 * 240 s leaves the two pads and a long last cue's overrun well inside it, and
 * is still few windows for an hour (15 or so).
 */
export const ALIGN_WINDOW_MAX_S = 240;
/**
 * Audio heard before a window's first cue and after its last. An old SRT's cue
 * times drift by a few hundred milliseconds at their edges; half a second
 * covers that without handing the aligner much of the next window's speech,
 * whose words are not in this window's text.
 */
export const ALIGN_PAD_S = 0.5;

/** One SRT cue, as search/transcript-moments.ts parseSrtSegments reads it. */
export interface AlignCue {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** One window of the run: its cues' stretch, the audio cut for it, and its text. */
export interface AlignWindowPlan {
  /** The window's index in the job (its input is `<index>.flac`). */
  readonly index: number;
  /** The first cue's start and the last cue's end, in the video's time. */
  readonly cueStart: number;
  readonly cueEnd: number;
  /** Where the window's audio is cut from and to, pads included (never before 0). */
  readonly audioStart: number;
  readonly audioEnd: number;
  /** The cues' text, in order, one space between. */
  readonly text: string;
  readonly cues: number;
}

/** The transcript can't be cut into windows the aligner takes. Not retried: the transcript is what it is. */
export class AlignPlanError extends Error {
  readonly code = 'align_cue_too_long';
  constructor(message: string) {
    super(message);
    this.name = 'AlignPlanError';
  }
}

/** The job ran, and a window (or more) came back without its words. Not retried: the server said why. */
export class AlignWindowsFailed extends Error {
  readonly code = 'align_window_failed';
  constructor(readonly stretches: readonly string[], message: string) {
    super(message);
    this.name = 'AlignWindowsFailed';
  }
}

/** `HH:MM:SS to HH:MM:SS`: how a window or a cue is named to the user. */
export function stretchOf(start: number, end: number): string {
  return `${hms(start)} to ${hms(Math.ceil(end))}`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * The cues, in time order, gathered into windows of at most `maxS` from the
 * first cue's start to the last one's end, cut only between cues. A gap in
 * the speech is simply where a window ends when the next cue would take it
 * past `maxS`. Cues without text are left out (nothing to place).
 */
export function planAlignWindows(
  cues: readonly AlignCue[],
  options: { maxS?: number; padS?: number } = {},
): AlignWindowPlan[] {
  const maxS = options.maxS ?? ALIGN_WINDOW_MAX_S;
  const padS = options.padS ?? ALIGN_PAD_S;
  const ordered = cues
    .map((cue, at) => ({ start: cue.start, end: Math.max(cue.start, cue.end), text: oneLine(cue.text), at }))
    .filter((cue) => cue.text !== '')
    .sort((a, b) => a.start - b.start || a.at - b.at);

  const plans: AlignWindowPlan[] = [];
  let open: { start: number; end: number; texts: string[] } | null = null;
  const close = (): void => {
    if (open === null) return;
    plans.push({
      index: plans.length,
      cueStart: open.start,
      cueEnd: open.end,
      audioStart: Math.max(0, open.start - padS),
      audioEnd: open.end + padS,
      text: open.texts.join(' '),
      cues: open.texts.length,
    });
    open = null;
  };
  for (const cue of ordered) {
    if (cue.end - cue.start > maxS) {
      throw new AlignPlanError(
        `The transcript's line at ${stretchOf(cue.start, cue.end)} runs ${Math.round(cue.end - cue.start)} s, longer than the ${maxS} s the aligner is given at a time, and a line is never split. Transcribe the video again to get its words.`,
      );
    }
    if (open !== null && Math.max(open.end, cue.end) - open.start > maxS) close();
    if (open === null) open = { start: cue.start, end: cue.end, texts: [] };
    open.end = Math.max(open.end, cue.end);
    open.texts.push(cue.text);
  }
  close();
  return plans;
}

/**
 * A window's items as words in the video's time, carrying the window's
 * punctuated text (the asr job's own mapping: alignWordsToText matches the
 * aligner's tokens to the text on letters and digits, cueWords folds a token
 * given no text into the next word).
 */
export function windowWords(plan: AlignWindowPlan, items: readonly AlignItem[]): TranscriptWord[] {
  const words = items.map((item) => ({ start: plan.audioStart + item.start, end: plan.audioStart + item.end, word: item.text }));
  return cueWords(alignWordsToText({ start: plan.cueStart, end: plan.cueEnd, text: plan.text, words }));
}

/**
 * Every window's words, in order, as one list for the video; or
 * {@link AlignWindowsFailed} naming each stretch a window failed on (or that
 * came back missing). The windows' audio overlaps by the pads, so a window's
 * first word can be placed inside the stretch the window before also heard;
 * the text is in order, so no word starts before the one before it, and none
 * ends before it starts.
 */
export function alignmentToWords(plans: readonly AlignWindowPlan[], alignment: Alignment, server: string): TranscriptWord[] {
  const results = new Map(alignment.windows.map((w) => [w.index, w]));
  const failed: Array<{ stretch: string; why: string }> = [];
  const perWindow: TranscriptWord[][] = [];
  for (const plan of plans) {
    const result = results.get(plan.index);
    const stretch = stretchOf(plan.cueStart, plan.cueEnd);
    if (result === undefined) {
      failed.push({ stretch, why: 'no result came back for it' });
    } else if (result.items === null) {
      failed.push({ stretch, why: result.error ?? 'it failed without a reason' });
    } else {
      perWindow.push(windowWords(plan, result.items));
    }
  }
  if (failed.length > 0) {
    const named = failed.map((f) => `${f.stretch} (${f.why})`).join('; ');
    throw new AlignWindowsFailed(
      failed.map((f) => f.stretch),
      `Crucible on ${server} could not align the words of ${failed.length === 1 ? 'the stretch' : `${failed.length} stretches`} ${named}. No words were kept.`,
    );
  }
  const out: TranscriptWord[] = [];
  let lastStart = 0;
  for (const word of perWindow.flat()) {
    const start = Math.max(word.start, lastStart);
    out.push({ start, end: Math.max(start, word.end), word: word.word });
    lastStart = start;
  }
  return out;
}
