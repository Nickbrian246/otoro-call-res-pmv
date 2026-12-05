import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Customer } from '../customers/customer.entity';
import { OrderSnapshot } from './order-draft';
import { PhoneOrder } from './phone-order.entity';

export interface ConfirmedOrder extends OrderSnapshot {
  callId: string;
  customerPhone: string;
  customerName: string;
  confirmedAt: string;
}

/** Lo que el resto de la app necesita de OrdersService (para simularlo en pruebas). */
export interface OrderSink {
  submit(order: ConfirmedOrder): unknown;
}

@Injectable()
export class OrdersService implements OrderSink {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @InjectRepository(PhoneOrder)
    private readonly orders: Repository<PhoneOrder>,
    @InjectRepository(Customer)
    private readonly customers: Repository<Customer>,
  ) {}

  /**
   * Punto único por donde pasa toda orden confirmada: se guarda (para cerrarla al recogerla y para
   * recordar lo que pide cada cliente) y se imprime. Aquí irá también el envío a la impresora.
   */
  async submit(order: ConfirmedOrder): Promise<PhoneOrder> {
    const saved = await this.orders.save(
      this.orders.create({
        callId: order.callId.slice(0, 200),
        customerPhone: order.customerPhone.slice(0, 32),
        customerName: order.customerName.slice(0, 100),
        lines: order.lines,
        total: order.total,
        status: 'pending',
      }),
    );
    if (order.customerPhone) {
      // Recuerda el nombre que dio; los contadores se mueven al cerrar el pedido.
      await this.customers
        .upsert(
          { phone: order.customerPhone, name: saved.customerName },
          { conflictPaths: ['phone'] },
        )
        .catch((error: Error) => this.logger.error(error.message));
    }
    console.log(`\n🍣 ===== NUEVA ORDEN #${saved.id} =====`);
    console.log(JSON.stringify(order, null, 2));
    console.log('==========================\n');
    return saved;
  }
}
