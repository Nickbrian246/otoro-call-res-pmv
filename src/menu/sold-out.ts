import { RESTAURANT_TZ } from '../orders/pickup-time';

/** Hora a la que se quita solo el "Agotado hoy" (hora del restaurante). */
export const SOLD_OUT_RESET_HOUR = 5;

/**
 * Siguiente día a las 5 am en America/Chicago (si ya pasó la medianoche pero no las 5 am, ese mismo
 * día a las 5 am): hasta ahí dura un "Agotado hoy".
 */
export function soldOutUntil(now = new Date(), tz = RESTAURANT_TZ): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const y = Number(parts.year);
  const m = Number(parts.month);
  const d = Number(parts.day);
  const h = Number(parts.hour);
  const addDays = h < SOLD_OUT_RESET_HOUR ? 0 : 1;
  // Medianoche UTC del día buscado + 5 h + el desfase de la zona en ese momento.
  const guess = new Date(Date.UTC(y, m - 1, d + addDays, SOLD_OUT_RESET_HOUR));
  const offsetMin = tzOffsetMinutes(guess, tz);
  return new Date(guess.getTime() - offsetMin * 60_000);
}

/** Minutos que la zona va adelante de UTC (negativo en América). */
function tzOffsetMinutes(at: Date, tz: string): number {
  const local = new Date(at.toLocaleString('en-US', { timeZone: tz }));
  const utc = new Date(at.toLocaleString('en-US', { timeZone: 'UTC' }));
  return Math.round((local.getTime() - utc.getTime()) / 60_000);
}
