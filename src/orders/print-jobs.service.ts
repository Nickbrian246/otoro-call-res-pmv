import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { OrderEvents } from './order-events';
import { PhoneOrder } from './phone-order.entity';
import {
  PRINT_JOB_STATUSES,
  PrintJob,
  PrintJobStatus,
} from './print-job.entity';
import { spokenRestaurantName } from '../ai/restaurant-name';
import { DEFAULT_TICKET_WIDTH, renderTicket } from './ticket';
import { resolveTicketSettings, type TicketSettings } from './ticket-settings';
import type { PhoneOrder as Order } from './phone-order.entity';
import { LocationsService } from '../locations/locations.service';
import { tzOf } from '../locations/hours';

/** Cola de tickets para el teléfono/tableta que imprime (la impresora no tiene internet). */
@Injectable()
export class PrintJobsService {
  private readonly width: number;

  constructor(
    @InjectRepository(PrintJob) private readonly jobs: Repository<PrintJob>,
    @InjectRepository(PhoneOrder)
    private readonly orders: Repository<PhoneOrder>,
    private readonly events: OrderEvents,
    private readonly locations: LocationsService,
    config: ConfigService,
  ) {
    this.width = config.get<number>('printTicketWidth') ?? DEFAULT_TICKET_WIDTH;
    this.brand = config.get<string>('restaurantBrand') ?? 'Otoro Hibachi';
  }

  private readonly brand: string;

  /** Nombre de arriba del ticket si el gerente no puso otro: "Otoro Hibachi Hoover". */
  private nameOf(location: { name: string }): string {
    return spokenRestaurantName(this.brand, location.name);
  }

  /** Crea el ticket de un pedido y avisa a los dispositivos conectados. */
  async enqueue(
    order: PhoneOrder,
    kind: PrintJob['kind'] = 'order',
  ): Promise<PrintJob> {
    const location = await this.locations.get(order.locationId);
    const job = await this.jobs.save(
      this.jobs.create({
        orderId: order.id,
        locationId: order.locationId,
        kind,
        text: renderTicket(
          order,
          this.nameOf(location),
          this.width,
          kind === 'reprint',
          resolveTicketSettings(location.ticket),
          tzOf(location.hours),
        ),
      }),
    );
    this.events.emit({ type: 'print.job', job });
    return job;
  }

  /**
   * Vista previa del ticket con un pedido de ejemplo, para Staff Manager. Con `settings` usa esa configuración
   * (lo que se está editando, aún sin guardar); sin ella, la guardada de la sucursal.
   */
  async preview(
    locationId: number,
    settings?: TicketSettings | null,
  ): Promise<{ text: string; width: number }> {
    const location = await this.locations.get(locationId);
    const resolved = resolveTicketSettings(
      settings === undefined ? location.ticket : settings,
    );
    const sample = {
      id: 123,
      customerName: 'Maria Lopez',
      customerPhone: '+12055550123',
      lines: [
        {
          itemId: 1,
          name: 'Hibachi Chicken & Shrimp',
          unitPrice: 19.95,
          quantity: 2,
          notes: 'fried rice, extra yum yum sauce',
          subtotal: 39.9,
        },
        {
          itemId: 2,
          name: 'California Roll',
          unitPrice: 7.5,
          quantity: 1,
          notes: '',
          subtotal: 7.5,
        },
      ],
      total: 47.4,
      createdAt: new Date(),
    } as unknown as Order;
    return {
      text: renderTicket(
        sample,
        this.nameOf(location),
        this.width,
        false,
        resolved,
        tzOf(location.hours),
      ),
      width: resolved.width ?? this.width,
    };
  }

  /** Reimprimir un pedido (por ejemplo si se acabó el papel). */
  async reprint(orderId: number, locationId: number): Promise<PrintJob> {
    const order = await this.orders.findOneBy({ id: orderId, locationId });
    if (!order) throw new NotFoundException('Pedido no encontrado.');
    return this.enqueue(order, 'reprint');
  }

  /** Tickets de una sucursal, del más viejo al más nuevo. */
  list(
    locationId: number,
    status = 'pending',
    limit = 50,
  ): Promise<PrintJob[]> {
    const statuses = status
      .split(',')
      .map((s) => s.trim())
      .filter((s): s is PrintJobStatus =>
        (PRINT_JOB_STATUSES as readonly string[]).includes(s),
      );
    return this.jobs.find({
      where: {
        locationId,
        status: In(statuses.length ? statuses : ['pending']),
      },
      order: { createdAt: 'ASC' },
      take: Math.min(Math.max(limit, 1), 200),
    });
  }

  /**
   * El dispositivo confirma: { status: "printed" } o { status: "failed", error }. Un "failed" vuelve a quedar
   * pendiente para reintentar (hasta 5 intentos); "printed" es definitivo y repetirlo no hace nada.
   */
  async ack(
    id: number,
    locationId: number,
    status: unknown,
    error?: unknown,
  ): Promise<PrintJob> {
    if (status !== 'printed' && status !== 'failed') {
      throw new BadRequestException('status debe ser printed o failed.');
    }
    const job = await this.jobs.findOneBy({ id, locationId });
    if (!job) throw new NotFoundException('Ticket no encontrado.');
    if (job.status === 'printed') return job;
    job.attempts++;
    if (status === 'printed') {
      job.status = 'printed';
      job.printedAt = new Date();
      job.lastError = '';
    } else {
      job.lastError = (
        typeof error === 'string' ? error : 'Error al imprimir'
      ).slice(0, 500);
      job.status = job.attempts >= 5 ? 'failed' : 'pending';
    }
    return this.jobs.save(job);
  }
}
