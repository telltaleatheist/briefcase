import type Database from 'better-sqlite3';

/**
 * What a library row shows beyond the video's own columns: how many
 * highlights it has (the confirmed flags: an accepted verdict, or a legacy
 * row whose null verdict reads as one, as the editor's Confirmed filter
 * counts them) and whether its transcript's words have times.
 *
 * Two grouped reads for the whole library, so the list never asks per video.
 */
export interface LibraryRowStatus {
  highlightCounts: Map<string, number>;
  withWords: Set<string>;
}

export function readLibraryRowStatus(db: Database.Database): LibraryRowStatus {
  const highlightCounts = new Map<string, number>();
  const counted = db
    .prepare(
      `SELECT video_id, COUNT(*) AS n FROM analysis_sections
       WHERE verdict IS NULL OR verdict = 'flag'
       GROUP BY video_id`,
    )
    .all() as { video_id: string; n: number }[];
  for (const row of counted) highlightCounts.set(row.video_id, row.n);

  const withWords = new Set(
    (db.prepare(`SELECT video_id FROM transcript_words WHERE word_count > 0`).all() as { video_id: string }[]).map(
      row => row.video_id,
    ),
  );
  return { highlightCounts, withWords };
}

/** Each video with its `highlight_count` and `has_words` (0 or 1, as the other flags are). */
export function withRowStatus<T extends { id: string }>(
  videos: T[],
  status: LibraryRowStatus,
): (T & { highlight_count: number; has_words: 0 | 1 })[] {
  return videos.map(video => ({
    ...video,
    highlight_count: status.highlightCounts.get(video.id) ?? 0,
    has_words: status.withWords.has(video.id) ? 1 : 0,
  }));
}
