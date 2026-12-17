/**
 * ¿Se le pasan al reconocimiento de voz los términos del menú a esta llamada?
 * - TELNYX_STT_KEYTERMS=true: a todas.
 * - TELNYX_STT_KEYTERMS_LOCATIONS="1,3": a todas las llamadas de esas sucursales (por id).
 * - TELNYX_STT_KEYTERMS_CALLERS="+52…": solo a esos números (prueba).
 */
export function keytermsFor(
  from: string,
  env: Record<string, string | undefined> = process.env,
  locationId?: number,
): boolean {
  if (env.TELNYX_STT_KEYTERMS === 'true') return true;
  if (
    locationId !== undefined &&
    (env.TELNYX_STT_KEYTERMS_LOCATIONS ?? '')
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean)
      .includes(String(locationId))
  )
    return true;
  const caller = from.replace(/[^\d+]/g, '');
  return (
    !!caller &&
    (env.TELNYX_STT_KEYTERMS_CALLERS ?? '')
      .split(',')
      .map((n) => n.replace(/[^\d+]/g, ''))
      .includes(caller)
  );
}
