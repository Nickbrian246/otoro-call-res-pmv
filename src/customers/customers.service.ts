import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository, Between } from 'typeorm';
import { OrderEvents } from '../orders/order-events';
import { MenuService } from '../menu/menu.service';
import {
  PHONE_ORDER_STATUSES,
  PhoneOrder,
  PhoneOrderStatus,
} from '../orders/phone-order.entity';
import { CUSTOMER_LISTS, Customer, CustomerList } from './customer.entity';
import { nextList } from './list-rules';
import { CallerProfile, usualOrder } from './usual-order';

/** Pedidos recientes que se miran para encontrar "lo de siempre". */
const RECENT_ORDERS = 10;

const normalizePhone = (value: string) => {
  const phone = decodeURIComponent(value).replace(/[\s().-]/g, '');
  if (!/^\+?\d{7,15}$/.test(phone)) {
    throw new BadRequestException('Teléfono inválido.');
  }
  return phone.startsWith('+') ? phone : `+${phone}`;
};

@Injectable()
export class CustomersService {
  constructor(
    @InjectRepository(Customer)
    private readonly customers: Repository<Customer>,
    @InjectRepository(PhoneOrder)
    private readonly orders: Repository<PhoneOrder>,
    private readonly menu: MenuService,
    private readonly events: OrderEvents,
  ) {}

  /** Lo que la IA debe saber de quien llama. null si nunca ha llamado. */
  async profile(
    phone: string,
    locationId: number,
  ): Promise<CallerProfile | null> {
    if (!phone) return null;
    const customer = await this.customers.findOneBy({ phone });
    const recent = await this.orders.find({
      where: { customerPhone: phone, status: Not('cancelled') },
      order: { createdAt: 'DESC' },
      take: RECENT_ORDERS,
    });
    if (!customer && !recent.length) return null;
    const active = new Set(
      (await this.menu.getActiveItems(locationId)).map((i) => i.id),
    );
    return {
      name: customer?.name ?? recent[0]?.customerName ?? '',
      list: customer?.list ?? 'none',
      usual: usualOrder(recent, active),
    };
  }

  /** Pedidos por estado; con locationId solo los de esa sucursal. */
  listOrders(
    status?: string,
    limit = 50,
    locationId?: number,
    day?: { from: Date; to: Date },
  ) {
    const statuses = (status ?? 'pending')
      .split(',')
      .filter((s): s is PhoneOrderStatus =>
        (PHONE_ORDER_STATUSES as readonly string[]).includes(s),
      );
    return this.orders.find({
      where: {
        status: In(statuses.length ? statuses : ['pending']),
        ...(locationId ? { locationId } : {}),
        ...(day ? { createdAt: Between(day.from, day.to) } : {}),
      },
      order: { createdAt: 'DESC' },
      take: Math.min(Math.max(limit, 1), 200),
    });
  }

  /** Cierra un pedido (recogido / no vino / cancelado) y aplica las reglas de listas. */
  async setOrderStatus(id: number, status: unknown, locationId?: number) {
    if (
      typeof status !== 'string' ||
      !(PHONE_ORDER_STATUSES as readonly string[]).includes(status) ||
      status === 'pending'
    ) {
      throw new BadRequestException(
        'status debe ser picked_up, no_show o cancelled.',
      );
    }
    const order = await this.orders.findOneBy({ id });
    if (!order || (locationId && order.locationId !== locationId)) {
      throw new NotFoundException('Pedido no encontrado.');
    }
    if (order.status !== 'pending') {
      throw new BadRequestException('Ese pedido ya estaba cerrado.');
    }
    order.status = status as PhoneOrderStatus;
    order.closedAt = new Date();
    await this.orders.save(order);

    let customer: Customer | null = null;
    if (order.customerPhone && status !== 'cancelled') {
      customer =
        (await this.customers.findOneBy({ phone: order.customerPhone })) ??
        this.customers.create({
          phone: order.customerPhone,
          name: order.customerName,
        });
      if (status === 'picked_up') customer.pickedUpCount++;
      if (status === 'no_show') customer.noShowCount++;
      const change = nextList(customer, order.status);
      if (change) {
        customer.list = change.list;
        customer.listReason =
          change.list === 'blacklist' || change.list === 'warning'
            ? `${change.reason} (#${order.id})`
            : change.reason;
        customer.listUpdatedAt = new Date();
        // Recogió después del primer aviso: el contador de no recogidos vuelve a cero (Nick, 26 dic.).
        if (change.resetNoShows) customer.noShowCount = 0;
      }
      customer = await this.customers.save(customer);
    }
    this.events.emit({ type: 'order.updated', order });
    return { order, customer };
  }

  listCustomers(list?: string) {
    const where =
      list && (CUSTOMER_LISTS as readonly string[]).includes(list)
        ? { list: list as CustomerList }
        : {};
    return this.customers.find({
      where,
      order: { listUpdatedAt: 'DESC', updatedAt: 'DESC' },
      take: 500,
    });
  }

  async getCustomer(rawPhone: string) {
    const phone = normalizePhone(rawPhone);
    const customer = await this.customers.findOneBy({ phone });
    if (!customer) throw new NotFoundException('Cliente no encontrado.');
    const orders = await this.orders.find({
      where: { customerPhone: phone },
      order: { createdAt: 'DESC' },
      take: 20,
    });
    // El "pedido habitual" se calcula con el menú de la sucursal de su último pedido.
    const locationId = orders[0]?.locationId ?? 1;
    return {
      customer,
      orders,
      profile: await this.profile(phone, locationId),
    };
  }

  /**
   * Una persona pone o quita al cliente de una lista. En whitelist/blacklist/warning las reglas automáticas ya no
   * lo mueven; quitarlo de la lista ("none") lo regresa a las reglas automáticas, para que un nuevo pedido no
   * recogido vuelva a contar (Nick, 26 dic.: limpió la lista negra).
   */
  async setList(rawPhone: string, list: unknown, reason: unknown) {
    if (
      typeof list !== 'string' ||
      !(CUSTOMER_LISTS as readonly string[]).includes(list)
    ) {
      throw new BadRequestException(
        'list debe ser none, whitelist, warning o blacklist.',
      );
    }
    const phone = normalizePhone(rawPhone);
    const customer =
      (await this.customers.findOneBy({ phone })) ??
      this.customers.create({ phone });
    customer.list = list as CustomerList;
    customer.listManual = list !== 'none';
    customer.listReason =
      typeof reason === 'string' ? reason.trim().slice(0, 200) : '';
    customer.listUpdatedAt = new Date();
    return this.customers.save(customer);
  }
}
