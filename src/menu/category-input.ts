import { BadRequestException } from '@nestjs/common';

/** Validación de las categorías que manda Staff Manager (sin dependencias de la base, para probarlo solo). */

/** Largo máximo de las reglas de una categoría (todas juntas van al prompt). */
export const MAX_CATEGORY_RULES = 1500;

/** "Sides & Appetizers" → "sides_appetizers". Sin letras latinas: "category". */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);
  return slug || 'category';
}

export function uniqueSlug(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}_${i}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

export function parseCategoryName(value: unknown): string {
  const name =
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > 80) {
    throw new BadRequestException('name es obligatorio (máx. 80 caracteres).');
  }
  return name;
}

export function parseCategoryRules(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new BadRequestException('rules debe ser texto o null.');
  }
  // Sin caracteres de control (salvo saltos de línea y tabs).
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim();
  if (text.length > MAX_CATEGORY_RULES) {
    throw new BadRequestException(
      `Las reglas son muy largas (${text.length} caracteres, máx. ${MAX_CATEGORY_RULES}).`,
    );
  }
  return text || null;
}

export function parsePosition(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : value;
  if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 100000) {
    throw new BadRequestException('position debe ser un entero de 0 a 100000.');
  }
  return n as number;
}

export function parseBool(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new BadRequestException('active debe ser true o false.');
}
