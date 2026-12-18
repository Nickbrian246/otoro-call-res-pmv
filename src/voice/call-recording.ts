/**
 * Grabación temporal de llamadas (diagnóstico de llamadas "SIN VOZ DEL CLIENTE" y de algunos pedidos).
 * Se apaga sola: solo se graba mientras la hora actual sea anterior a CALL_RECORDING_UNTIL.
 */

/** Fecha ISO con zona horaria explícita ("Z" o "±hh:mm"), p. ej. 2026-12-19T00:00:00-06:00. */
const ISO_WITH_ZONE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * ¿Se graba ahora? Vacía, inválida, sin zona horaria o vencida = no.
 * Sin zona horaria no se acepta: el servidor está en UTC y la fecha se leería 6 h corrida.
 */
export function recordingActive(
  until: string | undefined,
  now: number = Date.now(),
): boolean {
  const value = (until ?? '').trim();
  if (!value || !ISO_WITH_ZONE.test(value)) return false;
  const end = Date.parse(value);
  return Number.isFinite(end) && now < end;
}

/** Duración (s) a partir de las fechas del webhook call.recording.saved. */
export function recordingSeconds(
  startedAt: string | undefined,
  endedAt: string | undefined,
): number | undefined {
  const a = Date.parse(startedAt ?? '');
  const b = Date.parse(endedAt ?? '');
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return undefined;
  return Math.round((b - a) / 1000);
}
