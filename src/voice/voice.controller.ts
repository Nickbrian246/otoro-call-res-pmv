import {
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { twiml } from 'twilio';
import { AiService } from '../ai/ai.service';
import { RELAY_PATH } from './relay.server';
import { TwilioWebhookGuard } from './twilio-signature';

@Controller()
export class VoiceController {
  constructor(
    private readonly config: ConfigService,
    private readonly ai: AiService,
  ) {}

  @Get('health')
  health() {
    return { status: 'ok' };
  }

  /**
   * Webhook "A call comes in" del número de Twilio.
   * Responde TwiML que conecta la llamada con nuestro WebSocket vía ConversationRelay:
   * Twilio transcribe al cliente (STT) y convierte nuestro texto en voz (TTS).
   */
  @Post('voice/incoming')
  @HttpCode(200)
  @Header('Content-Type', 'text/xml')
  @UseGuards(TwilioWebhookGuard)
  incoming(@Req() req: Request): string {
    const publicBaseUrl =
      this.config.get<string>('publicBaseUrl') ||
      `https://${req.header('x-forwarded-host') ?? req.header('host')}`;

    const ttsProvider = this.config.get<string>('voice.ttsProvider');
    const voice = this.config.get<string>('voice.ttsVoice');

    const response = new twiml.VoiceResponse();
    response.connect().conversationRelay({
      url: publicBaseUrl.replace(/^http/, 'ws') + RELAY_PATH,
      welcomeGreeting: this.ai.greeting,
      language: this.config.getOrThrow<string>('voice.language'),
      ...(ttsProvider ? { ttsProvider } : {}),
      ...(voice ? { voice } : {}),
    });
    return response.toString();
  }
}
