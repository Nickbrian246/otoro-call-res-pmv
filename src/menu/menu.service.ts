import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { Repository } from 'typeorm';
import { MENU_CATEGORIES, MenuCategoryName, MenuItem } from './menu.entities';

/** Datos del menú. Se cargan solos si la tabla está vacía; `npm run db:seed` los recarga. */
const SEED_FILE = join(process.cwd(), 'db', 'menu_items.sql');

/** Cada cuánto se vuelve a leer el menú de Postgres. */
const CACHE_TTL_MS = 60_000;

@Injectable()
export class MenuService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MenuService.name);
  private cache?: { items: MenuItem[]; expiresAt: number };

  constructor(
    @InjectRepository(MenuItem)
    private readonly items: Repository<MenuItem>,
  ) {}

  async onApplicationBootstrap() {
    if ((await this.items.count()) === 0) {
      await this.items.query(await readFile(SEED_FILE, 'utf8'));
      this.logger.log(`Menú cargado desde ${SEED_FILE}`);
    }
    await this.getActiveItems(); // deja el caché caliente antes de la primera llamada
  }

  /**
   * Platillos activos. Se sirven desde memoria (sin tocar la red ni la DB) y se
   * refrescan de Postgres como máximo una vez por minuto.
   */
  async getActiveItems(): Promise<MenuItem[]> {
    if (this.cache && this.cache.expiresAt > Date.now()) {
      return this.cache.items;
    }
    try {
      const items = await this.items.find({
        where: { status: 'active' },
        order: { id: 'ASC' },
      });
      this.cache = { items, expiresAt: Date.now() + CACHE_TTL_MS };
      return items;
    } catch (error) {
      // Si Postgres falla a media operación, seguimos atendiendo con el último menú conocido.
      if (!this.cache) throw error;
      this.logger.error(
        `No se pudo refrescar el menú: ${(error as Error).message}`,
      );
      return this.cache.items;
    }
  }

  /** Fuerza la relectura en la siguiente consulta (para cuando se edite el menú desde la app). */
  invalidateCache(): void {
    this.cache = undefined;
  }
}

const CATEGORY_TITLES: Record<MenuCategoryName, string> = {
  specials: 'Specials',
  sushi: 'Sushi',
  bowls: 'Bowls',
  combos: 'Combos',
  dinners: 'Dinners',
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
        item.details && `details: ${item.details}`,
        category === 'sushi' && `sauces: ${item.extras ?? 'none'}`,
      ]
        .filter(Boolean)
        .join(' | '),
    );
    sections.push(`## ${CATEGORY_TITLES[category]}\n${lines.join('\n')}`);
  }
  return sections.join('\n\n');
}
