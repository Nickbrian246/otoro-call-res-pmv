/**
 * El total que la IA dijo al leer el pedido ("Your total is twenty-nine dollars and eighty cents before
 * tax", "$29.80", "twenty-nine eighty"). null si no se encuentra o no se entiende: en ese caso no se
 * bloquea nada (solo se bloquea cuando el total dicho es claramente otro).
 */

const UNITS: Record<string, number> = {
  zero: 0,
  oh: 0,
  one: 1,
  a: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

/** La parte del total: de "total" hasta "before tax" / "antes de impuestos" (o el fin). */
function totalPart(said: string): string | null {
  const m = /\btotal\b([\s\S]*?)(?:before tax|antes de impuestos|$)/i.exec(
    said,
  );
  return m ? m[1] : null;
}

/** Grupos de números dichos con palabras ("twenty nine eighty" → [29, 80]). null si hay algo raro. */
function wordGroups(
  words: string[],
): { value: number; next: string | undefined }[] | null {
  const groups: { value: number; next: string | undefined }[] = [];
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    let value: number | undefined;
    if (w in TENS) {
      value = TENS[w];
      const u = UNITS[words[i + 1]];
      if (u !== undefined && u > 0 && u < 10 && words[i + 1] !== 'a') {
        value += u;
        i++;
      }
    } else if (w in UNITS && !(w === 'a' && words[i + 1] !== 'hundred')) {
      value = UNITS[w];
    }
    if (value === undefined) {
      i++;
      continue;
    }
    if (words[i + 1] === 'hundred') {
      value *= 100;
      i++;
      const rest = words[i + 1] === 'and' ? i + 2 : i + 1;
      let add = 0;
      let j = rest;
      if (words[j] in TENS) {
        add = TENS[words[j]];
        const u = UNITS[words[j + 1]];
        if (u !== undefined && u > 0 && u < 10) {
          add += u;
          j++;
        }
        j++;
      } else if (words[j] in UNITS && words[j] !== 'a') {
        add = UNITS[words[j]];
        j++;
      }
      if (add) {
        value += add;
        i = j - 1;
      }
    }
    groups.push({ value, next: words[i + 1] });
    i++;
  }
  return groups;
}

export function spokenTotal(said: string): number | null {
  const part = totalPart(said);
  if (part === null) return null;
  // Con cifras: "$29.80", "29.80", "$30".
  const digits = /\$?\s*(\d{1,4}(?:,\d{3})*)(?:\.(\d{1,2}))?/.exec(part);
  if (digits) {
    const dollars = Number(digits[1].replace(/,/g, ''));
    const cents = digits[2] ? Number(digits[2].padEnd(2, '0')) : 0;
    return dollars + cents / 100;
  }
  const words = part
    .toLowerCase()
    .replace(/[-–]/g, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const groups = wordGroups(words);
  if (!groups || groups.length === 0) return null;
  const dollarIdx = groups.findIndex((g) => /^dollars?$/.test(g.next ?? ''));
  if (dollarIdx >= 0) {
    const dollars = groups[dollarIdx].value;
    const centsGroup = groups
      .slice(dollarIdx + 1)
      .find((g) => /^cents?$/.test(g.next ?? ''));
    return dollars + (centsGroup ? centsGroup.value / 100 : 0);
  }
  // "twenty-nine eighty": dólares y centavos sin decirlo.
  if (groups.length === 2 && groups[1].value < 100)
    return groups[0].value + groups[1].value / 100;
  if (groups.length === 1) return groups[0].value;
  return null;
}
