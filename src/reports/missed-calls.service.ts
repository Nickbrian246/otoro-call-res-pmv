import {
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import OpenAI from 'openai';
import { IsNull, LessThan, Not, Repository } from 'typeorm';
import { MissedCall, OrderEvents } from '../orders/order-events';
import { CallLog, TranscriptLine } from './call-log.entity';
import { CallbackMark, CallbackReason } from './callback-mark.entity';

/** Las conversaciones se guardan 30 días; después se borran (el registro de la llamada se queda). */
const KEEP_DAYS = 30;
const CLEANUP_MS = 6 * 60 * 60 * 1000;
/** Tope por llamada (una llamada larga no debe llenar la base). */
const MAX_LINES = 200;
const MAX_LINE_CHARS = 600;
/**
 * Ventana de "volvió a marcar" (desde que empezó la llamada sin pedido). Ver CallbackMark: tras fallar con la IA
 * entra directo al gerente; tras un gerente que no contestó, entra a la IA.
 */
export const CALLBACK_TO_MANAGER_MS = 15 * 60 * 1000;

const SUMMARY_PROMPT = `You summarize a phone call to a restaurant that ended WITHOUT an order, so the staff can call the customer back.
Write 1 to 3 short sentences in plain English: what the customer wanted (dishes, quantities), where it went wrong (couldn't hear, got confused, a question the assistant couldn't answer, hung up), and anything useful for the callback.
Only use what is in the conversation. No greetings, no phone number, no advice.`;

/** Missed Orders: el cliente pidió al gerente y nadie contestó (decisión de Nick, 23 dic.). */
export const TRANSFER_UNANSWERED_HEADLINE =
  '----- MISSED MANAGER TRANSFER - NO ANSWER -----';
const HEADLINE_RULE = '-----------------------------------------------';

/**
 * Missed Orders: junta lo que se dijo en cada llamada y, si terminó sin pedido, la guarda con un
 * resumen y avisa a las tabletas de la sucursal. Nunca debe romper una llamada: errores solo al log.
 */
@Injectable()
export class MissedCallsService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('MissedCalls');
  private readonly lines = new Map<string, TranscriptLine[]>();
  /**
   * Caché de las marcas de "volvió a marcar" (la base, callback_marks, es la fuente de verdad). Cubre los segundos
   * antes de que se guarde y una base caída.
   */
  private readonly lastMissed = new Map<
    string,
    { reason: CallbackReason; startedAt: number }
  >();
  private readonly openai: OpenAI | null;
  private readonly model: string;
  private cleanup?: NodeJS.Timeout;

  constructor(
    @InjectRepository(CallLog) private readonly calls: Repository<CallLog>,
    private readonly events: OrderEvents,
    config: ConfigService,
    @InjectRepository(CallbackMark)
    private readonly marks: Repository<CallbackMark>,
  ) {
    const apiKey = config.get<string>('openai.apiKey');
    this.openai = apiKey ? new OpenAI({ apiKey, maxRetries: 1 }) : null;
    this.model = config.get<string>('openai.model') ?? '';
  }

  onModuleInit() {
    this.cleanup = setInterval(() => void this.forgetOld(), CLEANUP_MS);
    this.cleanup.unref?.();
    void this.forgetOld();
  }

  onApplicationShutdown() {
    clearInterval(this.cleanup);
  }

  /** Una frase de la llamada (del cliente o de la IA). Los avisos del sistema ("[silence]") no cuentan. */
  noteLine(callId: string, who: TranscriptLine['who'], text: string): void {
    const clean = text.trim();
    if (!callId || !clean || /^\[(?:pause|silence)\]$/i.test(clean)) return;
    const list = this.lines.get(callId) ?? [];
    if (list.length >= MAX_LINES) return;
    list.push({ who, text: clean.slice(0, MAX_LINE_CHARS) });
    this.lines.set(callId, list);
  }

  /** La llamada terminó: suelta lo que se juntó (se llama siempre, haya o no pedido). */
  take(callId: string): TranscriptLine[] {
    const list = this.lines.get(callId) ?? [];
    this.lines.delete(callId);
    return list;
  }

  /**
   * Guarda una llamada sin pedido y avisa a las tabletas. Solo si el cliente alcanzó a decir algo
   * (las que cuelgan en el saludo o fuera de horario no sirven para regresar la llamada).
   */
  async saveMissed(
    log: CallLog,
    transcript: TranscriptLine[],
    opts: {
      transferUnanswered?: boolean;
      directToManager?: boolean;
      /** Solo preguntas (sin platillos ni turnos de pedido): no deja marca de "volvió a marcar". */
      questionsOnly?: boolean;
    } = {},
  ): Promise<void> {
    if (!transcript.some((l) => l.who === 'customer')) return;
    // Marca de "volvió a marcar". Una llamada que entró directo al gerente nunca deja una marca "ia" (que mandaría
    // otra vez al gerente): si el gerente no contestó queda "transfer_unanswered"; si no, ninguna.
    // Una llamada de solo preguntas ("¿a qué hora cierran?") tampoco: la IA no falló (Hoover, 27 dic.).
    const reason: CallbackReason | null = opts.transferUnanswered
      ? 'transfer_unanswered'
      : opts.directToManager || opts.questionsOnly
        ? null
        : 'ia';
    if (opts.questionsOnly && !opts.transferUnanswered && !opts.directToManager)
      this.logger.log(
        `[${log.callId}] llamada de solo preguntas: no cuenta para volvió a marcar`,
      );
    if (reason)
      await this.setMark(
        log.locationId,
        log.callerPhone,
        reason,
        log.startedAt,
      );
    const summarized = await this.summarize(transcript);
    // Aviso arriba (decisión de Nick, 23 dic.); va dentro del resumen para que lo vean también las tabletas viejas.
    const summary = opts.transferUnanswered
      ? `${TRANSFER_UNANSWERED_HEADLINE}\n${HEADLINE_RULE}\n${summarized ?? ''}`.trim()
      : summarized;
    await this.calls.update(log.id, { transcript, summary });
    this.logger.log(
      `llamada sin pedido de ${log.callerPhone}: ${summary ?? '(sin resumen)'}`,
    );
    this.events.emit({
      type: 'missed.call',
      call: this.toDto({ ...log, transcript, summary, resolvedAt: null }),
    });
  }

  /** Guarda (o reemplaza) la marca de este número en esta sucursal. Nunca rompe una llamada. */
  private async setMark(
    locationId: number,
    callerPhone: string,
    reason: CallbackReason,
    startedAt: Date,
  ): Promise<void> {
    const phone = normalizePhone(callerPhone);
    if (!phone) return;
    this.lastMissed.set(`${locationId}|${phone}`, {
      reason,
      startedAt: new Date(startedAt).getTime(),
    });
    try {
      await this.marks.upsert(
        { locationId, phone, reason, startedAt: new Date(startedAt) },
        ['locationId', 'phone'],
      );
    } catch (e) {
      this.logger.warn(`marca de volvió a marcar: ${(e as Error).message}`);
    }
  }

  /** Un pedido confirmado borra la marca de ese número en esa sucursal. */
  async clearMark(locationId: number, callerPhone: string): Promise<void> {
    const phone = normalizePhone(callerPhone);
    if (!phone) return;
    this.lastMissed.delete(`${locationId}|${phone}`);
    try {
      await this.marks.delete({ locationId, phone });
    } catch (e) {
      this.logger.warn(
        `borrar marca de volvió a marcar: ${(e as Error).message}`,
      );
    }
  }

  /**
   * Entra una llamada: ¿a dónde va según la marca de este número en esta sucursal? La marca se usa una sola vez
   * (se borra aquí) y solo cuenta dentro de CALLBACK_TO_MANAGER_MS desde que empezó la llamada que la dejó.
   * - "manager": la anterior falló con la IA → directo al gerente.
   * - "ai": la anterior fue un gerente que no contestó → entra a la IA (y se borra la marca).
   * - null: sin marca vigente → IA normal.
   * Nunca rompe una llamada: si falla la base, usa la caché.
   */
  async consumeCallback(
    locationId: number,
    callerPhone: string,
    now = Date.now(),
  ): Promise<'manager' | 'ai' | null> {
    const phone = normalizePhone(callerPhone);
    if (!phone) return null;
    const key = `${locationId}|${phone}`;
    let mark: { reason: CallbackReason; startedAt: number } | null =
      this.lastMissed.get(key) ?? null;
    this.lastMissed.delete(key);
    try {
      const row = await this.marks.findOne({ where: { locationId, phone } });
      if (row) {
        const at = new Date(row.startedAt).getTime();
        // La más nueva gana (la caché puede ir adelante de la base por unos segundos).
        if (!mark || at > mark.startedAt)
          mark = { reason: row.reason, startedAt: at };
        await this.marks.delete({ locationId, phone });
      }
    } catch (e) {
      this.logger.warn(`consumeCallback: ${(e as Error).message}`);
    }
    if (!mark || now - mark.startedAt >= CALLBACK_TO_MANAGER_MS) return null;
    return mark.reason === 'ia' ? 'manager' : 'ai';
  }

  /** Llamadas sin pedido de la sucursal, las más nuevas primero (por defecto solo las no atendidas). */
  async list(locationId: number, includeResolved = false, limit = 50) {
    const rows = await this.calls.find({
      where: {
        locationId,
        transcript: Not(IsNull()),
        ...(includeResolved ? {} : { resolvedAt: IsNull() }),
      },
      order: { startedAt: 'DESC' },
      take: Math.min(Math.max(limit, 1), 200),
    });
    return rows.map((r) => this.toDto(r));
  }

  /** La tableta la marca como atendida (o la regresa a pendiente con resolved=false). */
  async resolve(id: number, locationId: number, resolved = true) {
    const log = await this.calls.findOne({ where: { id, locationId } });
    if (!log || !log.transcript)
      throw new NotFoundException('Missed call not found');
    log.resolvedAt = resolved ? new Date() : null;
    await this.calls.update(log.id, { resolvedAt: log.resolvedAt });
    const call = this.toDto(log);
    this.events.emit({ type: 'missed.call', call });
    return call;
  }

  private toDto(log: CallLog): MissedCall {
    return {
      id: log.id,
      locationId: log.locationId,
      callerPhone: log.callerPhone,
      startedAt: log.startedAt,
      durationSec: log.durationSec,
      summary: log.summary,
      headline: log.summary?.startsWith(TRANSFER_UNANSWERED_HEADLINE)
        ? TRANSFER_UNANSWERED_HEADLINE
        : null,
      transcript: log.transcript ?? [],
      resolvedAt: log.resolvedAt,
    };
  }

  private async summarize(
    transcript: TranscriptLine[],
  ): Promise<string | null> {
    if (!this.openai || !this.model) return null;
    const text = transcript
      .map(
        (l) => `${l.who === 'customer' ? 'Customer' : 'Assistant'}: ${l.text}`,
      )
      .join('\n');
    try {
      const res = await this.openai.chat.completions.create({
        model: this.model,
        messages: [
          { role: 'system', content: SUMMARY_PROMPT },
          { role: 'user', content: text.slice(-12_000) },
        ],
      });
      return res.choices[0]?.message?.content?.trim().slice(0, 600) || null;
    } catch (e) {
      this.logger.error(`resumen: ${(e as Error).message}`);
      return null;
    }
  }

  /** Borra las conversaciones de más de 30 días (las quita también de Missed Orders). */
  private async forgetOld(): Promise<void> {
    const before = new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000);
    await this.calls
      .update(
        { transcript: Not(IsNull()), startedAt: LessThan(before) },
        { transcript: null, summary: null },
      )
      .catch((e: Error) => this.logger.error(`limpieza: ${e.message}`));
  }
}

/** Solo dígitos y "+" (los anónimos o vacíos no cuentan). */
function normalizePhone(phone: string): string {
  const p = (phone ?? '').replace(/[^\d+]/g, '');
  return p.replace(/\D/g, '').length >= 7 ? p : '';
}
