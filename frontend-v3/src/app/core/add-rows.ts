import type { DownloadQuality } from './stores/add-defaults.service';

/**
 * The Add sheet's link rows, as pure parts: which pasted text is links, what a
 * row knows about its video once the info lookup answers (or that it failed),
 * how big a download is likely to be, and what the footer adds up to.
 */

/** What GET /downloader/info answers (backend downloader.service getVideoInfo). */
export interface LinkInfoResponse {
  title?: string;
  uploader?: string;
  duration?: number;
  thumbnail?: string;
  formats?: readonly LinkFormat[];
  isLive?: boolean;
  error?: string;
}

/** The parts of a yt-dlp format the size estimate reads. */
export interface LinkFormat {
  vcodec?: string | null;
  acodec?: string | null;
  height?: number | null;
  width?: number | null;
  filesize?: number | null;
  filesize_approx?: number | null;
  /** Total bitrate, kbit/s. */
  tbr?: number | null;
}

export type LinkMeta =
  | { state: 'loading' }
  | { state: 'failed'; error: string }
  | {
      state: 'ready';
      title: string;
      uploader: string | null;
      durationSeconds: number | null;
      thumbnail: string | null;
      isLive: boolean;
      /** Likely bytes at each quality; a quality missing has no estimate. */
      bytes: Partial<Record<DownloadQuality, number>>;
    };

export interface AddRow {
  readonly id: string;
  readonly url: string;
  readonly site: string;
  readonly meta: LinkMeta;
  /** The row's own quality; null takes the footer's. */
  readonly quality: DownloadQuality | null;
  /** Seconds off the start and the end; null for none. */
  readonly trimStart: number | null;
  readonly trimEnd: number | null;
  readonly trimInvalid: boolean;
  /** A live stream: keep recording until it ends. */
  readonly keepRecording: boolean;
}

/** The links in pasted text, one per line or space-separated, each once. */
export function parseLinks(text: string): string[] {
  const seen = new Set<string>();
  for (const token of text.split(/\s+/)) {
    const url = token.trim();
    if (/^https?:\/\/\S+\.\S+/i.test(url)) seen.add(url);
  }
  return [...seen];
}

/** "youtube.com": the link's site, without www. */
export function siteName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

const CAPS: Record<Exclude<DownloadQuality, 'best'>, number> = { '1080': 1080, '720': 720, '480': 480 };

/** A format's bytes for `seconds`: its size, else its approximate size, else its bitrate times the length. */
function formatBytes(format: LinkFormat, seconds: number | null): number | null {
  if (format.filesize && format.filesize > 0) return format.filesize;
  if (format.filesize_approx && format.filesize_approx > 0) return format.filesize_approx;
  if (format.tbr && format.tbr > 0 && seconds && seconds > 0) return Math.round((format.tbr * 1000 / 8) * seconds);
  return null;
}

/** The short side of the frame: "720p" names it, for vertical video too. */
function shortSide(format: LinkFormat): number | null {
  const { width, height } = format;
  if (height && width) return Math.min(height, width);
  return height ?? null;
}

/**
 * Likely bytes for a download at `quality`, picked the way the downloader
 * picks (backend format-selector.ts): the best video at or under the target,
 * else the best there is, plus the best audio when that video has none. Null
 * when the site gives nothing to estimate from.
 */
export function estimateBytes(formats: readonly LinkFormat[], quality: DownloadQuality, seconds: number | null): number | null {
  const hasVideo = (f: LinkFormat) => !!f.vcodec && f.vcodec !== 'none';
  const hasAudio = (f: LinkFormat) => !!f.acodec && f.acodec !== 'none';
  const videos = formats.filter(f => hasVideo(f) && shortSide(f) !== null && formatBytes(f, seconds) !== null);
  if (videos.length === 0) return null;
  const cap = quality === 'best' ? null : CAPS[quality];
  const under = cap === null ? videos : videos.filter(f => (shortSide(f) ?? 0) <= cap);
  const pool = under.length > 0 ? under : videos;
  const best = pool.reduce((a, b) => {
    const sa = shortSide(a) ?? 0;
    const sb = shortSide(b) ?? 0;
    if (sa !== sb) return sb > sa ? b : a;
    return (formatBytes(b, seconds) ?? 0) > (formatBytes(a, seconds) ?? 0) ? b : a;
  });
  const videoBytes = formatBytes(best, seconds) ?? 0;
  if (hasAudio(best)) return videoBytes;
  const audios = formats.filter(f => hasAudio(f) && !hasVideo(f) && formatBytes(f, seconds) !== null);
  if (audios.length === 0) return null; // the audio's size is unknown, so the total is
  const audio = Math.max(...audios.map(f => formatBytes(f, seconds) ?? 0));
  return videoBytes + audio;
}

/** A row's meta from the info lookup's answer: ready with what it found, or failed with why. */
export function metaFromInfo(response: LinkInfoResponse | null | undefined): LinkMeta {
  if (!response) return { state: 'failed', error: 'No answer from the lookup' };
  if (response.error) return { state: 'failed', error: response.error };
  if (!response.title) return { state: 'failed', error: 'The site gave no title' };
  const seconds = response.duration && response.duration > 0 ? response.duration : null;
  const formats = response.formats ?? [];
  const bytes: Partial<Record<DownloadQuality, number>> = {};
  if (!response.isLive) {
    for (const quality of ['best', '1080', '720', '480'] as DownloadQuality[]) {
      const estimate = estimateBytes(formats, quality, seconds);
      if (estimate !== null) bytes[quality] = estimate;
    }
  }
  return {
    state: 'ready',
    title: response.title,
    uploader: response.uploader && response.uploader !== 'Unknown Uploader' ? response.uploader : null,
    durationSeconds: seconds,
    thumbnail: response.thumbnail || null,
    isLive: response.isLive === true,
    bytes,
  };
}

/** The quality a row downloads at: its own, else the footer's. */
export function rowQuality(row: AddRow, footer: DownloadQuality): DownloadQuality {
  return row.quality ?? footer;
}

/**
 * The footer's count and likely total: the total only when every row has an
 * estimate at its quality (a live stream or a site with no sizes has none, so
 * there is no honest total), and nothing while a row is still being looked up.
 */
export function addTotals(rows: readonly AddRow[], footer: DownloadQuality): { count: number; bytes: number | null; loading: number } {
  let bytes: number | null = rows.length > 0 ? 0 : null;
  let loading = 0;
  for (const row of rows) {
    if (row.meta.state === 'loading') loading++;
    const estimate = row.meta.state === 'ready' ? row.meta.bytes[rowQuality(row, footer)] : undefined;
    bytes = bytes !== null && estimate !== undefined ? bytes + estimate : null;
  }
  return { count: rows.length, bytes: loading > 0 ? null : bytes, loading };
}

/** Why the rows can't be added yet, or null when they can. */
export function addBlockReason(rows: readonly AddRow[]): string | null {
  if (rows.length === 0) return 'Paste a link';
  if (rows.some(r => r.trimInvalid)) return 'Fix the trim: minutes and seconds go up to 59';
  return null;
}
