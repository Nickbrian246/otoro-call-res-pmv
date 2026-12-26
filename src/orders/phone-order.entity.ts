import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export const PHONE_ORDER_STATUSES = [
  'pending',
  'picked_up',
  'no_show',
  'cancelled',
] as const;
export type PhoneOrderStatus = (typeof PHONE_ORDER_STATUSES)[number];

export interface PhoneOrderLine {
  itemId: number;
  name: string;
  unitPrice: number;
  quantity: number;
  notes: string;
  subtotal: number;
}

/** Pedido confirmado por teléfono. Se cierra cuando el cliente lo recoge (o no). */
@Entity('phone_orders')
@Index(['customerPhone', 'createdAt'])
@Index(['status', 'createdAt'])
@Index('phone_orders_call_id_idx', ['callId'])
@Index(['locationId', 'status', 'createdAt'])
export class PhoneOrder {
  @PrimaryGeneratedColumn()
  id: number;

  /** Sucursal (locations.id). Las filas de antes de haber sucursales quedan en la 1, la principal. */
  @Column({ name: 'location_id', type: 'int', default: 1 })
  locationId: number;

  /** Número de pedido que oye el cliente: corre por sucursal (cada restaurante tiene su propia cuenta). */
  @Column({ type: 'int', nullable: true })
  number: number | null;

  @Column({ name: 'call_id', length: 200 })
  callId: string;

  @Column({ name: 'customer_phone', length: 32 })
  customerPhone: string;

  @Column({ name: 'customer_name', length: 100 })
  customerName: string;

  @Column({ type: 'jsonb' })
  lines: PhoneOrderLine[];

  @Column({
    type: 'numeric',
    precision: 10,
    scale: 2,
    transformer: { to: (v: number) => v, from: (v: string) => Number(v) },
  })
  total: number;

  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status: PhoneOrderStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt: Date | null;

  /** Hora de recogida programada (mismo día). NULL = lo antes posible. */
  @Column({ name: 'pickup_at', type: 'timestamptz', nullable: true })
  pickupAt: Date | null;

  /**
   * Aviso para mostrar en grande en la tableta (no va al ticket impreso). Hoy: el cliente ya no recogió un
   * pedido (lista "warning"). NULL = sin aviso.
   */
  @Column({ type: 'text', nullable: true })
  alert?: string | null;
}
