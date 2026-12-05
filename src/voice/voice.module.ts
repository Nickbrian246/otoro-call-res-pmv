import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { ManagersModule } from '../managers/managers.module';
import { TelnyxModule } from '../telnyx/telnyx.module';
import { CallSessionsService } from './call-sessions.service';
import { DevChatServer } from './dev-chat.server';
import { VoiceController } from './voice.controller';

@Module({
  imports: [AiModule, ManagersModule, TelnyxModule],
  controllers: [VoiceController],
  providers: [CallSessionsService, DevChatServer],
})
export class VoiceModule {}
