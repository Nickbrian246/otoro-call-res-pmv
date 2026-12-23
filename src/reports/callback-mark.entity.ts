import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * "Volvió a marcar" (decisión de Nick, 23 dic.): marca de una llamada que terminó sin pedido, por sucursal y
 * teléfono. Si el mismo número vuelve a llamar a esa sucursal dentro de CALLBACK_TO_MANAGER_MS (desde que
 * empezó la llamada que dejó la marca), la marca decide a dónde entra y se borra:
 * - "ia": no pudo pedir con la IA → directo al gerente.
 * - "transfer_unanswered": el gerente no contestó → entra a la IA (no otra vez al gerente).
 * Un pedido confirmado borra la marca. Así se alternan IA y gerente, nunca dos veces seguidas al gerente.
 */
export type CallbackReason = 'ia' | 'transfer_unanswered';

@Entity('callback_marks')
export class CallbackMark {
  @PrimaryColumn({ name: 'location_id', type: 'int' })
  locationId: number;

  /** Teléfono normalizado (solo dígitos y +). */
  @PrimaryColumn({ type: 'varchar', length: 32 })
  phone: string;

  @Column({ type: 'varchar', length: 24 })
  reason: CallbackReason;

  /** Inicio de la llamada que dejó la marca: la ventana de 15 min cuenta desde aquí. */
  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt: Date;
}
