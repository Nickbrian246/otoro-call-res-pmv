/**
 * Nombre que dice la IA: "<marca> <sucursal>" de corrido (p. ej. "Otoro Hibachi Hoover"). En Staff Manager la
 * sucursal se guarda solo con su nombre (Hoover, Tuscaloosa, 280); si ya trae la marca, no se repite.
 */
export function spokenRestaurantName(brand: string, branch: string): string {
  const b = brand.trim();
  const name = branch.trim();
  if (!b) return name;
  if (!name || name.toLowerCase() === b.toLowerCase()) return b;
  if (name.toLowerCase().startsWith(b.toLowerCase())) return name;
  return `${b} ${name}`;
}
