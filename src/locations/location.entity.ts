import type { IngredientOutage } from '../menu/sold-out';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { TicketSettings } from '../orders/ticket-settings';
import type { Hours } from './hours';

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

  /** Cómo se ve su ticket de cocina (ver orders/ticket-settings.ts). null = valores por defecto. */
  @Column({ type: 'jsonb', nullable: true })
  ticket: TicketSettings | null;

  /**
   * Reglas del negocio que escribe el gerente en Staff Manager (texto libre, en inglés). Se agregan al prompt de
   * la IA en cada llamada, sin deploy. null = sin reglas extra.
   */
  @Column({ name: 'house_rules', type: 'text', nullable: true })
  houseRules: string | null;

  /** Dirección de la sucursal (la IA la dice si el cliente pregunta). null = la IA no la sabe. */
  @Column({ type: 'varchar', length: 200, nullable: true })
  address: string | null;

  /**
   * Cómo nombran los clientes los platillos de esta sucursal (alias, atajos), en inglés y texto libre, desde Staff
   * Manager. Va al prompt en "How callers name dishes". null = sin alias (la IA solo usa los nombres del menú).
   */
  @Column({ name: 'name_hints', type: 'text', nullable: true })
  nameHints: string | null;

  /**
   * Palabras difíciles de oír por teléfono para el reconocimiento de voz (Deepgram keyterms), una por línea.
   * null = solo los nombres de los rolls del menú.
   */
  @Column({ name: 'speech_terms', type: 'text', array: true, nullable: true })
  speechTerms: string[] | null;

  /**
   * Descuentos que ofrece la sucursal ("Military, police and firefighters: 10%"), los pone el gerente en Staff
   * Manager. La IA solo los menciona (se piden y se aplican al pagar al recoger). null = no hay descuentos.
   */
  @Column({ type: 'text', nullable: true })
  discounts: string | null;

  /** Tiempo para recoger que dice la IA, en inglés ("20 to 25 minutes"). null = el de CALL_PICKUP_WAIT. */
  @Column({ name: 'pickup_wait', type: 'varchar', length: 60, nullable: true })
  pickupWait: string | null;

  /**
   * Ingredientes agotados con hora de fin (ver IngredientOutage en menu/sold-out.ts): base = agota los platillos
   * que lo llevan; side = siguen, sin ese ingrediente y con extra de lo demás. null = ninguno.
   */
  @Column({ name: 'ingredient_outages', type: 'jsonb', nullable: true })
  ingredientOutages?: IngredientOutage[] | null;

  /** Horario por día (ver hours.ts), lo pone el gerente en Staff Manager. null = sin horario. */
  @Column({ type: 'jsonb', nullable: true })
  hours: Hours | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
