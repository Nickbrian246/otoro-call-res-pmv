import { BadRequestException } from '@nestjs/common';
import { formatPickup, RESTAURANT_TZ, todayAt } from '../orders/pickup-time';

/**
 * Horario de una sucursal (lo pone el gerente en Staff Manager). Sin horario (null) la IA se porta como antes:
 * acepta pedidos siempre y la última recogida es la fija de pickup-time.ts.
 */
export interface DayHours {
  /** "HH:MM", 24 h, hora del restaurante. */
  open: string;
  close: string;
}

export interface Hours {
  /** Lunes a domingo (7). null = cerrado ese día. */
  days: (DayHours | null)[];
  /** Hasta cuántos minutos antes de cerrar se aceptan pedidos. */
  lastOrderMinutes: number;
  /** Última hora de recogida: minutos antes de cerrar. */
  lastPickupMinutes: number;
  /** Zona horaria de la sucursal (IANA, p. ej. "America/New_York"). Sin ella, la de Alabama (RESTAURANT_TZ). */
  timeZone?: string;
  /**
   * Cierre por motivo (p. ej. "the holiday"): mientras esté puesto, la llamada contesta
   * "we're closed for <motivo>" y cuelga, sin importar el horario. `until` (ISO) lo quita solo;
   * sin `until`, sigue hasta que el gerente lo quite en Staff Manager.
   */
  closure?: Closure;
  /**
   * Eventos (días especiales) que pone el gerente en Staff Manager: ese día reemplazan el horario normal
   * (otro horario o cerrado). Desde `activeFrom` la IA los menciona si preguntan por ese día. Pasada la fecha,
   * ya no cuentan y se limpian al guardar.
   */
  events?: HoursEvent[];
}

export interface HoursEvent {
  /** "YYYY-MM-DD", fecha del restaurante. */
  date: string;
  /** Horario de ese día; null = cerrado todo el día. */
  hours: DayHours | null;
  /** Motivo en inglés ("Christmas Eve"). La IA lo dice: "we're closed for <message>". */
  message?: string;
  /** ISO: desde cuándo la IA lo avisa antes del día. Sin él, desde que se guarda. */
  activeFrom?: string;
}

/** Tope de eventos por sucursal (el estado de la llamada no debe crecer sin control). */
export const MAX_EVENTS = 30;
/** Lo más lejos que se puede programar un evento. */
export const MAX_EVENT_DAYS = 366;

export interface Closure {
  reason: string;
  until?: string;
}

/** Cierre vigente (con `until` vencido ya no cuenta). */
export function activeClosure(
  hours: Hours | null | undefined,
  now = new Date(),
): Closure | null {
  const c = hours?.closure;
  if (!c) return null;
  if (c.until && new Date(c.until).getTime() <= now.getTime()) return null;
  return c;
}

/** Zonas que ofrece Staff Manager (EE. UU.). Se acepta cualquier zona IANA válida. */
export const US_TIME_ZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
] as const;

/** Zona horaria con la que se evalúa el horario de una sucursal. */
export const tzOf = (hours: Hours | null | undefined): string =>
  hours?.timeZone || RESTAURANT_TZ;

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Fecha del restaurante "YYYY-MM-DD". */
export function restaurantDate(now = new Date(), tz = RESTAURANT_TZ): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

/** "YYYY-MM-DD" + n días (calendario, sin zona). */
function addDays(date: string, n: number): string {
  const m = DATE.exec(date)!;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n))
    .toISOString()
    .slice(0, 10);
}

/** Días entre dos fechas "YYYY-MM-DD". */
function daysBetween(a: string, b: string): number {
  const ms = (d: string) => {
    const m = DATE.exec(d)!;
    return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  };
  return Math.round((ms(b) - ms(a)) / 86_400_000);
}

/** Lunes = 0 de una fecha "YYYY-MM-DD". */
function weekdayOf(date: string): number {
  const m = DATE.exec(date)!;
  return (new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay() + 6) % 7;
}

/** Horario de la fecha `offset` días después de hoy (hora del restaurante), con su evento si lo hay. */
export function dayOn(
  hours: Hours,
  now = new Date(),
  offset = 0,
): { date: string; day: DayHours | null; event?: HoursEvent } {
  const date = addDays(restaurantDate(now, tzOf(hours)), offset);
  const event = hours.events?.find((e) => e.date === date);
  if (event) return { date, day: event.hours, event };
  return { date, day: hours.days[weekdayOf(date)] };
}

