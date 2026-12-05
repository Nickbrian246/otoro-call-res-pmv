import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { RelayServer } from './relay.server';
import { TwilioSignature, TwilioWebhookGuard } from './twilio-signature';
import { VoiceController } from './voice.controller';

@Module({
  imports: [AiModule],
  controllers: [VoiceController],
  providers: [RelayServer, TwilioSignature, TwilioWebhookGuard],
})
export class VoiceModule {}
