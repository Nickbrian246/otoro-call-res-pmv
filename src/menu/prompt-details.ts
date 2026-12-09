/**
 * Lo que la IA ve en "details": tal cual lo escribió el restaurante (Staff Manager), sin reglas del código.
 * Las reglas de cada platillo (arroz, cambios, salsas) se controlan desde las AI rules de Staff Manager.
 */
export function promptDetails(details: string): string {
  return details.replace(/\s{2,}/g, ' ').trim();
}
