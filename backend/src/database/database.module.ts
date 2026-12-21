import { Module, Global, forwardRef } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { EmbeddingModelService } from '../search/embeddings/embedding-model.service';
import { MeaningIndexService } from '../search/meaning-index.service';
import { FileScannerService } from './file-scanner.service';
import { MigrationService } from './migration.service';
import { LibraryManagerService } from './library-manager.service';
import { LibraryMigrationService } from './library-migration.service';
import { DatabaseController } from './database.controller';
import { PathMappingService } from './path-mapping.service';
import { SharedDatabaseService } from './shared-database.service';
import { DatabaseConflictService } from './database-conflict.service';
import { RelinkingService } from './relinking.service';
import { RelinkingController } from './relinking.controller';
import { TabsController } from './tabs.controller';
import { ThumbnailController } from './thumbnail.controller';
import { IgnoreService } from './ignore.service';
import { ThumbnailService } from './thumbnail.service';
import { WaveformService } from './waveform.service';
import { PlaybackCopyService } from './playback-copy.service';
import { AnalysisModule } from '../analysis/analysis.module';
import { FfmpegModule } from '../ffmpeg/ffmpeg.module';
import { MediaModule } from '../media/media.module';

/**
 * DatabaseModule - Global module providing database services
 *
 * This is a global module, so services can be injected anywhere
 * without importing the module explicitly.
 *
 * New services for shared database support:
 * - PathMappingService: Translates paths between NAS-relative and absolute
 * - SharedDatabaseService: Pull-before-push pattern for multi-computer access
 * - DatabaseConflictService: Detects and handles conflicts (delete vs update)
 */
@Global()
@Module({
  imports: [
    forwardRef(() => AnalysisModule),
    FfmpegModule,
    forwardRef(() => MediaModule),
  ],
  controllers: [
    DatabaseController,
    RelinkingController,
    TabsController,
    ThumbnailController,
  ],
  providers: [
    DatabaseService,
    EmbeddingModelService,
    MeaningIndexService,
    LibraryManagerService,
    LibraryMigrationService,
    FileScannerService,
    MigrationService,
    PathMappingService,
    DatabaseConflictService,
    SharedDatabaseService,
    RelinkingService,
    IgnoreService,
    ThumbnailService,
    WaveformService,
    PlaybackCopyService,
  ],
  exports: [
    DatabaseService,
    LibraryManagerService,
    FileScannerService,
    MigrationService,
    PathMappingService,
    DatabaseConflictService,
    SharedDatabaseService,
    IgnoreService,
    ThumbnailService,
    WaveformService,
    PlaybackCopyService,
  ],
})
export class DatabaseModule {}
