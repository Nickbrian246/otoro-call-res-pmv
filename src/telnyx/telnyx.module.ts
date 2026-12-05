import { Module } from '@nestjs/common';
import { TelnyxClient } from './telnyx.client';
import { TelnyxSignature, TelnyxWebhookGuard } from './telnyx-signature';

@Module({
  providers: [TelnyxClient, TelnyxSignature, TelnyxWebhookGuard],
  exports: [TelnyxClient, TelnyxSignature, TelnyxWebhookGuard],
})
export class TelnyxModule {}
