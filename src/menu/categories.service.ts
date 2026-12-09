import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LocationsService } from '../locations/locations.service';
import {
  DEFAULT_CATEGORY_NAMES,
  MENU_CATEGORIES,
  MenuCategory,
  MenuItem,
} from './menu.entities';
import { MenuService } from './menu.service';
import {
  parseBool,
  parseCategoryName,
  parseCategoryRules,
  parsePosition,
  slugify,
  uniqueSlug,
} from './category-input';
export { slugify, uniqueSlug } from './category-input';

export interface CategoryInput {
  name?: unknown;
  rules?: unknown;
  position?: unknown;
  active?: unknown;
}

/**
 * Categorías del menú por sucursal (Staff Manager las crea, renombra, ordena, desactiva y borra).
 * El platillo guarda el slug de su categoría; renombrar no cambia el slug, así que no hay que tocar platillos.
 */
@Injectable()
export class CategoriesService {
  constructor(
    @InjectRepository(MenuCategory)
    private readonly categories: Repository<MenuCategory>,
    @InjectRepository(MenuItem)
    private readonly items: Repository<MenuItem>,
    private readonly locations: LocationsService,
    private readonly menu: MenuService,
  ) {}

  /** Las de una sucursal, en orden. Si no tiene ninguna, nacen las de siempre. */
  async list(rawLocationId: unknown): Promise<MenuCategory[]> {
    const { id: locationId } = await this.locations.require(rawLocationId);
    return this.forLocation(locationId);
  }

  async forLocation(locationId: number): Promise<MenuCategory[]> {
    const found = await this.categories.find({
      where: { locationId },
      order: { position: 'ASC', id: 'ASC' },
    });
    if (found.length) return found;
    await this.categories
      .createQueryBuilder()
      .insert()
      .values(
        MENU_CATEGORIES.map((slug, i) => ({
          locationId,
          slug,
          name: DEFAULT_CATEGORY_NAMES[slug],
          position: (i + 1) * 10,
        })),
      )
      .orIgnore()
      .execute();
    return this.categories.find({
      where: { locationId },
      order: { position: 'ASC', id: 'ASC' },
    });
  }

  /** POST { locationId, name, rules?, position?, active? } — al final si no se dice posición. */
  async create(
    input: CategoryInput & { locationId?: unknown },
  ): Promise<MenuCategory> {
    const { id: locationId } = await this.locations.require(input.locationId);
    const name = parseCategoryName(input.name);
    const existing = await this.forLocation(locationId);
    const slug = uniqueSlug(
      slugify(name),
      existing.map((c) => c.slug),
    );
    const last = existing.reduce((max, c) => Math.max(max, c.position), 0);
    const saved = await this.categories.save(
      this.categories.create({
        locationId,
        slug,
        name,
        rules:
          input.rules === undefined ? null : parseCategoryRules(input.rules),
        position:
          input.position === undefined
            ? last + 10
            : parsePosition(input.position),
        active: input.active === undefined ? true : parseBool(input.active),
      }),
    );
    this.menu.invalidateCache(locationId);
    return saved;
  }

  /** PATCH { name?, rules?, position?, active? } */
  async update(id: number, input: CategoryInput): Promise<MenuCategory> {
    const category = await this.get(id);
    if (input.name !== undefined) category.name = parseCategoryName(input.name);
    if (input.rules !== undefined)
      category.rules = parseCategoryRules(input.rules);
    if (input.position !== undefined)
      category.position = parsePosition(input.position);
    if (input.active !== undefined) category.active = parseBool(input.active);
    const saved = await this.categories.save(category);
    this.menu.invalidateCache(saved.locationId);
    return saved;
  }

  /** Solo si no tiene platillos (ni inactivos): primero se mueven o se borran los platillos. */
  async remove(id: number): Promise<{ deleted: true }> {
    const category = await this.get(id);
    const inUse = await this.items.count({
      where: { locationId: category.locationId, categoryName: category.slug },
    });
    if (inUse > 0) {
      throw new ConflictException(
        `La categoría tiene ${inUse} platillo(s). Muévelos a otra categoría antes de borrarla.`,
      );
    }
    await this.categories.delete({ id });
    this.menu.invalidateCache(category.locationId);
    return { deleted: true };
  }

  /**
   * La categoría de un platillo: el slug de una que ya existe, o su nombre ("Desserts", sin importar mayúsculas).
   * Si no existe ninguna con ese nombre, se crea al final (así el gerente no tiene que darla de alta antes).
   */
  async requireSlug(locationId: number, value: unknown): Promise<string> {
    const all = await this.forLocation(locationId);
    const bySlug = all.find((c) => c.slug === value);
    if (bySlug) return bySlug.slug;
    const name = parseCategoryName(value);
    const fold = (t: string) => t.toLocaleLowerCase().replace(/\s+/g, ' ');
    const byName = all.find((c) => fold(c.name) === fold(name));
    if (byName) return byName.slug;
    return (await this.create({ locationId, name })).slug;
  }

  private async get(id: number): Promise<MenuCategory> {
    const category = await this.categories.findOneBy({ id });
    if (!category) throw new NotFoundException('Categoría no encontrada.');
    return category;
  }
}
