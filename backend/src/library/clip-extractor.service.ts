import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import {
  FfmpegBridge,
  FfprobeBridge,
  getRuntimePaths,
  verifyBinary,
  type FfmpegProgress,
} from '../bridges';
import { fitNameBytes, MAX_NAME_BYTES } from '../common/utils/filename-date.util';
import { writeWhole } from '../common/utils/write-whole';

export interface MuteSectionInput {
  startSeconds: number;
  endSeconds: number;
}

export type ExportQuality = 'high' | 'medium' | 'low';

export interface ClipExtractionRequest {
  videoPath: string;
  startTime: number | null; // seconds (null = start of video)
  endTime: number | null; // seconds (null = end of video)
  trimEndSeconds?: number; // seconds to remove from the END (resolved against the file's real duration). Used by the download trim-opener, where the absolute end timecode isn't known until the file exists. Overrides endTime when > 0.
  outputPath: string;
  reEncode?: boolean; // Whether to re-encode for frame accuracy (default: false)
  quality?: ExportQuality; // Export quality preset (default: 'medium')
  scale?: number; // Video scale factor (1.0 = no scaling, 2.0 = 2x scale, etc.)
  cropAspectRatio?: string; // Target crop aspect ratio (e.g. '16:9', '4:3', '9:16')
  stripBlackBars?: boolean; // Crop center 9:16 portrait, blur-fill to 16:9
  muteSections?: MuteSectionInput[]; // Audio sections to mute
  outputSuffix?: string; // Suffix to add to filename (e.g., " (censored)")
  metadata?: {
    title?: string;
    description?: string;
    category?: string;
  };
  onProgress?: (progress: number) => void;
}

export interface ClipExtractionResult {
  success: boolean;
  outputPath?: string;
  duration?: number;
  fileSize?: number;
  error?: string;
}

@Injectable()
export class ClipExtractorService {
  private readonly logger = new Logger(ClipExtractorService.name);
  private ffmpeg: FfmpegBridge;
  private ffprobe: FfprobeBridge;
  /** Resolved ffmpeg path the current bridges were built for; gates lazy rebuild. */
  private ffmpegBinaryPath?: string;

  constructor() {
    // Resolve the binary paths but DEFER verification to use time
    // (ensureFfmpegReady). Verifying (and throwing) here would take the whole Nest
    // bootstrap down whenever ffmpeg hasn't been downloaded yet, preventing the
    // backend from serving the first-run setup wizard. Construction stays
    // non-fatal; a missing binary surfaces honestly when a clip is exported.
    const { ffmpeg, ffprobe } = getRuntimePaths();
    if (existsSync(ffmpeg) && existsSync(ffprobe)) {
      this.ffmpeg = new FfmpegBridge(ffmpeg);
      this.ffprobe = new FfprobeBridge(ffprobe);
      this.ffmpegBinaryPath = ffmpeg;
      this.logger.log(`ClipExtractorService initialized`);
      this.logger.log(`  FFmpeg: ${ffmpeg}`);
      this.logger.log(`  FFprobe: ${ffprobe}`);
    } else {
      this.logger.warn(
        `ClipExtractorService: FFmpeg not installed yet (expected at ${ffmpeg}). ` +
        `Deferring until first-run setup installs the ffmpeg-tools component.`
      );
    }
  }

  /**
   * Resolve + verify ffmpeg/ffprobe at USE time (never at boot). getRuntimePaths()
   * re-reads downloaded-component state on every call, so a binary installed by
   * first-run setup is picked up here WITHOUT a backend restart. Throws an honest,
   * user-facing error while ffmpeg is missing.
   */
  private ensureFfmpegReady(): void {
    const { ffmpeg, ffprobe } = getRuntimePaths();
    if (this.ffmpegBinaryPath === ffmpeg && existsSync(ffmpeg) && existsSync(ffprobe)) {
      return;
    }
    if (!existsSync(ffmpeg) || !existsSync(ffprobe)) {
      throw new Error(
        'FFmpeg is not installed — complete first-run setup or install it in Settings → Components.'
      );
    }
    verifyBinary(ffmpeg, 'FFmpeg');
    verifyBinary(ffprobe, 'FFprobe');
    this.ffmpeg = new FfmpegBridge(ffmpeg);
    this.ffprobe = new FfprobeBridge(ffprobe);
    this.ffmpegBinaryPath = ffmpeg;
  }

