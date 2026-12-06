import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export const PRINT_JOB_STATUSES = ['pending', 'printed', 'failed'] as const;
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number];

/**
 * Ticket por imprimir. La impresora no tiene internet: lo imprime el teléfono/tableta del restaurante (por
 * Bluetooth o Wi-Fi local), que pide los pendientes o los recibe por WebSocket y confirma con ack.
 */
@Entity('print_jobs')
@Index(['locationId', 'status', 'createdAt'])
export class PrintJob {
  @PrimaryGeneratedColumn()
  id: number;

  /** Sucursal (locations.id). Las filas de antes de haber sucursales quedan en la 1, la principal. */
  @Column({ name: 'location_id', type: 'int', default: 1 })
  locationId: number;

  @Column({ name: 'order_id', type: 'int' })
  orderId: number;

  /** "order" = ticket de cocina de un pedido nuevo; "reprint" = reimpresión pedida a mano. */
  @Column({ type: 'varchar', length: 16, default: 'order' })
  kind: 'order' | 'reprint';

  /** Ticket ya armado en texto plano (ancho fijo), listo para ESC/POS. */
  @Column({ type: 'text' })
  text: string;

  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status: PrintJobStatus;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ name: 'last_error', type: 'varchar', length: 500, default: '' })
  lastError: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'printed_at', type: 'timestamptz', nullable: true })
  printedAt: Date | null;
}
