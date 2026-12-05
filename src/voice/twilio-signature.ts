import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { validateRequest } from 'twilio';

/** Verifica el header X-Twilio-Signature contra la URL pública y los parámetros recibidos. */
@Injectable()
export class TwilioSignature {
  private readonly enabled: boolean;
  private readonly authToken: string;
  private readonly publicBaseUrl: string;

  constructor(config: ConfigService) {
    this.enabled = config.getOrThrow<boolean>('twilio.validateSignature');
    this.authToken = config.get<string>('twilio.authToken') ?? '';
    this.publicBaseUrl = config.get<string>('publicBaseUrl') ?? '';
    if (this.enabled && (!this.authToken || !this.publicBaseUrl)) {
      throw new Error(
        'TWILIO_VALIDATE_SIGNATURE=true requiere TWILIO_AUTH_TOKEN y PUBLIC_BASE_URL.',
      );
    }
  }

  /** Webhook HTTP: firma sobre https://<público><ruta> + cuerpo del form. */
  isValidWebhook(req: Request): boolean {
    if (!this.enabled) return true;
    return validateRequest(
      this.authToken,
      req.header('x-twilio-signature') ?? '',
      this.publicBaseUrl + req.originalUrl,
      (req.body ?? {}) as Record<string, string>,
    );
  }

  /** Handshake del WebSocket de ConversationRelay: firma sobre la URL wss, sin parámetros. */
  isValidWebSocket(signature: string | undefined, path: string): boolean {
    if (!this.enabled) return true;
    if (!signature) return false;
    const httpsUrl = this.publicBaseUrl + path;
    const wssUrl = httpsUrl.replace(/^http/, 'ws');
    return [wssUrl, httpsUrl].some((url) =>
      validateRequest(this.authToken, signature, url, {}),
    );
  }
}

@Injectable()
export class TwilioWebhookGuard implements CanActivate {
  constructor(private readonly signature: TwilioSignature) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (!this.signature.isValidWebhook(req)) {
      throw new ForbiddenException('Firma de Twilio inválida');
    }
    return true;
  }
}
