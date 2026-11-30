import type { PipelineStepType } from './stores/pipeline-presets.service';

/** GET /database/videos/:id/process-history (backend database/process-history.ts). */
export interface ProcessHistory {
  source: { kind: 'downloaded' | 'imported'; at: string | null; url: string | null };
  transcribed: { at: string; model: string | null; language: string | null } | null;
  words: { at: string; source: 'asr' | 'align'; model: string | null; count: number } | null;
  analyzed: { at: string; model: string; provider: string | null; highlights: number } | null;
  audioNormalized: boolean;
  aspectRatioFixed: boolean;
}

/** One line of a video's Process history, with the step Redo stages again (none for its source). */
export interface HistoryRow {
  readonly label: string;
  /** "Crucible · qwen3-asr · 2026-11-29": what did it and when, as far as the library knows. */
  readonly detail: string;
  readonly redo: PipelineStepType | null;
}

/** "2026-11-29": the day of an ISO time, or null when it has none. */
function day(at: string | null | undefined): string | null {
  if (!at) return null;
  const match = /^\d{4}-\d{2}-\d{2}/.exec(at);
  return match ? match[0] : null;
}

function joined(parts: readonly (string | null | undefined)[]): string {
  return parts.filter((p): p is string => !!p).join(' · ');
}

/**
 * The steps a video has had, in the order they run, each with what did it and
 * when. Normalizing and fixing the aspect keep no date or settings, so they
 * say only that they were done.
 */
export function historyRows(history: ProcessHistory): HistoryRow[] {
  const rows: HistoryRow[] = [
    {
      label: history.source.kind === 'downloaded' ? 'Downloaded' : 'Imported',
      detail: joined([day(history.source.at)]),
      redo: null,
    },
  ];
  if (history.aspectRatioFixed) rows.push({ label: 'Aspect ratio fixed', detail: '', redo: 'fix-aspect-ratio' });
  if (history.audioNormalized) rows.push({ label: 'Audio normalized', detail: '', redo: 'normalize-audio' });
  if (history.transcribed) {
    rows.push({
      label: 'Transcribed',
      detail: joined([history.transcribed.model, day(history.transcribed.at)]),
      redo: 'transcribe',
    });
  }
  if (history.words) {
    const aligned = history.words.source === 'align';
    rows.push({
      label: aligned ? 'Words aligned' : 'Words timed',
      detail: joined([`${history.words.count.toLocaleString('en-US')} ${history.words.count === 1 ? 'word' : 'words'}`, aligned ? history.words.model : null, day(history.words.at)]),
      // Words from the transcription come again with a new transcription; aligned ones are realigned.
      redo: aligned ? 'align-words' : null,
    });
  }
  if (history.analyzed) {
    const n = history.analyzed.highlights;
    rows.push({
      label: 'Analyzed',
      detail: joined([`${n} ${n === 1 ? 'highlight' : 'highlights'}`, history.analyzed.model, day(history.analyzed.at)]),
      redo: 'ai-analyze',
    });
  }
  return rows;
}
