import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { IncomingMessage } from 'http';
import type { DeviceSession } from './device.entities';
import { DevicesAuthService } from './devices-auth.service';

export type DeviceRequest = IncomingMessage & { device: DeviceSession };

/** Token de la tableta: "Authorization: Bearer <token>" (o ?token= en el WebSocket). */
export function bearerOf(req: IncomingMessage): string | undefined {
  const auth = req.headers.authorization;
  const m = typeof auth === 'string' ? /^Bearer\s+(.+)$/i.exec(auth) : null;
  if (m) return m[1].trim();
  return (
    new URL(req.url ?? '', 'http://x').searchParams.get('token') ?? undefined
  );
}

/** Protege /devices/* (menos el inicio de sesión): pone la sesión de la tableta en req.device. */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(private readonly auth: DevicesAuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<DeviceRequest>();
    const device = await this.auth.authenticate(bearerOf(req));
    if (!device) {
      throw new UnauthorizedException(
        'Sesión de tableta inválida o revocada. Vuelve a iniciar sesión.',
      );
    }
    req.device = device;
    return true;
  }
}