/** "Thursday, December 24" de una fecha "YYYY-MM-DD". */
function longDate(date: string): string {
  const m = DATE.exec(date)!;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)));
}

/** Eventos que la IA ya puede avisar (de mañana en adelante, con activeFrom cumplido). */
export function upcomingEvents(
  hours: Hours | null | undefined,
  now = new Date(),
): HoursEvent[] {
  if (!hours?.events?.length) return [];
  const today = restaurantDate(now, tzOf(hours));
  return hours.events.filter(
    (e) =>
      e.date > today &&
      (!e.activeFrom || new Date(e.activeFrom).getTime() <= now.getTime()),
  );
}
const minutesOf = (t: string) => {
  const m = TIME.exec(t)!;
  return Number(m[1]) * 60 + Number(m[2]);
};

/** Valida lo que manda Staff Manager. null = sin horario. */
export function parseHours(value: unknown): Hours | null {
  if (value === null) return null;
  const v = (value ?? {}) as {
    days?: unknown;
    lastOrderMinutes?: unknown;
    lastPickupMinutes?: unknown;
    timeZone?: unknown;
    closure?: unknown;
    events?: unknown;
  };
  if (
    typeof value !== 'object' ||
    !Array.isArray(v.days) ||
    v.days.length !== 7
  ) {
    throw new BadRequestException(
      'hours.days debe traer los 7 días (lunes a domingo).',
    );
  }
  const days = (v.days as unknown[]).map((raw, i) => {
    if (raw === null) return null;
    const d: { open?: unknown; close?: unknown } =
      typeof raw === 'object' && raw !== null ? raw : {};
    const open = typeof d.open === 'string' ? d.open.trim() : '';
    const close = typeof d.close === 'string' ? d.close.trim() : '';
    if (!TIME.test(open) || !TIME.test(close)) {
      throw new BadRequestException(
        `${WEEKDAYS[i]}: abre y cierra deben ser "HH:MM" (24 h).`,
      );
    }
    if (minutesOf(close) <= minutesOf(open)) {
      throw new BadRequestException(
        `${WEEKDAYS[i]}: la hora de cierre debe ser después de la de apertura.`,
      );
    }
    return { open, close };
  });
  const minutes = (x: unknown, field: string) => {
    const n =
      typeof x === 'string' && x.trim() !== ''
        ? Number(x)
        : x === undefined || x === ''
          ? 0
          : x;
    if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 180) {
      throw new BadRequestException(
        `${field} debe ser un entero de 0 a 180 minutos.`,
      );
    }
    return n as number;
  };
  const tz = typeof v.timeZone === 'string' ? v.timeZone.trim() : '';
  if (v.timeZone !== undefined && v.timeZone !== null && v.timeZone !== '') {
    if (!tz || tz.length > 64 || !validTimeZone(tz)) {
      throw new BadRequestException(
        'hours.timeZone debe ser una zona horaria válida (p. ej. "America/New_York").',
      );
    }
  }
  let closure: Closure | undefined;
  if (v.closure !== undefined && v.closure !== null) {
    const c = v.closure as { reason?: unknown; until?: unknown };
    const reason =
      typeof c.reason === 'string' ? c.reason.trim().replace(/\s+/g, ' ') : '';
    if (typeof v.closure !== 'object' || !reason || reason.length > 120) {
      throw new BadRequestException(
        'hours.closure.reason es obligatorio (máximo 120 caracteres).',
      );
    }
    let until: string | undefined;
    if (c.until !== undefined && c.until !== null && c.until !== '') {
      const d = typeof c.until === 'string' ? new Date(c.until) : null;
      if (!d || Number.isNaN(d.getTime())) {
        throw new BadRequestException(
          'hours.closure.until debe ser una fecha ISO válida.',
        );
      }
      until = d.toISOString();
    }
    closure = { reason, ...(until ? { until } : {}) };
  }
  const events = parseEvents(v.events, tz || RESTAURANT_TZ);
  return {
    days,
    lastOrderMinutes: minutes(v.lastOrderMinutes, 'lastOrderMinutes'),
    lastPickupMinutes: minutes(v.lastPickupMinutes, 'lastPickupMinutes'),
    ...(tz ? { timeZone: tz } : {}),
    ...(closure ? { closure } : {}),
    ...(events.length ? { events } : {}),
  };
}

