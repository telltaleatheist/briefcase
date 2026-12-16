/**
 * The ways Briefcase asks YouTube for a video, in the order it tries them, and
 * which failures end the trying. Pure: no I/O. Both the info lookup and the
 * download walk this list (downloader.service.ts), so the two never disagree
 * about what works.
 *
 * YouTube keeps changing what each of its "clients" (the web player, the
 * Android app, the mobile site...) will hand out, and a client that works one
 * month fails the next. So no single client is trusted: each attempt is tried
 * in turn until one works, and a failure that no other way of asking can
 * change (a removed video, a rate limit) stops the list at once.
 *
 * The order was measured on 2026-12-16, yt-dlp 2026.12.12, four videos (the
 * format list, then the first bytes of the video file): yt-dlp's own choice
 * worked on all of them at 720p; mweb and tv_simply on all at 360p (tv_simply
 * was fixed in 2026.12.12). android, web_safari, ios, tv and web gave no
 * formats on any, so they are not tried. The signed-in attempt was not
 * re-measured (reading Chrome's logins from a test copy of yt-dlp asks the
 * keychain); it stays second, for the videos that want an account. Re-measure
 * when yt-dlp is updated (scripts/update-ytdlp.js) and reorder here.
 */

export interface YouTubeAttempt {
  /** For the log and the progress line. */
  label: string;
  /** yt-dlp's `player_client`, or null for yt-dlp's own choice (kept current by its maintainers). */
  client: string | null;
  /** Send the chosen Chrome profile's logins (Settings → Downloads): what "confirm you're not a bot", age gates and members-only videos want. */
  cookies: boolean;
}

export const YOUTUBE_ATTEMPTS: readonly YouTubeAttempt[] = [
  { label: "yt-dlp's choice", client: null, cookies: false },
  { label: 'signed in', client: null, cookies: true },
  { label: 'mobile web client', client: 'mweb', cookies: false },
  { label: 'TV client', client: 'tv_simply', cookies: false },
];

/** The attempts to make. Without a browser to take logins from, the signed-in one is skipped. */
export function youtubeAttempts(cookiesFromBrowser: string | null): YouTubeAttempt[] {
  return YOUTUBE_ATTEMPTS.filter((a) => !a.cookies || !!cookiesFromBrowser);
}

/** The yt-dlp arguments for one attempt. */
export function youtubeAttemptArgs(attempt: YouTubeAttempt, cookiesFromBrowser: string | null): string[] {
  const args: string[] = [];
  if (attempt.client) args.push('--extractor-args', `youtube:player_client=${attempt.client}`);
  if (attempt.cookies && cookiesFromBrowser) args.push('--cookies-from-browser', cookiesFromBrowser);
  return args;
}

/**
 * Failures no other client or login will change: the video is gone, not out
 * yet, or YouTube is rate-limiting this address (asking again, another way,
 * only prolongs that).
 */
const FINAL = [
  /This video is unavailable/i,
  /video has been removed/i,
  /account associated with this video has been terminated/i,
  /no longer available/i,
  /copyright claim/i,
  /This live event will begin/i,
  /Premieres in/i,
  /try again later/i,
  /HTTP Error 429/i,
];

export function isFinalYouTubeError(message: string): boolean {
  return FINAL.some((re) => re.test(message));
}

/**
 * A blip: worth asking once more the same way before moving on. A 403 is one:
 * YouTube now and then refuses the address it just handed out for the video
 * file, and asking again (a fresh lookup, a fresh address) gets the video. On
 * 2026-12-15 one 403 ended a download that the same attempt, run again a
 * minute later, finished twice.
 */
const TRANSIENT = /timed out|Connection reset|Remote end closed|Temporary failure in name resolution|IncompleteRead|HTTP Error 5\d\d|HTTP Error 403/i;

export function isTransientError(message: string): boolean {
  return !isFinalYouTubeError(message) && TRANSIENT.test(message);
}

/**
 * The error to show when every attempt failed. The first attempt's (yt-dlp's
 * own client) says the most about the video; a later client failing for its
 * own reasons ("The page needs to be reloaded") says nothing useful. A login
 * complaint from any attempt wins, since that one the person can fix.
 */
export function youtubeFailureMessage(errors: readonly string[]): string {
  const login = errors.find((e) => /Sign in|logged-in|members-only|age-restricted|confirm your age/i.test(e));
  return login ?? errors[0] ?? 'YouTube download failed';
}
