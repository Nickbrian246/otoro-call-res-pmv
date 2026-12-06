import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import type { LocationInput } from './locations.service';
import { LocationsService } from './locations.service';

/** Sucursales (Staff Manager, de servidor a servidor). Header x-api-key = ADMIN_API_KEY. */
@Controller('admin/locations')
@UseGuards(AdminKeyGuard)
export class LocationsController {
  constructor(private readonly locations: LocationsService) {}

  @Get()
  list() {
    return this.locations.list();
  }

  /** POST { name, phoneNumbers?: ["+1205..."], externalRef?: "<id de la sucursal en Staff Manager>" } */
  @Post()
  create(@Body() body: LocationInput) {
    return this.locations.create(body ?? {});
  }

  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() body: LocationInput) {
    return this.locations.update(id, body ?? {});
  }
}
