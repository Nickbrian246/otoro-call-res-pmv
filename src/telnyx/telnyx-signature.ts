import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { KeyObject } from 'crypto';
import type { Request } from 'express';
import { telnyxPublicKey, verifyTelnyxSignature } from './signature-verify';

/**
 * Verifica la firma de los webhooks de Telnyx.
 * La llave pública está en Mission Control → API Keys → Public Key.
 */
@Injectable()
export class TelnyxSignature {
  private readonly enabled: boolean;
  private readonly key?: KeyObject;

  constructor(config: ConfigService) {
    this.enabled = config.getOrThrow<boolean>('telnyx.validateSignature');
    const publicKey = config.get<string>('telnyx.publicKey') ?? '';
    if (this.enabled && !publicKey) {
      throw new Error(
        'TELNYX_VALIDATE_SIGNATURE=true requiere TELNYX_PUBLIC_KEY.',
      );
    }
    if (publicKey) this.key = telnyxPublicKey(publicKey);
  }

  isValid(
    rawBody: Buffer | undefined,
    signature: string | undefined,
    timestamp: string | undefined,
  ): boolean {
    if (!this.enabled) return true;
    if (!this.key) return false;
    return verifyTelnyxSignature(this.key, rawBody, signature, timestamp);
  }
}

@Injectable()
export class TelnyxWebhookGuard implements CanActivate {
  constructor(private readonly signature: TelnyxSignature) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context
      .switchToHttp()
      .getRequest<Request & { rawBody?: Buffer }>();
    const valid = this.signature.isValid(
      req.rawBody,
      req.header('telnyx-signature-ed25519'),
      req.header('telnyx-timestamp'),
    );
    if (!valid) throw new ForbiddenException('Firma de Telnyx inválida');
    return true;
  }
}
