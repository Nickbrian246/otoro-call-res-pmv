import type { PhoneOrderLine } from '../orders/phone-order.entity';

/** Pedidos mínimos con lo mismo para considerarlo "lo de siempre". */
export const USUAL_MIN_REPEATS = 2;

export interface UsualOrder {
  lines: { itemId: number; name: string; quantity: number; notes: string }[];
  times: number;
}

/** Huella de un pedido: los mismos platillos y cantidades, sin importar el orden ni las notas. */
const signature = (lines: PhoneOrderLine[]) =>
  lines
    .map((l) => `${l.itemId}x${l.quantity}`)
    .sort()
    .join(',');

/**
 * El pedido que más se repite entre los recientes del cliente (más nuevo primero).
 * Solo cuenta si se repitió al menos USUAL_MIN_REPEATS veces y sus platillos siguen en el menú.
 */
export function usualOrder(
  recent: { lines: PhoneOrderLine[] }[],
  activeItemIds: Set<number>,
): UsualOrder | null {
  const counts = new Map<string, { times: number; lines: PhoneOrderLine[] }>();
  for (const order of recent) {
    if (!order.lines?.length) continue;
    const key = signature(order.lines);
    const entry = counts.get(key);
    if (entry) entry.times++;
    else counts.set(key, { times: 1, lines: order.lines });
  }
  let best: { times: number; lines: PhoneOrderLine[] } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.times > best.times) best = entry;
  }
  if (!best || best.times < USUAL_MIN_REPEATS) return null;
  if (!best.lines.every((l) => activeItemIds.has(l.itemId))) return null;
  return {
    times: best.times,
    lines: best.lines.map((l) => ({
      itemId: l.itemId,
      name: l.name,
      quantity: l.quantity,
      notes: l.notes,
    })),
  };
}

export interface CallerProfile {
  name: string;
  list: 'none' | 'whitelist' | 'warning' | 'blacklist';
  usual: UsualOrder | null;
}

/**
 * Contexto de quien llama para el modelo. Va como mensaje aparte del system prompt para no
 * romper la caché de prompts (el system prompt es igual en todas las llamadas).
 */
export function callerContext(profile: CallerProfile | null): string | null {
  if (!profile) return null;
  const parts: string[] = [];
  if (profile.list === 'blacklist') {
    parts.push(
      'This phone number can no longer place phone orders because previous orders were not picked up. Do NOT take an order on this call. Kindly and warmly tell them, in your own words: we know their last order couldn\'t be picked up; as a precaution we can\'t offer phone ordering for this number anymore, so the order has to be placed in person at the restaurant; and we\'re really sorry about the situation (Spanish: "Sabemos que no pudo recoger su último pedido. Por precaución ya no podemos ofrecerle pedidos por teléfono; tendría que ser en persona en el restaurante. Lamentamos mucho la situación."). Never blame or argue. If they insist or ask for a person, you may transfer to a manager. Never mention a "blacklist".',
    );
    return `# Caller\n${parts.join('\n')}`;
  }
  if (profile.name) {
    parts.push(
      `The caller has ordered before under the name "${profile.name}". Do not greet them again, but keep the same warm, friendly tone. At closing, instead of asking for a name, ask "Is this under ${profile.name}?" and use the name they confirm.`,
    );
  }
  return parts.length ? `# Caller\n${parts.join('\n')}` : null;
}

/** El cliente pidió "lo de siempre" (en inglés o español). */
export function asksForUsual(said: string): boolean {
  return /\b(the usual|my usual|same as (last time|before|always|usual)|same thing as|lo de siempre|lo mismo de (siempre|la vez pasada|la otra vez|la última vez))\b/i.test(
    said,
  );
}

/**
 * Lo que suele pedir este número. NO va en el contexto fijo de la llamada: con él ahí, el modelo
 * lo mezclaba con lo que el cliente pedía (anotaba "2 Steak Dinners, no salad" sin que lo dijera).
 * Solo se le pasa cuando el cliente pide "lo de siempre".
 */
export function usualOrderContext(
  profile: CallerProfile | null,
): string | null {
  if (!profile?.usual || profile.list === 'blacklist') return null;
  {
    const items = profile.usual.lines
      .map((l) => {
        // Las alergias de un pedido viejo no se copian: el cliente las dice en cada llamada.
        const notes = (l.notes ?? '')
          .replace(/ALLERGY:[^,;]*[,;]?\s*/gi, '')
          .trim();
        return `${l.quantity} x ${l.name} [id ${l.itemId}]${notes ? ` (${notes})` : ''}`;
      })
      .join('; ');
    return `The caller just asked for their usual order. What this number usually orders (${profile.usual.times} times): ${items}. Add exactly those items with set_order_item (line_number 0) and say "Of course, anything else?" (if a steak item has no doneness, ask it before the read-back, as usual).`;
  }
}
