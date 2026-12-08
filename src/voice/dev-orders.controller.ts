import { Body, Controller, NotFoundException, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LocationsService } from '../locations/locations.service';
import { MenuService } from '../menu/menu.service';
import { OrdersService } from '../orders/orders.service';

const NAMES = [
  'Ana',
  'Luis',
  'Maria',
  'John',
  'Sarah',
  'Mike',
  'Carmen',
  'David',
];
const NOTES = [
  '',
  '',
  'steamed rice',
  'fried rice',
  'no onions',
  'extra yum yum sauce',
];
const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];

/**
 * Pedidos de prueba sin llamar ni usar OpenAI: POST /dev/orders { locationId?, count? }.
 * Pasan por el mismo camino que un pedido real (se guardan, avisan por WebSocket y generan el ticket).
 * Solo existe fuera de producción.
 */
@Controller('dev')
export class DevOrdersController {
  constructor(
    private readonly config: ConfigService,
    private readonly locations: LocationsService,
    private readonly menu: MenuService,
    private readonly orders: OrdersService,
  ) {}

  @Post('orders')
  async create(@Body() body: { locationId?: unknown; count?: unknown }) {
    if (this.config.get<boolean>('isProduction')) throw new NotFoundException();
    const location =
      body?.locationId !== undefined
        ? await this.locations.require(body.locationId)
        : await this.locations.main();
    const items = await this.menu.getActiveItems(location.id);
    if (!items.length) {
      throw new NotFoundException(`${location.name} no tiene menú activo.`);
    }
    const count = Math.min(Math.max(Number(body?.count) || 1, 1), 20);
    const created: unknown[] = [];
    for (let n = 0; n < count; n++) {
      const chosen = [
        ...new Set(
          Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () =>
            pick(items),
          ),
        ),
      ];
      const lines = chosen.map((item, index) => {
        const quantity = 1 + Math.floor(Math.random() * 2);
        return {
          line: index + 1,
          itemId: item.id,
          name: item.displayName,
          unitPrice: item.price,
          quantity,
          notes: pick(NOTES),
          subtotal: Math.round(item.price * quantity * 100) / 100,
        };
      });
      created.push(
        await this.orders.submit({
          callId: `DEV${Date.now()}${n}`,
          locationId: location.id,
          customerPhone: `+1205555${String(1000 + Math.floor(Math.random() * 9000))}`,
          customerName: pick(NAMES),
          confirmedAt: new Date().toISOString(),
          lines,
          total:
            Math.round(lines.reduce((s, l) => s + l.subtotal, 0) * 100) / 100,
        }),
      );
    }
    return created;
  }
}
