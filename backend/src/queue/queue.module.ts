// Queue Module - Task-based queue system

import { Module, forwardRef } from '@nestjs/common';
import { QueueManagerService } from './queue-manager.service';
import { QueueController } from './queue.controller';
import { MediaModule } from '../media/media.module';
import { LibraryModule } from '../library/library.module';
import { FfmpegModule } from '../ffmpeg/ffmpeg.module';
import { CrucibleModule } from '../crucible/crucible.module';
import { CrucibleLlmModule } from '../crucible/llm/crucible-llm.module';
import { CrucibleLanesService } from './crucible-lanes';
import { CrucibleAsrModule } from '../crucible/asr/crucible-asr.module';

@Module({
  imports: [forwardRef(() => MediaModule), forwardRef(() => LibraryModule), forwardRef(() => FfmpegModule), CrucibleModule, CrucibleLlmModule, CrucibleAsrModule],
  controllers: [QueueController],
  // P4: the Crucible lanes (admission, parking, the ledger sweeps).
  providers: [QueueManagerService, CrucibleLanesService],
  exports: [QueueManagerService],
})
export class QueueModule {}
