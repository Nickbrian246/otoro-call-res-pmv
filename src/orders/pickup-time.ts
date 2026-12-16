/**
 * Hora de recogida programada ("lo recojo en dos horas", "a las 6:30"). Solo el mismo día, hora del restaurante.
 * La cocina ve "PICKUP AT 6:30 PM" en el ticket y no lo prepara de inmediato.
 */
/** Zona por defecto (Alabama). Cada sucursal puede tener la suya en su horario (`hours.timeZone`). */
export const RESTAURANT_TZ = 'America/Chicago';
/** Última hora de recogida si la sucursal no tiene horario en Staff Manager (cierra a las 8:30). */
export const LAST_PICKUP = { hour: 20, minute: 20 };
/** Menos de esto ya es "lo antes posible": se toma como pedido normal. */
export const MIN_LEAD_MINUTES = 25;

function parts(d: Date, tz = RESTAURANT_TZ) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(d);
  const n = (t: string) => Number(f.find((p) => p.type === t)?.value ?? 0);
  return {
    y: n('year'),
    mo: n('month'),
    d: n('day'),
    h: n('hour'),
    mi: n('minute'),
  };
}

/** Hoy a las hh:mm, hora del restaurante, como instante UTC. */
export function todayAt(
  hour: number,
  minute: number,
  now = new Date(),
  tz = RESTAURANT_TZ,
): Date {
  const p = parts(now, tz);
  const guess = Date.UTC(p.y, p.mo - 1, p.d, hour, minute);
  const q = parts(new Date(guess), tz);
  const offset = Date.UTC(q.y, q.mo - 1, q.d, q.h, q.mi) - guess;
  return new Date(guess - offset);
}

/**
 * Rango [inicio, fin) de un día del restaurante. `date` es "YYYY-MM-DD"; sin fecha, hoy.
 * Para el historial de la tableta (por defecto, los pedidos de hoy).
 */
export function restaurantDay(
  date?: string,
  now = new Date(),
  tz = RESTAURANT_TZ,
): { from: Date; to: Date } {
  const m = date ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  // Mediodía UTC de ese día cae dentro del mismo día en Birmingham.
  const ref = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 18)) : now;
  const from = todayAt(0, 0, ref, tz);
  const next = new Date(from.getTime() + 36 * 3600_000);
  return { from, to: todayAt(0, 0, next, tz) };
}

/** "6:30 PM" en la hora del restaurante. */
export function formatPickup(
  d: Date,
  locale = 'en-US',
  tz = RESTAURANT_TZ,
): string {
  return d.toLocaleTimeString(locale, {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Hora actual del restaurante, para el estado de la llamada ("2:44 PM"). */
export const restaurantNow = (now = new Date(), tz = RESTAURANT_TZ) =>
  formatPickup(now, 'en-US', tz);

/**
 * Valida la hora que dio la IA ("HH:MM", 24 h). Devuelve la fecha, `null` si es para ya (o vacía),
 * o lanza un error con lo que la IA debe decirle al cliente.
 */
export function parsePickupTime(
  value: unknown,
  now = new Date(),
  lastPickup: Date = defaultLastPickup(now),
  tz = RESTAURANT_TZ,
): Date | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) {
    throw new Error(
      'pickup_time must be "HH:MM" in 24-hour time, e.g. "18:30".',
    );
  }
  const at = todayAt(Number(m[1]), Number(m[2]), now, tz);
  const last = lastPickup;
  if (at.getTime() > last.getTime()) {
    throw new Error(
      `The latest pickup today is ${formatPickup(last, 'en-US', tz)}. Kindly tell the caller and ask for an earlier time (same day only).`,
    );
  }
  if (at.getTime() - now.getTime() < MIN_LEAD_MINUTES * 60_000) return null;
  return at;
}

/** La última recogida fija (sucursales sin horario). */
export function defaultLastPickup(now = new Date(), tz = RESTAURANT_TZ): Date {
  return todayAt(LAST_PICKUP.hour, LAST_PICKUP.minute, now, tz);
}
