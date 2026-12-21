import {
  shortageFor,
  shortageLines,
  type Shortage,
} from '../locations/shortages';
import { isSoldOut, MenuItem } from '../menu/menu.entities';
import { RESTAURANT_TZ } from './pickup-time';

/**
 * Nombre del platillo en el pedido y el ticket. Los combos se llaman igual que otros platillos
 * ("Chicken & Shrimp" es combo, "Chicken & Shrimp Dinner" es cena): en cocina se agrega "Combo".
 */
export function ticketName(
  item: Pick<MenuItem, 'displayName' | 'categoryName'>,
): string {
  const name = item.displayName.trim();
  if (item.categoryName === 'combos' && !/\bcombo\b/i.test(name)) {
    return `${name} Combo`;
  }
  return name;
}

export const MAX_QUANTITY_PER_ITEM = 20;

export interface OrderLine {
  /** Número de línea en la llamada (1, 2, 3…). El mismo platillo puede ir en varias líneas. */
  line: number;
  itemId: number;
  name: string;
  unitPrice: number;
  quantity: number;
  notes: string;
}

export interface OrderSnapshot {
  lines: (OrderLine & { subtotal: number })[];
  total: number;
  /** Alergias de toda la orden (ya van también en las notas de cada línea). */
  allergies?: string[];
}

const ALLERGY = /ALLERGY:[^;]*/gi;

/** Partes "ALLERGY: …" de unas notas. */
function allergyParts(notes: string): string[] {
  return Array.from(notes.matchAll(ALLERGY), (m) => m[0].trim());
}

