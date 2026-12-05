import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Post,
  UseGuards,
} from '@nestjs/common';
import { TelnyxWebhookGuard } from '../telnyx/telnyx-signature';
import { CallSessionsService } from './call-sessions.service';
import type { TelnyxEvent } from './call-sessions.service';

@Controller()
export class VoiceController {
  private readonly logger = new Logger(VoiceController.name);

  constructor(private readonly calls: CallSessionsService) {}

  @Get('health')
  health() {
    return { status: 'ok', activeCalls: this.calls.activeCalls };
  }

  /**
   * Webhook de la Call Control Application de Telnyx.
   * Se contesta 200 de inmediato y el evento se procesa aparte: Telnyx reintenta
   * si tardamos, y los comandos (speak, transfer…) los mandamos nosotros por la API.
   */
  @Post('telnyx/webhook')
  @HttpCode(200)
  @UseGuards(TelnyxWebhookGuard)
  webhook(@Body() event: TelnyxEvent) {
    void this.calls.handle(event).catch((error) => {
      this.logger.error(
        `${event?.data?.event_type ?? 'evento'}: ${(error as Error).message}`,
      );
    });
    return { received: true };
  }
}
