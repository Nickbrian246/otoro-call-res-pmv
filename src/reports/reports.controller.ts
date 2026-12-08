import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { ReportsService } from './reports.service';

/** Reportes para Staff Manager (de servidor a servidor). Header x-api-key = ADMIN_API_KEY. */
@Controller('admin/reports')
@UseGuards(AdminKeyGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** GET /admin/reports?locationId=1&from=2026-12-01&to=2026-12-07 → llamadas, pedidos y resumen por día. */
  @Get()
  get(
    @Query('locationId') locationId: string,
    @Query('from') from: string,
    @Query('to') to: string,
  ) {
    return this.reports.report(Number(locationId), from ?? '', to ?? '');
  }
}