  /**
   * Extract a clip from a video file
   */
  async extractClip(request: ClipExtractionRequest): Promise<ClipExtractionResult> {
    try {
      this.ensureFfmpegReady();
      this.logger.log(`Extracting clip from ${request.videoPath}`);

      // Get video duration if processing full video (null times) or trimming
      // a fixed amount off the end (we need the real duration to resolve it).
      const trimEndSeconds = request.trimEndSeconds ?? 0;
      let videoDuration: number | null = null;
      if (request.startTime === null || request.endTime === null || trimEndSeconds > 0) {
        videoDuration = await this.getVideoDuration(request.videoPath);
      }

      const startTime = request.startTime ?? 0;
      let endTime = request.endTime ?? videoDuration ?? 0;

      // trimEndSeconds removes a fixed amount from the end of the video,
      // resolved against the probed duration. Used by the download trim-opener
      // ("trim the last X minutes"), where the absolute end isn't known until
      // the file exists. Takes precedence over any endTime that was passed.
      if (trimEndSeconds > 0 && videoDuration != null) {
        endTime = videoDuration - trimEndSeconds;
      }

      this.logger.log(`Time range: ${startTime}s - ${endTime}s`);

      // Validate input
      if (startTime < 0) {
        throw new Error('Start time cannot be negative');
      }

      if (endTime <= startTime) {
        throw new Error('End time must be greater than start time');
      }

      const duration = endTime - startTime;

      // Handle output suffix (e.g., " (censored)")
      let outputPath = request.outputPath;
      if (request.outputSuffix) {
        const ext = path.extname(outputPath);
        const basename = path.basename(outputPath, ext);
        const dirname = path.dirname(outputPath);
        outputPath = path.join(dirname, `${basename}${request.outputSuffix}${ext}`);
      }

      // Ensure output directory exists
      const outputDir = path.dirname(outputPath);
      await fs.mkdir(outputDir, { recursive: true });

      // Log mute sections if present
      if (request.muteSections && request.muteSections.length > 0) {
        this.logger.log(`Applying ${request.muteSections.length} mute sections`);
        request.muteSections.forEach((ms, i) => {
          this.logger.log(`  Mute ${i + 1}: ${ms.startSeconds}s - ${ms.endSeconds}s`);
        });
      }

      // Extract clip using FFmpeg, under a name of its own until it is whole
      // (writeWhole): a second export of the same clip, or the import, never
      // meets a half-written file.
      await writeWhole(outputPath, (partialPath) => this.runFFmpegExtraction(
        request.videoPath,
        startTime,
        duration,
        partialPath,
        request.reEncode || false,
        request.scale,
        request.muteSections,
        request.onProgress,
        request.quality || 'medium',
        request.cropAspectRatio,
        request.stripBlackBars,
      ));

      // Get file stats
      const stats = await fs.stat(outputPath);

      this.logger.log(`Clip extracted successfully: ${outputPath}`);
      this.logger.log(`File size: ${(stats.size / 1024 / 1024).toFixed(2)} MB`);

      return {
        success: true,
        outputPath: outputPath,
        duration,
        fileSize: stats.size,
      };

    } catch (error) {
      this.logger.error('Clip extraction failed:', error);
      return {
        success: false,
        error: (error as Error).message,
      };
    }
  }

  /**
   * Build the audio mute filter expression for FFmpeg
   * Creates a volume filter with enable expression to mute specified time ranges
   */
  private buildMuteFilter(muteSections: MuteSectionInput[], clipStartTime: number = 0): string | null {
    if (!muteSections || muteSections.length === 0) {
      return null;
    }

    // Adjust mute section times relative to clip start time
    // If clip starts at 30s and mute is at 35-40s, adjusted is 5-10s
    const adjustedSections = muteSections
      .map(ms => ({
        start: ms.startSeconds - clipStartTime,
        end: ms.endSeconds - clipStartTime
      }))
      .filter(ms => ms.end > 0); // Only include sections that are after clip start

    if (adjustedSections.length === 0) {
      return null;
    }

    // Build the enable expression: between(t,start1,end1)+between(t,start2,end2)
    const betweenExpressions = adjustedSections.map(
      ms => `between(t,${Math.max(0, ms.start).toFixed(3)},${ms.end.toFixed(3)})`
    );

    const enableExpr = betweenExpressions.join('+');
    return `volume=enable='${enableExpr}':volume=0`;
  }

