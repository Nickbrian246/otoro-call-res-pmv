import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/** Teléfono de un gerente al que la IA puede transferir la llamada. */
@Entity('manager_contacts')
export class ManagerContact {
  @PrimaryGeneratedColumn()
  id: number;

  /** Sucursal a la que contesta; null = gerente de todas las sucursales. */
  @Column({ name: 'location_id', type: 'int', nullable: true })
  locationId: number | null;

  @Column({ length: 100 })
  name: string;

  /** Formato E.164, p. ej. +12055551234. */
  @Column({ length: 16, unique: true })
  phone: string;

  /** Solo los activos reciben transferencias. */
  @Column({ default: true })
  active: boolean;

  /** Menor número = se intenta primero. */
  @Column({ type: 'int', default: 0 })
  priority: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
