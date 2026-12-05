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
 * Protege los endpoints de administración con el header "x-api-key" = ADMIN_API_KEY.
 * Sin ADMIN_API_KEY: abiertos en desarrollo, deshabilitados en producción.
 */
@Injectable()
export class AdminKeyGuard implements CanActivate {
  private readonly key: string;
  private readonly isProduction: boolean;

  constructor(config: ConfigService) {
    this.key = config.get<string>('adminApiKey') ?? '';
    this.isProduction = config.get<boolean>('isProduction') ?? false;
  }

  canActivate(context: ExecutionContext): boolean {
    if (!this.key) {
      if (this.isProduction) {
        throw new ServiceUnavailableException(
          'Configura ADMIN_API_KEY para usar este endpoint.',
        );
      }
      return true;
    }
    const given = context
      .switchToHttp()
      .getRequest<Request>()
      .header('x-api-key');
    if (!given || !timingSafeEqual(digest(given), digest(this.key))) {
      throw new UnauthorizedException('x-api-key inválida.');
    }
    return true;
  }
}
