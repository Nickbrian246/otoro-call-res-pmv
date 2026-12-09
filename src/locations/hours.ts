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
  return {
    days,
    lastOrderMinutes: minutes(v.lastOrderMinutes, 'lastOrderMinutes'),
    lastPickupMinutes: minutes(v.lastPickupMinutes, 'lastPickupMinutes'),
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
export function restaurantWeekday(now = new Date()): number {
  const name = new Intl.DateTimeFormat('en-US', {
    timeZone: RESTAURANT_TZ,
    weekday: 'long',
  }).format(now);
  return WEEKDAYS.indexOf(name as (typeof WEEKDAYS)[number]);
}

export function todaySchedule(hours: Hours, now = new Date()): TodaySchedule {
  const day = hours.days[restaurantWeekday(now)];
  if (!day) return { openToday: false };
  const at = (t: string) =>
    todayAt(Math.floor(minutesOf(t) / 60), minutesOf(t) % 60, now);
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
  const time = `Current time at the restaurant: ${formatPickup(now)}`;
  if (!hours)
    return `${time} (latest pickup today: ${formatPickup(fallbackLastPickup)})`;
  const s = todaySchedule(hours, now);
  if (!s.openToday) {
    return `${time}. Closed today. Taking orders now: no (closed today).`;
  }
  const today = `Today's hours: ${formatPickup(s.opensAt!)} to ${formatPickup(s.closesAt!)}; orders until ${formatPickup(s.lastOrderAt!)}; latest pickup ${formatPickup(s.lastPickupAt!)}.`;
  let taking: string;
  if (now.getTime() > s.lastOrderAt!.getTime())
    taking = 'no (closed for orders today)';
  else if (now.getTime() < s.opensAt!.getTime())
    taking = `only for pickup at or after ${formatPickup(s.opensAt!)} (not open yet)`;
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
  const s = todaySchedule(hours, now);
  if (!s.openToday)
    return "We're closed today, so we can't take orders. Kindly tell the caller.";
  if (now.getTime() > s.lastOrderAt!.getTime()) {
    return `We stopped taking orders today at ${formatPickup(s.lastOrderAt!)}. Kindly tell the caller.`;
  }
  if (
    now.getTime() < s.opensAt!.getTime() &&
    (!pickupAt || pickupAt.getTime() < s.opensAt!.getTime())
  ) {
    return `We open at ${formatPickup(s.opensAt!)}. Ask the caller for a pickup time at or after that (same day).`;
  }
  return null;
}
