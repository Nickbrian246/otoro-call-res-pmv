import { MenuItem } from '../menu/menu.entities';
import { OrderDraft, OrderSnapshot } from '../orders/order-draft';

/** Lo que manda la webhook tool del AI Assistant de Telnyx. */
export interface OrderRequestBody {
  customer_name?: unknown;
  /** Lo llena Telnyx con {{telnyx_end_user_target}} (preset, el modelo no lo ve). */
  customer_phone?: unknown;
  items?: unknown;
}

interface RequestedItem {
  item_id?: unknown;
  name?: unknown;
  quantity?: unknown;
  notes?: unknown;
}

const MAX_LINES = 30;

const normalize = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Error que se le regresa al modelo para que corrija o le explique al cliente. */
export class OrderRequestError extends Error {}

/**
 * Arma la orden con los precios del menú en Postgres (no con lo que diga el modelo).
 * Cada platillo se identifica por item_id o, si no viene, por nombre exacto.
 */
export function buildOrder(
  menu: MenuItem[],
  body: OrderRequestBody,
): OrderSnapshot {
  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new OrderRequestError('The order has no items.');
  }
  if (body.items.length > MAX_LINES) {
    throw new OrderRequestError(`Too many lines (max ${MAX_LINES}).`);
  }
  const byName = new Map(
    menu.map((item) => [normalize(item.displayName), item]),
  );
  const draft = new OrderDraft(menu);
  const quantities = new Map<number, { quantity: number; notes: string[] }>();

  for (const raw of body.items as RequestedItem[]) {
    const item = findItem(raw, menu, byName);
    const quantity = Number(raw?.quantity ?? 1);
    const line = quantities.get(item.id) ?? { quantity: 0, notes: [] };
    line.quantity += quantity;
    if (typeof raw.notes === 'string' && raw.notes.trim()) {
      line.notes.push(raw.notes.trim());
    }
    quantities.set(item.id, line);
  }

  try {
    for (const [id, line] of quantities) {
      draft.setItem(id, line.quantity, line.notes.join('; '));
    }
  } catch (error) {
    throw new OrderRequestError((error as Error).message);
  }
  return draft.snapshot();
}

function findItem(
  raw: RequestedItem,
  menu: MenuItem[],
  byName: Map<string, MenuItem>,
): MenuItem {
  if (
    raw?.item_id !== undefined &&
    raw.item_id !== null &&
    raw.item_id !== ''
  ) {
    const id = Number(raw.item_id);
    const item = menu.find((candidate) => candidate.id === id);
    if (item) return item;
  }
  if (typeof raw?.name === 'string' && raw.name.trim()) {
    const item = byName.get(normalize(raw.name));
    if (item) return item;
    throw new OrderRequestError(
      `"${raw.name.slice(0, 60)}" is not on the menu. Use get_menu and the exact item name or id.`,
    );
  }
  throw new OrderRequestError(
    raw?.item_id !== undefined
      ? `There is no menu item with id ${String(raw.item_id).slice(0, 20)}. Use get_menu.`
      : 'Each item needs an item_id or the exact name from the menu.',
  );
}

export function parseCustomerName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) {
    throw new OrderRequestError(
      'Missing customer name. Ask the caller for a name for the order.',
    );
  }
  return name.slice(0, 100);
}

/** El total como lo diría una persona: "$12.50". */
export const money = (value: number) => `$${value.toFixed(2)}`;
