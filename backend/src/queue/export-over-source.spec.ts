import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// The Trash is mocked: a test never moves a real file there. "Trashing" here moves it to trashed/.
const trashed: string[] = [];
jest.mock('../common/utils/trash-file', () => ({
  canTrash: () => true,
  trashFile: async (file: string) => {
    trashed.push(file);
    const dest = path.join(path.dirname(file), 'trashed');
    fs.mkdirSync(dest, { recursive: true });
    fs.renameSync(file, path.join(dest, path.basename(file)));
  },
}));

import { QueueManagerService } from './queue-manager.service';

/**
 * The Cut Room's Full video exported over the video itself (exportOverSource): rendered whole
 * beside the original first, then the original to the Trash and the new file in its place.
 */
describe('export over the source video', () => {
  let dir: string;
  let calls: { updatePath: unknown[][]; updateFilename: unknown[][]; pathUpdated: unknown[][]; sql: unknown[][] };

  /** The service with only what this task touches; renderStory writes `rendered` seconds' worth. */
  function service(video: { current_path: string; duration_seconds: number }, renderedSeconds = video.duration_seconds) {
    const svc = Object.create(QueueManagerService.prototype) as any;
    svc.logger = { log: () => undefined, warn: () => undefined, error: () => undefined };
    svc.updateTaskProgress = () => undefined;
    svc.eventService = { emitTaskProgress: () => undefined, emitVideoPathUpdated: (...a: unknown[]) => calls.pathUpdated.push(a) };
    svc.databaseService = {
      getVideoById: () => video,
      updateVideoPath: (...a: unknown[]) => calls.updatePath.push(a),
      updateVideoFilename: (...a: unknown[]) => calls.updateFilename.push(a),
      getDatabase: () => ({ prepare: () => ({ run: (...a: unknown[]) => calls.sql.push(a) }) }),
    };
    svc.ffmpegService = {
      renderStory: jest.fn(async (req: any) => {
        fs.writeFileSync(req.outputPath, 'NEW');
        return { duration: renderedSeconds, fileSize: 3 };
      }),
    };
    svc.fileScannerService = { quickHashFile: async () => 'newhash' };
    svc.mediaOps = { refreshVideoDimensions: async () => undefined, regenerateThumbnail: async () => undefined };
    return svc;
  }

  const opts = (videoPath: string, pieces = [{ videoId: 'v1', startTime: 0, endTime: 600 }]) =>
    ({ videoId: 'v1', videoPath, name: 'The stream', pieces, joins: [], replaceSource: true, shape: 9 / 16 }) as any;
  const run = (svc: any, o: any) =>
    svc.exportOverSource({ id: 'job1' }, o, [o.videoPath], o.pieces.map((p: any) => ({ ...p, source: 0 })), [], 'task1');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefcase-over-source-'));
    trashed.length = 0;
    calls = { updatePath: [], updateFilename: [], pathUpdated: [], sql: [] };
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('an .mp4: the new file takes its exact place, the original goes to the Trash, the row is read again', async () => {
    const file = path.join(dir, 'stream.mp4');
    fs.writeFileSync(file, 'OLD');
    const svc = service({ current_path: file, duration_seconds: 600 });
    const result = await run(svc, opts(file));
    expect(result.success).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe('NEW');
    expect(fs.readFileSync(path.join(dir, 'trashed', 'stream.mp4'), 'utf8')).toBe('OLD');
    // Rendered beside the original (same volume), with the shape asked for.
    const req = svc.ffmpegService.renderStory.mock.calls[0][0];
    expect(path.dirname(req.outputPath)).toBe(dir);
    expect(req.shape).toBeCloseTo(9 / 16);
    expect(calls.updatePath).toEqual([]);
    expect(calls.sql[0]).toEqual([3, 'newhash', expect.any(String), 'v1']);
    expect(calls.pathUpdated[0]).toEqual(['v1', file, file, 'fix-aspect-ratio']);
    // Nothing left behind but the file itself (and the stand-in Trash).
    expect(fs.readdirSync(dir).sort()).toEqual(['stream.mp4', 'trashed']);
  });

  it('another container: the new file is an .mp4 beside where it was, and the video\'s path and name follow it', async () => {
    const file = path.join(dir, 'stream.mkv');
    fs.writeFileSync(file, 'OLD');
    const svc = service({ current_path: file, duration_seconds: 600 });
    expect((await run(svc, opts(file))).success).toBe(true);
    const mp4 = path.join(dir, 'stream.mp4');
    expect(fs.readFileSync(mp4, 'utf8')).toBe('NEW');
    expect(fs.existsSync(file)).toBe(false);
    expect(calls.updatePath).toEqual([['v1', mp4]]);
    expect(calls.updateFilename).toEqual([['v1', 'stream.mp4']]);
  });

  it('refuses anything but the whole video in one piece, rendering nothing', async () => {
    const file = path.join(dir, 'stream.mp4');
    fs.writeFileSync(file, 'OLD');
    const svc = service({ current_path: file, duration_seconds: 600 });
    const trimmed = await run(svc, opts(file, [{ videoId: 'v1', startTime: 10, endTime: 600 }]));
    expect(trimmed.success).toBe(false);
    expect(trimmed.error).toContain('whole video');
    const two = await run(svc, opts(file, [{ videoId: 'v1', startTime: 0, endTime: 300 }, { videoId: 'v1', startTime: 300, endTime: 600 }]));
    expect(two.success).toBe(false);
    expect(svc.ffmpegService.renderStory).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, 'utf8')).toBe('OLD');
  });

  it('a render of the wrong length keeps the original where it is, and leaves no file behind', async () => {
    const file = path.join(dir, 'stream.mp4');
    fs.writeFileSync(file, 'OLD');
    const svc = service({ current_path: file, duration_seconds: 600 }, 512);
    const result = await run(svc, opts(file));
    expect(result.success).toBe(false);
    expect(result.error).toContain('original was kept');
    expect(trashed).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe('OLD');
    expect(fs.readdirSync(dir)).toEqual(['stream.mp4']);
  });
});
