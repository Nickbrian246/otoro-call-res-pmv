import {
  Body,
  Controller,
  Param,
  ParseIntPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { parseTicket } from '../locations/locations.service';
import { PrintJobsService } from './print-jobs.service';

/** Vista previa del ticket de una sucursal (Staff Manager, header x-api-key = ADMIN_API_KEY). */
@Controller('admin/locations')
@UseGuards(AdminKeyGuard)
export class TicketAdminController {
  constructor(private readonly printJobs: PrintJobsService) {}

  /**
   * POST { ticket?: TicketSettings } → { text, width }. Con `ticket`, muestra esa configuración sin guardarla
   * (lo que se está editando); sin él, la guardada.
   */
  @Post(':id/ticket-preview')
  preview(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { ticket?: unknown },
  ) {
    const ticket = body?.ticket;
    return this.printJobs.preview(
      id,
      ticket === undefined ? undefined : parseTicket(ticket),
    );
  }
}
