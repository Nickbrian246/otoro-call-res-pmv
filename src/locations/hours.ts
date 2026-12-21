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
}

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
  return {
    days,
    lastOrderMinutes: minutes(v.lastOrderMinutes, 'lastOrderMinutes'),
    lastPickupMinutes: minutes(v.lastPickupMinutes, 'lastPickupMinutes'),
    ...(tz ? { timeZone: tz } : {}),
    ...(closure ? { closure } : {}),
  };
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
  const day = hours.days[restaurantWeekday(now, tz)];
  if (!day) return { openToday: false };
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
  };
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
  if (!s.openToday) {
    return `${time}. Closed today. Taking orders now: no (closed today).`;
  }
  const today = `Today's hours: ${fmt(s.opensAt!)} to ${fmt(s.closesAt!)}; orders until ${fmt(s.lastOrderAt!)}; latest pickup ${fmt(s.lastPickupAt!)}.`;
  let taking: string;
  if (now.getTime() > s.lastOrderAt!.getTime())
    taking = 'no (closed for orders today)';
  else if (now.getTime() < s.opensAt!.getTime())
    taking = `only for pickup at or after ${fmt(s.opensAt!)} (not open yet)`;
  else taking = 'yes';
  return `${time}. ${today} Taking orders now: ${taking}.`;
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
    return "We're closed today, so we can't take orders. Kindly tell the caller.";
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
export function againAt(when: Date, now: Date, tz: string): string {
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
  if (hours.days.every((d) => d === null)) return null;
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
  const sameEveryDay =
    open.length === 7 &&
    open.every((d) => d.open === open[0].open && d.close === open[0].close);
  const today = restaurantWeekday(now, tzOf(hours));
  let when: string;
  if (sameEveryDay) {
    when = `We take phone orders every day ${window(open[0])}.`;
  } else if (s.openToday && t < s.opensAt!.getTime()) {
    when = `Today we take phone orders ${window(hours.days[today]!)}.`;
  } else {
    let next = 1;
    while (!hours.days[(today + next) % 7]) next++;
    const day = next === 1 ? 'tomorrow' : `on ${WEEKDAYS[(today + next) % 7]}`;
    when = `We take phone orders again ${day}, ${window(hours.days[(today + next) % 7]!)}.`;
  }
  return `Thank you for calling ${restaurant}. We're so sorry, we're not taking orders right now. ${when} Please give us a call then. Have a great night!`;
}
