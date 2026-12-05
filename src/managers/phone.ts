import { BadRequestException } from '@nestjs/common';

const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Normaliza un teléfono a E.164. Acepta espacios, guiones y paréntesis.
 * Un número de 10 dígitos sin "+" se toma como de EE. UU. (+1).
 */
export function normalizePhone(value: unknown): string {
  if (typeof value !== 'string') {
    throw new BadRequestException('phone es obligatorio.');
  }
  let phone = value.replace(/[\s().-]/g, '');
  if (/^\d{10}$/.test(phone)) phone = `+1${phone}`;
  else if (/^1\d{10}$/.test(phone)) phone = `+${phone}`;
  if (!E164.test(phone)) {
    throw new BadRequestException(
      'phone debe estar en formato internacional, p. ej. +12055551234.',
    );
  }
  return phone;
}
