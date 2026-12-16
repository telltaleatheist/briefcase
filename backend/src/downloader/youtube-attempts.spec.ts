import {
  YOUTUBE_ATTEMPTS,
  isFinalYouTubeError,
  isTransientError,
  youtubeAttemptArgs,
  youtubeAttempts,
  youtubeFailureMessage,
} from './youtube-attempts';

describe('youtube attempts', () => {
  it("starts with yt-dlp's own client, no login", () => {
    expect(YOUTUBE_ATTEMPTS[0]).toEqual({ label: "yt-dlp's choice", client: null, cookies: false });
    expect(youtubeAttemptArgs(YOUTUBE_ATTEMPTS[0], 'chrome:Profile 1')).toEqual([]);
  });

  it('skips the signed-in attempt when there is no browser to take logins from', () => {
    expect(youtubeAttempts(null).some((a) => a.cookies)).toBe(false);
    expect(youtubeAttempts('chrome:Profile 1').filter((a) => a.cookies)).toHaveLength(1);
  });

  it('passes the client and the login as yt-dlp arguments', () => {
    const signedIn = YOUTUBE_ATTEMPTS.find((a) => a.cookies)!;
    expect(youtubeAttemptArgs(signedIn, 'chrome:Profile 1')).toEqual(['--cookies-from-browser', 'chrome:Profile 1']);
    const mweb = YOUTUBE_ATTEMPTS.find((a) => a.client === 'mweb')!;
    expect(youtubeAttemptArgs(mweb, 'chrome:Profile 1')).toEqual(['--extractor-args', 'youtube:player_client=mweb']);
  });

  it('never tries a client measured broken', () => {
    const clients = YOUTUBE_ATTEMPTS.map((a) => a.client);
    for (const broken of ['android', 'web_safari', 'ios', 'tv', 'web']) expect(clients).not.toContain(broken);
  });

  it('stops on failures no other way of asking changes', () => {
    expect(isFinalYouTubeError('ERROR: [youtube] ZYrIvCD-ZVg: This video is unavailable')).toBe(true);
    expect(isFinalYouTubeError("ERROR: [youtube] x: Video unavailable. This content isn't available, try again later.")).toBe(true);
    expect(isFinalYouTubeError('ERROR: Unable to download webpage: HTTP Error 429: Too Many Requests')).toBe(true);
    expect(isFinalYouTubeError('ERROR: [youtube] x: Requested format is not available. Use --list-formats')).toBe(false);
    expect(isFinalYouTubeError("ERROR: [youtube] x: Sign in to confirm you're not a bot")).toBe(false);
  });

  it('retries the same attempt only for network blips', () => {
    expect(isTransientError('ERROR: Unable to download API page: The read operation timed out')).toBe(true);
    expect(isTransientError('ERROR: HTTP Error 503: Service Unavailable')).toBe(true);
    expect(isTransientError('File "yt_dlp/downloader/http.py", line 119, in establish_connection\nyt_dlp.networking.exceptions.HTTPError: HTTP Error 403: Forbidden')).toBe(true);
    expect(isTransientError('ERROR: [youtube] x: Requested format is not available')).toBe(false);
    expect(isTransientError('HTTP Error 429: Too Many Requests')).toBe(false);
  });

  it("reports the first attempt's error, unless one asked for a login", () => {
    expect(youtubeFailureMessage(['format not available', 'The page needs to be reloaded.'])).toBe('format not available');
    expect(youtubeFailureMessage(['format not available', "Sign in to confirm you're not a bot"])).toBe("Sign in to confirm you're not a bot");
    expect(youtubeFailureMessage([])).toBe('YouTube download failed');
  });
});
