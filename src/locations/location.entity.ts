import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * Sucursal. Cada una tiene su menú, sus números de teléfono (la llamada entra por uno de ellos y así se sabe de
 * qué sucursal es), sus gerentes, sus pedidos, sus tickets y sus tabletas.
 * `externalRef` es el id de la sucursal en Staff Manager, para que ambos sistemas hablen de la misma.
 */
@Entity('locations')
export class Location {
  @PrimaryGeneratedColumn()
  id: number;

  /** Nombre que dice la IA al contestar, p. ej. "Otoro Hibachi Hoover". */
  @Column({ length: 120 })
  name: string;

  /** Números en E.164 que contestan para esta sucursal (los de Telnyx). */
  @Column({ name: 'phone_numbers', type: 'text', array: true, default: '{}' })
  phoneNumbers: string[];

  @Index({ unique: true, where: '"external_ref" IS NOT NULL' })
  @Column({
    name: 'external_ref',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  externalRef: string | null;

  @Column({ default: true })
  active: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
