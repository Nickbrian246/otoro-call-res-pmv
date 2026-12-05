import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'crypto';
import type { Request } from 'express';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Solo el AI Assistant de Telnyx puede llamar las tools: header x-otoro-secret = ASSISTANT_TOOL_SECRET.
 * Sin secreto configurado: abierto en desarrollo, bloqueado en producción.
 */
@Injectable()
export class ToolSecretGuard implements CanActivate {
  private readonly secret: string;
  private readonly isProduction: boolean;

  constructor(config: ConfigService) {
    this.secret = config.get<string>('assistantToolSecret') ?? '';
    this.isProduction = config.get<boolean>('isProduction') ?? false;
  }

  canActivate(context: ExecutionContext): boolean {
    if (!this.secret) {
      if (this.isProduction) {
        throw new ServiceUnavailableException(
          'Configura ASSISTANT_TOOL_SECRET para usar este endpoint.',
        );
      }
      return true;
    }
    const given = context
      .switchToHttp()
      .getRequest<Request>()
      .header('x-otoro-secret');
    if (!given || !timingSafeEqual(digest(given), digest(this.secret))) {
      throw new UnauthorizedException('x-otoro-secret inválido.');
    }
    return true;
  }
}
