import { MenuItem } from '../menu/menu.entities';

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
  itemId: number;
  name: string;
  unitPrice: number;
  quantity: number;
  notes: string;
}

export interface OrderSnapshot {
  lines: (OrderLine & { subtotal: number })[];
  total: number;
}

/**
 * Orden en curso de una llamada. Es la única fuente de verdad de lo que se pidió:
 * nombres y precios salen del menú (no del modelo), así la IA no puede inventarlos.
 */
export class OrderDraft {
  private readonly lines = new Map<number, OrderLine>();
  private readonly menu: Map<number, MenuItem>;

  constructor(menuItems: MenuItem[]) {
    this.menu = new Map(menuItems.map((item) => [item.id, item]));
  }

  /** Fija la cantidad de un platillo (no la suma). Lanza Error con un mensaje apto para el modelo. */
  setItem(itemId: number, quantity: number, notes = ''): OrderLine {
    const item = this.menu.get(itemId);
    if (!item) {
      throw new Error(
        `There is no menu item with id ${itemId}. Only offer items from the menu.`,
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
    const line: OrderLine = {
      itemId,
      name: ticketName(item),
      unitPrice: item.price,
      quantity,
      notes: notes.slice(0, 200),
    };
    this.lines.set(itemId, line);
    return line;
  }

  removeItem(itemId: number): void {
    if (!this.lines.delete(itemId)) {
      throw new Error(`Item ${itemId} is not in the order.`);
    }
  }

  get isEmpty(): boolean {
    return this.lines.size === 0;
  }

  snapshot(): OrderSnapshot {
    const lines = [...this.lines.values()].map((line) => ({
      ...line,
      subtotal: Math.round(line.unitPrice * line.quantity * 100) / 100,
    }));
    return {
      lines,
      total:
        Math.round(lines.reduce((sum, line) => sum + line.subtotal, 0) * 100) /
        100,
    };
  }
}
