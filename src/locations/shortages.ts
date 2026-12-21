import { BadRequestException } from '@nestjs/common';
import { againAt } from './hours';

/**
 * Aviso temporal: algo que falta en la sucursal hasta cierta hora ("chicken" hasta las 4 PM).
 * Lo pone el gerente en Staff Manager. Mientras esté vigente la IA lo avisa y no anota los platillos
 * de `itemIds`; al llegar `until` deja de contar solo, sin que nadie lo borre.
 */
export interface Shortage {
  id: string;
  /** Lo que falta, en inglés, como lo dirá la IA ("chicken"). */
  what: string;
  /** Fecha ISO en que vuelve a haber. */
  until: string;
  /** Platillos (menu_items.id) que no se pueden pedir mientras tanto. */
  itemIds: number[];
}

export const MAX_SHORTAGES = 10;
export const MAX_SHORTAGE_NAME = 60;
const MAX_SHORTAGE_DAYS = 60;

/** Avisos vigentes (los vencidos ya no cuentan). */
export function activeShortages(
  list: Shortage[] | null | undefined,
  now = new Date(),
): Shortage[] {
  return (list ?? []).filter(
    (s) => new Date(s.until).getTime() > now.getTime(),
  );
}

/** El aviso vigente que afecta a un platillo; si hay varios, el que termina más tarde. */
export function shortageFor(
  list: Shortage[] | null | undefined,
  itemId: number,
  now = new Date(),
): Shortage | undefined {
  return activeShortages(list, now)
    .filter((s) => s.itemIds.includes(itemId))
    .sort((a, b) => b.until.localeCompare(a.until))[0];
}

/** Cómo se le dicen al modelo: 'chicken (back at 4 PM)'. */
export function shortageLines(
  list: Shortage[] | null | undefined,
  tz: string,
  now = new Date(),
): string[] {
  return activeShortages(list, now).map(
    (s) => `${s.what} (back ${againAt(new Date(s.until), now, tz)})`,
  );
}

/** Valida la lista que manda Staff Manager; quita los vencidos. Vacía = null. */
export function parseShortages(
  value: unknown,
  now = new Date(),
): Shortage[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) {
    throw new BadRequestException('shortages must be a list.');
  }
  const out = value.map((raw: unknown): Shortage => {
    const v = (raw && typeof raw === 'object' ? raw : {}) as Record<
      string,
      unknown
    >;
    const id = typeof v.id === 'string' ? v.id.trim() : '';
    if (!/^[\w-]{1,40}$/.test(id)) {
      throw new BadRequestException('Each shortage needs an id.');
    }
    const what =
      typeof v.what === 'string'
        ? v.what
            // eslint-disable-next-line no-control-regex
            .replace(/[\u0000-\u001F\u007F]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        : '';
    if (!what || what.length > MAX_SHORTAGE_NAME) {
      throw new BadRequestException(
        `Write what is missing (max ${MAX_SHORTAGE_NAME} characters).`,
      );
    }
    const until = typeof v.until === 'string' ? new Date(v.until) : null;
    if (!until || Number.isNaN(until.getTime())) {
      throw new BadRequestException('Choose until when it is missing.');
    }
    if (until.getTime() - now.getTime() > MAX_SHORTAGE_DAYS * 86_400_000) {
      throw new BadRequestException(
        `A temporary notice can last ${MAX_SHORTAGE_DAYS} days at most.`,
      );
    }
    const ids = v.itemIds ?? [];
    if (
      !Array.isArray(ids) ||
      ids.length > 500 ||
      ids.some((n) => !Number.isInteger(n) || (n as number) < 1)
    ) {
      throw new BadRequestException('itemIds must be a list of dish ids.');
    }
    return {
      id,
      what,
      until: until.toISOString(),
      itemIds: [...new Set(ids as number[])],
    };
  });
  const active = activeShortages(out, now);
  if (active.length > MAX_SHORTAGES) {
    throw new BadRequestException(
      `Too many temporary notices (max ${MAX_SHORTAGES}).`,
    );
  }
  return active.length ? active : null;
}
