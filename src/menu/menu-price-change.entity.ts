import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/** Histórico de cambios de precio (quién, cuándo, de cuánto a cuánto). Solo se agregan filas. */
@Entity('menu_price_changes')
@Index(['menuItemId', 'changedAt'])
@Index(['locationId', 'changedAt'])
export class MenuPriceChange {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'location_id', type: 'int', default: 1 })
  locationId: number;

  @Column({ name: 'menu_item_id', type: 'int' })
  menuItemId: number;

  /** Nombre del platillo al momento del cambio (por si luego lo renombran). */
  @Column({ name: 'item_name', length: 120 })
  itemName: string;

  /** null = alta del platillo. */
  @Column({
    name: 'old_price',
    type: 'numeric',
    precision: 10,
    scale: 2,
    nullable: true,
    transformer: {
      to: (v: number | null) => v,
      from: (v: string | null) => (v === null ? null : Number(v)),
    },
  })
  oldPrice: number | null;

  @Column({
    name: 'new_price',
    type: 'numeric',
    precision: 10,
    scale: 2,
    transformer: { to: (v: number) => v, from: (v: string) => Number(v) },
  })
  newPrice: number;

  /** Quién lo cambió, como lo manda Staff Manager en x-changed-by (p. ej. "Heberto (Staff Manager)"). */
  @Column({ name: 'changed_by', length: 120, default: '' })
  changedBy: string;

  @CreateDateColumn({ name: 'changed_at', type: 'timestamptz' })
  changedAt: Date;
}
