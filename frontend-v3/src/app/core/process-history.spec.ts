import { ProcessHistory, historyRows } from './process-history';

const history = (over: Partial<ProcessHistory> = {}): ProcessHistory => ({
  source: { kind: 'downloaded', at: '2026-11-28T10:00:00.000Z', url: 'https://youtube.com/x' },
  transcribed: null,
  words: null,
  analyzed: null,
  audioNormalized: false,
  aspectRatioFixed: false,
  ...over,
});

describe('historyRows', () => {
  it('lists what was done in run order, with the model and the day, and Redo for each step', () => {
    const rows = historyRows(history({
      audioNormalized: true,
      transcribed: { at: '2026-11-29T09:00:00.000Z', model: 'qwen3-asr', language: 'en' },
      words: { at: '2026-11-29T09:30:00.000Z', source: 'align', model: 'aligner-1', count: 1812 },
      analyzed: { at: '2026-11-29T10:00:00.000Z', model: 'qwen3.5-27b', provider: 'local', highlights: 12 },
    }));
    expect(rows).toEqual([
      { label: 'Downloaded', detail: '2026-11-28', redo: null },
      { label: 'Audio normalized', detail: '', redo: 'normalize-audio' },
      { label: 'Transcribed', detail: 'qwen3-asr · 2026-11-29', redo: 'transcribe' },
      { label: 'Words aligned', detail: '1,812 words · aligner-1 · 2026-11-29', redo: 'align-words' },
      { label: 'Analyzed', detail: '12 highlights · qwen3.5-27b · 2026-11-29', redo: 'ai-analyze' },
    ]);
  });

  it('words from the transcription come again with it, so they have no Redo of their own', () => {
    const rows = historyRows(history({
      transcribed: { at: '2026-11-29T09:00:00.000Z', model: null, language: null },
      words: { at: '2026-11-29T09:00:00.000Z', source: 'asr', model: 'qwen3-asr', count: 1 },
    }));
    expect(rows[1]).toEqual({ label: 'Transcribed', detail: '2026-11-29', redo: 'transcribe' });
    expect(rows[2]).toEqual({ label: 'Words timed', detail: '1 word · 2026-11-29', redo: null });
  });

  it('an imported video with nothing done has only its source', () => {
    expect(historyRows(history({ source: { kind: 'imported', at: null, url: null } }))).toEqual([
      { label: 'Imported', detail: '', redo: null },
    ]);
  });
});
