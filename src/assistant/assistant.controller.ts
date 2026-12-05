import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Logger,
  Post,
  UseGuards,
} from '@nestjs/common';
import { formatMenuForPrompt, MenuService } from '../menu/menu.service';
import { OrderSnapshot } from '../orders/order-draft';
import { OrdersService } from '../orders/orders.service';
import {
  buildOrder,
  money,
  OrderRequestError,
  parseCustomerName,
} from './order-request';
import type { OrderRequestBody } from './order-request';
import { ToolSecretGuard } from './tool-secret.guard';

/** Cuántas confirmaciones recordamos para no duplicar una orden si Telnyx reintenta. */
const RECENT_ORDERS_LIMIT = 500;

/**
 * Webhook tools del AI Assistant de Telnyx. Telnyx maneja toda la llamada
 * (voz, contexto, conversación) y nos llama aquí para leer el menú y mandar el pedido.
 * Los errores de validación regresan 200 con ok:false para que el modelo los lea y corrija.
 */
@Controller('assistant')
@UseGuards(ToolSecretGuard)
export class AssistantController {
  private readonly logger = new Logger(AssistantController.name);
  private readonly recent = new Map<string, object>();

  constructor(
    private readonly menu: MenuService,
    private readonly orders: OrdersService,
  ) {}

  /** Tool get_menu: el menú vigente desde Postgres (lo inactivo no aparece). */
  @Get('menu')
  async getMenu() {
    const items = await this.menu.getActiveItems();
    return { ok: true, menu: formatMenuForPrompt(items) };
  }

  /** Tool price_order: calcula el total sin mandar nada a cocina, para leérselo al cliente. */
  @Post('orders/preview')
  @HttpCode(200)
  async preview(@Body() body: OrderRequestBody) {
    try {
      const order = buildOrder(await this.menu.getActiveItems(), body ?? {});
      return { ok: true, ...this.describe(order) };
    } catch (error) {
      return this.toolError(error);
    }
  }

  /** Tool submit_order: manda el pedido confirmado a cocina. */
  @Post('orders')
  @HttpCode(200)
  async submit(
    @Body() body: OrderRequestBody,
    @Headers('x-telnyx-call-control-id') callControlId?: string,
  ) {
    const callId = callControlId?.slice(0, 200) || `assistant-${Date.now()}`;
    const previous = callControlId ? this.recent.get(callId) : undefined;
    if (previous) return previous; // reintento de la misma llamada: no se duplica

    try {
      const customerName = parseCustomerName(body?.customer_name);
      const order = buildOrder(await this.menu.getActiveItems(), body ?? {});
      this.orders.submit({
        ...order,
        callId,
        customerName,
        customerPhone:
          typeof body.customer_phone === 'string'
            ? body.customer_phone.slice(0, 32)
            : '',
        confirmedAt: new Date().toISOString(),
      });
      const response = {
        ok: true,
        status: 'sent_to_kitchen',
        ...this.describe(order),
      };
      this.remember(callId, response);
      return response;
    } catch (error) {
      return this.toolError(error);
    }
  }

  private describe(order: OrderSnapshot) {
    return {
      items: order.lines.map((line) => ({
        name: line.name,
        quantity: line.quantity,
        notes: line.notes,
        subtotal: money(line.subtotal),
      })),
      total: money(order.total),
      note: 'Total before tax. Read this total to the caller; do not compute prices yourself.',
    };
  }

  private toolError(error: unknown) {
    if (error instanceof OrderRequestError) {
      return { ok: false, error: error.message };
    }
    this.logger.error((error as Error).message);
    return {
      ok: false,
      error:
        'The ordering system had a problem. Apologize and ask the caller to try again in a moment.',
    };
  }

  private remember(callId: string, response: object) {
    this.recent.set(callId, response);
    if (this.recent.size > RECENT_ORDERS_LIMIT) {
      const oldest = this.recent.keys().next();
      if (!oldest.done) this.recent.delete(oldest.value);
    }
  }
}
