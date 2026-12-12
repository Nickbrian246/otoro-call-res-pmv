import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { LocationsService } from '../locations/locations.service';
import { ManagersService } from '../managers/managers.service';
import { NumberForwarding, TelnyxClient } from '../telnyx/telnyx.client';

export type ForwardingMode = 'ai' | 'manager';

export interface ForwardingState {
  /** ai: contesta la IA. manager: todas las llamadas van directo al gerente (botón de emergencia). */
  mode: ForwardingMode;
  /** Respaldo automático: si nuestro servidor no acepta la llamada, Telnyx la manda al gerente. */
  fallback: boolean;
  managerName: string | null;
  managerPhone: string | null;
  numbers: NumberForwarding[];
}

/**
 * Botón de emergencia de Staff Manager: manda todas las llamadas de la sucursal directo al gerente
 * (reenvío "always" en Telnyx; la IA y este servidor ya no intervienen). Al regresar a la IA se deja
 * el reenvío "on-failure" como respaldo automático por si el servidor se cae.
 */
@Injectable()
export class ForwardingService {
  private readonly logger = new Logger('Forwarding');

  constructor(
    private readonly telnyx: TelnyxClient,
    private readonly locations: LocationsService,
    private readonly managers: ManagersService,
  ) {}

  async get(locationId: number): Promise<ForwardingState> {
    const location = await this.locations.get(locationId);
    const manager = await this.managers.transferTarget(locationId);
    const numbers = await Promise.all(
      location.phoneNumbers.map((n) => this.telnyx.getForwarding(n)),
    );
    return this.state(numbers, manager);
  }

  async set(
    locationId: number,
    mode: unknown,
    by = '',
  ): Promise<ForwardingState> {
    if (mode !== 'ai' && mode !== 'manager')
      throw new BadRequestException('mode debe ser "ai" o "manager".');
    const location = await this.locations.get(locationId);
    const manager = await this.managers.transferTarget(locationId);
    if (mode === 'manager' && !manager)
      throw new BadRequestException(
        'No hay gerente activo para esta sucursal: agrega uno antes de reenviar las llamadas.',
      );
    if (!location.phoneNumbers.length)
      throw new BadRequestException(
        'La sucursal no tiene números de teléfono.',
      );
    const numbers: NumberForwarding[] = [];
    for (const n of location.phoneNumbers) {
      numbers.push(
        mode === 'manager'
          ? await this.telnyx.setForwarding(n, 'always', manager!.phone)
          : manager
            ? await this.telnyx.setForwarding(n, 'on-failure', manager.phone)
            : await this.telnyx.setForwarding(n, null, ''),
      );
    }
    this.logger.warn(
      `sucursal ${location.name}: ${mode === 'manager' ? `TODAS las llamadas al gerente (${manager!.phone})` : 'llamadas a la IA'}${by ? ` · por ${by}` : ''}`,
    );
    return this.state(numbers, manager);
  }

  private state(
    numbers: NumberForwarding[],
    manager: { name: string; phone: string } | null,
  ): ForwardingState {
    return {
      mode: numbers.some((n) => n.enabled && n.type === 'always')
        ? 'manager'
        : 'ai',
      fallback:
        numbers.length > 0 &&
        numbers.every((n) => n.enabled && n.type === 'on-failure'),
      managerName: manager?.name ?? null,
      managerPhone: manager?.phone ?? null,
      numbers,
    };
  }
}
