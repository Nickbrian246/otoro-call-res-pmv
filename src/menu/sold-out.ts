import { BadRequestException } from '@nestjs/common';
import { RESTAURANT_TZ } from '../orders/pickup-time';
import { isSoldOut, type MenuItem } from './menu.entities';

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

/**
 * Ingrediente que se acabó (lo pone el gerente, o su agente, en Staff Manager), por sucursal y con hora de fin.
 * - base: proteína o arroz (chicken, steak, shrimp, rice...). Todos los platillos que lo llevan quedan agotados.
 * - side: verdura o acompañamiento del que se puede prescindir (broccoli, zucchini...). Los platillos siguen;
 *   la IA avisa que hoy van sin eso y con un poco más de lo demás.
 */
export interface IngredientOutage {
  ingredient: string;
  kind: 'base' | 'side';
  /** ISO. Después de esta hora ya no cuenta. */
  until: string;
  /** Detalle para la IA ("more arrives at 4 PM"). */
  note?: string | null;
}

export const OUTAGE_KINDS = ['base', 'side'] as const;
/** Lo más lejos que se puede programar un agotado (por platillo o por ingrediente). */
export const MAX_OUTAGE_DAYS = 14;
const MAX_INGREDIENTS = 30;
const MAX_NOTE = 200;

export function activeOutages(
  list: IngredientOutage[] | null | undefined,
  now = new Date(),
): IngredientOutage[] {
  return (list ?? []).filter(
    (o) => new Date(o.until).getTime() > now.getTime(),
  );
}

/** ¿El platillo lleva el ingrediente? Por nombre o ingredientes, palabra completa, singular o plural. */
export function itemHas(
  item: Pick<MenuItem, 'displayName' | 'description'>,
  ingredient: string,
): boolean {
  const word = ingredient
    .trim()
    .toLowerCase()
    .replace(/(?:es|s)$/, '')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!word) return false;
  const re = new RegExp(`\\b${word}(?:e?s)?\\b`, 'i');
  return re.test(item.displayName) || re.test(item.description ?? '');
}

/**
 * Menú con los ingredientes agotados aplicados (copias; no toca la base): una base agotada deja el platillo
 * agotado (con su hora y detalle); una verdura agotada se anota en missingSides.
 */
export function applyOutages(
  items: MenuItem[],
  outages: IngredientOutage[] | null | undefined,
  now = new Date(),
): MenuItem[] {
  const active = activeOutages(outages, now);
  if (!active.length) return items;
  return items.map((item) => {
    const bases = active.filter(
      (o) => o.kind === 'base' && itemHas(item, o.ingredient),
    );
    const sides = active.filter(
      (o) => o.kind === 'side' && itemHas(item, o.ingredient),
    );
    if (!bases.length && !sides.length) return item;
    const copy: MenuItem = { ...item };
    if (bases.length && !isSoldOut(item, now)) {
      const latest = bases.reduce((a, b) =>
        new Date(b.until) > new Date(a.until) ? b : a,
      );
      copy.soldOutUntil = new Date(latest.until);
      copy.soldOutNote = bases
        .map(
          (o) => `we ran out of ${o.ingredient}${o.note ? ` (${o.note})` : ''}`,
        )
        .join('; ');
    }
    if (sides.length)
      copy.missingSides = sides.map((o) => ({
        ingredient: o.ingredient,
        note: o.note ?? null,
      }));
    return copy;
  });
}

/** Valida la lista que manda Staff Manager; quita las vencidas. Lanza BadRequestException con el motivo. */
export function parseOutages(
  value: unknown,
  now = new Date(),
): IngredientOutage[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value))
    throw new BadRequestException('ingredientOutages must be a list.');
  if (value.length > MAX_INGREDIENTS)
    throw new BadRequestException(
      `ingredientOutages: at most ${MAX_INGREDIENTS} ingredients.`,
    );
  const out: IngredientOutage[] = [];
  for (const raw of value as Record<string, unknown>[]) {
    const ingredient =
      typeof raw?.ingredient === 'string'
        ? raw.ingredient.trim().replace(/\s+/g, ' ')
        : '';
    if (!ingredient || ingredient.length > 40)
      throw new BadRequestException(
        'ingredientOutages: each one needs an ingredient (1 to 40 characters), e.g. "chicken".',
      );
    if (!OUTAGE_KINDS.includes(raw.kind as 'base'))
      throw new BadRequestException(
        `ingredientOutages: kind of "${ingredient}" must be "base" (protein or rice: dishes with it are sold out) or "side" (vegetable: dishes stay, with extra of the others).`,
      );
    const until = parseUntil(
      raw.until,
      now,
      `ingredientOutages "${ingredient}"`,
    );
    if (!until) continue; // vencida: se descarta
    const note = parseNote(raw.note, `ingredientOutages "${ingredient}"`);
    out.push({
      ingredient,
      kind: raw.kind as 'base' | 'side',
      until: until.toISOString(),
      note,
    });
  }
  return out.length ? out : null;
}

/** Fecha ISO de fin. Vencida = null. Más de MAX_OUTAGE_DAYS = error. */
export function parseUntil(
  value: unknown,
  now: Date,
  what: string,
): Date | null {
  const d = typeof value === 'string' ? new Date(value) : null;
  if (!d || Number.isNaN(d.getTime()))
    throw new BadRequestException(
      `${what}: until must be a date and time (ISO, e.g. 2026-12-24T16:00:00-06:00).`,
    );
  if (d.getTime() <= now.getTime()) return null;
  if (d.getTime() - now.getTime() > MAX_OUTAGE_DAYS * 86_400_000)
    throw new BadRequestException(
      `${what}: until can be at most ${MAX_OUTAGE_DAYS} days from now.`,
    );
  return d;
}

export function parseNote(value: unknown, what: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string')
    throw new BadRequestException(`${what}: note must be text.`);
  const t = value.trim().replace(/\s+/g, ' ');
  if (t.length > MAX_NOTE)
    throw new BadRequestException(
      `${what}: note is too long (max ${MAX_NOTE}).`,
    );
  return t || null;
}
