import { MenuItem } from '../menu/menu.entities';
import {
  buildOrder,
  OrderRequestError,
  parseCustomerName,
} from './order-request';

const menu = [
  { id: 1, displayName: 'California Roll', price: 7 },
  { id: 2, displayName: 'Hot & Sweet Wings 10 pcs', price: 12 },
] as MenuItem[];

describe('buildOrder', () => {
  it('usa los precios del menú y acepta id o nombre', () => {
    const order = buildOrder(menu, {
      items: [
        { item_id: 1, quantity: 2 },
        { name: 'hot & sweet wings 10 PCS', quantity: 1, notes: 'extra sauce' },
      ],
    });
    expect(order.total).toBe(26);
    expect(order.lines[1]).toMatchObject({
      name: 'Hot & Sweet Wings 10 pcs',
      notes: 'extra sauce',
    });
  });

  it('junta líneas repetidas del mismo platillo', () => {
    const order = buildOrder(menu, {
      items: [
        { item_id: 1, quantity: 1, notes: 'no cucumber' },
        { name: 'California Roll', quantity: 2 },
      ],
    });
    expect(order.lines).toHaveLength(1);
    expect(order.lines[0]).toMatchObject({ quantity: 3, notes: 'no cucumber' });
  });

  it('rechaza lo que no está en el menú, cantidades raras o pedido vacío', () => {
    expect(() =>
      buildOrder(menu, { items: [{ name: 'Pizza', quantity: 1 }] }),
    ).toThrow(/not on the menu/);
    expect(() =>
      buildOrder(menu, { items: [{ item_id: 1, quantity: 0 }] }),
    ).toThrow(OrderRequestError);
    expect(() => buildOrder(menu, { items: [] })).toThrow(/no items/);
    expect(() => buildOrder(menu, {})).toThrow(/no items/);
  });

  it('pide nombre para la orden', () => {
    expect(() => parseCustomerName('  ')).toThrow(/Missing customer name/);
    expect(parseCustomerName(' Nick ')).toBe('Nick');
  });
});
