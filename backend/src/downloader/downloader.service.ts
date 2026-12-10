// Briefcase/backend/src/downloader/downloader.service.ts
import { Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { pathToFileURL } from 'url';
import { DownloadOptions, DownloadResult, HistoryItem } from '../common/interfaces/download.interface';
import { PathService } from '../path/path.service';
import { YtDlpManager } from './yt-dlp-manager';
import { removePartialFiles, stemOfOutputTemplate, stemsFromYtDlpOutput } from './partial-files';
import { SharedConfigService } from '../config/shared-config.service';
import { MediaEventService } from '../media/media-event.service';
import { FilenameDateUtil } from '../common/utils/filename-date.util';
import { UniquePathUtil } from '../common/utils/unique-path.util';
import { DatabaseService } from '../database/database.service';
import {
  ThreadsMedia,
  THREADS_CRAWLER_USER_AGENT,
  extractThreadsMedia,
  parseThreadsPostUrl,
} from './threads-extractor';
import {
  assertLiveWindow,
  buildLiveFormatSelector,
  buildLiveSnapshot,
  withoutTodaysStamp,
} from './live-snapshot';
import { buildFormatSelector, buildMergedFormatSelector } from './format-selector';
import { BrowserCookieProfileService } from './browser-cookie-profile.service';
import { redditImageUrlFromError } from './reddit-image';

/** yt-dlp errors that mean the site wanted a logged-in account. */
const LOGIN_REQUIRED_ERROR = /account authentication is required|login required|log in|logged-in|sign in to confirm|use --cookies/i;

/**
 * Pass on at most one progress event per interval. A live pull reports every
 * fragment, hundreds a second, and each one is a socket message to the
 * renderer; the last (100%) always goes through.
 */
function throttleProgress<T extends { percent: number }>(
  handler: (progress: T) => void,
  intervalMs = 500,
): (progress: T) => void {
  let last = 0;
  return (progress) => {
    const now = Date.now();
    if (progress.percent < 100 && now - last < intervalMs) return;
    last = now;
    handler(progress);
  };
}

@Injectable()
export class DownloaderService implements OnModuleInit {
  private readonly logger = new Logger(DownloaderService.name);
  private downloadHistory: HistoryItem[] = [];
  private historyFilePath: string;
  private activeDownloads: Map<string, YtDlpManager> = new Map();
  // Persistent per-job cancellation flags. Survives across fallback attempts
  // (each attempt spawns a fresh YtDlpManager) so a cancel that lands between
  // attempts still stops the chain instead of spawning the next process.
  private cancelledDownloads: Set<string> = new Set();
  // Every yt-dlp run a download started, so a cancel can find what each one wrote.
  private jobManagers: Map<string, YtDlpManager[]> = new Map();
  // Jobs whose live recording is running, which "Stop recording" may end.
  private recordingDownloads: Set<string> = new Set();

  constructor(
    private readonly pathService: PathService,
    private readonly sharedConfigService: SharedConfigService,
    private readonly eventService: MediaEventService,
    private readonly databaseService: DatabaseService,
    private readonly browserCookieProfile: BrowserCookieProfileService,
  ) {
    // Use user's app data directory instead of process.cwd() to avoid permission issues
    const userDataPath = process.env.APPDATA ||
                        (process.platform === 'darwin' ?
                        path.join(os.homedir(), 'Library', 'Application Support') :
                        path.join(os.homedir(), '.config'));

    this.historyFilePath = path.join(userDataPath, 'briefcase', 'history.json');
    this.ensureDirectoriesExist();
    this.loadDownloadHistory();
  }
    
  private ensureDirectoriesExist(): void {
    const downloadsDir = path.dirname(this.historyFilePath);
    
    if (!fs.existsSync(downloadsDir)) {
      try {
        fs.mkdirSync(downloadsDir, { recursive: true });
        this.logger.log(`Created directory: ${downloadsDir}`);
      } catch (error) {
        this.logger.error(`Failed to create directory: ${(error as Error).message}`);
      }
    }
  }

  onModuleInit() {
    this.logger.log('Downloader service initialized');
  }

  /**
   * Calculate the nearest Sunday for a given date (week folder name)
   * Mon-Wed go back to previous Sunday, Thu-Sat go forward to next Sunday.
   * If today is Sunday, use today.
   * Returns the date in YYYY-MM-DD format
   */
  private getNearestSunday(date: Date = new Date()): string {
    const dayOfWeek = date.getDay(); // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
    const sundayDate = new Date(date);

    if (dayOfWeek === 0) {
      // Already Sunday, use current day
    } else if (dayOfWeek <= 3) {
      // Monday-Wednesday: go back to previous Sunday
      sundayDate.setDate(date.getDate() - dayOfWeek);
    } else {
      // Thursday-Saturday: go forward to next Sunday
      sundayDate.setDate(date.getDate() + (7 - dayOfWeek));
    }

    // Format as YYYY-MM-DD
    const year = sundayDate.getFullYear();
    const month = String(sundayDate.getMonth() + 1).padStart(2, '0');
    const day = String(sundayDate.getDate()).padStart(2, '0');

    this.logger.log(`Week folder: Today is ${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][dayOfWeek]}, using nearest Sunday ${year}-${month}-${day}`);

    return `${year}-${month}-${day}`;
  }

  /**
   * Parse the user's quality selection into a height cap.
   * Returns null for "best available" (absent or 'best'); throws on garbage —
   * a corrupt quality value must fail the download, not silently pick for the user.
   */
  private parseQualityCap(quality?: string): number | null {
    if (!quality || quality === 'best') return null;
    const height = parseInt(quality, 10);
    if (!Number.isFinite(height) || height <= 0) {
      throw new Error(
        `Invalid download quality "${quality}" — expected a height like "720" or "best"`,
      );
    }
    return height;
  }

  /**
   * Format selector for sites without a bespoke branch above.
   *
   * `best` on its own only ever matches a single pre-muxed format. Sites that
   * serve split HLS renditions (video-only + audio-only) — Fox News and the
   * other Akamai/Brightcove news players — publish no muxed format at all, so
   * `best` failed outright with "Requested format is not available". Select
   * video+audio and merge, falling back to a muxed format for the sites that
   * only offer one. A quality is a target: see buildMergedFormatSelector.
   */
  private buildGenericFormatSelector(quality?: string): string {
    return buildMergedFormatSelector(this.parseQualityCap(quality));
  }

  /**
   * Configure YouTube download with multiple fallback client methods
   * Tries: default (yt-dlp's choice) -> android -> ios -> mweb -> web
   */
  private configureYouTubeDownload(ytDlpManager: YtDlpManager, options: DownloadOptions, clientType: string = 'default'): void {
    this.logger.log(`Configuring YouTube download with client: ${clientType}`);

    // Use QuickTime-compatible format (mp4 with avc1 video codec), aiming for
    // the user's quality (short side, so Shorts work) and taking the best
    // available when nothing is that small.
    const cap = this.parseQualityCap(options.quality);
    const format = buildFormatSelector(cap, {
      video: 'bestvideo[ext=mp4][vcodec^=avc1]',
      audio: 'bestaudio[ext=m4a]',
      muxed: ['best[ext=mp4]', 'best'],
    });
    ytDlpManager.addOption('--format', format);
    this.logger.log(cap === null ? 'YouTube format: best available' : `YouTube format: aiming for ${cap}p`);

    // Set the player client based on type
    switch (clientType) {
      case 'android':
        // Android client - works without cookies for most videos
        ytDlpManager.addOption('--extractor-args', 'youtube:player_client=android');
        this.logger.log('Using Android client (no cookies required)');
        break;

      case 'ios':
        // iOS client - another alternative that often works
        ytDlpManager.addOption('--extractor-args', 'youtube:player_client=ios');
        this.logger.log('Using iOS client');
        break;

      case 'mweb':
        // Mobile web client - lightweight fallback
        ytDlpManager.addOption('--extractor-args', 'youtube:player_client=mweb');
        this.logger.log('Using mobile web client');
        break;

      case 'web':
        // Standard web client
        ytDlpManager.addOption('--extractor-args', 'youtube:player_client=web');
        this.logger.log('Using web client');
        break;

      case 'default':
        // No client override - use yt-dlp default behavior
        this.logger.log('Using yt-dlp default client');
        break;

      default:
        // Fallback to android if unknown type
        ytDlpManager.addOption('--extractor-args', 'youtube:player_client=android');
        this.logger.log('Unknown client type, defaulting to Android');
    }
  }

  /**
   * Transform ABC News story URLs to video feed URLs
   */
  private async transformAbcNewsUrl(url: string): Promise<string> {
    // Check if this is an ABC News story URL
    const abcStoryMatch = url.match(/abcnews\.go\.com\/[^\/]+\/[^\/]+\/story\?id=(\d+)/);

    if (!abcStoryMatch) {
      // Not an ABC News story URL, return as-is
      return url;
    }

    const storyId = abcStoryMatch[1];
    this.logger.log(`Detected ABC News story URL with ID: ${storyId}`);

    try {
      // Fetch the story page to extract the video ID
      const https = require('https');
      const pageContent = await new Promise<string>((resolve, reject) => {
        https.get(url, (response: any) => {
          let data = '';
          response.on('data', (chunk: any) => data += chunk);
          response.on('end', () => resolve(data));
          response.on('error', reject);
        }).on('error', reject);
      });

      // Look for video ID in the page content
      // ABC News embeds video IDs in their "video" object
      const videoIdMatch = pageContent.match(/"video"[^}]*"id":"(\d{9})"/);

      if (videoIdMatch) {
        const videoId = videoIdMatch[1];
        const videoFeedUrl = `https://abcnews.go.com/video/itemfeed?id=${videoId}`;
        this.logger.log(`Transformed ABC News URL from story ${storyId} to video feed: ${videoFeedUrl} (video ID: ${videoId})`);
        return videoFeedUrl;
      }

      this.logger.warn(`Could not find video ID in ABC News story ${storyId}, trying original URL`);
      return url;

    } catch (error) {
      this.logger.warn(`Failed to transform ABC News URL: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return url;
    }
  }

  /**
   * Fetch a page's HTML content, following redirects (up to 5 hops).
   *
   * headerOverrides is merged over the default browser headers and CARRIED
   * ACROSS redirect hops — threads.net 301-redirects to threads.com, and a
   * Threads fetch that lost its crawler User-Agent on the hop would land on the
   * empty JavaScript shell instead of the server-rendered post.
   */
  private async fetchPageContent(
    url: string,
    maxRedirects = 5,
    headerOverrides?: Record<string, string>,
  ): Promise<string> {
    const httpModule = url.startsWith('https') ? require('https') : require('http');

    return new Promise((resolve, reject) => {
      httpModule.get(url, { headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        ...headerOverrides,
      } }, (response: any) => {
        // Follow redirects
        if ((response.statusCode === 301 || response.statusCode === 302 || response.statusCode === 303) && response.headers.location) {
          if (maxRedirects <= 0) {
            reject(new Error('Too many redirects'));
            return;
          }
          this.fetchPageContent(response.headers.location, maxRedirects - 1, headerOverrides)
            .then(resolve)
            .catch(reject);
          return;
        }

        let data = '';
        response.on('data', (chunk: any) => data += chunk);
        response.on('end', () => resolve(data));
        response.on('error', reject);
      }).on('error', reject);
    });
  }

  /**
   * Extract m3u8 (HLS) stream URL from a page's HTML/JSON content.
   * Used as a fallback when yt-dlp's extractor fails to find video formats.
   * Works for sites like Subsplash, Resi, and other HLS-based streaming platforms.
   */
  private async extractM3u8FromPage(url: string): Promise<string | null> {
    try {
      this.logger.log(`Fetching page content to extract m3u8 URL from: ${url}`);
      const pageContent = await this.fetchPageContent(url);

      // Look for m3u8 URLs in the page content (HTML, inline JSON, script tags, etc.)
      // Match full URLs containing .m3u8 (with optional query params)
      const m3u8Regex = /https?:\/\/[^\s"'<>\\]+\.m3u8(?:\?[^\s"'<>\\]*)*/gi;
      const matches = pageContent.match(m3u8Regex);

      if (matches && matches.length > 0) {
        // Clean up: unescape any JSON-encoded URLs (backslash-escaped slashes)
        const cleaned = matches[0].replace(/\\\//g, '/');
        this.logger.log(`Extracted m3u8 URL from page: ${cleaned}`);
        return cleaned;
      }

      // Also check for m3u8 in JSON data attributes or escaped content
      const escapedM3u8Regex = /https?:\\\/\\\/[^\s"'<>]+\.m3u8(?:\\?[^\s"'<>]*)*/gi;
      const escapedMatches = pageContent.match(escapedM3u8Regex);

      if (escapedMatches && escapedMatches.length > 0) {
        const cleaned = escapedMatches[0].replace(/\\\//g, '/');
        this.logger.log(`Extracted m3u8 URL from escaped content: ${cleaned}`);
        return cleaned;
      }

      this.logger.warn('No m3u8 URL found in page content');
      return null;
    } catch (error) {
      this.logger.error(`Failed to extract m3u8 from page: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return null;
    }
  }

  /**
   * Does a yt-dlp failure look like Vimeo refusing anonymous access?
   *
   * Vimeo has repeatedly changed how it gates its public API, and each change
   * surfaces as a different yt-dlp error:
   *   - "web client only works when logged-in" (yt-dlp >= 2026.08, ios/macos
   *     clients removed; the web client needs account cookies)
   *   - "HTTP Error 401" while fetching the "macos OAuth token" / "macos API
   *     JSON" (older yt-dlp, after Vimeo revoked that OAuth client — Sep 2026)
   *   - "HTTP Error 403" (embed-only videos that need a referer)
   *   - "Requested format is not available" with Vimeo context
   * All of them are recoverable by retrying through the player.vimeo.com embed
   * URL with a referer, which is what the callers do when this returns true.
   * The message is the tail of yt-dlp's stderr, so with --verbose it may be
   * the Python traceback (which still names vimeo.py) rather than the ERROR line.
   */
  private isVimeoAccessError(errorMsg: string, url: string): boolean {
    if (errorMsg.includes('web client only works when logged-in') || errorMsg.includes('HTTP Error 403')) {
      return true;
    }
    const vimeoContext = errorMsg.toLowerCase().includes('vimeo') || url.includes('vimeo.com');
    if (!vimeoContext) {
      return false;
    }
    return errorMsg.includes('HTTP Error 401')
      || errorMsg.includes('OAuth token')
      || errorMsg.includes('API JSON')
      || errorMsg.includes('Requested format');
  }

  /**
   * Parse a direct Vimeo video page URL (vimeo.com/ID, vimeo.com/ID/UNLISTEDHASH,
   * vimeo.com/video/ID, optionally with ?h=HASH). Returns null for anything
   * else — player embeds, channels, showcases, non-Vimeo pages.
   */
  private parseDirectVimeoUrl(url: string): { id: string; hash?: string } | null {
    const m = url.match(/^https?:\/\/(?:www\.)?vimeo\.com\/(?:video\/)?(\d+)(?:\/([a-f0-9]{6,}))?(?:[/?#]|$)/i);
    if (!m) {
      return null;
    }
    const hash = m[2] || url.match(/[?&]h=([a-f0-9]+)/i)?.[1];
    return hash ? { id: m[1], hash } : { id: m[1] };
  }

  /**
   * Extract Vimeo embed/player URL from a page's HTML content.
   * Used when yt-dlp fails to access a Vimeo video embedded on another site,
   * and when Vimeo itself refuses anonymous access to a vimeo.com/ID page —
   * the player URL (with hash token) + referer header works in both cases.
   *
   * For a direct vimeo.com/ID URL the page is still scraped first, because the
   * page carries the `h=` token unlisted videos need; matches are restricted
   * to that ID so a related-video link can't hijack the download. If the
   * scrape fails or finds nothing, the player URL is synthesised from the ID.
   */
  private async extractVimeoEmbedUrl(pageUrl: string): Promise<{ playerUrl: string; referer: string } | null> {
    const direct = this.parseDirectVimeoUrl(pageUrl);
    const matchesDirectId = (candidate: string): boolean =>
      !direct || new RegExp(`vimeo\\.com\\/(?:video\\/)?${direct.id}(?:[/?#"']|$)`, 'i').test(candidate);

    try {
      this.logger.log(`Fetching page to extract Vimeo embed URL from: ${pageUrl}`);
      const pageContent = await this.fetchPageContent(pageUrl);

      // Look for Vimeo player iframe embeds: player.vimeo.com/video/ID?h=HASH...
      const iframeRegex = /(?:src|href)=["']?(https?:\/\/player\.vimeo\.com\/video\/\d+[^"'\s>]*)/gi;
      const iframeMatches = [...pageContent.matchAll(iframeRegex)].filter(m => matchesDirectId(m[1]));

      if (iframeMatches.length > 0) {
        const playerUrl = iframeMatches[0][1].replace(/&amp;/g, '&');
        this.logger.log(`Found Vimeo player embed URL: ${playerUrl}`);
        return { playerUrl, referer: pageUrl };
      }

      // Also look for Vimeo video URLs in data attributes, JSON config, or script tags
      const vimeoUrlRegex = /["'](https?:\/\/(?:player\.)?vimeo\.com\/(?:video\/)?\d+(?:\?[^"'\s]*)?)["']/gi;
      const urlMatches = [...pageContent.matchAll(vimeoUrlRegex)].filter(m => matchesDirectId(m[1]));

      if (urlMatches.length > 0) {
        let playerUrl = urlMatches[0][1].replace(/&amp;/g, '&');
        // Ensure it's a player URL
        if (!playerUrl.includes('player.vimeo.com')) {
          const videoIdMatch = playerUrl.match(/vimeo\.com\/(\d+)/);
          if (videoIdMatch) {
            // Extract hash parameter if present in any matched URL
            const hashMatch = pageContent.match(new RegExp(`vimeo\\.com\\/(?:video\\/)?${videoIdMatch[1]}\\?h=([a-f0-9]+)`, 'i'));
            playerUrl = hashMatch
              ? `https://player.vimeo.com/video/${videoIdMatch[1]}?h=${hashMatch[1]}`
              : `https://player.vimeo.com/video/${videoIdMatch[1]}`;
          }
        }
        this.logger.log(`Constructed Vimeo player URL: ${playerUrl}`);
        return { playerUrl, referer: pageUrl };
      }

      this.logger.warn('No Vimeo embed URL found in page content');
    } catch (error) {
      this.logger.error(`Failed to extract Vimeo embed URL: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }

    if (direct) {
      const playerUrl = `https://player.vimeo.com/video/${direct.id}${direct.hash ? `?h=${direct.hash}` : ''}`;
      this.logger.log(`Direct Vimeo URL — synthesised player URL: ${playerUrl}`);
      return { playerUrl, referer: pageUrl };
    }
    return null;
  }

  /**
   * Conservative variant of extractVimeoEmbedUrl() used ONLY for PRE-download
   * detection (before yt-dlp has even tried the original URL).
   *
   * The permissive extractVimeoEmbedUrl() matches ANY player.vimeo.com or
   * vimeo.com/ID string anywhere on the page (sidebars, related videos, JSON
   * blobs, comments). Using it pre-emptively could hijack the download to the
   * WRONG video (Bug 18). This variant only reports an embed when it is
   * unambiguously the page's PRIMARY media:
   *   - it appears as a real <iframe src="player.vimeo.com/video/ID"> (not a
   *     stray reference in JSON/comments/related links), and
   *   - exactly ONE distinct Vimeo video is embedded that way (more than one
   *     means we cannot tell which is primary, so we refuse to guess).
   *
   * When this returns null the original URL is downloaded unchanged; yt-dlp's
   * own extractor plus the existing post-failure Vimeo embed fallback still
   * handle legitimately-embedded single videos, so we don't regress real
   * primary-embed downloads.
   *
   * LIMITATION: "primary" is approximated by iframe uniqueness, not DOM
   * position; a lone player iframe that is genuinely secondary content would
   * still be substituted. In practice a single player iframe is the main media.
   */
  private async extractPrimaryVimeoEmbedUrl(pageUrl: string): Promise<{ playerUrl: string; referer: string } | null> {
    try {
      const pageContent = await this.fetchPageContent(pageUrl);

      // Only trust actual player iframes, not bare vimeo URLs elsewhere on the page.
      const iframeRegex = /<iframe[^>]*\bsrc=["']?(https?:\/\/player\.vimeo\.com\/video\/(\d+)[^"'\s>]*)/gi;
      const matches = [...pageContent.matchAll(iframeRegex)];
      if (matches.length === 0) {
        return null;
      }

      // Ambiguous when more than one distinct video is embedded — don't guess.
      const distinctIds = new Set(matches.map(m => m[2]));
      if (distinctIds.size !== 1) {
        this.logger.warn(
          `Vimeo pre-detection: ${distinctIds.size} distinct player embeds on ${pageUrl}; ` +
          `not substituting the download target (ambiguous which is primary)`,
        );
        return null;
      }

      const playerUrl = matches[0][1].replace(/&amp;/g, '&');
      this.logger.log(`Vimeo pre-detection: single primary player embed found: ${playerUrl}`);
      return { playerUrl, referer: pageUrl };
    } catch (error) {
      this.logger.error(`Failed to extract primary Vimeo embed URL: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return null;
    }
  }

  /**
   * Create a yt-dlp manager configured for Vimeo embed downloads.
   * Uses the player URL with referer for authentication.
   */
  private createVimeoEmbedManager(
    playerUrl: string,
    referer: string,
    outputTemplate: string,
    quality: string | undefined,
    cookiesFromBrowser: string | null,
  ): YtDlpManager {
    const manager = new YtDlpManager();
    manager.input(playerUrl).output(outputTemplate);

    const ffmpegPath = this.sharedConfigService.getFfmpegPath();
    if (ffmpegPath) {
      manager.addOption('--ffmpeg-location', ffmpegPath);
    }

    manager.addOption('--verbose')
           .addOption('--no-check-certificates')
           .addOption('--no-playlist')
           .addOption('--playlist-items', '1')
           .addOption('--force-overwrites')
           .addOption('--referer', referer)
           .addOption('--merge-output-format', 'mp4');
    if (cookiesFromBrowser) {
      manager.addOption('--cookies-from-browser', cookiesFromBrowser);
    }

    // Vimeo serves separate HLS video-only + audio-only streams,
    // so we must use bestvideo+bestaudio to merge them with ffmpeg.
    manager.addOption('--format', buildMergedFormatSelector(this.parseQualityCap(quality)));

    return manager;
  }

  /**
   * Main method to download a video from a URL with automatic retry on different clients
   */
  async downloadVideo(options: DownloadOptions, jobId?: string): Promise<DownloadResult> {
    // Clear any stale cancellation flag from a previous use of this jobId.
    if (jobId) {
      this.cancelledDownloads.delete(jobId);
    }
    // Where yt-dlp writes; a cancel clears out what it left there (see finally).
    let outputTemplate: string | undefined;
    try {
      // Transform ABC News URLs if needed
      options.url = await this.transformAbcNewsUrl(options.url);

      // Pre-detect Vimeo embeds on non-Vimeo pages so the Vimeo-specific handler
      // is used. Use the CONSERVATIVE detector (single, unambiguous primary
      // player iframe) so we don't hijack the download to an unrelated embed in a
      // sidebar/related/comment section (Bug 18).
      // NOTE: when a primary embed IS found we still overwrite options.url so the
      // dedup lookup, download and history all key off the same (player) URL — a
      // documented limitation, but consistent for a given page since detection is
      // now deterministic.
      // Threads is excluded outright: its own handler owns the URL, and a Threads
      // post carrying a Vimeo link preview would otherwise have options.url
      // REPLACED by the embed here, breaking the Threads download entirely. It
      // also saves a pointless fetch of the empty JS shell before every one.
      if (!options.url.includes('vimeo.com') && !parseThreadsPostUrl(options.url)) {
        try {
          const embedInfo = await this.extractPrimaryVimeoEmbedUrl(options.url);
          if (embedInfo) {
            this.logger.log(`Detected primary Vimeo embed on page: ${options.url} → ${embedInfo.playerUrl}`);
            options.url = embedInfo.playerUrl;
            options.referer = embedInfo.referer;
          }
        } catch (err) {
          this.logger.warn(`Vimeo embed pre-detection failed (non-fatal): ${err instanceof Error ? err.message : err}`);
        }
      }

      this.logger.log(`Starting download for URL: ${options.url}`);

      // Check if video already exists in database
      const existingVideo = this.databaseService.findVideoByUrl(options.url);
      if (existingVideo) {
        const reason = `Video already exists in library: "${existingVideo.filename}"`;
        this.logger.log(`Skipping download - ${reason}`);
        this.eventService.emitDownloadSkipped(options.url, reason, existingVideo.id, jobId);

        return {
          success: false,
          outputFile: existingVideo.current_path,
          url: options.url,
          skipped: true,
          reason,
          existingVideoId: existingVideo.id
        };
      }

      // Capture start time BEFORE starting download
      const downloadStartTime = Date.now();

      // Non-fatal degradations surfaced to the caller on the result.
      const downloadWarnings: string[] = [];

      // Extract upload date and live status for filename formatting and download path
      let uploadDate: string | undefined;
      let isLive = false;
      let liveTitle: string | undefined;
      // A Reddit image post (getVideoInfo reads it from yt-dlp's answer).
      let redditImage: { url: string; title: string } | undefined;
      try {
        const videoInfo = await this.getVideoInfo(options.url, jobId);
        if (videoInfo && videoInfo.redditImageUrl) {
          redditImage = { url: videoInfo.redditImageUrl, title: videoInfo.title };
        }
        if (videoInfo && videoInfo.uploadDate) {
          // uploadDate from getVideoInfo() is already formatted as YYYY-MM-DD
          uploadDate = videoInfo.uploadDate;
          this.logger.log(`Extracted upload date for filename: ${uploadDate}`);
        }
        if (videoInfo && videoInfo.isLive) {
          isLive = true;
          liveTitle = videoInfo.title;
          this.logger.log(`Detected live stream for URL: ${options.url}`);
        }
        if (videoInfo) {
          this.logger.log(`Video info: isLive=${videoInfo.isLive}, title="${videoInfo.title}"`);
        }
      } catch (error) {
        // A cancel that landed during the metadata fetch must abort the whole
        // download, not be swallowed as a missing-upload-date warning.
        if (this.isDownloadCancelled(jobId) || (error instanceof Error && error.message.includes('cancelled'))) {
          throw error instanceof Error ? error : new Error('Download was cancelled');
        }
        const message = `Upload date unavailable for ${options.url} (${error instanceof Error ? error.message : 'Unknown error'}) — the video will be grouped by download date instead of upload date`;
        this.logger.warn(message);
        downloadWarnings.push(message);
      }

      // Live streams other than YouTube are pulled from a frozen playlist, or
      // recorded on from their oldest kept segment when the user asked for that.
      const isYouTubeUrl = options.url.includes('youtube.com') || options.url.includes('youtu.be');
      const liveElsewhere = isLive && !isYouTubeUrl;
      const keepRecording = isLive && options.keepRecordingLive === true;
      if (liveElsewhere) {
        // A permanent live room reports the day the room was created as its upload
        // date (Rumble), so the broadcast being pulled is dated today.
        uploadDate = this.getLocalDateString();
      }
      // The snapshot's input is a local file, so yt-dlp can't supply the real title.
      // The date prefix already says the day, so a stamp of today in the title goes.
      const liveName = options.displayName || liveTitle;
      const displayName = liveElsewhere && liveName && uploadDate
        ? withoutTodaysStamp(liveName, uploadDate)
        : options.displayName;

      // Emit download-started event
      this.eventService.emitDownloadStarted(options.url, jobId);

      // Get the base download folder
      const baseDownloadFolder = this.pathService.getSafePath(options.outputDir);

      // Add date-based subfolder (nearest Sunday = week folder)
      const dateFolderName = this.getNearestSunday();
      const downloadFolder = path.join(baseDownloadFolder, dateFolderName);

      this.logger.log(`Using download directory: ${downloadFolder} (base: ${baseDownloadFolder}, date: ${dateFolderName})`);

      if (!this.pathService.ensurePathExists(downloadFolder)) {
        const error = `Cannot create or access download directory: ${downloadFolder}`;
        this.eventService.emitDownloadFailed(options.url, error, jobId);
        throw new Error(error);
      }
      
      // Threads has no yt-dlp extractor, so this is not a fast path with a
      // fallback behind it — it is the only route, and its errors are final.
      // The page is re-scraped here (getVideoInfo already read it for metadata)
      // because the CDN URL is signed with short-lived oh=/oe= params and must be
      // fetched immediately before the transfer.
      const threadsPost = parseThreadsPostUrl(options.url);
      if (threadsPost) {
        this.logger.log(`Detected Threads post URL: @${threadsPost.username}/${threadsPost.code}`);
        const media = await this.fetchThreadsMedia(options.url, threadsPost.code);
        return await this.downloadThreadsVideo(options.url, media, downloadFolder, uploadDate, jobId);
      }

      // yt-dlp has nothing to download for a Reddit image post; fetch the image itself.
      if (redditImage) {
        this.logger.log(`Reddit image post: downloading ${redditImage.url}`);
        const result = await this.downloadRedditImage(redditImage.url, options.displayName || redditImage.title, downloadFolder, jobId);
        return { ...result, isImage: true };
      }

      // Check if this is a direct Twitter image URL (pbs.twimg.com)
      if (options.url.includes('pbs.twimg.com') || options.url.includes('twimg.com/media/')) {
        this.logger.log('Detected direct Twitter image URL');
        // Extract a title from the URL or use a default
        const mediaId = options.url.match(/\/media\/([^?]+)/)?.[1] || 'twitter-image';
        const title = options.displayName || `Twitter Image ${mediaId}`;

        const result = await this.downloadTwitterImage(options.url, title, downloadFolder, jobId);
        return { ...result, isImage: true };
      }

      // Check if this is a Twitter/X tweet with /photo/ - handle differently
      if ((options.url.includes('twitter.com') || options.url.includes('x.com')) && options.url.includes('/photo/')) {
        try {
          const info = await this.getTwitterImageInfo(options.url);
          if (info && info.imageUrl) {
            // It's an image post, download the image directly
            const result = await this.downloadTwitterImage(info.imageUrl, info.title, downloadFolder, jobId);

            // Add a flag to indicate this is an image
            return { ...result, isImage: true };
          }
        } catch (error) {
          const errorMessage = error instanceof Error ? (error as Error).message : 'Unknown error';
          this.logger.warn(`Failed to get Twitter image info: ${errorMessage}`);
          this.logger.warn(`Twitter image posts require the tweet URL, not the direct image URL`);
          this.logger.warn(`Example: https://x.com/user/status/123... instead of https://pbs.twimg.com/...`);
          // Continue with regular download attempt (will likely fail)
        }
      }
      
      // Configure output template
      // Use displayName from metadata if available, otherwise fall back to yt-dlp title
      // Format: YYYY-MM-DD Title.ext
      if (displayName) {
        // Sanitize displayName - NEVER allow URLs or paths as filenames!
        let sanitizedName = displayName;

        // Check if it looks like a URL and reject it
        if (sanitizedName.includes('://') || sanitizedName.includes('www.')) {
          this.logger.error(`❌ BUG DETECTED: URL passed as displayName: ${sanitizedName}`);
          this.logger.error(`This should NEVER happen - caller should sanitize before passing to downloader`);
          this.logger.error(`URL: ${options.url}`);
          const crypto = require('crypto');
          const hash = crypto.createHash('md5').update(options.url + Date.now()).digest('hex').substring(0, 12);
          sanitizedName = `download-${hash}`;
          this.logger.error(`Using emergency fallback filename: ${sanitizedName}`);
        }

        // Use comprehensive filename sanitizer (handles emojis, unicode, platform issues)
        sanitizedName = FilenameDateUtil.sanitizeFilename(sanitizedName);

        // Prepend upload date if available
        const displayNameWithDate = uploadDate
          ? `${uploadDate} ${sanitizedName}`
          : sanitizedName;
        // Resolve to a non-colliding base name BEFORE the download starts so yt-dlp
        // (whose extension we can't know yet) never writes over a DIFFERENT video
        // already present with the same date + title. Data-loss guard for Bug 4.
        const uniqueDisplayName = UniquePathUtil.resolveUniqueBaseName(downloadFolder, displayNameWithDate);
        outputTemplate = path.join(downloadFolder, `${uniqueDisplayName}.%(ext)s`);
        this.logger.log(`Using sanitized displayName for output: ${uniqueDisplayName}`);
      } else {
        // Fallback to yt-dlp's dynamic title extraction.
        // Prefer yt-dlp's upload_date metadata for the prefix here. If it's missing, the prefix
        // is left off at this stage and processOutputFilename() fills in the download date as a
        // fallback after the download completes.
        // Format: "YYYY-MM-DD Title.ext" if upload_date exists, or "Title.ext" if not
        // Using yt-dlp's conditional: %(field&if_true|if_false)s
        const datePrefix = `%(upload_date&%(upload_date>%Y-%m-%d )s|)s`;
        const maxTitleLength = 200; // Conservative limit to stay under 255 total
        outputTemplate = path.join(downloadFolder, `${datePrefix}%(title.200)s.%(ext)s`);
        this.logger.log(`Using yt-dlp title extraction for output template (download-date fallback applied post-download)`);
      }
      
      // The browser profile whose site logins go with this download (null: cookies turned off).
      const cookiesFromBrowser = this.cookiesFromBrowser(options);

      // Create ytDlpManager instance
      const ytDlpManager = new YtDlpManager();
      
      // Configure download
      ytDlpManager.input(options.url).output(outputTemplate);
      
      const ffmpegPath = this.sharedConfigService.getFfmpegPath();
      if (ffmpegPath) {
        ytDlpManager.addOption('--ffmpeg-location', ffmpegPath);
        this.logger.log(`Set FFmpeg location for yt-dlp: ${ffmpegPath}`);
      }
  
      // Add common options
      // NOTE: '--force-overwrites' intentionally omitted. It forced yt-dlp to clobber a
      // pre-existing complete file with the same name (data loss, Bug 4). Resume/continue
      // of partial downloads relies on '.part' files + '--continue', NOT force-overwrites,
      // so removing it does not affect retries. The output template is separately resolved
      // to a unique path above so distinct videos never target the same filename.
      ytDlpManager.addOption('--verbose')
                  .addOption('--no-check-certificates')
                  .addOption('--no-playlist')
                  .addOption('--playlist-items', '1');  // Only download first video if multiple found
      
      if (options.convertToMp4) {
        ytDlpManager.addOption('--merge-output-format', 'mp4');
      }

      // Configure format options based on source
      if (options.url.includes('reddit.com')) {
        // For Reddit, don't specify any format - let yt-dlp choose the best available format.
        // Reddit refuses anonymous requests ("Account authentication is required"), so the
        // chosen profile's login goes with it.
        if (cookiesFromBrowser) {
          ytDlpManager.addOption('--cookies-from-browser', cookiesFromBrowser);
          this.logger.log(`Using cookies from ${cookiesFromBrowser} for Reddit authentication`);
        }
      } else if (options.url.includes('youtube.com') || options.url.includes('youtu.be')) {
        // YouTube-specific configuration with fallback methods
        this.configureYouTubeDownload(ytDlpManager, options);
      } else if (options.url.includes('rumble.com')) {
        // Rumble-specific configuration: Use HLS formats to avoid .tar extension issues
        // Map quality to HLS format codes based on Rumble's format naming.
        // Absent/'best' means best available — it must NOT be capped at 720
        // (fallback audit: '|| 720' silently downgraded "Best available").
        let formatSelector: string;
        const rumbleCap = this.parseQualityCap(options.quality);

        if (rumbleCap === null) {
          // Best available: highest HLS rung first
          formatSelector = 'hls-4108/hls-2138/hls-1057/hls-681';
        } else if (rumbleCap <= 360) {
          // 360p or lower: use hls-222 (360p low bitrate) or hls-681 (360p high bitrate)
          formatSelector = 'hls-681/hls-222';
        } else if (rumbleCap <= 480) {
          // 480p: use hls-1057
          formatSelector = 'hls-1057/hls-681/hls-222';
        } else if (rumbleCap <= 720) {
          // 720p: use hls-2138
          formatSelector = 'hls-2138/hls-1057/hls-681';
        } else {
          // 1080p or higher: use hls-4108
          formatSelector = 'hls-4108/hls-2138/hls-1057';
        }

        // Add audio track and merge
        ytDlpManager.addOption('--format', `${formatSelector}+audio-192p/best`);
        ytDlpManager.addOption('--merge-output-format', 'mp4');

        if (cookiesFromBrowser) {
          ytDlpManager.addOption('--cookies-from-browser', cookiesFromBrowser);
        }
      } else if (options.url.includes('vimeo.com') || options.url.includes('player.vimeo.com')) {
        // Vimeo-specific configuration — Vimeo serves separate HLS video + audio streams.
        ytDlpManager.addOption('--format', buildMergedFormatSelector(this.parseQualityCap(options.quality)));
        ytDlpManager.addOption('--merge-output-format', 'mp4');

        // Add referer if this is an embed URL (player.vimeo.com)
        if (options.referer) {
          ytDlpManager.addOption('--referer', options.referer);
          this.logger.log(`Using referer for Vimeo embed: ${options.referer}`);
        } else {
          // No referer — the browser login authenticates instead
          if (cookiesFromBrowser) {
            ytDlpManager.addOption('--cookies-from-browser', cookiesFromBrowser);
            this.logger.log(`Using cookies from ${cookiesFromBrowser} for Vimeo authentication`);
          }
        }
      } else {
        // For other sites, use standard format selection (see the helper for
        // why this is not a bare `best`).
        ytDlpManager.addOption('--format', this.buildGenericFormatSelector(options.quality));
        ytDlpManager.addOption('--merge-output-format', 'mp4');
        // Note: Cookies only used for YouTube - other sites work better without them
      }
      
      let outputFile: string | null = null;
      
      // Store the download manager for potential cancellation
      if (jobId) {
        this.trackDownload(jobId, ytDlpManager);
      }
      
      // Set up progress tracking
      ytDlpManager.on('progress', (progress) => {
        const elapsedMs = Date.now() - downloadStartTime;
        this.eventService.emitDownloadProgress(
          progress.percent,
          'Downloading',
          jobId,
          {
            speed: progress.downloadSpeed,
            eta: progress.eta,
            elapsedMs,
            totalSize: progress.totalSize,
            downloadedBytes: progress.downloadedBytes
          }
        );
      });
      
      try {
        // Bail out if the job was cancelled during the pre-download metadata
        // fetch, before any manager was registered for abort.
        if (this.isDownloadCancelled(jobId)) {
          throw new Error('Download was cancelled');
        }

        // For live YouTube streams, try livestream download path first (auto-stop at live edge)
        // If it fails (e.g., stream ended), fall through to regular YouTube download
        if (isLive && (options.url.includes('youtube.com') || options.url.includes('youtu.be'))) {
          try {
            this.logger.log('Using livestream download path (--live-from-start with auto-stop)');

            const livestreamManager = new YtDlpManager();
            livestreamManager.input(options.url).output(outputTemplate);

            const ffmpegPath = this.sharedConfigService.getFfmpegPath();
            if (ffmpegPath) {
              livestreamManager.addOption('--ffmpeg-location', ffmpegPath);
            }

            livestreamManager.addOption('--verbose')
                             .addOption('--no-check-certificates')
                             .addOption('--no-playlist')
                             .addOption('--force-overwrites')
                             .addOption('--concurrent-fragments', '10');

            if (options.convertToMp4) {
              livestreamManager.addOption('--merge-output-format', 'mp4');
            }

            // Use best available format for livestreams
            livestreamManager.addOption('--format', 'bestvideo[ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/best[ext=mp4]/best');

            // Update active downloads reference
            if (jobId) {
              this.trackDownload(jobId, livestreamManager);
            }

            // Set up progress tracking
            livestreamManager.on('progress', throttleProgress((progress) => {
              const elapsedMs = Date.now() - downloadStartTime;
              // YouTube's live-from-start reports fragments, not media time, so a
              // recording shows how long it has been recording.
              const label = keepRecording ? `Recording live — ${this.formatDuration(elapsedMs / 1000)}` : 'Downloading livestream';
              this.eventService.emitDownloadProgress(
                keepRecording ? 0 : progress.percent,
                label,
                jobId,
                {
                  speed: progress.downloadSpeed,
                  eta: progress.eta,
                  elapsedMs,
                  totalSize: progress.totalSize,
                  downloadedBytes: progress.downloadedBytes,
                  ...(keepRecording ? { taskLabel: label, recording: true } : {}),
                }
              );
            }));

            if (keepRecording && jobId) {
              this.recordingDownloads.add(jobId);
            }
            let output: string;
            try {
              output = await livestreamManager.runLivestream({ stopAtLiveEdge: !keepRecording });
            } finally {
              if (jobId) this.recordingDownloads.delete(jobId);
            }
            outputFile = await this.determineOutputFile(output, downloadFolder, downloadStartTime, outputTemplate);
          } catch (livestreamError) {
            const errMsg = livestreamError instanceof Error ? livestreamError.message : String(livestreamError);
            this.logger.warn(`Livestream download failed, falling back to regular download: ${errMsg}`);
            // Reset isLive so we fall through to the regular YouTube path below
            isLive = false;
          }
        }
        // Live streams elsewhere stop by themselves at what has streamed so far.
        // A failure is final: the normal path below would record forward until
        // the broadcast ends.
        if (liveElsewhere && keepRecording) {
          const recording = await this.downloadLiveRecording(options, outputTemplate, downloadFolder, downloadStartTime, jobId);
          outputFile = recording.outputFile;
          downloadWarnings.push(
            `Recorded ${this.formatDuration(recording.durationSeconds)} of this live stream, starting from the oldest part it still kept, which may not be the start of the broadcast.`
          );
        } else if (liveElsewhere) {
          const snapshot = await this.downloadLiveSnapshot(options, outputTemplate, downloadFolder, downloadStartTime, jobId);
          outputFile = snapshot.outputFile;
          downloadWarnings.push(
            `Captured ${this.formatDuration(snapshot.durationSeconds)} of this live stream. That is what the stream still keeps, which may not be the whole broadcast.`
          );
        }
        // For YouTube (non-live, or livestream fallback), try multiple client methods if the first one fails
        if (!outputFile && (options.url.includes('youtube.com') || options.url.includes('youtu.be'))) {
          // yt-dlp's own client choice first (the one kept current, and the best
          // formats: android often has only 360p, or nothing selectable).
          const clientMethods = ['default', 'android', 'ios', 'mweb', 'web'];
          let lastError: Error | null = null;

          for (const clientType of clientMethods) {
            // Stop before spawning the next client if the job was cancelled
            // (a cancel can land between attempts, when no manager is registered).
            if (this.isDownloadCancelled(jobId)) {
              this.logger.log(`Download cancelled — stopping YouTube client fallback for job ${jobId}`);
              throw new Error('Download was cancelled');
            }
            try {
              this.logger.log(`Attempting YouTube download with ${clientType} client...`);

              // Re-create ytDlpManager with new client configuration
              const newYtDlpManager = new YtDlpManager();
              newYtDlpManager.input(options.url).output(outputTemplate);

              const ffmpegPath = this.sharedConfigService.getFfmpegPath();
              if (ffmpegPath) {
                newYtDlpManager.addOption('--ffmpeg-location', ffmpegPath);
              }

              newYtDlpManager.addOption('--verbose')
                            .addOption('--no-check-certificates')
                            .addOption('--no-playlist')
                            .addOption('--playlist-items', '1')  // Only download first video if multiple found
                            .addOption('--force-overwrites');

              if (options.convertToMp4) {
                newYtDlpManager.addOption('--merge-output-format', 'mp4');
              }

              // Configure YouTube download with current client type
              this.configureYouTubeDownload(newYtDlpManager, options, clientType);

              // Update active downloads reference
              if (jobId) {
                this.trackDownload(jobId, newYtDlpManager);
              }

              // Set up progress tracking
              newYtDlpManager.on('progress', (progress) => {
                const elapsedMs = Date.now() - downloadStartTime;
                this.eventService.emitDownloadProgress(
                  progress.percent,
                  `Downloading (${clientType} client)`,
                  jobId,
                  {
                    speed: progress.downloadSpeed,
                    eta: progress.eta,
                    elapsedMs,
                    totalSize: progress.totalSize,
                    downloadedBytes: progress.downloadedBytes
                  }
                );
              });

              // Try this client method
              const output = await newYtDlpManager.runWithRetry(2, 1000);
              outputFile = await this.determineOutputFile(output, downloadFolder, downloadStartTime, outputTemplate);

              if (outputFile && fs.existsSync(outputFile)) {
                this.logger.log(`✓ Success with ${clientType} client!`);
                break; // Success! Exit the loop
              } else {
                // No file was created - treat this as a failure
                const errorMsg = `${clientType} client completed but no output file was created`;
                this.logger.warn(`✗ ${errorMsg}`);
                throw new Error(errorMsg);
              }
            } catch (error) {
              lastError = error as Error;
              this.logger.warn(`✗ ${clientType} client failed: ${lastError.message}`);

              // A cancellation must not fall through to the next client — that
              // would spawn a fresh process right after the user cancelled.
              if (this.isDownloadCancelled(jobId) || lastError.message.includes('cancelled')) {
                throw lastError;
              }

              // Continue to next client method
              if (clientType !== clientMethods[clientMethods.length - 1]) {
                this.logger.log(`Trying next client method...`);
                continue;
              } else {
                // This was the last method, throw the error
                throw lastError;
              }
            }
          }
        } else if (!outputFile) {
          // Non-YouTube download - use standard method with m3u8 fallback
          try {
            // A direct vimeo.com/ID link that Vimeo refuses anonymously fails
            // deterministically (401/"logged-in" — see isVimeoAccessError), so
            // don't burn three attempts with backoff before the embed fallback.
            const primaryAttempts = this.parseDirectVimeoUrl(options.url) ? 1 : 3;
            const output = await ytDlpManager.runWithRetry(primaryAttempts, 2000);
            outputFile = await this.determineOutputFile(output, downloadFolder, downloadStartTime, outputTemplate);
          } catch (initialError) {
            const errorMsg = initialError instanceof Error ? initialError.message : String(initialError);
            this.logger.warn(`Initial download failed: ${errorMsg.substring(0, 200)}`);

            // === Sequential fallback chain ===
            // Each fallback attempts to set outputFile. If all fail, throw original error.

            // Fallback 1: Vimeo embed extraction (for pages embedding Vimeo players)
            // Triggers on: auth errors, 403 (embed-only videos), format mismatches with vimeo context
            if (!outputFile && !this.isDownloadCancelled(jobId)) {
              if (this.isVimeoAccessError(errorMsg, options.url)) {
                try {
                  const embedInfo = await this.extractVimeoEmbedUrl(options.url);
                  if (embedInfo) {
                    this.logger.log(`Vimeo embed fallback: retrying with ${embedInfo.playerUrl}`);

                    const vimeoManager = this.createVimeoEmbedManager(
                      embedInfo.playerUrl,
                      embedInfo.referer,
                      outputTemplate,
                      options.quality,
                      cookiesFromBrowser,
                    );

                    if (jobId) {
                      this.trackDownload(jobId, vimeoManager);
                    }

                    vimeoManager.on('progress', (progress) => {
                      const elapsedMs = Date.now() - downloadStartTime;
                      this.eventService.emitDownloadProgress(
                        progress.percent,
                        'Downloading (Vimeo embed)',
                        jobId,
                        {
                          speed: progress.downloadSpeed,
                          eta: progress.eta,
                          elapsedMs,
                          totalSize: progress.totalSize,
                          downloadedBytes: progress.downloadedBytes
                        }
                      );
                    });

                    const output = await vimeoManager.runWithRetry(2, 1000);
                    outputFile = await this.determineOutputFile(output, downloadFolder, downloadStartTime, outputTemplate);
                  }
                } catch (embedErr) {
                  this.logger.warn(`Vimeo embed fallback failed: ${embedErr instanceof Error ? embedErr.message : String(embedErr)}`);
                }
              }
            }

            // Fallback 2: m3u8 stream extraction (HLS-based sites)
            if (!outputFile && !this.isDownloadCancelled(jobId)) {
              try {
                const m3u8Url = await this.extractM3u8FromPage(options.url);
                if (m3u8Url) {
                  this.logger.log(`m3u8 fallback: found stream URL: ${m3u8Url}`);

                  const fallbackManager = new YtDlpManager();
                  fallbackManager.input(m3u8Url).output(outputTemplate);

                  const ffmpegPath = this.sharedConfigService.getFfmpegPath();
                  if (ffmpegPath) {
                    fallbackManager.addOption('--ffmpeg-location', ffmpegPath);
                  }

                  fallbackManager.addOption('--verbose')
                                 .addOption('--no-check-certificates')
                                 .addOption('--force-overwrites');

                  if (options.convertToMp4) {
                    fallbackManager.addOption('--merge-output-format', 'mp4');
                  }

                  if (jobId) {
                    this.trackDownload(jobId, fallbackManager);
                  }

                  fallbackManager.on('progress', (progress) => {
                    const elapsedMs = Date.now() - downloadStartTime;
                    this.eventService.emitDownloadProgress(
                      progress.percent,
                      'Downloading (m3u8 fallback)',
                      jobId,
                      {
                        speed: progress.downloadSpeed,
                        eta: progress.eta,
                        elapsedMs,
                        totalSize: progress.totalSize,
                        downloadedBytes: progress.downloadedBytes
                      }
                    );
                  });

                  const output = await fallbackManager.runWithRetry(2, 1000);
                  outputFile = await this.determineOutputFile(output, downloadFolder, downloadStartTime, outputTemplate);
                }
              } catch (m3u8Err) {
                this.logger.warn(`m3u8 fallback failed: ${m3u8Err instanceof Error ? m3u8Err.message : String(m3u8Err)}`);
              }
            }

            // Fallback 3: Retry original URL with browser cookies (bypasses CloudFlare/403)
            if (!outputFile && !this.isDownloadCancelled(jobId) && cookiesFromBrowser && errorMsg.includes('403')) {
              try {
                this.logger.log('Got 403 — retrying with browser cookies to bypass site protection...');

                const cookieManager = new YtDlpManager();
                cookieManager.input(options.url).output(outputTemplate);

                const ffmpegPath = this.sharedConfigService.getFfmpegPath();
                if (ffmpegPath) {
                  cookieManager.addOption('--ffmpeg-location', ffmpegPath);
                }

                cookieManager.addOption('--verbose')
                             .addOption('--no-check-certificates')
                             .addOption('--no-playlist')
                             .addOption('--playlist-items', '1')
                             .addOption('--force-overwrites')
                             .addOption('--cookies-from-browser', cookiesFromBrowser)
                             .addOption('--format', 'bestvideo+bestaudio/best')
                             .addOption('--merge-output-format', 'mp4');

                if (jobId) {
                  this.trackDownload(jobId, cookieManager);
                }

                cookieManager.on('progress', (progress) => {
                  const elapsedMs = Date.now() - downloadStartTime;
                  this.eventService.emitDownloadProgress(
                    progress.percent,
                    'Downloading (with cookies)',
                    jobId,
                    {
                      speed: progress.downloadSpeed,
                      eta: progress.eta,
                      elapsedMs,
                      totalSize: progress.totalSize,
                      downloadedBytes: progress.downloadedBytes
                    }
                  );
                });

                const output = await cookieManager.run();
                outputFile = await this.determineOutputFile(output, downloadFolder, downloadStartTime, outputTemplate);
              } catch (cookieErr) {
                this.logger.warn(`Cookie retry fallback failed: ${cookieErr instanceof Error ? cookieErr.message : String(cookieErr)}`);
              }
            }

            // Fallback 4: Generic extractor (last resort — scrapes page for any video/audio)
            if (!outputFile && !this.isDownloadCancelled(jobId)) {
              try {
                this.logger.log('All specific fallbacks failed, trying yt-dlp generic extractor...');

                const genericManager = new YtDlpManager();
                genericManager.input(options.url).output(outputTemplate);

                const ffmpegPath = this.sharedConfigService.getFfmpegPath();
                if (ffmpegPath) {
                  genericManager.addOption('--ffmpeg-location', ffmpegPath);
                }

                genericManager.addOption('--verbose')
                              .addOption('--no-check-certificates')
                              .addOption('--no-playlist')
                              .addOption('--force-overwrites')
                              .addOption('--force-generic-extractor')
                              .addOption('--format', 'bestvideo+bestaudio/best')
                              .addOption('--merge-output-format', 'mp4');
                if (cookiesFromBrowser) {
                  genericManager.addOption('--cookies-from-browser', cookiesFromBrowser);
                }

                if (jobId) {
                  this.trackDownload(jobId, genericManager);
                }

                genericManager.on('progress', (progress) => {
                  const elapsedMs = Date.now() - downloadStartTime;
                  this.eventService.emitDownloadProgress(
                    progress.percent,
                    'Downloading (generic extractor)',
                    jobId,
                    {
                      speed: progress.downloadSpeed,
                      eta: progress.eta,
                      elapsedMs,
                      totalSize: progress.totalSize,
                      downloadedBytes: progress.downloadedBytes
                    }
                  );
                });

                const output = await genericManager.run();
                outputFile = await this.determineOutputFile(output, downloadFolder, downloadStartTime, outputTemplate);
              } catch (genericErr) {
                this.logger.warn(`Generic extractor fallback failed: ${genericErr instanceof Error ? genericErr.message : String(genericErr)}`);
              }
            }

            // If the job was cancelled mid-chain, propagate the cancellation
            // rather than a generic download error.
            if (!outputFile && this.isDownloadCancelled(jobId)) {
              throw new Error('Download was cancelled');
            }

            // If no fallback succeeded, surface a clear error.
            if (!outputFile) {
              // Reddit serves video and audio as separate v.redd.it streams. When the audio
              // downloads but the video stream returns 403 across every quality and protocol
              // (DASH, HLS, and the progressive fallback), the video content is blocked or
              // removed on Reddit's side — no client option can retrieve it. Replace the raw
              // yt-dlp Python traceback with a message that explains what actually happened.
              if (options.url.includes('reddit.com')
                  && !LOGIN_REQUIRED_ERROR.test(errorMsg)
                  && /403|fragment \d+ not found|unable to download video data|downloaded file is empty/i.test(errorMsg)) {
                throw new Error(
                  "Reddit refused this video's stream (HTTP 403). The post's audio is reachable but its "
                  + "video is blocked — usually because the video was removed, or is age/region-restricted, "
                  + "on Reddit's side. Other Reddit videos should still download normally."
                );
              }
              throw initialError;
            }
          }
        }

        // Check if we have a valid output file
        
        if (outputFile && fs.existsSync(outputFile)) {
          this.logger.log(`Download successful: ${outputFile}`);
          outputFile = await this.processOutputFilename(outputFile, uploadDate);

          // Determine if this is an image based on file extension
          const fileExt = path.extname(outputFile).toLowerCase();
          const isImage = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp'].includes(fileExt);
          
          // Add to history
          this.addToHistory(outputFile, options.url);
          
          // Emit completion event
          this.eventService.emitDownloadCompleted(outputFile, options.url, jobId, isImage);
          
          // Clean up active downloads
          if (jobId) {
            this.activeDownloads.delete(jobId);
          }
          
          return {
            success: true,
            outputFile,
            isImage,
            warnings: downloadWarnings.length > 0 ? downloadWarnings : undefined
          };
        } else {
          const errorMsg = `Download seemed to succeed but output file not found: ${outputFile}`;
          this.logger.error(errorMsg);
          this.eventService.emitDownloadFailed(options.url, errorMsg, jobId);
          
          // Clean up active downloads
          if (jobId) {
            this.activeDownloads.delete(jobId);
          }
          
          return { success: false, error: errorMsg };
        }
      } catch (error) {
        let errorMsg = error instanceof Error ? (error as Error).message : 'Unknown error during yt-dlp execution';
        // A site that wanted a login: say whose logins were sent and where to change that.
        if (cookiesFromBrowser && LOGIN_REQUIRED_ERROR.test(errorMsg)) {
          const help = this.browserCookieProfile.loginHelp();
          if (help) errorMsg = `${errorMsg}\n${help}`;
        }
        this.logger.error(`yt-dlp execution failed: ${errorMsg}`);
        this.eventService.emitDownloadFailed(options.url, errorMsg, jobId);
        
        // Clean up active downloads
        if (jobId) {
          this.activeDownloads.delete(jobId);
        }
        
        return { success: false, error: errorMsg };
      }
    } catch (error) {
      this.logger.error('Error in downloadVideo:', error);
      const errorMsg = error instanceof Error ? (error as Error).message : 'Unknown error';

      this.eventService.emitDownloadFailed(options.url, errorMsg, jobId);

      // Clean up active downloads
      if (jobId) {
        this.activeDownloads.delete(jobId);
      }

      return {
        success: false,
        error: errorMsg
      };
    } finally {
      // Release the per-job cancellation flag once the download has fully
      // unwound, whatever the outcome.
      if (jobId) {
        // Every yt-dlp run has exited by now (a run's promise settles only on
        // its process's close), so nothing is still writing what is removed.
        if (this.isDownloadCancelled(jobId)) {
          await this.removeCancelledLeftovers(jobId, outputTemplate);
        }
        this.jobManagers.delete(jobId);
        this.cancelledDownloads.delete(jobId);
      }
    }
  }

  /**
   * Route a queue cancellation to the active download. Idempotent and safe if no
   * download is running for this jobId.
   */
  @OnEvent('job.cancel-requested')
  handleJobCancelRequested(payload: { jobId?: string }): void {
    if (payload?.jobId) {
      this.cancelDownload(payload.jobId);
    }
  }

  /**
   * Download what a live stream has aired so far, by freezing its media playlist
   * into a finite one (see live-snapshot.ts). Every failure throws, including a
   * missing output file, so the caller can never fall through to a forward recording.
   */
  private async downloadLiveSnapshot(
    options: DownloadOptions,
    outputTemplate: string,
    downloadFolder: string,
    downloadStartTime: number,
    jobId?: string,
  ): Promise<{ outputFile: string; durationSeconds: number }> {
    const resolver = new YtDlpManager();
    resolver.input(options.url)
            .addOption('--no-playlist')
            .addOption('--format', buildLiveFormatSelector(this.parseQualityCap(options.quality)))
            .addOption('--print', 'url')
            .addOption('--skip-download');
    if (jobId) {
      this.trackDownload(jobId, resolver);
    }
    const resolved = await resolver.run();
    const playlistUrl = resolved.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^https?:\/\//.test(line)).pop();
    if (!playlistUrl) {
      throw new Error("yt-dlp did not report a playlist URL for this live stream");
    }

    const playlistText = await this.fetchPageContent(playlistUrl);
    if (this.isDownloadCancelled(jobId)) {
      throw new Error('Download was cancelled');
    }

    // The window is measured from this list: it is what the download will contain.
    const snapshot = buildLiveSnapshot(playlistText, playlistUrl);
    assertLiveWindow(snapshot.durationSeconds);
    this.logger.log(`Live snapshot: ${snapshot.segmentCount} segments, ${Math.round(snapshot.durationSeconds)}s`);

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'briefcase-live-'));
    try {
      const snapshotPath = path.join(tempDir, 'snapshot.m3u8');
      await fs.promises.writeFile(snapshotPath, snapshot.playlist);

      const manager = new YtDlpManager();
      manager.input(pathToFileURL(snapshotPath).href).output(outputTemplate);

      const ffmpegPath = this.sharedConfigService.getFfmpegPath();
      if (ffmpegPath) {
        manager.addOption('--ffmpeg-location', ffmpegPath);
      }

      manager.addOption('--verbose')
             .addOption('--no-check-certificates')
             .addOption('--enable-file-urls')
             .addOption('--force-generic-extractor')
             .addOption('--concurrent-fragments', '10')
             .addOption('--fragment-retries', '20')
             .addOption('--remux-video', 'mp4');

      if (jobId) {
        this.trackDownload(jobId, manager);
      }

      // A snapshot reports every fragment, hundreds a second at full speed.
      manager.on('progress', throttleProgress((progress) => {
        const elapsedMs = Date.now() - downloadStartTime;
        this.eventService.emitDownloadProgress(
          progress.percent,
          'Downloading livestream',
          jobId,
          {
            speed: progress.downloadSpeed,
            eta: progress.eta,
            elapsedMs,
            totalSize: progress.totalSize,
            downloadedBytes: progress.downloadedBytes
          }
        );
      }));

      const output = await manager.run();
      const outputFile = await this.determineOutputFile(output, downloadFolder, downloadStartTime, outputTemplate);
      if (!outputFile) {
        throw new Error('The live stream downloaded but its output file could not be found');
      }
      return { outputFile, durationSeconds: snapshot.durationSeconds };
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  }

  /**
   * Record a live stream from the oldest segment it still keeps until it ends or
   * the user stops the recording (stopRecording). One ffmpeg reads the live
   * playlist from its first entry and keeps following it, so what aired before
   * and what airs after land in one continuous file with no join. It fetches
   * that history one segment at a time, so catching up is slower than a
   * snapshot pull (about 17x real time on Rumble).
   */
  private async downloadLiveRecording(
    options: DownloadOptions,
    outputTemplate: string,
    downloadFolder: string,
    downloadStartTime: number,
    jobId?: string,
  ): Promise<{ outputFile: string; durationSeconds: number }> {
    const manager = new YtDlpManager();
    manager.input(options.url).output(outputTemplate);

    const ffmpegPath = this.sharedConfigService.getFfmpegPath();
    if (ffmpegPath) {
      manager.addOption('--ffmpeg-location', ffmpegPath);
    }

    manager.addOption('--no-check-certificates')
           .addOption('--no-playlist')
           .addOption('--format', buildLiveFormatSelector(this.parseQualityCap(options.quality)))
           // For a live stream yt-dlp has ffmpeg write MPEG-TS, which survives
           // being cut off, then fixes it up into a real MP4. Passing
           // --hls-use-mpegts would skip that fixup and leave TS in a .mp4.
           .addOption('--downloader', 'ffmpeg')
           .addOption('--downloader-args', 'ffmpeg_i:-live_start_index 0')
           .addOption('--remux-video', 'mp4');

    let recordedSeconds = 0;
    manager.on('progress', throttleProgress((progress) => {
      if (progress.recordedSeconds === undefined) return;
      recordedSeconds = progress.recordedSeconds;
      const label = `Recording live — ${this.formatDuration(recordedSeconds)}`;
      this.eventService.emitDownloadProgress(0, label, jobId, {
        elapsedMs: Date.now() - downloadStartTime,
        taskLabel: label,
        recording: true,
      });
    }));

    if (jobId) {
      this.trackDownload(jobId, manager);
      this.recordingDownloads.add(jobId);
    }
    let output: string;
    try {
      output = await manager.run();
    } finally {
      if (jobId) this.recordingDownloads.delete(jobId);
    }

    const outputFile = await this.determineOutputFile(output, downloadFolder, downloadStartTime, outputTemplate);
    if (!outputFile) {
      throw new Error('The live recording finished but its output file could not be found');
    }
    return { outputFile, durationSeconds: recordedSeconds };
  }

  /**
   * Route a queue "Stop recording" to the job's live recording. Idempotent and
   * safe if the job isn't recording.
   */
  @OnEvent('job.stop-recording-requested')
  handleStopRecordingRequested(payload: { jobId?: string }): void {
    if (payload?.jobId) {
      this.stopRecording(payload.jobId);
    }
  }

  /**
   * End a live recording and keep it: unlike a cancel, the file is finished and
   * the download completes (then imports) as usual. False if not recording.
   */
  stopRecording(jobId: string): boolean {
    if (!this.recordingDownloads.has(jobId)) return false;
    const stopped = this.activeDownloads.get(jobId)?.stopGracefully() ?? false;
    if (stopped) this.logger.log(`Stopping live recording for job ${jobId}`);
    return stopped;
  }

  /** Today's date in the user's timezone, YYYY-MM-DD. */
  private getLocalDateString(): string {
    const now = new Date();
    const month = (now.getMonth() + 1).toString().padStart(2, '0');
    const day = now.getDate().toString().padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
  }

  private formatDuration(seconds: number): string {
    const hours = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }

  /** True once this job has been cancelled (persists across fallback attempts). */
  private isDownloadCancelled(jobId?: string): boolean {
    return !!jobId && this.cancelledDownloads.has(jobId);
  }

  /**
   * Cancel an active download
   */
  cancelDownload(jobId: string): boolean {
    // Mark cancelled FIRST so the fallback chain breaks out even if the cancel
    // lands between attempts (when no manager is currently registered).
    this.cancelledDownloads.add(jobId);

    const manager = this.activeDownloads.get(jobId);

    if (manager) {
      this.logger.log(`Cancelling download for job ${jobId}`);
      manager.cancel();
      this.activeDownloads.delete(jobId);

      return true;
    }

    return false;
  }
  
  /** Make `manager` the job's cancellable run, and remember it for cleanup. */
  private trackDownload(jobId: string, manager: YtDlpManager): void {
    this.activeDownloads.set(jobId, manager);
    const managers = this.jobManagers.get(jobId) ?? [];
    managers.push(manager);
    this.jobManagers.set(jobId, managers);
  }

  /**
   * Remove the working files a cancelled download left behind: those of its
   * output template's name, and those of every destination its yt-dlp runs
   * reported (the only record of a name yt-dlp filled in from the title).
   * Finished files and other downloads are never touched (partial-files.ts).
   */
  private async removeCancelledLeftovers(jobId: string, outputTemplate?: string): Promise<void> {
    const stems = new Set<string>();
    const templateStem = outputTemplate ? stemOfOutputTemplate(outputTemplate) : null;
    if (templateStem) stems.add(templateStem);
    for (const manager of this.jobManagers.get(jobId) ?? []) {
      for (const stem of stemsFromYtDlpOutput(manager.log)) stems.add(stem);
    }
    if (stems.size === 0) return;

    const removed = await removePartialFiles([...stems], (filePath, error) => {
      this.logger.warn(`Couldn't remove a cancelled download's file ${filePath}: ${error instanceof Error ? error.message : error}`);
    });
    if (removed.length > 0) {
      this.logger.log(`Removed ${removed.length} file(s) left by cancelled download ${jobId}`);
    }
  }

  /**
   * Determine the output file from yt-dlp output or file system
   */
  private async determineOutputFile(output: string, downloadFolder: string, downloadStartTime: number, outputTemplate?: string): Promise<string | null> {
    // Try to extract from output first
    let outputFile: string | null = null;

    // IMPORTANT: Check merger line FIRST because it's the final output file
    // yt-dlp may report a destination file with one extension (.mp4) but then
    // merge formats and create a different file with another extension (.mov)
    const mergerMatch = output.match(/\[Merger\] Merging formats into "(.+)"$/m);
    if (mergerMatch) {
      outputFile = mergerMatch[1];
      this.logger.log(`Found output file from merger line: ${outputFile}`);

      // Verify file exists
      if (fs.existsSync(outputFile)) {
        return outputFile;
      } else {
        this.logger.warn(`Merger output file does not exist: ${outputFile}`);
      }
    }

    // Check for '[download] Destination:' line as fallback
    const destinationMatch = output.match(/\[download\] Destination: (.+)$/m);
    if (destinationMatch) {
      outputFile = destinationMatch[1];
      this.logger.log(`Found output file from destination line: ${outputFile}`);

      // Verify file exists
      if (fs.existsSync(outputFile)) {
        return outputFile;
      } else {
        this.logger.warn(`Destination file does not exist: ${outputFile}`);
      }
    }
    
    // If we didn't find it in the output, try to infer from the file system
    try {
      // Add delay to give the file system time to update
      await new Promise(resolve => setTimeout(resolve, 1000));

      const files = fs.readdirSync(downloadFolder);
      if (files.length === 0) {
        this.logger.warn(`No files found in download directory: ${downloadFolder}`);
        return null;
      }

      // Define valid media file extensions
      const validExtensions = [
        '.mp4', '.mkv', '.webm', '.avi', '.mov', '.flv', '.wmv', '.m4v',
        '.mp3', '.m4a', '.wav', '.flac', '.ogg', '.aac',
        '.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp'
      ];

      // Scope the filesystem inference to THIS job's output template so concurrent
      // downloads sharing a folder can't grab each other's newest file. We take the
      // literal prefix of the template basename up to the first yt-dlp field (%(...)s);
      // for a display-name template (e.g. "Title - 2026-07-09.%(ext)s") this is a
      // strong, job-specific anchor. RESIDUAL RISK: a purely title/date-field template
      // (e.g. "%(upload_date...)s%(title)s.%(ext)s") yields no literal prefix, so we
      // fall back to newest-in-folder for that shape only (logged below).
      let namePrefix: string | null = null;
      if (outputTemplate) {
        const templateBase = path.basename(outputTemplate);
        const literal = templateBase.split('%(')[0].replace(/[\s.\-_]+$/, '');
        if (literal.length >= 3) namePrefix = literal;
      }
      if (!namePrefix) {
        this.logger.warn(`determineOutputFile: no literal prefix from template "${outputTemplate ?? '(none)'}"; falling back to newest-in-folder (concurrent downloads in the same folder may be misattributed)`);
      }

      const candidates = files
        .map(file => {
          // Filter out hidden files, system files, and macOS metadata files
          if (file.startsWith('.') || file.startsWith('._')) return null;

          // Filter for valid media extensions
          const ext = path.extname(file).toLowerCase();
          if (!validExtensions.includes(ext)) return null;

          // Scope to this job's output name when we have a reliable prefix.
          if (namePrefix && !file.startsWith(namePrefix)) return null;

          // A concurrent download's temp/.part file can be deleted between the
          // readdir above and this stat. A vanished entry must be SKIPPED, not
          // allowed to throw ENOENT and unwind the whole scan — otherwise THIS
          // download is reported failed even though its own output exists.
          const filePath = path.join(downloadFolder, file);
          let fileStats: fs.Stats;
          try {
            fileStats = fs.statSync(filePath);
          } catch {
            return null;
          }

          // CRITICAL: Only consider files created AFTER download started
          if (fileStats.mtime.getTime() < downloadStartTime) return null;

          return { file, path: filePath, mtime: fileStats.mtime };
        })
        .filter((c): c is { file: string; path: string; mtime: Date } => c !== null)
        .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());

      // Without a job-specific name prefix, a guess is only safe when it
      // cannot be wrong: exactly one new file. Multiple new files means a
      // concurrent download could get attached to this record — refuse.
      if (!namePrefix && candidates.length > 1) {
        this.logger.error(
          `determineOutputFile: refusing to guess — ${candidates.length} media files were created in ` +
          `${downloadFolder} since this download started (${candidates.map(c => c.file).join(', ')}) and the ` +
          `output template gives no way to tell which belongs to this job. The download will be reported as ` +
          `failed rather than risk attaching the wrong video; the file is on disk and can be imported manually.`
        );
        return null;
      }

      const mostRecentFile = candidates[0];
      if (mostRecentFile) {
        outputFile = mostRecentFile.path;
        this.logger.log(`Inferred output file from file system: ${outputFile}`);
        return outputFile;
      } else {
        this.logger.warn(`No valid media files found in download directory created after ${new Date(downloadStartTime).toISOString()}`);
        this.logger.warn(`Download folder: ${downloadFolder}`);
        this.logger.warn(`Files in folder: ${files.join(', ')}`);
      }
    } catch (error) {
      this.logger.error(`Error while trying to infer output file: ${error instanceof Error ? (error as Error).message : 'Unknown error'}`);
    }
    
    return null;
  }
  
  /** `--cookies-from-browser` value for a download, or null when the caller turned cookies off. */
  private cookiesFromBrowser(options: { useCookies?: boolean; browser?: string }): string | null {
    if (options.useCookies === false) return null;
    return this.browserCookieProfile.cookiesFromBrowser(options.browser);
  }

  private extractTitleFromRedditUrl(url: string): string | null {
    try {
      // Reddit URLs often contain the title after the post ID
      // Format: /comments/POST_ID/POST_TITLE/
      const titleMatch = url.match(/\/comments\/[^\/]+\/([^\/\?]+)/);
      
      if (titleMatch && titleMatch[1]) {
        // Clean up the title (replace underscores, hyphens with spaces)
        let urlTitle = titleMatch[1]
          .replace(/_/g, ' ')
          .replace(/-/g, ' ');
        
        // Decode URI components in case the title is URL-encoded
        try {
          urlTitle = decodeURIComponent(urlTitle);
        } catch (e) {
          // Ignore decoding errors
        }
        
        // Truncate if too long
        if (urlTitle.length > 100) {
          urlTitle = urlTitle.substring(0, 97) + '...';
        }
        
        return urlTitle;
      }
      
      return null;
    } catch (e) {
      this.logger.warn(`Error extracting title from URL: ${e instanceof Error ? e.message : 'Unknown error'}`);
      return null;
    }
  }

  /**
   * Download an image from Reddit directly
   */
  private async downloadRedditImage(imageUrl: string, title: string, downloadFolder: string, jobId?: string, maxRedirects: number = 5): Promise<DownloadResult> {
    return new Promise((resolve, reject) => {
      try {
        // Create a safe filename from the title using comprehensive sanitizer
        const safeTitle = FilenameDateUtil.sanitizeFilename(title);

        // Prepare a filename with current date like the video naming convention
        const date = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
        // Strip query params before extracting the extension (e.g. .jpg?width=640).
        const ext = path.extname(imageUrl.split('?')[0]).toLowerCase() || '.jpeg';
        const filename = `${date} ${safeTitle}${ext}`;
        // Never overwrite a DIFFERENT image already saved with the same name (Bug 4).
        const outputPath = UniquePathUtil.resolveUniquePath(path.join(downloadFolder, filename));

        this.logger.log(`Downloading Reddit image: ${imageUrl} to ${outputPath}`);
        this.eventService.emitDownloadProgress(0, 'Downloading Image', jobId);
        
        // Create the output directory if it doesn't exist
        if (!fs.existsSync(downloadFolder)) {
          fs.mkdirSync(downloadFolder, { recursive: true });
        }
        
        // Use https or http module to download the image
        const httpModule = imageUrl.startsWith('https') ? require('https') : require('http');
        const file = fs.createWriteStream(outputPath);
        
        const request = httpModule.get(imageUrl, (response: any) => {
          // Handle redirects
          if (response.statusCode === 301 || response.statusCode === 302) {
            const redirectUrl = response.headers.location;
            file.close();
            try { fs.unlinkSync(outputPath); } catch {}
            response.resume(); // drain the redirect body so the socket frees

            if (!redirectUrl || maxRedirects <= 0) {
              const errorMsg = redirectUrl ? 'Too many redirects' : 'Redirect with no location header';
              this.logger.error(`Reddit image redirect failed: ${errorMsg}`);
              this.eventService.emitDownloadFailed(imageUrl, errorMsg, jobId);
              reject({ success: false, error: errorMsg });
              return;
            }

            // Try again with the new URL (decrementing the redirect budget)
            this.logger.log(`Following redirect to: ${redirectUrl}`);
            this.downloadRedditImage(redirectUrl, title, downloadFolder, jobId, maxRedirects - 1)
              .then(resolve)
              .catch(reject);
            return;
          }

          // Check if we got a successful response
          if (response.statusCode !== 200) {
            file.close();
            fs.unlinkSync(outputPath); // Clean up the empty file
            response.resume(); // drain the undelivered body so the socket frees

            const errorMsg = `HTTP error: ${response.statusCode} ${response.statusMessage}`;
            this.logger.error(errorMsg);
            this.eventService.emitDownloadFailed(imageUrl, errorMsg, jobId);
            reject({ success: false, error: errorMsg });
            return;
          }
          
          response.pipe(file);
          
          // Handle progress (approximate since we don't know total size)
          let receivedBytes = 0;
          response.on('data', (chunk: any) => {
            receivedBytes += chunk.length;
            this.eventService.emitDownloadProgress(50, 'Downloading Image', jobId);
          });
          
          file.on('finish', () => {
            file.close();
            this.logger.log(`Image download completed: ${outputPath}`);
            this.eventService.emitDownloadProgress(100, 'Completed', jobId);
            
            // Add to history
            this.addToHistory(outputPath, imageUrl);
            this.eventService.emitDownloadCompleted(outputPath, imageUrl, jobId, true);
            
            resolve({ success: true, outputFile: outputPath, isImage: true });
          });
        });
        
        request.on('error', (err: any) => {
          file.close();
          fs.unlink(outputPath, () => {}); // Delete the file async
          this.logger.error(`Image download failed: ${err.message}`);
          this.eventService.emitDownloadFailed(imageUrl, err.message, jobId);
          reject({ success: false, error: err.message });
        });
        
        request.end();
      } catch (error) {
        this.logger.error('Error downloading Reddit image:', error);
        const errorMsg = error instanceof Error ? (error as Error).message : 'Unknown error';
        this.eventService.emitDownloadFailed(imageUrl, errorMsg, jobId);
        reject({
          success: false,
          error: errorMsg
        });
      }
    });
  }

  /**
   * Get information about a Twitter/X post with an image
   */
  private async getTwitterImageInfo(url: string): Promise<{ imageUrl?: string, title: string }> {
    try {
      this.logger.log(`Fetching info for Twitter image URL: ${url}`);

      // Use yt-dlp to get tweet metadata
      const ytDlpManager = new YtDlpManager();
      ytDlpManager
        .input(url)
        .addOption('--dump-json')
        .addOption('--simulate')
        .addOption('--no-playlist');

      try {
        const output = await ytDlpManager.run();

        if (output && output.trim()) {
          const info = JSON.parse(output.trim());

          if (info && info.title) {
            const title = info.title;
            this.logger.log(`Successfully fetched Twitter post title: ${title}`);

            // Extract image URL from the tweet
            // Twitter media is in the 'url' field when it's an image
            if (info.url && (info.url.includes('pbs.twimg.com') || info.url.includes('twimg.com'))) {
              const imageUrl = info.url;
              this.logger.log(`Found image URL in tweet: ${imageUrl}`);
              return { imageUrl, title };
            }

            // Check for thumbnails which might be the image
            if (info.thumbnail) {
              this.logger.log(`Found thumbnail URL: ${info.thumbnail}`);
              return { imageUrl: info.thumbnail, title };
            }
          }
        }
      } catch (error) {
        // If yt-dlp fails with "Media #X is not a video", extract info from error
        const errorMessage = error instanceof Error ? (error as Error).message : String(error);
        this.logger.warn(`yt-dlp execution failed: ${errorMessage}`);

        // Try to use getVideoInfo to get just the title
        try {
          const videoInfo = await this.getVideoInfo(url);
          if (videoInfo && videoInfo.title) {
            // We have the title, but need to construct the image URL from the tweet
            // Remove /photo/1 from URL to get base tweet URL
            const baseTweetUrl = url.replace(/\/photo\/\d+$/, '');

            this.logger.log(`Extracted title from tweet: ${videoInfo.title}`);
            this.logger.log(`Note: Unable to extract image URL directly, would need to fetch from Twitter API`);

            // For now, return title only - the download will fail but at least we tried
            return { title: videoInfo.title };
          }
        } catch (infoError) {
          this.logger.warn(`Could not get video info: ${infoError instanceof Error ? infoError.message : 'Unknown error'}`);
        }

        throw new Error(`Could not extract image URL or title from Twitter post. Error: ${errorMessage}`);
      }

      // Fallback
      throw new Error('Could not extract Twitter image information');

    } catch (error) {
      this.logger.error(`Error in getTwitterImageInfo: ${error instanceof Error ? (error as Error).message : 'Unknown error'}`);
      throw error;
    }
  }

  /**
   * Download an image from Twitter/X directly
   */
  private async downloadTwitterImage(imageUrl: string, title: string, downloadFolder: string, jobId?: string, maxRedirects: number = 5): Promise<DownloadResult> {
    return new Promise((resolve, reject) => {
      try {
        // Create a safe filename from the title using comprehensive sanitizer
        const safeTitle = FilenameDateUtil.sanitizeFilename(title);

        // Prepare a filename with current date like the video naming convention
        const date = new Date().toISOString().split('T')[0]; // YYYY-MM-DD

        // Twitter images are usually jpg, but check URL for extension
        let ext = path.extname(imageUrl).toLowerCase();
        // Remove query params from extension if present
        if (ext.includes('?')) {
          ext = ext.split('?')[0];
        }
        // Fallback to .jpg if no extension found
        if (!ext || ext === '') {
          ext = '.jpg';
        }

        const filename = `${date} ${safeTitle}${ext}`;
        // Never overwrite a DIFFERENT image already saved with the same name (Bug 4).
        const outputPath = UniquePathUtil.resolveUniquePath(path.join(downloadFolder, filename));

        this.logger.log(`Downloading Twitter image: ${imageUrl} to ${outputPath}`);
        this.eventService.emitDownloadProgress(0, 'Downloading Image', jobId);

        // Create the output directory if it doesn't exist
        if (!fs.existsSync(downloadFolder)) {
          fs.mkdirSync(downloadFolder, { recursive: true });
        }

        // Use https or http module to download the image
        const httpModule = imageUrl.startsWith('https') ? require('https') : require('http');
        const file = fs.createWriteStream(outputPath);

        const request = httpModule.get(imageUrl, (response: any) => {
          // Handle redirects
          if (response.statusCode === 301 || response.statusCode === 302) {
            const redirectUrl = response.headers.location;
            file.close();
            try { fs.unlinkSync(outputPath); } catch {}
            response.resume(); // drain the redirect body so the socket frees

            if (!redirectUrl || maxRedirects <= 0) {
              const errorMsg = redirectUrl ? 'Too many redirects' : 'Redirect with no location header';
              this.logger.error(`Twitter image redirect failed: ${errorMsg}`);
              this.eventService.emitDownloadFailed(imageUrl, errorMsg, jobId);
              reject({ success: false, error: errorMsg });
              return;
            }

            // Try again with the new URL (decrementing the redirect budget)
            this.logger.log(`Following redirect to: ${redirectUrl}`);
            this.downloadTwitterImage(redirectUrl, title, downloadFolder, jobId, maxRedirects - 1)
              .then(resolve)
              .catch(reject);
            return;
          }

          // Check if we got a successful response
          if (response.statusCode !== 200) {
            file.close();
            fs.unlinkSync(outputPath); // Clean up the empty file
            response.resume(); // drain the undelivered body so the socket frees

            const errorMsg = `HTTP error: ${response.statusCode} ${response.statusMessage}`;
            this.logger.error(errorMsg);
            this.eventService.emitDownloadFailed(imageUrl, errorMsg, jobId);
            reject({ success: false, error: errorMsg });
            return;
          }

          response.pipe(file);

          // Handle progress (approximate since we don't know total size)
          let receivedBytes = 0;
          response.on('data', (chunk: any) => {
            receivedBytes += chunk.length;
            this.eventService.emitDownloadProgress(50, 'Downloading Image', jobId);
          });

          file.on('finish', () => {
            file.close();
            this.logger.log(`Image download completed: ${outputPath}`);
            this.eventService.emitDownloadProgress(100, 'Completed', jobId);

            // Add to history
            this.addToHistory(outputPath, imageUrl);
            this.eventService.emitDownloadCompleted(outputPath, imageUrl, jobId, true);

            resolve({ success: true, outputFile: outputPath, isImage: true });
          });
        });

        request.on('error', (err: any) => {
          file.close();
          fs.unlink(outputPath, () => {}); // Delete the file async
          this.logger.error(`Image download failed: ${err.message}`);
          this.eventService.emitDownloadFailed(imageUrl, err.message, jobId);
          reject({ success: false, error: err.message });
        });

        request.end();
      } catch (error) {
        this.logger.error('Error downloading Twitter image:', error);
        const errorMsg = error instanceof Error ? (error as Error).message : 'Unknown error';
        this.eventService.emitDownloadFailed(imageUrl, errorMsg, jobId);
        reject({
          success: false,
          error: errorMsg
        });
      }
    });
  }

  /**
   * Scrape a Threads post for its video, caption, date and thumbnail.
   *
   * yt-dlp has no Threads extractor at all, so there is nothing to fall back to:
   * a failure here is the whole download's failure and the named errors from
   * threads-extractor are propagated unchanged.
   */
  private async fetchThreadsMedia(pageUrl: string, code: string): Promise<ThreadsMedia> {
    // Threads answers a browser User-Agent with an empty JavaScript shell — no
    // Open Graph tags, no media URLs — and server-renders the post JSON only for
    // crawler user-agents. This is the whole reason the scrape works.
    const html = await this.fetchPageContent(pageUrl, 5, { 'User-Agent': THREADS_CRAWLER_USER_AGENT });
    const media = extractThreadsMedia(html, code);
    this.logger.log(`Threads: post ${code} → "${media.title}" (${media.uploadDate || 'no upload date'})`);
    return media;
  }

  /**
   * Download a Threads post's mp4 directly over HTTPS.
   *
   * The CDN URL is signed with expiring oh=/oe= query params, so it is extracted
   * immediately before this call and is never cached or persisted as a reusable
   * link — a stored Threads URL would 403 by the time it was replayed.
   */
  private async downloadThreadsVideo(
    pageUrl: string,
    media: ThreadsMedia,
    downloadFolder: string,
    uploadDate: string | undefined,
    jobId?: string,
  ): Promise<DownloadResult> {
    const https = require('https');

    // Bail out early if the job was already cancelled.
    if (this.isDownloadCancelled(jobId)) {
      throw new Error('Download was cancelled');
    }

    const effectiveDate = uploadDate || media.uploadDate;
    const sanitizedTitle = FilenameDateUtil.sanitizeFilename(media.title);
    const filename = FilenameDateUtil.ensureDatePrefix(sanitizedTitle + '.mp4', effectiveDate);
    // Never overwrite a DIFFERENT video already saved with the same date + title (Bug 4).
    const outputFile = UniquePathUtil.resolveUniquePath(path.join(downloadFolder, filename));

    const headers = {
      // The Instagram CDN wants an ordinary browser here — the crawler UA is only
      // for the Threads page itself — plus a Threads referer, or it answers 403.
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Referer': 'https://www.threads.com/',
    };

    const downloadFile = (fileUrl: string, dest: string, retryCount = 0): Promise<void> => {
      return new Promise((resolve, reject) => {
        const file = fs.createWriteStream(dest);
        const cleanup = () => {
          file.close();
          try { if (fs.existsSync(dest)) fs.unlinkSync(dest); } catch {}
        };

        const request = https.get(fileUrl, { headers }, (res: any) => {
          if (res.statusCode === 301 || res.statusCode === 302) {
            cleanup();
            res.resume(); // drain the redirect body so the socket frees
            const redirectUrl = res.headers.location;
            if (!redirectUrl) {
              reject(new Error('Threads CDN redirected without a location header'));
              return;
            }
            downloadFile(redirectUrl, dest, retryCount).then(resolve).catch(reject);
            return;
          }

          // Retry on rate-limit (429) or server error (5xx) with backoff
          if ((res.statusCode === 429 || res.statusCode >= 500) && retryCount < 2) {
            cleanup();
            res.resume();
            const delay = (retryCount + 1) * 2000;
            this.logger.warn(`Threads CDN returned ${res.statusCode}, retrying in ${delay}ms`);
            setTimeout(() => {
              downloadFile(fileUrl, dest, retryCount + 1).then(resolve).catch(reject);
            }, delay);
            return;
          }

          if (res.statusCode !== 200) {
            cleanup();
            res.resume(); // drain the undelivered body so the socket can be reused/freed
            reject(new Error(
              `Threads CDN returned HTTP ${res.statusCode} for the post's video. The signed media URL `
              + 'may have expired — try the download again.',
            ));
            return;
          }

          const totalBytes = parseInt(res.headers['content-length'] || '0', 10);
          let receivedBytes = 0;
          let lastPercent = -1;

          res.pipe(file);

          // pipe() does NOT forward source errors, and destroying the request on
          // cancel makes the response emit one — without this listener that would
          // surface as an uncaught 'error' event and take the process down.
          res.on('error', (err: any) => {
            cleanup();
            reject(err);
          });

          res.on('data', (chunk: any) => {
            // A single large GET, so cancellation is checked per chunk and aborts
            // the in-flight request rather than waiting for the transfer to end.
            if (this.isDownloadCancelled(jobId)) {
              request.destroy();
              cleanup();
              reject(new Error('Download was cancelled'));
              return;
            }

            receivedBytes += chunk.length;
            if (jobId && totalBytes > 0) {
              const percent = Math.min(99, Math.floor((receivedBytes / totalBytes) * 100));
              if (percent !== lastPercent) {
                lastPercent = percent;
                this.eventService.emitDownloadProgress(percent, 'Downloading Threads video...', jobId, {});
              }
            }
          });

          file.on('finish', () => {
            // A connection dropped mid-transfer can still end the write stream, so
            // a short file is rejected rather than imported as a truncated video.
            if (totalBytes > 0 && receivedBytes < totalBytes) {
              cleanup();
              reject(new Error(
                `Threads download was truncated: received ${receivedBytes} of ${totalBytes} bytes`,
              ));
              return;
            }
            file.close();
            resolve();
          });
          file.on('error', (err: any) => { cleanup(); reject(err); });
        });

        request.on('error', (err: any) => {
          cleanup();
          reject(err);
        });
      });
    };

    if (jobId) {
      this.eventService.emitDownloadProgress(0, 'Downloading Threads video...', jobId, {});
    }

    try {
      await downloadFile(media.videoUrl, outputFile);
    } catch (err) {
      try { if (fs.existsSync(outputFile)) fs.unlinkSync(outputFile); } catch {}
      throw err;
    }

    if (!fs.existsSync(outputFile) || fs.statSync(outputFile).size === 0) {
      try { if (fs.existsSync(outputFile)) fs.unlinkSync(outputFile); } catch {}
      throw new Error(`Threads download finished but wrote no data: ${outputFile}`);
    }

    this.logger.log(`Threads download succeeded: ${outputFile}`);
    if (jobId) {
      this.eventService.emitDownloadProgress(100, 'Threads download complete', jobId, {});
    }

    const processedFile = await this.processOutputFilename(outputFile, effectiveDate);
    this.addToHistory(processedFile, pageUrl);
    this.eventService.emitDownloadCompleted(processedFile, pageUrl, jobId, false);
    if (jobId) {
      this.activeDownloads.delete(jobId);
    }

    return { success: true, outputFile: processedFile };
  }

  /**
   * Process output filename to ensure consistent date format
   * Uses FilenameDateUtil to enforce YYYY-MM-DD [title] format
   */
  async processOutputFilename(filePath: string, uploadDate?: string): Promise<string> {
    try {
      if (!fs.existsSync(filePath)) {
        this.logger.error(`File does not exist: ${filePath}`);
        return filePath;
      }

      const filename = path.basename(filePath);
      const directory = path.dirname(filePath);

      // This runs immediately after a download completes, so "today" is the download date.
      // When the real upload date can't be determined, fall back to the download date so the
      // file still gets a date prefix instead of none.
      const downloadDate = new Date().toISOString().split('T')[0];

      // Use the utility to ensure proper date format (upload date preferred, download date fallback)
      const newFilename = FilenameDateUtil.ensureDatePrefix(filename, uploadDate, downloadDate);

      // Only rename if the filename changed
      if (newFilename !== filename) {
        // Never overwrite a DIFFERENT existing file at the dated destination (Bug 4).
        const newPath = UniquePathUtil.resolveUniquePath(path.join(directory, newFilename));
        fs.renameSync(filePath, newPath);
        this.logger.log(`Processed filename: ${filename} -> ${path.basename(newPath)}`);
        return newPath;
      }

      this.logger.log(`File already has correct date format: ${filename}`);
      return filePath;
    } catch (error) {
      this.logger.error('Error processing output filename:', error);
      return filePath;
    }
  }

  /**
   * Add a download to the history
   */
  addToHistory(filePath: string, sourceUrl: string): void {
    try {
      const filename = path.basename(filePath);
      const date = new Date().toISOString();
      const id = Date.now().toString();
      
      // Get file size
      const stats = fs.statSync(filePath);
      const fileSize = stats.size;
      
      // Create history item
      const historyItem: HistoryItem = {
        id,
        filename,
        filePath,
        sourceUrl,
        fileSize,
        date,
      };
      
      // Add to beginning of history array
      this.downloadHistory.unshift(historyItem);
      
      // Limit history to 50 items
      if (this.downloadHistory.length > 50) {
        this.downloadHistory.pop();
      }
      
      // Save history to file
      this.saveDownloadHistory();
      
      // Notify clients of history update
      this.eventService.emitEvent('download-history-updated', this.downloadHistory);
    } catch (error) {
      this.logger.error('Error adding to history:', error);
    }
  }

  /**
     * Check if a URL is valid/downloadable
     */
  async checkUrl(url: string): Promise<any> {
    try {
      this.logger.log(`Checking URL validity: ${url}`);
      
      // Create and configure YtDlpManager
      const ytDlpManager = new YtDlpManager();
      ytDlpManager
        .input(url)
        .addOption('--dump-json')
        .addOption('--simulate')
        .addOption('--no-playlist');
      
      try {
        // Execute the command and get output
        const output = await ytDlpManager.run();
        
        // Parse the JSON output
        const info = JSON.parse(output);
        return { valid: true, info };
        
      } catch (error) {
        // Log detailed error information
        this.logger.error(`yt-dlp check failed for URL: ${url}`);
        this.logger.error(`Error: ${error instanceof Error ? (error as Error).message : String(error)}`);
        
        throw new Error(`URL check failed: ${error instanceof Error ? (error as Error).message : 'Unknown error'}`);
      }
    } catch (error) {
      this.logger.error(`Error in checkUrl: ${error instanceof Error ? (error as Error).message : 'Unknown error'}`);
      throw error;
    }
  }

  /**
   * Get detailed video information
   */
  async getVideoInfo(url: string, jobId?: string): Promise<any> {
    // The yt-dlp manager we register under jobId so cancelDownload() can abort
    // the in-flight --dump-json process (Bug 14) — not just flag it after it
    // returns. Tracked here so the finally can clean it out of activeDownloads.
    let metadataManager: YtDlpManager | null = null;
    try {
      // Honor a cancel that landed before the metadata fetch even started.
      if (this.isDownloadCancelled(jobId)) {
        throw new Error('Download was cancelled');
      }

      // Threads posts are scraped, not shelled out to yt-dlp: yt-dlp has no
      // Threads extractor, so the yt-dlp call could only fail with "Unsupported
      // URL" and cost the caller a spurious "Upload date unavailable" warning.
      const threadsPost = parseThreadsPostUrl(url);
      if (threadsPost) {
        const media = await this.fetchThreadsMedia(url, threadsPost.code);
        return {
          title: media.title,
          uploader: `@${threadsPost.username}`,
          duration: 0,
          thumbnail: media.thumbnailUrl || '',
          uploadDate: media.uploadDate,
          description: '',
          formats: [],
          width: 0,
          height: 0,
          isLive: false,
        };
      }

      // Transform ABC News URLs if needed
      url = await this.transformAbcNewsUrl(url);

      // Pre-detect Vimeo embeds on non-Vimeo pages. Use the CONSERVATIVE detector
      // (single, unambiguous primary player iframe) so metadata isn't fetched for
      // an unrelated sidebar/related embed (Bug 18) — must match the download-path
      // pre-detection so info and download stay in sync.
      let referer: string | undefined;
      if (!url.includes('vimeo.com')) {
        try {
          const embedInfo = await this.extractPrimaryVimeoEmbedUrl(url);
          if (embedInfo) {
            this.logger.log(`[getVideoInfo] Detected primary Vimeo embed: ${url} → ${embedInfo.playerUrl}`);
            referer = embedInfo.referer;
            url = embedInfo.playerUrl;
          }
        } catch (err) {
          this.logger.warn(`Vimeo embed pre-detection failed (non-fatal): ${err instanceof Error ? err.message : err}`);
        }
      }

      const startTime = Date.now();
      this.logger.log(`[TIMING] Fetching video info for URL: ${url}`);

      // Create and configure YtDlpManager
      const ytDlpManager = new YtDlpManager();
      ytDlpManager
        .input(url)
        .addOption('--dump-json')
        .addOption('--no-playlist')
        .addOption('--flat-playlist')
        .addOption('--skip-download')
        .addOption('--no-warnings')
        .addOption('--no-check-certificates')
        .addOption('--extractor-retries', '2')
        .addOption('--socket-timeout', '10');

      // Add referer if we detected an embed
      if (referer) {
        ytDlpManager.addOption('--referer', referer);
      }

      // Embeds, Vimeo and Reddit want the browser login (Reddit refuses anonymous
      // requests with "Account authentication is required").
      const isReddit = url.includes('reddit.com');
      if (referer || url.includes('vimeo.com') || isReddit) {
        const cookiesFromBrowser = this.browserCookieProfile.cookiesFromBrowser();
        ytDlpManager.addOption('--cookies-from-browser', cookiesFromBrowser);
        this.logger.log(`Using cookies from ${cookiesFromBrowser} for metadata retrieval`);
      }

      // YouTube: yt-dlp's own client choice, which its maintainers keep working
      // as YouTube changes. Forcing the android client here failed whole jobs
      // (2026-12-10, _k1B5jnBNIE): android listed a format it then could not
      // select, so the lookup died with "Requested format is not available"
      // before the download (which has client fallbacks) ever ran. A lookup
      // only wants the metadata, so a format it cannot pick is no reason to fail.
      if (url.includes('youtube.com') || url.includes('youtu.be')) {
        ytDlpManager.addOption('--ignore-no-formats-error');
      }

      // For Twitter/X, let yt-dlp use its default API (syndication API is slow now)
      // Removed: twitter:api=syndication - it was causing 20+ second delays

      // For Facebook, reduce timeout for metadata since it can be very slow
      if (url.includes('facebook.com') || url.includes('fb.watch')) {
        ytDlpManager.addOption('--socket-timeout', '5'); // Shorter timeout for Facebook
        ytDlpManager.addOption('--extractor-retries', '0'); // No retries for metadata - fail fast
      }

      const beforeRun = Date.now();
      this.logger.log(`[TIMING] Setup took ${beforeRun - startTime}ms, about to call ytDlpManager.run()`);

      // Register under the jobId so cancelDownload() can abort this in-flight
      // metadata fetch (previously nothing tracked it, so a cancel during a slow
      // fetch left the process running to completion).
      if (jobId) {
        this.activeDownloads.set(jobId, ytDlpManager);
        metadataManager = ytDlpManager;
      }

      // Execute the command and get output
      let output: string;
      try {
        output = await ytDlpManager.run();
      } catch (runError) {
        const runErrorMsg = runError instanceof Error ? runError.message : String(runError);

        // A Reddit image post: yt-dlp hands the image link on and then has no
        // extractor for it. The download fetches that image itself.
        const redditImageUrl = isReddit ? redditImageUrlFromError(runErrorMsg) : null;
        if (redditImageUrl) {
          this.logger.log(`Reddit image post: ${redditImageUrl}`);
          return {
            title: this.extractTitleFromRedditUrl(url) || 'Reddit Post',
            uploader: 'Reddit',
            duration: 0,
            thumbnail: redditImageUrl,
            uploadDate: undefined,
            description: '',
            formats: [],
            width: 0,
            height: 0,
            isLive: false,
            redditImageUrl,
          };
        }

        // If Vimeo auth/access error, try extracting the embed URL from the page and retry
        if (this.isVimeoAccessError(runErrorMsg, url)) {
          this.logger.log('Vimeo auth/format error in getVideoInfo, trying embed URL extraction...');

          const embedInfo = await this.extractVimeoEmbedUrl(url);
          if (embedInfo) {
            this.logger.log(`Retrying getVideoInfo with Vimeo player URL: ${embedInfo.playerUrl}`);
            const retryManager = new YtDlpManager();
            retryManager
              .input(embedInfo.playerUrl)
              .addOption('--dump-json')
              .addOption('--no-playlist')
              .addOption('--flat-playlist')
              .addOption('--skip-download')
              .addOption('--no-warnings')
              .addOption('--no-check-certificates')
              .addOption('--extractor-retries', '1')
              .addOption('--socket-timeout', '5')
              .addOption('--referer', embedInfo.referer)
              .addOption('--cookies-from-browser', this.browserCookieProfile.cookiesFromBrowser());

            // Keep the registered manager current so a cancel aborts this retry.
            if (jobId) {
              this.activeDownloads.set(jobId, retryManager);
              metadataManager = retryManager;
            }
            output = await retryManager.run();
          } else {
            throw runError;
          }
        } else {
          throw runError;
        }
      }

      const afterRun = Date.now();
      this.logger.log(`[TIMING] ytDlpManager.run() took ${afterRun - beforeRun}ms, processing output...`);

      this.logger.log(`yt-dlp output length: ${output.length} characters`);
      this.logger.log(`yt-dlp output preview: ${output.substring(0, 200)}...`);
      this.logger.log(`yt-dlp output end: ...${output.substring(Math.max(0, output.length - 100))}`);

      try {
        // Parse the JSON output
        // yt-dlp may output multiple JSON objects (one per line), so we need to handle this
        const trimmedOutput = output.trim();

        // Split by newlines and get the first valid JSON object
        const lines = trimmedOutput.split('\n');
        let videoInfo = null;

        for (const line of lines) {
          const trimmedLine = line.trim();
          if (trimmedLine.startsWith('{')) {
            try {
              videoInfo = JSON.parse(trimmedLine);
              break; // Use the first valid JSON object
            } catch (e) {
              // Try next line
              continue;
            }
          }
        }

        if (!videoInfo) {
          throw new Error('No valid JSON found in yt-dlp output');
        }
        
        // Format the upload date if available
        // Use undefined (not empty string) when no date, so falsy checks work correctly
        let formattedDate: string | undefined = undefined;
        if (videoInfo.upload_date) {
          // Convert YYYYMMDD to YYYY-MM-DD
          const dateStr = videoInfo.upload_date;
          if (dateStr.length === 8) {
            const year = dateStr.substring(0, 4);
            const month = dateStr.substring(4, 6);
            const day = dateStr.substring(6, 8);
            formattedDate = `${year}-${month}-${day}`;
          }
        }
        
        // Extract relevant information
        const result = {
          // yt-dlp cuts Reddit titles to 72 characters; alt_title is the whole one.
          title: (isReddit && videoInfo.alt_title) || videoInfo.title || 'Unknown Title',
          uploader: videoInfo.uploader || videoInfo.channel || 'Unknown Uploader',
          duration: videoInfo.duration || 0,
          thumbnail: videoInfo.thumbnail || '',
          uploadDate: formattedDate,
          description: videoInfo.description || '',
          formats: videoInfo.formats || [],
          width: videoInfo.width || 0,
          height: videoInfo.height || 0,
          isLive: videoInfo.is_live === true || videoInfo.live_status === 'is_live'
        };
        
        this.logger.log(`Successfully fetched info for video: ${result.title}`);
        return result;
        
      } catch (parseError) {
        this.logger.error(`Error parsing video info JSON: ${parseError instanceof Error ? parseError.message : String(parseError)}`);
        throw new Error(`Failed to parse video info: ${parseError instanceof Error ? parseError.message : 'Unknown error'}`);
      }
    } catch (error) {
      this.logger.error(`Error in getVideoInfo: ${error instanceof Error ? (error as Error).message : 'Unknown error'}`);
      throw error;
    } finally {
      // Remove our metadata manager so it doesn't linger in activeDownloads.
      // Guard by identity so we never delete a manager a later download phase
      // registered under the same jobId.
      if (jobId && metadataManager && this.activeDownloads.get(jobId) === metadataManager) {
        this.activeDownloads.delete(jobId);
      }
    }
  }

  /**
   * Load download history from file
   */
  private loadDownloadHistory(): void {
    try {
      if (fs.existsSync(this.historyFilePath)) {
        const historyData = fs.readFileSync(this.historyFilePath, 'utf8');
        this.downloadHistory = JSON.parse(historyData);
        this.logger.log(`Loaded ${this.downloadHistory.length} items from download history`);
      }
    } catch (error) {
      this.logger.error('Failed to load download history', error);
      this.downloadHistory = [];
    }
  }

  /**
   * Save download history to file
   */
  private saveDownloadHistory(): void {
    try {
      fs.writeFileSync(this.historyFilePath, JSON.stringify(this.downloadHistory, null, 2));
    } catch (error) {
      this.logger.error('Failed to save download history', error);
    }
  }

  /**
   * Get download history
   */
  getDownloadHistory(): HistoryItem[] {
    return this.downloadHistory;
  }

  /**
   * Get a file by its ID
   */
  getFileById(id: string): HistoryItem | undefined {
    const file = this.downloadHistory.find(item => item.id === id);
    
    if (!file) {
      throw new NotFoundException('File not found in download history');
    }
    
    return file;
  }

  /**
   * Remove a file from the download history
   */
  removeFromHistory(id: string): { success: boolean, message: string } {
    const initialLength = this.downloadHistory.length;
    this.downloadHistory = this.downloadHistory.filter(item => item.id !== id);
    
    if (this.downloadHistory.length < initialLength) {
      this.saveDownloadHistory();
      
      // Notify clients
      this.eventService.emitEvent('download-history-updated', this.downloadHistory);
      
      return { success: true, message: 'Item removed from history' };
    }
    
    return { success: false, message: 'Item not found in history' };
  }

  /**
   * Clear the download history
   */
  clearHistory(): { success: boolean, message: string } {
    this.downloadHistory = [];
    this.saveDownloadHistory();
    
    // Notify clients
    this.eventService.emitEvent('download-history-updated', this.downloadHistory);
    
    return { success: true, message: 'Download history cleared' };
  }
}