/** Valida los eventos; quita los de fechas pasadas y los ordena por fecha. */
function parseEvents(
  value: unknown,
  tz: string,
  now = new Date(),
): HoursEvent[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value))
    throw new BadRequestException('hours.events debe ser una lista.');
  const today = restaurantDate(now, tz);
  const out: HoursEvent[] = [];
  for (const raw of value as unknown[]) {
    const e = (typeof raw === 'object' && raw !== null ? raw : {}) as {
      date?: unknown;
      hours?: unknown;
      message?: unknown;
      activeFrom?: unknown;
    };
    const date = typeof e.date === 'string' ? e.date.trim() : '';
    const m = DATE.exec(date);
    const real =
      m &&
      new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10) ===
        date;
    if (!real)
      throw new BadRequestException(
        `hours.events: la fecha "${typeof e.date === 'string' ? e.date : JSON.stringify(e.date ?? '')}" debe ser "YYYY-MM-DD" (p. ej. "2026-12-24").`,
      );
    if (date < today) continue; // ya pasó: se limpia
    if (daysBetween(today, date) > MAX_EVENT_DAYS)
      throw new BadRequestException(
        `hours.events ${date}: máximo ${MAX_EVENT_DAYS} días hacia adelante.`,
      );
    if (out.some((x) => x.date === date))
      throw new BadRequestException(
        `hours.events: hay dos eventos el ${date}; deja uno solo por día.`,
      );
    let hours: DayHours | null = null;
    if (e.hours !== null && e.hours !== undefined) {
      const h = e.hours as { open?: unknown; close?: unknown };
      const open = typeof h.open === 'string' ? h.open.trim() : '';
      const close = typeof h.close === 'string' ? h.close.trim() : '';
      if (!TIME.test(open) || !TIME.test(close))
        throw new BadRequestException(
          `hours.events ${date}: abre y cierra deben ser "HH:MM" (24 h), o hours null si se cierra todo el día.`,
        );
      if (minutesOf(close) <= minutesOf(open))
        throw new BadRequestException(
          `hours.events ${date}: la hora de cierre debe ser después de la de apertura.`,
        );
      hours = { open, close };
    }
    const message =
      typeof e.message === 'string'
        ? e.message.trim().replace(/\s+/g, ' ')
        : '';
    if (
      e.message !== undefined &&
      e.message !== null &&
      typeof e.message !== 'string'
    )
      throw new BadRequestException(
        `hours.events ${date}: message debe ser texto.`,
      );
    if (message.length > 80)
      throw new BadRequestException(
        `hours.events ${date}: message máximo 80 caracteres (p. ej. "Christmas Eve").`,
      );
    let activeFrom: string | undefined;
    if (
      e.activeFrom !== undefined &&
      e.activeFrom !== null &&
      e.activeFrom !== ''
    ) {
      const d =
        typeof e.activeFrom === 'string' ? new Date(e.activeFrom) : null;
      if (!d || Number.isNaN(d.getTime()))
        throw new BadRequestException(
          `hours.events ${date}: activeFrom debe ser una fecha ISO válida.`,
        );
      activeFrom = d.toISOString();
    }
    out.push({
      date,
      hours,
      ...(message ? { message } : {}),
      ...(activeFrom ? { activeFrom } : {}),
    });
  }
  if (out.length > MAX_EVENTS)
    throw new BadRequestException(
      `hours.events: máximo ${MAX_EVENTS} eventos.`,
    );
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export interface TodaySchedule {
  /** false = cerrado todo el día. */
  openToday: boolean;
  opensAt?: Date;
  closesAt?: Date;
  /** Hasta cuándo se aceptan pedidos. */
  lastOrderAt?: Date;
  /** Última hora de recogida. */
  lastPickupAt?: Date;
  /** Evento de hoy (día especial), si lo hay. */
  event?: HoursEvent;
}

/** Día de la semana del restaurante: 0 = lunes. */
export function restaurantWeekday(
  now = new Date(),
  tz = RESTAURANT_TZ,
): number {
  const name = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
  }).format(now);
  return WEEKDAYS.indexOf(name as (typeof WEEKDAYS)[number]);
}