/** Notas sin las alergias, para saber si dos líneas son el mismo pedido. */
function plainNotes(notes: string): string {
  return notes
    .replace(ALLERGY, '')
    .replace(/[;,\s]+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Orden en curso de una llamada. Es la única fuente de verdad de lo que se pidió:
 * nombres y precios salen del menú (no del modelo), así la IA no puede inventarlos.
 * Cada línea tiene su número: dos Steak Dinner con distinto término son dos líneas.
 */
export class OrderDraft {
  private readonly lines = new Map<number, OrderLine>();
  private readonly menu: Map<number, MenuItem>;
  private nextLine = 1;
  private readonly orderAllergies: string[] = [];

  constructor(
    menuItems: MenuItem[],
    private readonly shortages: Shortage[] | null = null,
    private readonly tz = RESTAURANT_TZ,
  ) {
    this.menu = new Map(menuItems.map((item) => [item.id, item]));
  }

  /**
   * Agrega o cambia una línea. Con `line` > 0 cambia esa línea; con 0 agrega una nueva, salvo que ya
   * haya una del mismo platillo con las mismas notas (entonces le fija la cantidad, no la suma).
   * Las alergias de una línea nunca se borran al cambiar sus notas. Lanza Error apto para el modelo.
   */
  setItem(itemId: number, quantity: number, notes = '', line = 0): OrderLine {
    const item = this.menu.get(itemId);
    if (!item) {
      throw new Error(
        `There is no menu item with id ${itemId}. Only offer items from the menu.`,
      );
    }
    if (isSoldOut(item)) {
      throw new Error(
        `${item.displayName} is sold out today. Tell the caller we're out of it today and suggest the closest item.`,
      );
    }
    // Con la hora de este momento: si el aviso vence a media llamada, el platillo ya se puede anotar.
    const missing = shortageFor(this.shortages, item.id);
    if (missing) {
      throw new Error(
        `${item.displayName} can't be ordered right now: we're out of ${shortageLines([missing], this.tz)[0]}. It was NOT added. Kindly tell the caller and when it's back, and offer another dish.`,
      );
    }
    if (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_QUANTITY_PER_ITEM
    ) {
      throw new Error(
        `Invalid quantity. It must be a whole number between 1 and ${MAX_QUANTITY_PER_ITEM}.`,
      );
    }
    let existing: OrderLine | undefined;
    if (line > 0) {
      existing = this.lines.get(line);
      if (!existing) {
        throw new Error(
          `Line ${line} is not in the order. Check the line numbers in the call state.`,
        );
      }
    } else {
      const same = [...this.lines.values()].find(
        (l) => l.itemId === itemId && plainNotes(l.notes) === plainNotes(notes),
      );
      if (same) {
        // No se fija ni se suma a ciegas: "2 dinners" + "otro dinner" con quantity 1 dejaría 1.
        throw new Error(
          `Line ${same.line} already has ${same.quantity} x ${same.name} with the same notes. To order more, call set_order_item with line_number ${same.line} and the new total quantity. Use line_number 0 only for a different item or different choices.`,
        );
      }
    }
    // Las alergias que ya tenía la línea nunca se pierden: se juntan con las nuevas.
    const newAllergies = allergyParts(notes);
    const kept = (existing ? allergyParts(existing.notes) : []).filter(
      (a) => !newAllergies.some((n) => n.toLowerCase() === a.toLowerCase()),
    );
    const finalNotes = [...kept, notes.trim()].filter(Boolean).join('; ');
    const result: OrderLine = {
      line: existing?.line ?? this.nextLine++,
      itemId,
      name: ticketName(item),
      unitPrice: item.price,
      quantity,
      notes: finalNotes.slice(0, 200),
    };
    this.lines.set(result.line, result);
    return result;
  }

  removeItem(line: number): void {
    if (!this.lines.delete(line)) {
      throw new Error(
        `Line ${line} is not in the order. Check the line numbers in the call state.`,
      );
    }
  }

  /**
   * El cliente dijo que no tiene esa alergia (se equivocó o bromeaba): se quita de toda la orden
   * y de las notas de cada línea. Es la única forma de borrar una alergia.
   */
  removeAllergy(allergy: string): void {
    const what = allergy
      .replace(/^ALLERGY:\s*/i, '')
      .trim()
      .toLowerCase();
    if (!what) throw new Error('Say which allergy to remove.');
    // Coincidencia exacta: quitar "nut" no debe borrar "peanut".
    const clean = (a: string) =>
      a
        .replace(/^ALLERGY:\s*/i, '')
        .trim()
        .toLowerCase();
    const matches = (a: string) => clean(a) === what;
    for (let i = this.orderAllergies.length - 1; i >= 0; i--) {
      if (matches(this.orderAllergies[i])) this.orderAllergies.splice(i, 1);
    }
    for (const line of this.lines.values()) {
      line.notes = line.notes
        .split(';')
        .map((part) => part.trim())
        .filter((part) => !(/^ALLERGY:/i.test(part) && matches(part)))
        .join('; ');
    }
  }

  /** Alergia de toda la orden: se agrega a las notas de todas las líneas, también las que vengan después. */
  addAllergy(allergy: string): void {
    const clean = allergy
      .replace(/^ALLERGY:\s*/i, '')
      .trim()
      .slice(0, 60);
    if (!clean) throw new Error('Say which allergy to note.');
    if (
      !this.orderAllergies.some((a) => a.toLowerCase() === clean.toLowerCase())
    ) {
      this.orderAllergies.push(clean);
    }
  }

  get isEmpty(): boolean {
    return this.lines.size === 0;
  }

  snapshot(): OrderSnapshot {
    const lines = [...this.lines.values()].map((line) => {
      const missing = this.orderAllergies.filter(
        (a) => !line.notes.toLowerCase().includes(a.toLowerCase()),
      );
      const notes = [...missing.map((a) => `ALLERGY: ${a}`), line.notes]
        .filter(Boolean)
        .join('; ')
        .slice(0, 260);
      return {
        ...line,
        notes,
        subtotal: Math.round(line.unitPrice * line.quantity * 100) / 100,
      };
    });
    return {
      lines,
      total:
        Math.round(lines.reduce((sum, line) => sum + line.subtotal, 0) * 100) /
        100,
      allergies: [...this.orderAllergies],
    };
  }
}
