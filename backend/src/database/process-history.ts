import type Database from 'better-sqlite3';

/**
 * What has been done to one video, for the inspector's Process history: where
 * it came from, when it was transcribed and by which model, whether its words
 * have times (and how they got them), when it was analyzed, by which model and
 * with how many highlights, and whether its audio was normalized and its
 * aspect ratio fixed (those two carry no date: the library only keeps a flag).
 *
 * Read from the rows the steps write, so it says only what the library knows.
 */
export interface ProcessHistory {
  source: { kind: 'downloaded' | 'imported'; at: string | null; url: string | null };
  transcribed: { at: string; model: string | null; language: string | null } | null;
  words: { at: string; source: 'asr' | 'align'; model: string | null; count: number } | null;
  analyzed: { at: string; model: string; provider: string | null; highlights: number } | null;
  audioNormalized: boolean;
  aspectRatioFixed: boolean;
}

interface VideoRow {
  source_url: string | null;
  download_date: string | null;
  added_at: string | null;
  audio_normalized: number | null;
  aspect_ratio_fixed: number | null;
}

/** The video's history, or null when the library has no such video. */
export function readProcessHistory(db: Database.Database, videoId: string): ProcessHistory | null {
  const video = db
    .prepare(`SELECT source_url, download_date, added_at, audio_normalized, aspect_ratio_fixed FROM videos WHERE id = ?`)
    .get(videoId) as VideoRow | undefined;
  if (!video) return null;

  const transcript = db
    .prepare(`SELECT whisper_model, language, transcribed_at FROM transcripts WHERE video_id = ?`)
    .get(videoId) as { whisper_model: string | null; language: string | null; transcribed_at: string } | undefined;

  const words = db
    .prepare(`SELECT source, model, word_count, created_at FROM transcript_words WHERE video_id = ? AND word_count > 0`)
    .get(videoId) as { source: 'asr' | 'align'; model: string | null; word_count: number; created_at: string } | undefined;

  const analysis = db
    .prepare(`SELECT ai_model, ai_provider, analyzed_at FROM analyses WHERE video_id = ?`)
    .get(videoId) as { ai_model: string; ai_provider: string | null; analyzed_at: string } | undefined;

  // Highlights as the library counts them: an accepted verdict, or a legacy row with none.
  const highlights = analysis
    ? (db
        .prepare(`SELECT COUNT(*) AS n FROM analysis_sections WHERE video_id = ? AND (verdict IS NULL OR verdict = 'flag')`)
        .get(videoId) as { n: number }).n
    : 0;

  return {
    source: {
      kind: video.source_url ? 'downloaded' : 'imported',
      at: video.download_date ?? video.added_at ?? null,
      url: video.source_url ?? null,
    },
    transcribed: transcript
      ? { at: transcript.transcribed_at, model: transcript.whisper_model ?? null, language: transcript.language ?? null }
      : null,
    words: words ? { at: words.created_at, source: words.source, model: words.model ?? null, count: words.word_count } : null,
    analyzed: analysis
      ? { at: analysis.analyzed_at, model: analysis.ai_model, provider: analysis.ai_provider ?? null, highlights }
      : null,
    audioNormalized: video.audio_normalized === 1,
    aspectRatioFixed: video.aspect_ratio_fixed === 1,
  };
}
