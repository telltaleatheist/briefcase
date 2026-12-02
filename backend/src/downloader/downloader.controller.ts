// Briefcase/backend/src/downloader/downloader.controller.ts
import { BadRequestException, Body, Controller, Get, Param, Delete, Post, Res, Query, Logger } from '@nestjs/common';
import { Response } from 'express';
import { DownloaderService } from './downloader.service';
import { BrowserCookieProfileService } from './browser-cookie-profile.service';
import * as fs from 'fs';

@Controller('downloader')
export class DownloaderController {
  private readonly logger = new Logger(DownloaderController.name);

  constructor(
    private readonly downloaderService: DownloaderService,
    private readonly browserCookieProfile: BrowserCookieProfileService,
  ) {}

  /**
   * Chrome profiles (display names), the one whose site logins downloads use,
   * and which known sites each is logged in to. Never cookie values.
   */
  @Get('cookie-profiles')
  getCookieProfiles() {
    return this.browserCookieProfile.listing();
  }

  /** Choose the Chrome profile whose site logins downloads use. */
  @Post('cookie-profile')
  setCookieProfile(@Body() body: { dir?: string }) {
    try {
      this.browserCookieProfile.setSelectedProfile(body?.dir ?? '');
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : String(error));
    }
    return this.browserCookieProfile.listing();
  }

  @Get('info')
  async getVideoInfo(@Query('url') url: string) {
    if (!url) {
      return { error: 'URL is required' };
    }
    
    try {
      const result = await this.downloaderService.getVideoInfo(url);
      return result;
    } catch (error) {
      return { 
        error: error instanceof Error ? (error as Error).message : 'Failed to get video info',
        title: 'Unknown Title'
      };
    }
  }

  // Existing endpoints remain unchanged...
  @Get('history')
  async getDownloadHistory() {
    return this.downloaderService.getDownloadHistory();
  }

  @Delete('history/:id')
  async removeFromHistory(@Param('id') id: string) {
    return this.downloaderService.removeFromHistory(id);
  }

  @Delete('history')
  async clearHistory() {
    return this.downloaderService.clearHistory();
  }

  @Get('file/:id')
  async getFile(@Param('id') id: string, @Res() res: Response) {
    const file = await this.downloaderService.getFileById(id);

    if (!file || !fs.existsSync(file.filePath)) {
      return res.status(404).json({ message: 'File not found' });
    }

    return res.download(file.filePath, (err: Error | null) => {
      if (err) {
        this.logger.warn(`Failed to download file ${id}: ${err.message}`);
        if (!res.headersSent) {
          res.status(404).json({ statusCode: 404, message: 'File not found' });
        }
      }
    });
  }

  @Get('stream/:id')
  async streamFile(@Param('id') id: string, @Res() res: Response) {
    const file = await this.downloaderService.getFileById(id);

    if (!file || !fs.existsSync(file.filePath)) {
      return res.status(404).json({ message: 'File not found' });
    }

    // Get file stats
    const stat = fs.statSync(file.filePath);
    const fileSize = stat.size;
    const range = res.req.headers.range;

    if (range) {
      // Parse range
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      const chunkSize = (end - start) + 1;

      const fileStream = fs.createReadStream(file.filePath, { start, end });
      this.attachStreamErrorHandler(fileStream, res, `download ${id}`);

      // Set headers
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': 'video/mp4',
      });

      // Stream the video
      fileStream.pipe(res);
    } else {
      // No range requested, send entire file
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Content-Type': 'video/mp4',
      });

      const fileStream = fs.createReadStream(file.filePath);
      this.attachStreamErrorHandler(fileStream, res, `download ${id}`);
      fileStream.pipe(res);
    }
  }

  /**
   * Attach an error handler to a read stream so filesystem errors never
   * leak to the response body. Must be called BEFORE piping.
   */
  private attachStreamErrorHandler(
    stream: NodeJS.ReadableStream,
    res: Response,
    context: string,
  ): void {
    stream.on('error', (err: NodeJS.ErrnoException) => {
      this.logger.warn(`Stream error for ${context}: ${err.code || ''} ${err.message}`);
      if (!res.headersSent) {
        res.status(404).json({ statusCode: 404, message: 'File not found' });
      } else {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    });
  }

  @Get('check')
  async checkUrl(@Query('url') url: string) {
    if (!url) {
      return { valid: false, message: 'URL is required' };
    }
    
    return this.downloaderService.checkUrl(url);
  }
}