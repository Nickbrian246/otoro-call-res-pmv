import { restaurantDay } from '../orders/pickup-time';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Ip,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CustomersService } from '../customers/customers.service';
import { LocationsService } from '../locations/locations.service';
import { PrintJobsService } from '../orders/print-jobs.service';
import { forTablet } from '../orders/order-alert';
import type { DeviceRequest } from './device-auth.guard';
import { DeviceAuthGuard } from './device-auth.guard';
import { DevicesAuthService } from './devices-auth.service';
import { MissedCallsService } from '../reports/missed-calls.service';
import { tzOf } from '../locations/hours';

/**
 * Inicio de sesión de la tableta (sin token todavía). Dos formas:
 * - QR: POST /devices/pair → muestra el QR; el jefe lo escanea en Staff Manager; la tableta consulta
 *   POST /devices/pair/poll hasta recibir su token.
 * - Usuario y contraseña: POST /devices/login.
 */
@Controller('devices')
export class DevicesLoginController {
  constructor(private readonly auth: DevicesAuthService) {}

  /** POST /devices/pair { name? } → { code, display, qr, pollToken, expiresAt } */
  @Post('pair')
  pair(@Body() body: { name?: unknown }, @Ip() ip: string) {
    return this.auth.startPairing(body?.name, ip);
  }

  /** POST /devices/pair/poll { pollToken } → { status: pending | approved | expired, token?, device? } */
  @Post('pair/poll')
  @HttpCode(200)
  poll(@Body() body: { pollToken?: unknown }) {
    return this.auth.pollPairing(body?.pollToken);
  }

  /** POST /devices/login { username, password, name? } → { token, device } */
  @Post('login')
  @HttpCode(200)
  login(
    @Body() body: { username?: unknown; password?: unknown; name?: unknown },
    @Ip() ip: string,
  ) {
    return this.auth.login(body?.username, body?.password, body?.name, ip);
  }
}

/**
 * Para la tableta / el teléfono que imprime, ya con sesión (Authorization: Bearer <token>).
 * Todo es de la sucursal de la tableta. La impresora no tiene internet: la app recibe los tickets aquí
 * (o por el WebSocket /devices/ws), los imprime por Bluetooth o por la Wi-Fi local y confirma con ack.
 */
@Controller('devices')
@UseGuards(DeviceAuthGuard)
export class DevicesController {
  constructor(
    private readonly printJobs: PrintJobsService,
    private readonly customers: CustomersService,
    private readonly locations: LocationsService,
    private readonly auth: DevicesAuthService,
    private readonly missed: MissedCallsService,
  ) {}

  /** GET /devices/missed-calls?all=1 — Missed Orders: llamadas sin pedido (por defecto solo las no atendidas). */
  @Get('missed-calls')
  missedCalls(
    @Req() req: DeviceRequest,
    @Query('all') all?: string,
    @Query('limit') limit?: string,
  ) {
    return this.missed.list(
      req.device.locationId,
      all === '1' || all === 'true',
      Number(limit) || 50,
    );
  }

  /** POST /devices/missed-calls/:id/resolve { resolved?: boolean } — marcarla como atendida (o deshacer). */
  @Post('missed-calls/:id/resolve')
  @HttpCode(200)
  resolveMissed(
    @Req() req: DeviceRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { resolved?: unknown },
  ) {
    return this.missed.resolve(
      id,
      req.device.locationId,
      body?.resolved !== false,
    );
  }

  /** GET /devices/me — la tableta y su sucursal. */
  @Get('me')
  async me(@Req() req: DeviceRequest) {
    const location = await this.locations.get(req.device.locationId);
    return {
      device: { id: req.device.id, name: req.device.name },
      location: { id: location.id, name: location.name },
    };
  }

  /** POST /devices/logout — revoca el token de esta tableta. */
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: DeviceRequest) {
    await this.auth.revoke(req.device.id);
  }

  /** GET /devices/orders?status=pending — pedidos de la sucursal (por si se cayó el WebSocket). */
  @Get('orders')
  async orders(
    @Req() req: DeviceRequest,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
    @Query('date') date?: string,
  ) {
    // Historial (pedidos cerrados): por defecto solo los de hoy; con ?date=YYYY-MM-DD, los de ese día
    // (día de la sucursal, en su zona horaria). Los pendientes se ven siempre, sin filtro de fecha.
    const history = !!status && !status.split(',').includes('pending');
    const day =
      history || date
        ? restaurantDay(
            date,
            undefined,
            tzOf((await this.locations.get(req.device.locationId)).hours),
          )
        : undefined;
    const orders = await this.customers.listOrders(
      status,
      Number(limit) || 50,
      req.device.locationId,
      day,
    );
    return orders.map(forTablet);
  }

  /** POST /devices/orders/:id/status { status: picked_up | no_show | cancelled } */
  @Post('orders/:id/status')
  @HttpCode(200)
  setStatus(
    @Req() req: DeviceRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { status?: unknown },
  ) {
    return this.customers.setOrderStatus(
      id,
      body?.status,
      req.device.locationId,
    );
  }

  /** POST /devices/orders/:id/reprint — vuelve a mandar el ticket a la impresora. */
  @Post('orders/:id/reprint')
  reprint(@Req() req: DeviceRequest, @Param('id', ParseIntPipe) id: number) {
    return this.printJobs.reprint(id, req.device.locationId);
  }

  /** GET /devices/print-jobs?status=pending — tickets por imprimir, del más viejo al más nuevo. */
  @Get('print-jobs')
  jobs(
    @Req() req: DeviceRequest,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    return this.printJobs.list(
      req.device.locationId,
      status ?? 'pending',
      Number(limit) || 50,
    );
  }

  /** POST /devices/print-jobs/:id/ack { status: printed | failed, error? } */
  @Post('print-jobs/:id/ack')
  @HttpCode(200)
  ack(
    @Req() req: DeviceRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { status?: unknown; error?: unknown },
  ) {
    return this.printJobs.ack(
      id,
      req.device.locationId,
      body?.status,
      body?.error,
    );
  }
}
