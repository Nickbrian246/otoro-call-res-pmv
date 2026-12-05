import { createPublicKey, KeyObject, verify } from 'crypto';

/** Tolerancia de reloj para evitar que reenvíen un webhook viejo (igual que el SDK de Telnyx). */
const MAX_SKEW_SECONDS = 300;

/** Prefijo DER de una llave pública Ed25519 (SPKI) para envolver los 32 bytes crudos. */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** Convierte la llave pública de Telnyx (32 bytes en base64) a un KeyObject. */
export function telnyxPublicKey(publicKeyBase64: string): KeyObject {
  const raw = Buffer.from(publicKeyBase64.trim(), 'base64');
  if (raw.length !== 32) {
    throw new Error(
      `TELNYX_PUBLIC_KEY inválida: se esperaban 32 bytes, llegaron ${raw.length}.`,
    );
  }
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
}

/**
 * Telnyx firma "<telnyx-timestamp>|<cuerpo crudo>" con Ed25519 y manda la firma en base64
 * en el header telnyx-signature-ed25519.
 */
export function verifyTelnyxSignature(
  key: KeyObject,
  rawBody: Buffer | undefined,
  signature: string | undefined,
  timestamp: string | undefined,
  now = Date.now(),
): boolean {
  if (!rawBody || !signature || !timestamp) return false;
  if (!/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const signatureBytes = Buffer.from(signature, 'base64');
  if (signatureBytes.length !== 64) return false;
  const signed = Buffer.concat([Buffer.from(`${timestamp}|`, 'utf8'), rawBody]);
  return verify(null, signed, key, signatureBytes);
}