  /**
   * Run FFmpeg extraction using the bridge
   */
  private async runFFmpegExtraction(
    inputPath: string,
    startTime: number,
    duration: number,
    outputPath: string,
    reEncode: boolean = false,
    scale?: number,
    muteSections?: MuteSectionInput[],
    onProgress?: (progress: number) => void,
    quality: ExportQuality = 'medium',
    cropAspectRatio?: string,
    stripBlackBars?: boolean,
  ): Promise<void> {
    const args: string[] = ['-y'];

    // Build mute filter if mute sections are provided
    const muteFilter = this.buildMuteFilter(muteSections || [], startTime);
    const hasMutes = muteFilter !== null;

    // If scale is specified and not 1.0, strip bars, or mutes, we must re-encode
    const needsReEncode = reEncode || (scale && scale !== 1.0) || hasMutes || stripBlackBars;

    if (needsReEncode) {
      // Re-encode mode: Frame-accurate extraction with optional scaling and muting
      this.logger.log('Using re-encoding mode for frame-accurate extraction');
      if (scale && scale !== 1.0) {
        this.logger.log(`Applying scale: ${scale}x`);
      }
      if (hasMutes) {
        this.logger.log(`Applying audio mute filter: ${muteFilter}`);
      }

      const seekBuffer = Math.max(0, startTime - 10);
      if (seekBuffer > 0) {
        args.push('-ss', seekBuffer.toString());
      }

      args.push('-i', inputPath);

      const adjustedStart = startTime - seekBuffer;
      args.push(
        '-ss', adjustedStart.toString(),
        '-t', duration.toString()
      );

      // Build filter_complex if we have both scale and mute, or just mute
      // Scale = "zoom into center": scale up the video, then crop to target aspect ratio.
      // This matches the CSS transform: scale(N) + border overlay behavior in the video player.
      const parseAspectRatio = (ratio: string): number | null => {
        const parts = ratio.split(':').map(Number);
        if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) return parts[0] / parts[1];
        return null;
      };

      const targetRatio = cropAspectRatio ? parseAspectRatio(cropAspectRatio) : null;

      let scaleFilter: string | null = null;
      if (scale && scale !== 1.0) {
        if (targetRatio) {
          // Crop to target aspect ratio from the zoomed video
          // 1. Scale up: iw*scale x ih*scale
          // 2. Crop to target ratio, centered (FFmpeg default)
          this.logger.log(`Applying crop to ${cropAspectRatio} aspect ratio (${targetRatio.toFixed(4)})`);
          // Use \, to escape commas inside min() so FFmpeg doesn't treat them as filter separators
          scaleFilter = `scale=iw*${scale}:ih*${scale}:flags=lanczos,crop=min(iw\\,ih*${targetRatio}):min(ih\\,iw/${targetRatio})`;
        } else {
          // No aspect ratio specified: crop back to original dimensions
          scaleFilter = `scale=iw*${scale}:ih*${scale}:flags=lanczos,crop=iw/${scale}:ih/${scale}`;
        }
      }

      // Build strip-bars filter: crop center 9:16 portrait, blur-fill to 16:9
      // Dynamic resolution — after crop, ih = source height, so target 16:9 = ih*16/9 × ih
      let stripBarsFilter: string | null = null;
      if (stripBlackBars) {
        this.logger.log('Applying strip-black-bars filter (blur fill)');
        // 1. Crop center 9:16 from source (removes black bars)
        // 2. Scale cropped to fill 16:9 width, blur, crop height → background
        // 3. Keep cropped at native size → sharp foreground
        // 4. Overlay fg centered on bg
        const stripChain = [
          '[0:v]crop=ih*9/16:ih[cropped]',
          '[cropped]split=2[cr1][cr2]',
          '[cr1]scale=ih*16/9:-2:flags=lanczos,crop=iw:iw*9/16,gblur=sigma=50[bg]',
          '[cr2]scale=-2:ih[fg]',
        ];
        if (scaleFilter) {
          // Strip black bars first, THEN chain the requested scale/zoom so it
          // isn't silently dropped when stripBlackBars is also set.
          stripChain.push('[bg][fg]overlay=(W-w)/2:(H-h)/2[stripped]');
          stripChain.push(`[stripped]${scaleFilter},format=yuv420p[vout]`);
        } else {
          stripChain.push('[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p[vout]');
        }
        stripBarsFilter = stripChain.join(';');
      }

      if (stripBarsFilter && hasMutes) {
        // Strip bars + audio muting
        args.push(
          '-filter_complex',
          `${stripBarsFilter};[0:a]${muteFilter}[aout]`,
          '-map', '[vout]',
          '-map', '[aout]'
        );
      } else if (stripBarsFilter) {
        // Strip bars only
        args.push(
          '-filter_complex',
          stripBarsFilter,
          '-map', '[vout]',
          '-map', '0:a'
        );
      } else if (hasMutes && scaleFilter) {
        // Both video scaling and audio muting
        args.push(
          '-filter_complex',
          `[0:v]${scaleFilter}[vout];[0:a]${muteFilter}[aout]`,
          '-map', '[vout]',
          '-map', '[aout]'
        );
      } else if (hasMutes) {
        // Only audio muting
        args.push('-af', muteFilter);
      } else if (scaleFilter) {
        // Only video scaling
        args.push('-vf', scaleFilter);
      }

      // Quality presets: CRF values (lower = better quality, bigger file)
      const crfMap: Record<ExportQuality, string> = {
        'high': '18',
        'medium': '23',
        'low': '28',
      };
      const crf = crfMap[quality] || '23';
      this.logger.log(`Quality preset: ${quality} (CRF ${crf})`);

      args.push(
        '-c:v', 'libx264',
        '-c:a', 'aac',
        '-preset', 'medium',
        '-crf', crf,
        '-pix_fmt', 'yuv420p',
        '-avoid_negative_ts', 'make_zero',
        outputPath
      );
    } else {
      // Stream copy mode: Fast extraction (no scaling, no muting)
      this.logger.log('Using stream copy mode for fast extraction');

      args.push(
        '-ss', startTime.toString(),
        '-i', inputPath,
        '-t', duration.toString(),
        '-c', 'copy',
        '-avoid_negative_ts', 'make_zero',
        outputPath
      );
    }

