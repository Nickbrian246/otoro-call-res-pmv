import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { ForwardingService } from './forwarding.service';

/** Botón de emergencia (Staff Manager, de servidor a servidor). Header x-api-key = ADMIN_API_KEY. */
@Controller('admin/locations/:id/forwarding')
@UseGuards(AdminKeyGuard)
export class ForwardingController {
  constructor(private readonly forwarding: ForwardingService) {}

  /** GET → { mode: ai|manager, fallback, managerName, managerPhone, numbers } */
  @Get()
  get(@Param('id', ParseIntPipe) id: number) {
    return this.forwarding.get(id);
  }

  /** PUT { mode: "manager" | "ai", by? } */
  @Put()
  set(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { mode?: unknown; by?: unknown },
  ) {
    return this.forwarding.set(
      id,
      body?.mode,
      typeof body?.by === 'string' ? body.by.slice(0, 80) : '',
    );
  }
}
