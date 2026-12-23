import {
  ConflictException,
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { parseNote, parseUntil, soldOutUntil } from './sold-out';
import { MenuItem } from './menu.entities';
import { CategoriesService } from './categories.service';
import {
  MAX_PRICE,
  parseName,
  parsePrice,
  parseStatus,
  parseTemperature,
  parseText,
} from './menu-input';
import { MenuPriceChange } from './menu-price-change.entity';
import { MenuService } from './menu.service';
import { LocationsService } from '../locations/locations.service';
import { tzOf } from '../locations/hours';

export interface MenuItemInput {
  displayName?: unknown;
  price?: unknown;
  description?: unknown;
  details?: unknown;
  categoryName?: unknown;
  categoryTemperature?: unknown;
  extras?: unknown;
  status?: unknown;
  /** true: agotado (hasta soldOutUntil, o mañana a las 5 am); false: ya hay. */
  soldOut?: unknown;
  /** Con soldOut true: hasta cuándo (ISO, máx. 14 días). Sin él, mañana a las 5 am hora del restaurante. */
  soldOutUntil?: unknown;
  /** Con soldOut true: detalle para la IA ("more arrives at 4 PM"). */
  soldOutNote?: unknown;
}

/** Categorías que se sirven frías si no se dice otra cosa. */
const COLD_BY_DEFAULT = ['sushi', 'drinks'];

/**
 * Altas y cambios del menú desde fuera (Staff Manager, de servidor a servidor).
 * Nunca se borra un platillo: se desactiva (status: inactive) para que los pedidos viejos sigan teniendo sentido.
 * Cada cambio limpia el caché del menú: la siguiente llamada ya usa los precios nuevos.
 */
@Injectable()
export class MenuAdminService {
  constructor(
    @InjectRepository(MenuItem)
    private readonly items: Repository<MenuItem>,
    @InjectRepository(MenuPriceChange)
    private readonly priceChanges: Repository<MenuPriceChange>,
    private readonly menu: MenuService,
    private readonly locations: LocationsService,
    private readonly categories: CategoriesService,
  ) {}

  /** Todo el menú de una sucursal, activos e inactivos, en el orden de las categorías. */
  async list(rawLocationId: unknown): Promise<MenuItem[]> {
    const { id: locationId } = await this.locations.require(rawLocationId);
    const all = await this.items.find({
      where: { locationId },
      order: { id: 'ASC' },
    });
    const order = (await this.categories.forLocation(locationId)).map(
      (c) => c.slug,
    );
    const rank = (slug: string) => {
      const i = order.indexOf(slug);
      return i === -1 ? order.length : i;
    };
    return all.sort(
      (a, b) => rank(a.categoryName) - rank(b.categoryName) || a.id - b.id,
    );
  }

  /** Últimos cambios de precio (de todo el menú o de un platillo). */
  async priceHistory(
    rawLocationId: unknown,
    menuItemId?: number,
    limit = 100,
  ): Promise<MenuPriceChange[]> {
    const { id: locationId } = await this.locations.require(rawLocationId);
    return this.priceChanges.find({
      where: menuItemId ? { locationId, menuItemId } : { locationId },
      order: { changedAt: 'DESC', id: 'DESC' },
      take: Math.min(Math.max(limit, 1), 500),
    });
  }

  async create(
    input: MenuItemInput & { locationId?: unknown },
    changedBy = '',
  ): Promise<MenuItem> {
    const { id: locationId } = await this.locations.require(input.locationId);
    const category = await this.categories.requireSlug(
      locationId,
      input.categoryName,
    );
    const item = this.items.create({
      locationId,
      displayName: parseName(input.displayName),
      price: parsePrice(input.price),
      description: parseText(input.description, 'description'),
      details: parseText(input.details, 'details'),
      categoryName: category,
      categoryTemperature:
        input.categoryTemperature === undefined
          ? COLD_BY_DEFAULT.includes(category)
            ? 'cold'
            : 'hot'
          : parseTemperature(input.categoryTemperature),
      extras: parseText(input.extras, 'extras'),
      status: input.status === undefined ? 'active' : parseStatus(input.status),
    });
    return this.save(item, null, changedBy);
  }

  async update(
    id: number,
    input: MenuItemInput,
    changedBy = '',
  ): Promise<MenuItem> {
    const item = await this.items.findOneBy({ id });
    if (!item) throw new NotFoundException('Platillo no encontrado.');
    const before = item.price;
    if (input.displayName !== undefined)
      item.displayName = parseName(input.displayName);
    if (input.price !== undefined) item.price = parsePrice(input.price);
    if (input.description !== undefined)
      item.description = parseText(input.description, 'description');
    if (input.details !== undefined)
      item.details = parseText(input.details, 'details');
    if (input.categoryName !== undefined)
      item.categoryName = await this.categories.requireSlug(
        item.locationId,
        input.categoryName,
      );
    if (input.categoryTemperature !== undefined)
      item.categoryTemperature = parseTemperature(input.categoryTemperature);
    if (input.extras !== undefined)
      item.extras = parseText(input.extras, 'extras');
    if (input.status !== undefined) item.status = parseStatus(input.status);
    if (input.soldOut !== undefined) {
      if (typeof input.soldOut !== 'boolean')
        throw new BadRequestException('soldOut debe ser true o false.');
      if (!input.soldOut) {
        item.soldOutUntil = null;
        item.soldOutNote = null;
      } else {
        const now = new Date();
        const until =
          input.soldOutUntil === undefined || input.soldOutUntil === null
            ? null
            : parseUntil(input.soldOutUntil, now, 'soldOutUntil');
        if (input.soldOutUntil && !until)
          throw new BadRequestException('soldOutUntil is already past.');
        item.soldOutUntil =
          until ??
          soldOutUntil(
            now,
            tzOf((await this.locations.get(item.locationId)).hours),
          );
        item.soldOutNote = parseNote(input.soldOutNote, 'soldOutNote');
      }
    }
    return this.save(item, before, changedBy);
  }

  /** Guarda y, si el precio cambió (o es alta), lo anota en el histórico. */
  private async save(
    item: MenuItem,
    oldPrice: number | null,
    changedBy: string,
  ): Promise<MenuItem> {
    try {
      const saved = await this.items.save(item);
      if (oldPrice === null || oldPrice !== saved.price) {
        await this.priceChanges.save(
          this.priceChanges.create({
            locationId: saved.locationId,
            menuItemId: saved.id,
            itemName: saved.displayName,
            oldPrice,
            newPrice: saved.price,
            changedBy: changedBy.slice(0, 120),
          }),
        );
      }
      this.menu.invalidateCache(saved.locationId);
      return saved;
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string })?.code === '23505'
      ) {
        throw new ConflictException(
          'Ya hay un platillo con ese nombre en esta sucursal.',
        );
      }
      throw error;
    }
  }
}

export { MAX_PRICE };
