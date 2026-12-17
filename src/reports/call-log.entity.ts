import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export const CALL_OUTCOMES = [
  'in_progress',
  'ordered',
  'no_order',
  'transferred',
  /** Llamada de un número de prueba (ORDER_TEST_CALLERS) sin pedido real: no cuenta como perdida. */
  'test',
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

/** Una frase de la llamada: quién la dijo y qué dijo. */
export interface TranscriptLine {
  who: 'customer' | 'ai';
  text: string;
}

/** Una llamada que contestó la IA: cuándo, cuánto duró y en qué terminó (para los reportes de Staff Manager). */
@Entity('call_logs')
@Index(['locationId', 'startedAt'])
export class CallLog {
  @PrimaryGeneratedColumn()
  id: number;

  @Index({ unique: true })
  @Column({ name: 'call_id', length: 200 })
  callId: string;

  @Column({ name: 'location_id', type: 'int' })
  locationId: number;

  @Column({ name: 'caller_phone', length: 32, default: '' })
  callerPhone: string;

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt: Date;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  @Column({ name: 'duration_sec', type: 'int', nullable: true })
  durationSec: number | null;

  @Column({ type: 'varchar', length: 16, default: 'in_progress' })
  outcome: CallOutcome;

  @Column({ name: 'order_id', type: 'int', nullable: true })
  orderId: number | null;

  /** Lo que cobró Telnyx por la llamada (webhook call.cost), en USD; incluye la pierna del gerente si se transfirió. */
  @Column({
    name: 'telnyx_cost',
    type: 'numeric',
    precision: 10,
    scale: 4,
    nullable: true,
  })
  telnyxCost: string | null;

  /** Segundos que cobró Telnyx (call.cost). */
  @Column({ name: 'billed_sec', type: 'int', nullable: true })
  billedSec: number | null;

  /** Missed Orders: la conversación de una llamada sin pedido (se borra a los 30 días). NULL en las demás. */
  @Column({ type: 'jsonb', nullable: true })
  transcript: TranscriptLine[] | null;

  /** Missed Orders: resumen corto para que el restaurante le regrese la llamada. */
  @Column({ type: 'text', nullable: true })
  summary: string | null;

  /** Missed Orders: cuándo la marcaron como atendida en la tableta. */
  @Column({ name: 'resolved_at', type: 'timestamptz', nullable: true })
  resolvedAt: Date | null;
}
