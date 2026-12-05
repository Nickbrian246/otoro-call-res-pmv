import { Injectable } from '@nestjs/common';
import { OrderSnapshot } from './order-draft';

export interface ConfirmedOrder extends OrderSnapshot {
  callSid: string;
  customerPhone: string;
  customerName: string;
  confirmedAt: string;
}

@Injectable()
export class OrdersService {
  /**
   * Punto único por donde pasa toda orden confirmada.
   * Por ahora solo se imprime; aquí irá el guardado en Postgres / envío a cocina.
   */
  submit(order: ConfirmedOrder): void {
    console.log('\n🍣 ===== NUEVA ORDEN =====');
    console.log(JSON.stringify(order, null, 2));
    console.log('==========================\n');
  }
}