export function todaySchedule(hours: Hours, now = new Date()): TodaySchedule {
  const tz = tzOf(hours);
  const { day, event } = dayOn(hours, now);
  if (!day) return { openToday: false, ...(event ? { event } : {}) };
  const at = (t: string) =>
    todayAt(Math.floor(minutesOf(t) / 60), minutesOf(t) % 60, now, tz);
  const opensAt = at(day.open);
  const closesAt = at(day.close);
  const before = (min: number) =>
    new Date(Math.max(closesAt.getTime() - min * 60_000, opensAt.getTime()));
  return {
    openToday: true,
    opensAt,
    closesAt,
    lastOrderAt: before(hours.lastOrderMinutes),
    lastPickupAt: before(hours.lastPickupMinutes),
    ...(event ? { event } : {}),
  };
}

/** " for Christmas Eve" o "" (motivo del evento, para las frases de la IA). */
const forReason = (e?: HoursEvent) => (e?.message ? ` for ${e.message}` : '');

/** Avisos de los días especiales que vienen (para el estado de la llamada). */
function upcomingNote(hours: Hours, now: Date): string {
  const list = upcomingEvents(hours, now);
  if (!list.length) return '';
  const fmt = (t: string) =>
    formatPickup(
      todayAt(
        Math.floor(minutesOf(t) / 60),
        minutesOf(t) % 60,
        now,
        tzOf(hours),
      ),
      'en-US',
      tzOf(hours),
    );
  const items = list.map(
    (e) =>
      `${longDate(e.date)}${e.message ? ` (${e.message})` : ''}: ${e.hours ? `open ${fmt(e.hours.open)} to ${fmt(e.hours.close)}` : 'closed all day'}`,
  );
  return ` Upcoming special days (different from the usual hours): ${items.join('; ')}.`;
}

/**
 * Línea del estado de la llamada con la hora, el horario de hoy y si se aceptan pedidos ahora.
 * `fallbackLastPickup` es la de siempre cuando la sucursal no tiene horario.
 */
export function hoursNote(
  hours: Hours | null | undefined,
  now: Date,
  fallbackLastPickup: Date,
): string {
  const fmt = (d: Date) => formatPickup(d, 'en-US', tzOf(hours));
  const time = `Current time at the restaurant: ${fmt(now)}`;
  if (!hours)
    return `${time} (latest pickup today: ${fmt(fallbackLastPickup)})`;
  const closure = activeClosure(hours, now);
  if (closure) {
    return `${time}. Closed right now for ${closure.reason}${closure.until ? ` (until ${fmt(new Date(closure.until))})` : ''}. Taking orders now: no (closed for ${closure.reason}).`;
  }
  const s = todaySchedule(hours, now);
  const coming = upcomingNote(hours, now);
  if (!s.openToday) {
    return `${time}. Closed today${forReason(s.event)}. Taking orders now: no (closed today${forReason(s.event)}).${coming}`;
  }
  const special = s.event ? `Special hours today${forReason(s.event)}. ` : '';
  const today = `${special}Today's hours: ${fmt(s.opensAt!)} to ${fmt(s.closesAt!)}; orders until ${fmt(s.lastOrderAt!)}; latest pickup ${fmt(s.lastPickupAt!)}.`;
  let taking: string;
  if (now.getTime() > s.lastOrderAt!.getTime())
    taking = 'no (closed for orders today)';
  else if (now.getTime() < s.opensAt!.getTime())
    taking = `only for pickup at or after ${fmt(s.opensAt!)} (not open yet)`;
  else taking = 'yes';
  return `${time}. ${today} Taking orders now: ${taking}.${coming}`;
}

/**
 * Antes de mandar el pedido a cocina: devuelve el error que la IA debe decirle al cliente, o null si se puede.
 * `pickupAt` null = lo antes posible.
 */
export function orderWindowError(
  hours: Hours | null | undefined,
  now: Date,
  pickupAt: Date | null,
): string | null {
  if (!hours) return null;
  const fmt = (d: Date) => formatPickup(d, 'en-US', tzOf(hours));
  const closure = activeClosure(hours, now);
  if (closure)
    return `We're closed for ${closure.reason}, so we can't take orders. Kindly tell the caller.`;
  const s = todaySchedule(hours, now);
  if (!s.openToday)
    return `We're closed today${forReason(s.event)}, so we can't take orders. Kindly tell the caller.`;
  if (now.getTime() > s.lastOrderAt!.getTime()) {
    return `We stopped taking orders today at ${fmt(s.lastOrderAt!)}. Kindly tell the caller.`;
  }
  if (
    now.getTime() < s.opensAt!.getTime() &&
    (!pickupAt || pickupAt.getTime() < s.opensAt!.getTime())
  ) {
    return `We open at ${fmt(s.opensAt!)}. Ask the caller for a pickup time at or after that (same day).`;
  }
  return null;
}

