import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'events';
import type { PhoneOrder } from './phone-order.entity';
import type { PrintJob } from './print-job.entity';

export type OrderEvent =
  | { type: 'order.created'; order: PhoneOrder }
  | { type: 'order.updated'; order: PhoneOrder }
  | { type: 'print.job'; job: PrintJob };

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
