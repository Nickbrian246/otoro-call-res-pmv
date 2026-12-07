import { promptDetails } from './prompt-details';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { Repository } from 'typeorm';
import { LocationsService } from '../locations/locations.service';
import { MENU_CATEGORIES, MenuCategoryName, MenuItem } from './menu.entities';

/** Datos del menú. Se cargan solos si la tabla está vacía; `npm run db:seed` los recarga. */
const SEED_FILE = join(process.cwd(), 'db', 'menu_items.sql');

/** Cada cuánto se vuelve a leer el menú de Postgres. */
const CACHE_TTL_MS = 60_000;

@Injectable()
export class MenuService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MenuService.name);
  /** Un caché por sucursal. */
  private readonly cache = new Map<
    number,
    { items: MenuItem[]; expiresAt: number }
  >();

  constructor(
    @InjectRepository(MenuItem)
    private readonly items: Repository<MenuItem>,
    private readonly locations: LocationsService,
  ) {}

  async onApplicationBootstrap() {
    // La sucursal principal (id 1) tiene que existir antes de cargar el menú de ejemplo, que va a ella.
    const main = await this.locations.main();
    if ((await this.items.count()) === 0) {
      await this.items.query(await readFile(SEED_FILE, 'utf8'));
      this.logger.log(`Menú cargado desde ${SEED_FILE}`);
    }
    await this.getActiveItems(main.id); // deja el caché caliente antes de la primera llamada
  }

  /**
   * Platillos activos de una sucursal. Se sirven desde memoria (sin tocar la red ni la DB) y se
   * refrescan de Postgres como máximo una vez por minuto.
   */
  async getActiveItems(locationId: number): Promise<MenuItem[]> {
    const cached = this.cache.get(locationId);
    if (cached && cached.expiresAt > Date.now()) return cached.items;
    try {
      const items = await this.items.find({
        where: { status: 'active', locationId },
        order: { id: 'ASC' },
      });
      this.cache.set(locationId, {
        items,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
      return items;
    } catch (error) {
      // Si Postgres falla a media operación, seguimos atendiendo con el último menú conocido.
      if (!cached) throw error;
      this.logger.error(
        `No se pudo refrescar el menú: ${(error as Error).message}`,
      );
      return cached.items;
    }
  }

  /** Fuerza la relectura en la siguiente consulta (cuando se edita el menú desde Staff Manager). */
  invalidateCache(locationId?: number): void {
    if (locationId === undefined) this.cache.clear();
    else this.cache.delete(locationId);
  }
}

const CATEGORY_TITLES: Record<MenuCategoryName, string> = {
  specials: 'Specials',
  sushi: 'Sushi',
  bowls: 'Bowls',
  combos: 'Combos',
  dinners: 'Dinners',
  bento: 'Bento Box',
  wings: 'Wings',
  sides_appetizers: 'Sides & Appetizers',
  drinks: 'Drinks',
};

/** Menú en texto plano para el system prompt. El [id] es el que usan las tools. */
export function formatMenuForPrompt(items: MenuItem[]): string {
  const sections: string[] = [];
  for (const category of MENU_CATEGORIES) {
    const inCategory = items.filter((item) => item.categoryName === category);
    if (inCategory.length === 0) continue;
    const lines = inCategory.map((item) =>
      [
        `- [id ${item.id}] ${item.displayName}: $${item.price.toFixed(2)}`,
        item.categoryTemperature,
        item.description && `ingredients: ${item.description}`,
        item.details && `details: ${promptDetails(item.details)}`,
        category === 'sushi' && `sauces: ${item.extras ?? 'none'}`,
      ]
        .filter(Boolean)
        .join(' | '),
    );
    sections.push(`## ${CATEGORY_TITLES[category]}\n${lines.join('\n')}`);
  }
  return sections.join('\n\n');
}
