import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export const CUSTOMER_LISTS = [
  'none',
  'whitelist',
  'warning',
  'blacklist',
] as const;
export type CustomerList = (typeof CUSTOMER_LISTS)[number];

/**
 * Cliente que llama, identificado por su teléfono.
 * - warning: no recogió un pedido (primer aviso). La IA le toma el pedido; en la tableta sale en grande
 *   que no recogió el anterior y que, si vuelve a pasar, ya no se le tomarán pedidos por teléfono.
 * - blacklist: no recogió dos pedidos; la IA ya no le toma pedidos por teléfono (Nick, 26 dic.).
 * - whitelist: cliente puntual; la IA lo saluda por su nombre y le ofrece lo de siempre.
 */
@Entity('customers')
export class Customer {
  @PrimaryGeneratedColumn()
  id: number;

  /** Como lo manda Telnyx (E.164). */
  @Column({ length: 32, unique: true })
  phone: string;

  /** Último nombre que dio para un pedido. */
  @Column({ length: 100, default: '' })
  name: string;

  @Column({ type: 'varchar', length: 16, default: 'none' })
  list: CustomerList;

  /** Por qué está en la lista ("No recogió el pedido #12", "Puntual: 3 pedidos"…). */
  @Column({ name: 'list_reason', length: 200, default: '' })
  listReason: string;

  /** true si lo puso o quitó una persona: las reglas automáticas ya no lo mueven. */
  @Column({ name: 'list_manual', default: false })
  listManual: boolean;

  @Column({ name: 'list_updated_at', type: 'timestamptz', nullable: true })
  listUpdatedAt: Date | null;

  @Column({ name: 'picked_up_count', type: 'int', default: 0 })
  pickedUpCount: number;

  @Column({ name: 'no_show_count', type: 'int', default: 0 })
  noShowCount: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