/** "at 5 PM" hoy, "tomorrow at 11 AM" o "on Friday at 11 AM" (hora de la sucursal). */
function againAt(when: Date, now: Date, tz: string): string {
  const time = formatPickup(when, 'en-US', tz).replace(':00', '');
  const day = (d: Date) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      dateStyle: 'short',
    }).format(d);
  if (day(when) === day(now)) return `at ${time}`;
  if (day(when) === day(new Date(now.getTime() + 86_400_000)))
    return `tomorrow at ${time}`;
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
  }).format(when);
  return `on ${weekday} at ${time}`;
}

/**
 * Fuera de horario (antes de abrir, después del último pedido o cerrado todo el día) la llamada no pasa por la IA:
 * se contesta con este mensaje (disculpa + horario) y se cuelga. null = se aceptan pedidos (o no hay horario).
 */
export function closedMessage(
  hours: Hours | null | undefined,
  restaurant: string,
  now = new Date(),
): string | null {
  if (!hours) return null;
  const closure = activeClosure(hours, now);
  if (closure) {
    const back = closure.until
      ? ` We'll be taking orders again ${againAt(new Date(closure.until), now, tzOf(hours))}.`
      : '';
    return `Thank you for calling ${restaurant}. We're so sorry, we're closed for ${closure.reason}.${back} Please give us a call then. Have a great day!`;
  }
  const s = todaySchedule(hours, now);
  const t = now.getTime();
  if (
    s.openToday &&
    t >= s.opensAt!.getTime() &&
    t <= s.lastOrderAt!.getTime()
  ) {
    return null;
  }
  // Todo cerrado no tiene sentido (sería rechazar todas las llamadas): mejor que conteste la IA.
  if (hours.days.every((d) => d === null) && !s.openToday) {
    if (!s.event) return null;
  }
  const clock = (minutes: number) => {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${m ? `${h12}:${String(m).padStart(2, '0')}` : h12} ${h < 12 ? 'AM' : 'PM'}`;
  };
  // Horario para pedir por teléfono: de que abre hasta el último pedido. Un corte de pocos minutos
  // ("8:58 PM") suena raro: con 5 min o menos se dice la hora de cierre.
  const cutoff = hours.lastOrderMinutes > 5 ? hours.lastOrderMinutes : 0;
  const window = (d: DayHours) =>
    `from ${clock(minutesOf(d.open))} to ${clock(Math.max(minutesOf(d.close) - cutoff, minutesOf(d.open)))}`;
  const open = hours.days.filter((d): d is DayHours => d !== null);
  // Con eventos en la semana que viene ya no es "todos los días igual".
  const eventSoon = [0, 1, 2, 3, 4, 5, 6, 7].some(
    (n) => dayOn(hours, now, n).event,
  );
  const sameEveryDay =
    !eventSoon &&
    open.length === 7 &&
    open.every((d) => d.open === open[0].open && d.close === open[0].close);
  const todayDay = dayOn(hours, now);
  let when: string;
  if (sameEveryDay) {
    when = `We take phone orders every day ${window(open[0])}.`;
  } else if (s.openToday && t < s.opensAt!.getTime()) {
    when = `Today${forReason(s.event)} we take phone orders ${window(todayDay.day!)}.`;
  } else {
    let next = 1;
    while (next <= 60 && !dayOn(hours, now, next).day) next++;
    if (next > 60) {
      when = '';
    } else {
      const nextDay = dayOn(hours, now, next);
      const day =
        next === 1
          ? 'tomorrow'
          : next < 7
            ? `on ${WEEKDAYS[weekdayOf(nextDay.date)]}`
            : `on ${longDate(nextDay.date)}`;
      when = `We take phone orders again ${day}, ${window(nextDay.day!)}.`;
    }
  }
  const sorry =
    !s.openToday && s.event
      ? `we're closed today${forReason(s.event)}.`
      : s.event && t > (s.lastOrderAt?.getTime() ?? 0)
        ? `we're not taking orders right now; we had special hours today${forReason(s.event)}.`
        : "we're not taking orders right now.";
  return `Thank you for calling ${restaurant}. We're so sorry, ${sorry}${when ? ` ${when}` : ''} Please give us a call then. Have a great night!`;
}
