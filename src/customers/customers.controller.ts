import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { CustomersService } from './customers.service';

/**
 * Pedidos por teléfono y listas de clientes, para la app del restaurante (vía Staff Manager).
 * Header x-api-key = ADMIN_API_KEY.
 */
@Controller()
@UseGuards(AdminKeyGuard)
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  /** GET /orders?status=pending,picked_up&limit=50&locationId=1 (sin locationId: todas las sucursales) */
  @Get('orders')
  orders(
    @Query('status') status?: string,
    @Query('limit') limit?: string,
    @Query('locationId') locationId?: string,
  ) {
    return this.customers.listOrders(
      status,
      Number(limit) || 50,
      Number(locationId) || undefined,
    );
  }

  /** PATCH /orders/:id { status: picked_up | no_show | cancelled } */
  @Patch('orders/:id')
  setOrderStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { status?: unknown },
  ) {
    return this.customers.setOrderStatus(id, body?.status);
  }

  /** GET /customers?list=blacklist */
  @Get('customers')
  list(@Query('list') list?: string) {
    return this.customers.listCustomers(list);
  }

  /** GET /customers/:phone — cliente, sus últimos pedidos y lo que sabe la IA de él. */
  @Get('customers/:phone')
  get(@Param('phone') phone: string) {
    return this.customers.getCustomer(phone);
  }

  /** PATCH /customers/:phone { list: none | whitelist | blacklist, reason? } */
  @Patch('customers/:phone')
  setList(
    @Param('phone') phone: string,
    @Body() body: { list?: unknown; reason?: unknown },
  ) {
    return this.customers.setList(phone, body?.list, body?.reason);
  }
}
