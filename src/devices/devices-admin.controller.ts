import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { DevicesAuthService } from './devices-auth.service';

/** Tabletas y sus usuarios, para Staff Manager (de servidor a servidor). Header x-api-key = ADMIN_API_KEY. */
@Controller('admin/devices')
@UseGuards(AdminKeyGuard)
export class DevicesAdminController {
  constructor(private readonly auth: DevicesAuthService) {}

  /** POST /admin/devices/pair/approve { code (o el texto del QR), locationId, approvedBy?, name? } */
  @Post('pair/approve')
  @HttpCode(200)
  approve(
    @Body()
    body: {
      code?: unknown;
      locationId?: unknown;
      approvedBy?: unknown;
      name?: unknown;
    },
  ) {
    return this.auth.approvePairing(
      body?.code,
      body?.locationId,
      body?.approvedBy,
      body?.name,
    );
  }

  /** PATCH /admin/devices/:id { name } — le pone nombre a la tableta ("Caja", "Cocina"). */
  @Patch(':id')
  rename(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { name?: unknown },
  ) {
    return this.auth.rename(id, body?.name);
  }

  /** GET /admin/devices?locationId=1 — tabletas conectadas (y revocadas). */
  @Get()
  list(@Query('locationId') locationId?: string) {
    return this.auth.listSessions(Number(locationId) || undefined);
  }

  /** POST /admin/devices/:id/revoke — la tableta tendrá que volver a iniciar sesión. */
  @Post(':id/revoke')
  @HttpCode(200)
  revoke(@Param('id', ParseIntPipe) id: number) {
    return this.auth.revoke(id);
  }

  /** GET /admin/devices/users?locationId=1 */
  @Get('users')
  users(@Query('locationId') locationId?: string) {
    return this.auth.listUsers(Number(locationId) || undefined);
  }

  /** POST /admin/devices/users { username, password, locationId } */
  @Post('users')
  createUser(
    @Body()
    body: {
      username?: unknown;
      password?: unknown;
      locationId?: unknown;
    },
  ) {
    return this.auth.createUser(
      body?.username,
      body?.password,
      body?.locationId,
    );
  }

  /** PATCH /admin/devices/users/:id { password?, active? } */
  @Patch('users/:id')
  updateUser(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { password?: unknown; active?: unknown },
  ) {
    return this.auth.updateUser(id, body ?? {});
  }
}
