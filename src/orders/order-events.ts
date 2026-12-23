import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'events';
import type { PhoneOrder } from './phone-order.entity';
import type { PrintJob } from './print-job.entity';

/** Llamada sin pedido como la ve la tableta (Missed Orders). */
export interface MissedCall {
  id: number;
  locationId: number;
  callerPhone: string;
  startedAt: Date;
  durationSec: number | null;
  summary: string | null;
  /** Aviso para mostrar arriba en grande (p. ej. TRANSFER_UNANSWERED_HEADLINE); también va al inicio de summary. */
  headline: string | null;
  transcript: { who: 'customer' | 'ai'; text: string }[];
  resolvedAt: Date | null;
}

export type OrderEvent =
  | { type: 'order.created'; order: PhoneOrder }
  | { type: 'order.updated'; order: PhoneOrder }
  | { type: 'print.job'; job: PrintJob }
  /** Missed Orders: llamada sin pedido nueva o marcada como atendida. */
  | { type: 'missed.call'; call: MissedCall }
  /** Interno: una tableta fue revocada o cerró sesión; su WebSocket se cierra. No se manda a las tabletas. */
  | { type: 'device.revoked'; deviceId: number };

/** Avisos en memoria de pedidos nuevos/cerrados y tickets por imprimir (los escucha el WebSocket de dispositivos). */
@Injectable()
export class OrderEvents {
  private readonly emitter = new EventEmitter().setMaxListeners(100);

  emit(event: OrderEvent): void {
    this.emitter.emit('event', event);
  }

  /** Devuelve la función para dejar de escuchar. */
  subscribe(listener: (event: OrderEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => this.emitter.off('event', listener);
  }
}
