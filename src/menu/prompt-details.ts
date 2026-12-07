/**
 * Lo que la IA ve en "details". Los platillos con arroz llevan fried rice por defecto (ver el prompt),
 * así que se quitan las indicaciones de "ask which rice" que vienen del menú cargado.
 */
export function promptDetails(details: string): string {
  return details
    .replace(/ask which rice and (the )?/gi, 'ask the ')
    .replace(/;?\s*ask which rice\.?/gi, '.')
    .replace(/\bask flavor and rice\b/gi, 'Ask flavor')
    .replace(/\.\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
