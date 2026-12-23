import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * Categorías con las que nace cada sucursal (su "slug"). Desde Staff Manager se pueden renombrar, ordenar,
 * desactivar, borrar y crear otras (tabla menu_categories); el platillo guarda el slug en category_name.
 */
export const MENU_CATEGORIES = [
  'specials',
  'bowls',
  'sides_appetizers',
  'wings',
  'drinks',
  'sushi',
  'combos',
  'dinners',
  'bento',
] as const;
/** Slug de una categoría (de menu_categories). */
export type MenuCategoryName = string;

export const MENU_TEMPERATURES = ['cold', 'hot'] as const;
export type MenuTemperature = (typeof MENU_TEMPERATURES)[number];

export const MENU_STATUSES = ['active', 'inactive'] as const;
export type MenuStatus = (typeof MENU_STATUSES)[number];

@Entity('menu_items')
@Index(['locationId', 'status', 'categoryName'])
@Index(['locationId', 'displayName'], { unique: true })
export class MenuItem {
  @PrimaryGeneratedColumn()
  id: number;

  /** Sucursal (locations.id). Las filas de antes de haber sucursales quedan en la 1, la principal. */
  @Column({ name: 'location_id', type: 'int', default: 1 })
  locationId: number;

  @Column({ name: 'display_name' })
  displayName: string;

  /** Precio en dólares (USD). */
  @Column({
    type: 'numeric',
    precision: 10,
    scale: 2,
    transformer: { to: (v: number) => v, from: (v: string) => Number(v) },
  })
  price: number;

  /** Ingredientes. NULL si el menú no los muestra. */
  @Column({ type: 'text', nullable: true })
  description: string | null;

  /** Porción, sabores, acompañamientos. */
  @Column({ type: 'text', nullable: true })
  details: string | null;

  @Column({ name: 'category_name', type: 'varchar', length: 60 })
  categoryName: MenuCategoryName;

  @Column({
    name: 'category_temperature',
    type: 'enum',
    enum: MENU_TEMPERATURES,
  })
  categoryTemperature: MenuTemperature;

  /** Salsas que lleva el platillo (sushi). NULL = sin salsa. */
  @Column({ type: 'text', nullable: true })
  extras: string | null;

  @Column({ type: 'enum', enum: MENU_STATUSES, default: 'active' })
  status: MenuStatus;

  /** "Agotado hoy": hasta cuándo (el día siguiente a las 5 am, hora del restaurante). null = hay. */
  @Column({ name: 'sold_out_until', type: 'timestamptz', nullable: true })
  soldOutUntil: Date | null;

  /** Detalle del agotado para la IA ("more chicken arrives at 4 PM"). null = sin detalle. */
  @Column({ name: 'sold_out_note', type: 'text', nullable: true })
  soldOutNote?: string | null;

  /**
   * No es columna: ingredientes de acompañamiento (verduras) que hoy faltan y que este platillo lleva.
   * El platillo sigue disponible; la IA avisa que va sin eso y con extra de lo demás. Lo llena applyOutages.
   */
  missingSides?: { ingredient: string; note: string | null }[];
}

/** true si el platillo está agotado ahora. */
export function isSoldOut(
  item: Pick<MenuItem, 'soldOutUntil'>,
  now = new Date(),
): boolean {
  return !!item.soldOutUntil && new Date(item.soldOutUntil) > now;
}

/** Categoría del menú de una sucursal. `rules` es texto libre del gerente que la IA recibe con esa sección. */
@Entity('menu_categories')
@Index(['locationId', 'slug'], { unique: true })
@Index(['locationId', 'position'])
export class MenuCategory {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'location_id', type: 'int' })
  locationId: number;

  /** Lo que guardan los platillos en category_name. No cambia aunque se renombre la categoría. */
  @Column({ type: 'varchar', length: 60 })
  slug: string;

  /** Como se ve en Staff Manager y como la IA titula la sección del menú. */
  @Column({ type: 'varchar', length: 80 })
  name: string;

  /** Reglas para la IA (qué trae, qué se puede cambiar...). NULL = sin reglas. */
  @Column({ type: 'text', nullable: true })
  rules: string | null;

  @Column({ type: 'int', default: 0 })
  position: number;

  /** Inactiva: sus platillos no salen en el menú de la IA. */
  @Column({ default: true })
  active: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

/** Nombres con que nacen las categorías de siempre (en este orden). */
export const DEFAULT_CATEGORY_NAMES: Record<
  (typeof MENU_CATEGORIES)[number],
  string
> = {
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
