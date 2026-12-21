import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FfmpegBridge, FfprobeBridge, getRuntimePaths } from '../bridges';

/**
 * Video codecs the player can't decode on the CPU. Briefcase decodes video on the CPU
 * (electron/main.ts: the hardware decoder dies while a local AI model holds the GPU), and
 * Chromium has no software decoder for HEVC, so an HEVC file plays its sound over a black
 * picture. Those files are served as an H.264 playback copy instead.
 */
export const NEEDS_PLAYBACK_COPY = new Set(['hevc']);

/** Bump when the copy's encoding changes, so old copies are made again. */
const COPY_VERSION = 1;
/** The disk cache's ceiling; past it the least recently played copies go. */
const CACHE_MAX_BYTES = 8 * 1024 * 1024 * 1024;

/**
 * The OS's cache folder for playback copies: ~/Library/Caches/briefcase/playback on a Mac,
 * %LOCALAPPDATA%\briefcase\Cache\playback on Windows, $XDG_CACHE_HOME/briefcase/playback
 * elsewhere. A copy is derived from the file alone and the OS may clear it: it is made again
 * on the next play.
 */
export function playbackCacheDir(): string {
  const home = process.env.HOME || os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Caches', 'briefcase', 'playback');
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return path.join(local, 'briefcase', 'Cache', 'playback');
  }
  return path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'briefcase', 'playback');
}

/**
 * ffmpeg's arguments for a copy: the first video stream as H.264 (8-bit 4:2:0, which every
 * decoder takes), the first audio stream as AAC, the moov atom up front so playback starts before
 * the whole file is read, and the source's timestamps kept (-copyts) so the copy's clock is the
 * original's: markers, transcript and waveform line up the same.
 */
export function copyArgs(source: string, dest: string): string[] {
  return [
    '-v', 'error', '-nostdin', '-y',
    '-i', source,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k',
    '-copyts',
    '-movflags', '+faststart',
    '-f', 'mp4', dest,
  ];
}

/**
 * Picks the file the player is served: the video itself, or, for a codec the player can't
 * decode on the CPU, an H.264 copy made on its first play and kept in the OS cache.
 */
@Injectable()
export class PlaybackCopyService {
  private readonly logger = new Logger(PlaybackCopyService.name);
  /** key (path + size + mtime) → the video codec, so a range request costs a stat, not a probe. */
  private readonly codecs = new Map<string, string>();
  /** key → the copy being made, so every request for it waits on one ffmpeg. */
  private readonly making = new Map<string, Promise<string>>();

  /** The path to serve for `videoPath`: the file itself, or its playback copy. */
  async playable(videoPath: string): Promise<string> {
    const stat = fs.statSync(videoPath);
    const key = crypto.createHash('sha1')
      .update(`${videoPath}\n${stat.size}\n${stat.mtimeMs}\nv${COPY_VERSION}`)
      .digest('hex');

    let codec = this.codecs.get(key);
    if (codec === undefined) {
      const { ffprobe } = getRuntimePaths();
      try {
        const probe = await new FfprobeBridge(ffprobe).probe(videoPath);
        codec = probe.streams.find((s) => s.codec_type === 'video')?.codec_name ?? '';
      } catch (err) {
        this.logger.warn(`Could not read the codec of ${path.basename(videoPath)}: ${(err as Error).message}`);
        return videoPath;
      }
      if (this.codecs.size >= 1024) this.codecs.clear();
      this.codecs.set(key, codec);
    }
    if (!NEEDS_PLAYBACK_COPY.has(codec)) return videoPath;

    const dest = path.join(playbackCacheDir(), `${key}.mp4`);
    if (fs.existsSync(dest)) {
      const now = new Date();
      try { fs.utimesSync(dest, now, now); } catch { /* read-only cache: still usable */ }
      return dest;
    }
    let job = this.making.get(key);
    if (!job) {
      job = this.make(videoPath, codec, dest).finally(() => this.making.delete(key));
      this.making.set(key, job);
    }
    try {
      return await job;
    } catch (err) {
      // The original still plays its sound; say why the picture is missing.
      this.logger.error(`No playback copy of ${path.basename(videoPath)}: ${(err as Error).message}`);
      return videoPath;
    }
  }

  private async make(source: string, codec: string, dest: string): Promise<string> {
    const dir = path.dirname(dest);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${dest}.part`;
    const started = Date.now();
    this.logger.log(`${path.basename(source)} is ${codec}, which the player can't decode on the CPU: making an H.264 copy to play`);
    const { ffmpeg } = getRuntimePaths();
    const result = await new FfmpegBridge(ffmpeg).run(copyArgs(source, tmp));
    if (!result.success) {
      fs.rmSync(tmp, { force: true });
      throw new Error(result.error || `ffmpeg exited with code ${result.exitCode}`);
    }
    fs.renameSync(tmp, dest);
    this.logger.log(`Playback copy of ${path.basename(source)} made in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    this.trim(dest);
    return dest;
  }

  /** Keep the cache under its ceiling, dropping the least recently played copies first. */
  private trim(keep: string): void {
    try {
      const dir = path.dirname(keep);
      const entries = fs.readdirSync(dir)
        .filter((f) => f.endsWith('.mp4'))
        .map((f) => {
          const st = fs.statSync(path.join(dir, f));
          return { file: path.join(dir, f), size: st.size, used: st.mtimeMs };
        })
        .sort((a, b) => b.used - a.used);
      let total = 0;
      for (const e of entries) {
        total += e.size;
        if (total > CACHE_MAX_BYTES && e.file !== keep) fs.rmSync(e.file, { force: true });
      }
    } catch (err) {
      this.logger.warn(`Playback cache not trimmed: ${(err as Error).message}`);
    }
  }
}
