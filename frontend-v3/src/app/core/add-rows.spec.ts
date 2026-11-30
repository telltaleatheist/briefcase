import { AddRow, LinkFormat, addBlockReason, addTotals, estimateBytes, metaFromInfo, parseLinks, rowQuality, siteName } from './add-rows';

const row = (over: Partial<AddRow> = {}): AddRow => ({
  id: 'r',
  url: 'https://youtube.com/watch?v=a',
  site: 'youtube.com',
  meta: { state: 'loading' },
  quality: null,
  trimStart: null,
  trimEnd: null,
  trimInvalid: false,
  keepRecording: false,
  ...over,
});

const formats: LinkFormat[] = [
  { vcodec: 'avc1', acodec: 'none', height: 1080, width: 1920, filesize: 900 },
  { vcodec: 'avc1', acodec: 'none', height: 720, width: 1280, filesize: 500 },
  { vcodec: 'avc1', acodec: 'none', height: 480, width: 854, filesize_approx: 200 },
  { vcodec: 'none', acodec: 'mp4a', filesize: 50 },
  { vcodec: 'none', acodec: 'opus', filesize: 40 },
];

describe('add rows', () => {
  it('reads each link in pasted text once, by line or by space, and nothing else', () => {
    expect(parseLinks('https://a.com/1\n  not a link\nhttps://b.org/x https://a.com/1\nftp://c.net')).toEqual([
      'https://a.com/1',
      'https://b.org/x',
    ]);
    expect(siteName('https://www.youtube.com/watch?v=1')).toBe('youtube.com');
    expect(siteName('nope')).toBe('');
  });

  it('estimates a download the way the downloader picks: best video at or under the target, plus the best audio', () => {
    expect(estimateBytes(formats, '720', 60)).toBe(550);
    expect(estimateBytes(formats, '1080', 60)).toBe(950);
    expect(estimateBytes(formats, 'best', 60)).toBe(950);
    expect(estimateBytes(formats, '480', 60)).toBe(250);
  });

  it('takes the best there is when nothing is that small, and reads vertical video by its short side', () => {
    const vertical: LinkFormat[] = [
      { vcodec: 'h264', acodec: 'aac', height: 1280, width: 720, filesize: 300 },
      { vcodec: 'h264', acodec: 'aac', height: 1920, width: 1080, filesize: 700 },
    ];
    expect(estimateBytes(vertical, '720', null)).toBe(300);
    expect(estimateBytes(vertical, '480', null)).toBe(700);
  });

  it('uses the bitrate and length when a format has no size, and gives no estimate when nothing tells', () => {
    expect(estimateBytes([{ vcodec: 'vp9', acodec: 'opus', height: 720, tbr: 800 }], '720', 10)).toBe(1_000_000);
    expect(estimateBytes([{ vcodec: 'vp9', acodec: 'opus', height: 720 }], '720', 10)).toBeNull();
    // A video-only format whose audio has no size: the total is unknown.
    expect(estimateBytes([{ vcodec: 'vp9', acodec: 'none', height: 720, filesize: 5 }, { vcodec: 'none', acodec: 'opus' }], '720', null)).toBeNull();
  });

  it('a row is ready with what the lookup found, or failed with why', () => {
    const ready = metaFromInfo({ title: 'T', uploader: 'Unknown Uploader', duration: 60, thumbnail: 'x.jpg', formats, isLive: false });
    expect(ready).toEqual({
      state: 'ready', title: 'T', uploader: null, durationSeconds: 60, thumbnail: 'x.jpg', isLive: false,
      bytes: { best: 950, '1080': 950, '720': 550, '480': 250 },
    });
    expect(metaFromInfo({ error: 'Unsupported URL', title: 'Unknown Title' })).toEqual({ state: 'failed', error: 'Unsupported URL' });
    expect(metaFromInfo({})).toEqual({ state: 'failed', error: 'The site gave no title' });
    expect(metaFromInfo(null)).toEqual({ state: 'failed', error: 'No answer from the lookup' });
  });

  it('a live stream has no size estimate', () => {
    const live = metaFromInfo({ title: 'Live', duration: 0, formats, isLive: true });
    expect(live.state === 'ready' && live.bytes).toEqual({});
  });

  it('a row takes the footer quality unless it has its own', () => {
    expect(rowQuality(row(), '720')).toBe('720');
    expect(rowQuality(row({ quality: '1080' }), '720')).toBe('1080');
  });

  it('totals the rows only when every one has an estimate at its quality', () => {
    const ready = (bytes: Record<string, number>): AddRow['meta'] => ({
      state: 'ready', title: 't', uploader: null, durationSeconds: 1, thumbnail: null, isLive: false, bytes,
    });
    expect(addTotals([row({ meta: ready({ '720': 10 }) }), row({ meta: ready({ '1080': 30 }), quality: '1080' })], '720'))
      .toEqual({ count: 2, bytes: 40, loading: 0 });
    expect(addTotals([row({ meta: ready({ '720': 10 }) }), row({ meta: { state: 'failed', error: 'x' } })], '720'))
      .toEqual({ count: 2, bytes: null, loading: 0 });
    expect(addTotals([row({ meta: ready({ '720': 10 }) }), row()], '720')).toEqual({ count: 2, bytes: null, loading: 1 });
    expect(addTotals([], '720')).toEqual({ count: 0, bytes: null, loading: 0 });
  });

  it('can add once there is a link and every trim reads', () => {
    expect(addBlockReason([])).toBe('Paste a link');
    expect(addBlockReason([row({ trimInvalid: true })])).toContain('Fix the trim');
    expect(addBlockReason([row({ meta: { state: 'failed', error: 'x' } })])).toBeNull();
  });
});
