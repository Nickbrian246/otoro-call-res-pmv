import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AdminKeyGuard } from './admin-key.guard';
import type { ManagerInput } from './managers.service';
import { ManagersService } from './managers.service';

/** Teléfonos de gerentes a los que la IA transfiere cuando el cliente pide (o necesita) a un humano. */
@Controller('managers')
@UseGuards(AdminKeyGuard)
export class ManagersController {
  constructor(private readonly managers: ManagersService) {}

  @Get()
  list() {
    return this.managers.list();
  }

  @Post()
  create(@Body() body: ManagerInput) {
    return this.managers.create(body ?? {});
  }

  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() body: ManagerInput) {
    return this.managers.update(id, body ?? {});
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.managers.remove(id);
  }
}
