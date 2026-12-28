/**
 * Sucursales con la prueba de voz encendida (CallSessionDeps.experiment). Por omisión solo Tuscaloosa (id 5,
 * 28 dic.: Nick la prueba antes de pasarla a las demás). CALL_EXPERIMENT_LOCATIONS="5,2" la cambia;
 * CALL_EXPERIMENT_LOCATIONS="" la apaga en todas.
 */
export const DEFAULT_EXPERIMENT_LOCATIONS = '5';

export function experimentFor(
  locationId: number | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (locationId === undefined) return false;
  return (env.CALL_EXPERIMENT_LOCATIONS ?? DEFAULT_EXPERIMENT_LOCATIONS)
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean)
    .includes(String(locationId));
}
