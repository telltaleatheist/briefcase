// Briefcase/backend/src/media/media.module.ts
import { Module, forwardRef } from '@nestjs/common';
import { MediaEventService } from './media-event.service';
import { MediaProcessingService } from './media-processing.service';
import { MediaRelationshipService } from './media-relationship.service';
import { MediaOperationsService } from './media-operations.service';
import { MediaController } from './media.controller';
import { FfmpegModule } from '../ffmpeg/ffmpeg.module';
import { WhisperService } from './whisper.service';
import { AlignWordsService } from './align-words.service';
import { JobStateManagerModule } from '../common/job-state-manager.module';
import { DatabaseModule } from '../database/database.module';
import { DownloaderModule } from '../downloader/downloader.module';
import { AnalysisModule } from '../analysis/analysis.module';
import { WebArchiveModule } from '../web-archive/web-archive.module';
import { CrucibleAsrModule } from '../crucible/asr/crucible-asr.module';

@Module({
  imports: [
    forwardRef(() => FfmpegModule),
    forwardRef(() => JobStateManagerModule),
    forwardRef(() => DatabaseModule),
    forwardRef(() => DownloaderModule),
    forwardRef(() => AnalysisModule),
    WebArchiveModule,
    // Transcription is Crucible's asr job (P5; the only transcriber since P7).
    CrucibleAsrModule,
  ],
  controllers: [MediaController],
  providers: [
    MediaEventService,
    MediaProcessingService,
    MediaRelationshipService,
    MediaOperationsService,
    WhisperService,
    AlignWordsService,
  ],
  exports: [
    MediaEventService,
    MediaProcessingService,
    MediaRelationshipService,
    MediaOperationsService,
    WhisperService,
    AlignWordsService,
  ],
})
export class MediaModule {}