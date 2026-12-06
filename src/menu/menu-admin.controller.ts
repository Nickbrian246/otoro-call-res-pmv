import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminKeyGuard } from '../managers/admin-key.guard';
import { MENU_CATEGORIES } from './menu.entities';
import type { MenuItemInput } from './menu-admin.service';
import { MAX_PRICE, MenuAdminService } from './menu-admin.service';

/**
 * Menú y precios por sucursal, para Staff Manager (de servidor a servidor, nunca desde el navegador).
 * Header x-api-key = ADMIN_API_KEY. Opcional x-changed-by: quién hizo el cambio (va al histórico de precios).
 */
@Controller('admin/menu')
@UseGuards(AdminKeyGuard)
export class MenuAdminController {
  constructor(private readonly admin: MenuAdminService) {}

  /** GET /admin/menu?locationId=1 — todos los platillos de la sucursal (activos e inactivos) y las categorías. */
  @Get()
  async list(@Query('locationId') locationId?: string) {
    return {
      categories: MENU_CATEGORIES,
      maxPrice: MAX_PRICE,
      items: await this.admin.list(locationId),
    };
  }

  /** GET /admin/menu/price-history?locationId=1&itemId=12&limit=100 — histórico, lo más nuevo primero. */
  @Get('price-history')
  history(
    @Query('locationId') locationId?: string,
    @Query('itemId') itemId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.admin.priceHistory(
      locationId,
      Number(itemId) || undefined,
      Number(limit) || 100,
    );
  }

  /** POST /admin/menu { locationId, displayName, price, categoryName, description?, details?, extras?, categoryTemperature?, status? } */
  @Post()
  create(
    @Body() body: MenuItemInput & { locationId?: unknown },
    @Headers('x-changed-by') changedBy?: string,
  ) {
    return this.admin.create(body ?? {}, decodeHeader(changedBy));
  }

  /** PATCH /admin/menu/:id — cualquier campo; { status: "inactive" } lo quita del menú de la IA. */
  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: MenuItemInput,
    @Headers('x-changed-by') changedBy?: string,
  ) {
    return this.admin.update(id, body ?? {}, decodeHeader(changedBy));
  }
}

/** x-changed-by llega con encodeURIComponent (los headers no admiten acentos). */
function decodeHeader(value?: string): string {
  if (!value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
