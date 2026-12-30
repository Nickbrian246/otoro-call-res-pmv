/**
 * Notas de un platillo al leer el pedido (Nick, 29 dic.): lo que se quita ("no onions"), las alergias
 * ("for the sesame allergy") y los cambios se dicen siempre con el platillo al que pertenecen.
 */

/** Partes de unas notas ("ALLERGY: sesame; no onions, extra rice" → 3 partes). */
function noteParts(notes: string): string[] {
  return notes
    .split(/[;,]/)
    .map((p) => p.trim())
    .filter(Boolean);
}

const STEM = (w: string) => w.toLowerCase().replace(/(es|s)$/, '');

/**
 * Palabras que la lectura tiene que mencionar: el ingrediente de cada "no X"/"without X" y lo de cada alergia
 * (la palabra más larga de cada una, que es la que la distingue). Lo demás no se exige (se puede decir con
 * otras palabras).
 */
export function requiredNoteWords(notes: string): string[] {
  const out: string[] = [];
  for (const part of noteParts(notes)) {
    const m =
      /^allergy:\s*(.+)$/i.exec(part) ??
      /^(?:no|without|sin|hold the)\s+(.+)$/i.exec(part);
    if (!m) continue;
    const words = m[1]
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .filter((w) => w.length >= 3 && !/^(the|and|any|allergy|extra)$/.test(w));
    if (!words.length) continue;
    out.push(words.reduce((a, b) => (b.length > a.length ? b : a)));
  }
  return out;
}

/** Notas que no se dijeron en la lectura (`said`): las palabras de requiredNoteWords que faltan. */
export function missingNoteWords(notes: string, said: string): string[] {
  const heard = new Set(
    said
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .filter(Boolean)
      .map(STEM),
  );
  return requiredNoteWords(notes).filter((w) => !heard.has(STEM(w)));
}

/** Notas como se dicen en voz alta: "ALLERGY: sesame" → "for the sesame allergy". */
export function spokenNotes(notes: string): string {
  return noteParts(notes)
    .map((part) => {
      const allergy = /^allergy:\s*(.+)$/i.exec(part);
      if (allergy) return `for the ${allergy[1].trim()} allergy`;
      const asks = /^customer asks:\s*(.+)$/i.exec(part);
      if (asks)
        return `a request for ${asks[1].trim()} (the kitchen will decide)`;
      return part;
    })
    .join(', ');
}