    this.logger.log(`FFmpeg command: ${this.ffmpeg.path} ${args.join(' ')}`);

    // randomUUID keeps the id unique for two extractions started in the same ms,
    // so the progress guard can't cross-wire their callbacks.
    const processId = `clip-extract-${Date.now()}-${randomUUID()}`;

    // Set up progress listener if callback provided
    let progressHandler: ((progress: FfmpegProgress) => void) | null = null;

    if (onProgress && duration > 0) {
      progressHandler = (progress: FfmpegProgress) => {
        if (progress.processId !== processId) return;
        this.logger.log(`Progress: ${progress.percent}%`);
        onProgress(progress.percent);
      };
      this.ffmpeg.on('progress', progressHandler);
    }

    try {
      const result = await this.ffmpeg.run(args, { duration, processId });

      if (!result.success) {
        throw new Error(result.error || `FFmpeg exited with code ${result.exitCode}`);
      }

      this.logger.log('FFmpeg extraction completed');
      if (onProgress) onProgress(100);
    } finally {
      if (progressHandler) {
        this.ffmpeg.off('progress', progressHandler);
      }
    }
  }

  /**
   * Get video duration using FFprobe bridge
   */
  async getVideoDuration(videoPath: string): Promise<number> {
    this.ensureFfmpegReady();
    return this.ffprobe.getDuration(videoPath);
  }

  /**
   * Format seconds to HH:MM:SS
   */
  formatTimestamp(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);

    if (h > 0) {
      return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    }
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }

  /**
   * A clip's file name: its title (after the upload date) when it has one,
   * else the source's name with the category and time range. The stem is
   * held to MAX_NAME_BYTES (fitNameBytes), so a long AI title or a long
   * source name still makes a name the filesystem accepts.
   */
  generateClipFilename(
    originalFilename: string,
    startTime: number | null,
    endTime: number | null,
    category?: string,
    title?: string,
    uploadDate?: string
  ): string {
    const ext = path.extname(originalFilename);
    const basename = path.basename(originalFilename, ext);
    const safeCategory = category ? category.replace(/[^a-zA-Z0-9]/g, '_') : '';

    let stem: string;
    const safeTitle = (title ?? '').replace(/[<>:"/\\|?*]/g, '').replace(/\s+/g, ' ').trim();
    if (safeTitle) {
      stem = uploadDate ? `${uploadDate} ${safeTitle}` : safeTitle;
    } else if (startTime === null || endTime === null) {
      // A full video: the original name with the category, or marked as scaled.
      stem = `${basename}_${safeCategory || 'scaled'}`;
    } else {
      const startStr = this.formatTimestamp(startTime).replace(/:/g, '-');
      const endStr = this.formatTimestamp(endTime).replace(/:/g, '-');
      const tail = safeCategory ? `_${safeCategory}_${startStr}_${endStr}` : `_${startStr}_${endStr}`;
      // Cut the source name, not the time range that tells clips apart.
      return `${fitNameBytes(basename, Math.max(1, MAX_NAME_BYTES - Buffer.byteLength(tail, 'utf8')))}${tail}${ext}`;
    }
    return `${fitNameBytes(stem, MAX_NAME_BYTES)}${ext}`;
  }
}
