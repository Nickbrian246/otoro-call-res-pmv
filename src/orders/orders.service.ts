import { isTestOrderCaller } from './test-callers';
import { orderAlertFor } from './order-alert';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Customer } from '../customers/customer.entity';
import { OrderSnapshot } from './order-draft';
import { OrderEvents } from './order-events';
import { PhoneOrder } from './phone-order.entity';
import { PrintJobsService } from './print-jobs.service';

export interface ConfirmedOrder extends OrderSnapshot {
  callId: string;
  locationId: number;
  /** Nombre de la sucursal, solo para los logs. */
  locationName?: string;
  customerPhone: string;
  customerName: string;
  confirmedAt: string;
  /** Hora de recogida programada (ISO), si el cliente la pidió. */
  pickupAt?: string | null;
}

/** Lo que el resto de la app necesita de OrdersService (para simularlo en pruebas). */
export interface OrderSink {
  submit(order: ConfirmedOrder): unknown;
}

/** Clave del candado de Postgres para numerar pedidos (junto con la sucursal). */
const ORDER_NUMBER_LOCK = 4242;

@Injectable()
export class OrdersService implements OrderSink {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @InjectRepository(PhoneOrder)
    private readonly orders: Repository<PhoneOrder>,
    @InjectRepository(Customer)
    private readonly customers: Repository<Customer>,
    private readonly events: OrderEvents,
    private readonly printJobs: PrintJobsService,
  ) {}

  /**
   * Punto único por donde pasa toda orden confirmada: se guarda (para cerrarla al recogerla y para
   * recordar lo que pide cada cliente) se avisa a la tableta y se manda el ticket a la cola de impresión.
   */
  /** Guarda el nombre que dio el cliente (el último gana). Nunca rompe el pedido. */
  private async rememberName(phone: string, name: string): Promise<void> {
    if (!phone || !name.trim()) return;
    await this.customers
      .upsert(
        { phone: phone.slice(0, 32), name: name.slice(0, 100) },
        { conflictPaths: ['phone'] },
      )
      .catch((error: Error) => this.logger.error(error.message));
  }

  async submit(order: ConfirmedOrder): Promise<PhoneOrder> {
    // Números de prueba (ORDER_TEST_CALLERS): la llamada sigue igual, pero el pedido NO se guarda,
    // no llega a la tableta ni se imprime. La IA cierra sin número de orden.
    if (isTestOrderCaller(order.customerPhone)) {
      this.logger.warn(
        `PRUEBA: pedido de ${order.customerPhone} no enviado a cocina (ORDER_TEST_CALLERS): ${JSON.stringify(order.lines)}`,
      );
      // El nombre sí se recuerda (como en un pedido real): si el cliente lo corrigió, la próxima
      // llamada ya pregunta por el nuevo en vez de repetir el viejo.
      await this.rememberName(order.customerPhone, order.customerName);
      return { id: 0, number: null } as unknown as PhoneOrder;
    }
    // El número corre por sucursal. El candado (por sucursal) evita que dos llamadas al mismo tiempo
    // saquen el mismo número.
    // Primer aviso (no recogió un pedido): se le toma, pero la tableta lo marca en grande (Nick, 26 dic.).
    const caller = await this.customers
      .findOneBy({ phone: order.customerPhone.slice(0, 32) })
      .catch(() => null);
    const alert = orderAlertFor(caller?.list);
    const saved = await this.orders.manager.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock($1, $2)', [
        ORDER_NUMBER_LOCK,
        order.locationId,
      ]);
      const [row] = await m.query<{ next: number | string }[]>(
        'SELECT COALESCE(MAX(number), 0) + 1 AS next FROM phone_orders WHERE location_id = $1',
        [order.locationId],
      );
      return m.getRepository(PhoneOrder).save(
        m.getRepository(PhoneOrder).create({
          number: Number(row?.next ?? 1),
          callId: order.callId.slice(0, 200),
          locationId: order.locationId,
          customerPhone: order.customerPhone.slice(0, 32),
          customerName: order.customerName.slice(0, 100),
          lines: order.lines,
          total: order.total,
          status: 'pending',
          pickupAt: order.pickupAt ? new Date(order.pickupAt) : null,
          alert,
        }),
      );
    });
    // Recuerda el nombre que dio; los contadores se mueven al cerrar el pedido.
    await this.rememberName(order.customerPhone, saved.customerName);
    const where = order.locationName || `sucursal ${order.locationId}`;
    // Aviso a la tableta y ticket para la impresora. Si algo de esto falla, el pedido ya quedó guardado.
    this.events.emit({ type: 'order.created', order: saved });
    await this.printJobs
      .enqueue(saved)
      .catch((error: Error) =>
        this.logger.error(
          `Ticket #${saved.number ?? saved.id} (${where}): ${error.message}`,
        ),
      );
    console.log(
      `\n🍣 ===== NUEVA ORDEN #${saved.number ?? saved.id} · ${where} (id ${saved.id}) =====`,
    );
    console.log(JSON.stringify(order, null, 2));
    console.log('==========================\n');
    return saved;
  }
}
