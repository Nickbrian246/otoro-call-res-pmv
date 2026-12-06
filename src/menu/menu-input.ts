import { BadRequestException } from '@nestjs/common';
import {
  MENU_CATEGORIES,
  MENU_STATUSES,
  MENU_TEMPERATURES,
  MenuCategoryName,
  MenuStatus,
  MenuTemperature,
} from './menu.entities';

/** Validación de lo que manda Staff Manager para el menú (sin dependencias de la base, para probarlo solo). */

/** Precio máximo aceptado (protege de un error de dedo tipo 1200 en vez de 12.00). */
export const MAX_PRICE = 500;

export function parseName(value: unknown): string {
  const name =
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > 120) {
    throw new BadRequestException(
      'displayName es obligatorio (máx. 120 caracteres).',
    );
  }
  return name;
}

/** Acepta 12, 12.5, "12.50" o "$12.50"; guarda con 2 decimales. */
export function parsePrice(value: unknown): number {
  const raw =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.replace(/[$,\s]/g, ''))
        : NaN;
  if (!Number.isFinite(raw) || raw < 0 || raw > MAX_PRICE) {
    throw new BadRequestException(
      `price debe ser un número entre 0 y ${MAX_PRICE}.`,
    );
  }
  const cents = Math.round(raw * 100);
  if (Math.abs(cents - raw * 100) > 1e-6) {
    throw new BadRequestException('price admite como máximo 2 decimales.');
  }
  return cents / 100;
}

export function parseText(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new BadRequestException(`${field} debe ser texto o null.`);
  }
  const text = value.trim();
  if (text.length > 500) {
    throw new BadRequestException(`${field}: máx. 500 caracteres.`);
  }
  return text || null;
}

export function parseCategory(value: unknown): MenuCategoryName {
  if (!MENU_CATEGORIES.includes(value as MenuCategoryName)) {
    throw new BadRequestException(
      `categoryName debe ser uno de: ${MENU_CATEGORIES.join(', ')}.`,
    );
  }
  return value as MenuCategoryName;
}

export function parseTemperature(value: unknown): MenuTemperature {
  if (!MENU_TEMPERATURES.includes(value as MenuTemperature)) {
    throw new BadRequestException('categoryTemperature debe ser hot o cold.');
  }
  return value as MenuTemperature;
}

export function parseStatus(value: unknown): MenuStatus {
  if (!MENU_STATUSES.includes(value as MenuStatus)) {
    throw new BadRequestException('status debe ser active o inactive.');
  }
  return value as MenuStatus;
}
