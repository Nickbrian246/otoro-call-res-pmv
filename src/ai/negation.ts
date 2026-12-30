/** Respuestas con "no" del cliente (sin dependencias: lo usan la conversación y la sesión de voz). */

/** Quita las frases con "no" que en realidad son un sí ("No, that's all", "No changes", "No, está bien"). */
export function withoutFalseNo(said: string): string {
  const t = said.toLowerCase().replace(/[’]/g, "'");
  return t.replace(
    /\b(no problem|no worries|nothing else|no,? thanks?|no,? thank you|no changes?|no rush|nothing to add|add nothing|keep the change|can'?t wait|oh no|(no|nope|nah)[ ,]+(no[ ,]+)?(that'?s|that is|it'?s) (all|it|everything|right|correct|perfect|fine|good)|yeah,? no|no hay cambios|no,? gracias|(no|nope|nah),? all good|(that'?s all|that'?s it),? no more|nothing missing|nope,? nothing (more|else)|no,? no changes?|s[ií],? no (se preocupe|hay problema|m[aá]s)|no,? (est[aá] perfecto|todo bien|nada m[aá]s)|(no|nope),? (it'?s|that'?s) fine|no,? (eso es todo|est[aá] bien|as[ií] est[aá] bien))\b/gu,
    '',
  );
}

/**
 * El cliente dijo que no a la lectura o a la confirmación: "no", "nope", "incorrect", "wrong", "that's not right",
 * aunque venga junto con un "yes" ("Yes. And yes. No.", Homewood 28 dic., pedido 111). Un "no" que es parte de un
 * cambio concreto ("no onions") no cuenta aquí: ese cambio lo atiende el modelo.
 */
export function saysNo(said: string): boolean {
  const t = withoutFalseNo(said);
  if (
    /(?<![\p{L}])(nope|nah|incorrect|wrong|not right|not correct|that'?s not (it|right|correct|what i (said|ordered|wanted))|that is not (right|correct)|no es correcto|est[aá] mal|incorrecto)(?![\p{L}])/u.test(
      t,
    )
  )
    return true;
  // "no" suelto ("No.", "No, wait", "No, it's…"), no "no onions".
  return /(?<![\p{L}'])no(?![\p{L}'])(?=\s*($|[.,!?;:]|\s+(it|it'?s|that|that'?s|i|wait|sorry|and|but|no|not|ma'?am|sir|thanks?|thank|actually|please|hold|hang|um|uh)(?![\p{L}'])))/u.test(
    t,
  );
}
