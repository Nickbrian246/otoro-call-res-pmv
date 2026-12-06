import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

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
export type MenuCategoryName = (typeof MENU_CATEGORIES)[number];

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

  @Column({ name: 'category_name', type: 'enum', enum: MENU_CATEGORIES })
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
}
