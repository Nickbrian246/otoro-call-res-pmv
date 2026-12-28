import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PhoneOrder } from '../orders/phone-order.entity';
import { isTestOrderCaller } from '../orders/test-callers';
import { CallLog } from './call-log.entity';
import { MissedCallsService } from './missed-calls.service';

/** Zona de los restaurantes (Alabama): los días del reporte se cortan a medianoche local. */
export const REPORT_TZ = 'America/Chicago';
const MAX_DAYS = 93;
const MAX_ROWS = 500;

export interface DaySummary {
  date: string;
  calls: number;
  /** Llamadas que terminaron en pedido, sin pedido o pasadas al gerente. */
  callsOrdered: number;
  callsNoOrder: number;
  callsTransferred: number;
  orders: number;
  /** Ventas del día: pedidos confirmados menos los cancelados (antes de impuestos). */
  revenue: number;
  noShows: number;
}

/**
 * Registro de llamadas y reporte de llamadas, pedidos y ventas por día.
 * Registrar nunca debe romper una llamada: los errores solo se anotan en el log.
 */
@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);
  private readonly transferred = new Set<string>();
  private readonly transferUnanswered = new Set<string>();
  /** Llamadas que entraron directo al gerente ("volvió a marcar"): nunca dejan una marca que mande otra vez al gerente. */
  private readonly directToManager = new Set<string>();
  /** Llamadas de solo preguntas (ver CallSession.questionsOnly): no dejan marca de "volvió a marcar". */
  private readonly questionsOnly = new Set<string>();

  constructor(
    @InjectRepository(CallLog) private readonly calls: Repository<CallLog>,
    @InjectRepository(PhoneOrder)
    private readonly orders: Repository<PhoneOrder>,
    private readonly missed: MissedCallsService,
  ) {}

  callStarted(callId: string, locationId: number, callerPhone: string): void {
    void this.calls
      .upsert(
        {
          callId,
          locationId,
          callerPhone: callerPhone.slice(0, 32),
          startedAt: new Date(),
          outcome: 'in_progress',
        },
        { conflictPaths: ['callId'] },
      )
      .catch((e: Error) => this.logger.error(`call log: ${e.message}`));
  }

  callTransferred(callId: string): void {
    this.transferred.add(callId);
  }

  /** El cliente pidió al gerente y nadie contestó: si cuelga sin pedido, Missed Orders lo marca arriba. */
  callTransferUnanswered(callId: string): void {
    this.transferUnanswered.add(callId);
  }

  callDirectToManager(callId: string): void {
    this.directToManager.add(callId);
  }

  callQuestionsOnly(callId: string): void {
    this.questionsOnly.add(callId);
  }

  callEnded(callId: string): void {
    const transferred = this.transferred.delete(callId);
    const unanswered = this.transferUnanswered.delete(callId);
    const direct = this.directToManager.delete(callId);
    const questionsOnly = this.questionsOnly.delete(callId);
    const transcript = this.missed.take(callId);
    void (async () => {
      const log = await this.calls.findOne({ where: { callId } });
      if (!log || log.endedAt) return;
      const order = await this.orders.findOne({
        where: { callId },
        order: { id: 'DESC' },
      });
      const endedAt = new Date();
      // Número de prueba: sus pedidos no se guardan, así que no es una llamada perdida.
      const test = !order && !transferred && isTestOrderCaller(log.callerPhone);
      await this.calls.update(log.id, {
        endedAt,
        durationSec: Math.round(
          (endedAt.getTime() - log.startedAt.getTime()) / 1000,
        ),
        orderId: order?.id ?? null,
        outcome: order
          ? 'ordered'
          : transferred
            ? 'transferred'
            : test
              ? 'test'
              : 'no_order',
      });
      // Un pedido confirmado borra la marca de "volvió a marcar" de ese número en esa sucursal.
      if (order) await this.missed.clearMark(log.locationId, log.callerPhone);
      // Missed Orders: sin pedido ni gerente, se guarda la conversación para regresar la llamada.
      if (!order && !transferred && !test)
        await this.missed.saveMissed(
          {
            ...log,
            endedAt,
            durationSec: Math.round(
              (endedAt.getTime() - log.startedAt.getTime()) / 1000,
            ),
          },
          transcript,
          {
            transferUnanswered: unanswered,
            directToManager: direct,
            questionsOnly,
          },
        );
    })().catch((e: Error) => this.logger.error(`call log: ${e.message}`));
  }

  /**
   * Costo de Telnyx de una pierna de la llamada (webhook call.cost). Se suma: la pierna del gerente
   * (transferencia) se agrega a la llamada original. Nunca rompe nada: los errores solo van al log.
   */
  callCost(callId: string, totalCost: unknown, billedSec: unknown): void {
    const cost = Number(totalCost);
    if (!callId || !Number.isFinite(cost)) return;
    const secs = Number.isFinite(Number(billedSec))
      ? Math.round(Number(billedSec))
      : 0;
    void this.calls
      .query(
        `UPDATE call_logs
            SET telnyx_cost = COALESCE(telnyx_cost, 0) + $2,
                billed_sec = COALESCE(billed_sec, 0) + $3
          WHERE call_id = $1`,
        [callId, cost, secs],
      )
      .catch((e: Error) => this.logger.error(`call cost: ${e.message}`));
  }

  /** Llamadas, pedidos y resumen por día entre [from] y [to] (YYYY-MM-DD, hora local, ambos incluidos). */
  async report(locationId: number, from: string, to: string) {
    if (!Number.isInteger(locationId) || locationId < 1) {
      throw new BadRequestException('locationId is required.');
    }
    const re = /^\d{4}-\d{2}-\d{2}$/;
    if (!re.test(from) || !re.test(to) || from > to) {
      throw new BadRequestException(
        'from/to must be YYYY-MM-DD and from <= to.',
      );
    }
    const days =
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
        86_400_000 +
      1;
    if (days > MAX_DAYS) {
      throw new BadRequestException(
        `The range can be at most ${MAX_DAYS} days.`,
      );
    }
    // Límites en hora local de los restaurantes.
    const start = `($2::date)::timestamp AT TIME ZONE '${REPORT_TZ}'`;
    const end = `($3::date + 1)::timestamp AT TIME ZONE '${REPORT_TZ}'`;
    const localDay = (col: string) =>
      `to_char(${col} AT TIME ZONE '${REPORT_TZ}', 'YYYY-MM-DD')`;

    const [calls, orders, callDays, orderDays] = await Promise.all([
      this.calls.query<Record<string, unknown>[]>(
        `SELECT c.id, c.call_id AS "callId", c.caller_phone AS "callerPhone", c.started_at AS "startedAt",
                c.duration_sec AS "durationSec", c.telnyx_cost::float AS "telnyxCost", c.billed_sec AS "billedSec", c.outcome, c.order_id AS "orderId", o.total AS "orderTotal",
                o.customer_name AS "customerName", o.number AS "orderNumber"
           FROM call_logs c LEFT JOIN phone_orders o ON o.id = c.order_id
          WHERE c.location_id = $1 AND c.started_at >= ${start} AND c.started_at < ${end}
          ORDER BY c.started_at DESC LIMIT ${MAX_ROWS}`,
        [locationId, from, to],
      ),
      this.orders.query<Record<string, unknown>[]>(
        `SELECT id, number, customer_name AS "customerName", customer_phone AS "customerPhone", total, status,
                lines, created_at AS "createdAt"
           FROM phone_orders
          WHERE location_id = $1 AND created_at >= ${start} AND created_at < ${end}
          ORDER BY created_at DESC LIMIT ${MAX_ROWS}`,
        [locationId, from, to],
      ),
      this.calls.query<
        {
          day: string;
          calls: number;
          callsOrdered: number;
          callsNoOrder: number;
          callsTransferred: number;
        }[]
      >(
        `SELECT ${localDay('started_at')} AS day, count(*)::int AS calls,
                count(*) FILTER (WHERE outcome = 'ordered')::int AS "callsOrdered",
                count(*) FILTER (WHERE outcome = 'no_order')::int AS "callsNoOrder",
                count(*) FILTER (WHERE outcome = 'transferred')::int AS "callsTransferred"
           FROM call_logs WHERE location_id = $1 AND started_at >= ${start} AND started_at < ${end}
          GROUP BY 1`,
        [locationId, from, to],
      ),
      this.orders.query<
        { day: string; orders: number; revenue: number; noShows: number }[]
      >(
        `SELECT ${localDay('created_at')} AS day,
                count(*) FILTER (WHERE status <> 'cancelled')::int AS orders,
                coalesce(sum(total) FILTER (WHERE status <> 'cancelled'), 0)::float AS revenue,
                count(*) FILTER (WHERE status = 'no_show')::int AS "noShows"
           FROM phone_orders WHERE location_id = $1 AND created_at >= ${start} AND created_at < ${end}
          GROUP BY 1`,
        [locationId, from, to],
      ),
    ]);

    const byDay: DaySummary[] = [];
    for (let i = 0; i < days; i++) {
      const date = new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const c = callDays.find((d) => d.day === date);
      const o = orderDays.find((d) => d.day === date);
      byDay.push({
        date,
        calls: c?.calls ?? 0,
        callsOrdered: c?.callsOrdered ?? 0,
        callsNoOrder: c?.callsNoOrder ?? 0,
        callsTransferred: c?.callsTransferred ?? 0,
        orders: o?.orders ?? 0,
        revenue: Math.round((o?.revenue ?? 0) * 100) / 100,
        noShows: o?.noShows ?? 0,
      });
    }
    const sum = (
      k:
        | 'calls'
        | 'callsOrdered'
        | 'callsNoOrder'
        | 'callsTransferred'
        | 'orders'
        | 'revenue'
        | 'noShows',
    ) => byDay.reduce((s, d) => s + d[k], 0);
    const totals = {
      calls: sum('calls'),
      callsOrdered: sum('callsOrdered'),
      callsNoOrder: sum('callsNoOrder'),
      callsTransferred: sum('callsTransferred'),
      orders: sum('orders'),
      revenue: Math.round(sum('revenue') * 100) / 100,
      noShows: sum('noShows'),
    };
    return {
      from,
      to,
      timeZone: REPORT_TZ,
      totals: {
        ...totals,
        averageTicket: totals.orders
          ? Math.round((totals.revenue / totals.orders) * 100) / 100
          : 0,
        conversion: totals.calls ? totals.orders / totals.calls : 0,
      },
      days: byDay,
      calls,
      orders,
    };
  }
}
