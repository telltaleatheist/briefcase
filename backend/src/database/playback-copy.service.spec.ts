import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const probe = jest.fn();
const run = jest.fn();
jest.mock('../bridges', () => ({
  getRuntimePaths: () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }),
  FfprobeBridge: jest.fn().mockImplementation(() => ({ probe })),
  FfmpegBridge: jest.fn().mockImplementation(() => ({ run })),
}));

import { PlaybackCopyService, copyArgs, playbackCacheDir } from './playback-copy.service';

describe('PlaybackCopyService', () => {
  let home: string;
  let video: string;
  const realHome = process.env.HOME;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'playback-copy-'));
    process.env.HOME = home;
    video = path.join(home, 'clip.mp4');
    fs.writeFileSync(video, 'original');
    probe.mockReset();
    run.mockReset();
    // ffmpeg "makes" the copy at the path it was given (the last argument).
    run.mockImplementation(async (args: string[]) => {
      fs.writeFileSync(args[args.length - 1], 'copy');
      return { success: true, exitCode: 0 };
    });
  });

  afterEach(() => {
    process.env.HOME = realHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  const codec = (name: string) => probe.mockResolvedValue({ streams: [{ codec_type: 'video', codec_name: name }], format: {} });

  it('serves an H.264 file as it is, probing it once', async () => {
    codec('h264');
    const service = new PlaybackCopyService();
    expect(await service.playable(video)).toBe(video);
    expect(await service.playable(video)).toBe(video);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('serves an HEVC file from an H.264 copy in the cache, made once', async () => {
    codec('hevc');
    const service = new PlaybackCopyService();
    const [a, b] = await Promise.all([service.playable(video), service.playable(video)]);
    expect(a).toBe(b);
    expect(path.dirname(a)).toBe(playbackCacheDir());
    expect(fs.readFileSync(a, 'utf8')).toBe('copy');
    expect(await service.playable(video)).toBe(a);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('makes a new copy when the file changes', async () => {
    codec('hevc');
    const service = new PlaybackCopyService();
    const first = await service.playable(video);
    fs.writeFileSync(video, 'normalized, a different size');
    const second = await service.playable(video);
    expect(second).not.toBe(first);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('serves the original when the copy fails, and tries again next time', async () => {
    codec('hevc');
    run.mockResolvedValueOnce({ success: false, exitCode: 1, error: 'FFmpeg exited with code 1: boom' });
    const service = new PlaybackCopyService();
    expect(await service.playable(video)).toBe(video);
    expect(fs.readdirSync(playbackCacheDir())).toEqual([]);
    expect(await service.playable(video)).not.toBe(video);
  });

  it('serves the original when the codec cannot be read', async () => {
    probe.mockRejectedValue(new Error('ffprobe exited with code 1'));
    expect(await new PlaybackCopyService().playable(video)).toBe(video);
  });

  it('encodes H.264 + AAC, keeps the source clock, and puts the index up front', () => {
    const args = copyArgs('in.mov', 'out.mp4');
    expect(args).toEqual(expect.arrayContaining(['libx264', 'yuv420p', 'aac', '-copyts', '+faststart']));
    expect(args.slice(-1)).toEqual(['out.mp4']);
  });
});
