// Briefcase/backend/src/downloader/reddit-image.ts

const IMAGE_EXT = /\.(?:jpe?g|png|gif|webp)$/i;

/**
 * The image behind a Reddit image post, read from yt-dlp's error.
 *
 * yt-dlp's Reddit extractor passes a non-video post's link on to the generic
 * extractor, which has nothing for an image and fails with
 * "Unsupported URL: <link>". The link is either Reddit's media viewer
 * (`https://www.reddit.com/media?url=<encoded image URL>`) or the image itself
 * (`https://i.redd.it/<id>.jpg`, `https://preview.redd.it/...`). Null when the
 * error is about anything else.
 */
export function redditImageUrlFromError(message: string): string | null {
  const match = /Unsupported URL: (https?:\/\/\S+)/.exec(message || '');
  if (!match) return null;
  let link: URL;
  try {
    link = new URL(match[1]);
  } catch {
    return null;
  }
  const host = link.hostname.toLowerCase();
  if ((host === 'reddit.com' || host.endsWith('.reddit.com')) && link.pathname === '/media') {
    const inner = link.searchParams.get('url');
    return inner && /^https?:\/\//.test(inner) ? inner : null;
  }
  if ((host === 'i.redd.it' || host === 'preview.redd.it') && IMAGE_EXT.test(link.pathname)) {
    return link.toString();
  }
  return null;
}
