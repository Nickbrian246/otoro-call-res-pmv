/**
 * Lo que la IA ve en "details". Los platillos con arroz llevan fried rice por defecto (ver el prompt),
 * así que se quitan las indicaciones de "ask which rice" que vienen del menú cargado. Las sustituciones de
 * los bentos ("Substitutions: rice or vegetables only.") también se quitan: por ahora los bentos no aceptan
 * cambios (los cambios de arroz/verduras/noodles son solo para combos y dinners, ver el prompt).
 */
export function promptDetails(details: string): string {
  return (
    details
      .replace(/ask which rice and (the )?/gi, 'ask the ')
      .replace(/;?\s*ask which rice\.?/gi, '.')
      .replace(/\bask flavor and rice\b/gi, 'Ask flavor')
      .replace(/\s*Substitutions:[^.]*\.?/gi, '')
      // Se dicen una sola vez en el prompt (sección Menu). "Cooked to order / may contain raw ingredients" se deja por platillo (seguridad).
      .replace(/\s*Caller may ask for spicy mayo or eel sauce\.?/gi, '')
      .replace(/\s*\b8 pieces\.?/gi, '')
      .replace(/\.\s*\./g, '.')
      .replace(/\s{2,}/g, ' ')
      .trim()
  );
}
