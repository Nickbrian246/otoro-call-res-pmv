import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { Repository } from 'typeorm';
import { LocationsService } from '../locations/locations.service';
import { MenuCategory, MenuItem } from './menu.entities';
export { formatMenuForPrompt } from './menu-prompt';

/** Datos del menú. Se cargan solos si la tabla está vacía; `npm run db:seed` los recarga. */
const SEED_FILE = join(process.cwd(), 'db', 'menu_items.sql');

/** Cada cuánto se vuelve a leer el menú de Postgres. */
const CACHE_TTL_MS = 60_000;

export interface ActiveMenu {
  /** Platillos activos de categorías activas. */
  items: MenuItem[];
  /** Todas las categorías de la sucursal, en orden (activas e inactivas). */
  categories: MenuCategory[];
}

@Injectable()
export class MenuService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MenuService.name);
  /** Un caché por sucursal. */
  private readonly cache = new Map<
    number,
    { menu: ActiveMenu; expiresAt: number }
  >();

  constructor(
    @InjectRepository(MenuItem)
    private readonly items: Repository<MenuItem>,
    @InjectRepository(MenuCategory)
    private readonly categories: Repository<MenuCategory>,
    private readonly locations: LocationsService,
  ) {}

  async onApplicationBootstrap() {
    // La sucursal principal (id 1) tiene que existir antes de cargar el menú de ejemplo, que va a ella.
    const main = await this.locations.main();
    if ((await this.items.count()) === 0) {
      await this.items.query(await readFile(SEED_FILE, 'utf8'));
      this.logger.log(`Menú cargado desde ${SEED_FILE}`);
    }
    await this.getActiveMenu(main.id); // deja el caché caliente antes de la primera llamada
  }

  /** Platillos activos (de categorías activas) de una sucursal. */
  async getActiveItems(locationId: number): Promise<MenuItem[]> {
    return (await this.getActiveMenu(locationId)).items;
  }

  /**
   * Menú de una sucursal para la IA. Se sirve desde memoria (sin tocar la red ni la DB) y se refresca de
   * Postgres como máximo una vez por minuto.
   */
  async getActiveMenu(locationId: number): Promise<ActiveMenu> {
    const cached = this.cache.get(locationId);
    if (cached && cached.expiresAt > Date.now()) return cached.menu;
    try {
      const [items, categories] = await Promise.all([
        this.items.find({
          where: { status: 'active', locationId },
          order: { id: 'ASC' },
        }),
        this.categories.find({
          where: { locationId },
          order: { position: 'ASC', id: 'ASC' },
        }),
      ]);
      const off = new Set(
        categories.filter((c) => !c.active).map((c) => c.slug),
      );
      const menu = {
        items: items.filter((i) => !off.has(i.categoryName)),
        categories,
      };
      this.cache.set(locationId, {
        menu,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
      return menu;
    } catch (error) {
      // Si Postgres falla a media operación, seguimos atendiendo con el último menú conocido.
      if (!cached) throw error;
      this.logger.error(
        `No se pudo refrescar el menú: ${(error as Error).message}`,
      );
      return cached.menu;
    }
  }

  /** Fuerza la relectura en la siguiente consulta (cuando se edita el menú desde Staff Manager). */
  invalidateCache(locationId?: number): void {
    if (locationId === undefined) this.cache.clear();
    else this.cache.delete(locationId);
  }
}
