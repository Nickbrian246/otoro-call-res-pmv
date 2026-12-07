import { MenuItem } from '../menu/menu.entities';
import { OrderDraft, ticketName } from './order-draft';

const menu = [
  { id: 1, displayName: 'California Roll', price: 145 },
  { id: 2, displayName: 'Noodles', price: 45 },
] as MenuItem[];

describe('OrderDraft', () => {
  it('calcula el total con los precios del menú', () => {
    const draft = new OrderDraft(menu);
    draft.setItem(1, 2);
    draft.setItem(2, 1, 'frío');
    expect(draft.snapshot().total).toBe(335);
    expect(draft.snapshot().lines[1].notes).toBe('frío');
  });

  it('setItem reemplaza la cantidad en vez de sumarla', () => {
    const draft = new OrderDraft(menu);
    draft.setItem(1, 2);
    draft.setItem(1, 3);
    expect(draft.snapshot().lines).toHaveLength(1);
    expect(draft.snapshot().total).toBe(435);
  });

  it('rechaza platillos fuera del menú y cantidades inválidas', () => {
    const draft = new OrderDraft(menu);
    expect(() => draft.setItem(99, 1)).toThrow(/no menu item/);
    expect(() => draft.setItem(1, 0)).toThrow(/Invalid quantity/);
    expect(() => draft.setItem(1, 1.5)).toThrow(/Invalid quantity/);
    expect(() => draft.setItem(1, 500)).toThrow(/Invalid quantity/);
    expect(draft.isEmpty).toBe(true);
  });

  it('elimina platillos y falla si no estaban en la orden', () => {
    const draft = new OrderDraft(menu);
    draft.setItem(1, 1);
    draft.removeItem(1);
    expect(draft.isEmpty).toBe(true);
    expect(() => draft.removeItem(1)).toThrow(/not in the order/);
  });
});

describe('ticketName', () => {
  it('agrega "Combo" a los combos, y solo a ellos', () => {
    expect(
      ticketName({ displayName: 'Chicken & Shrimp', categoryName: 'combos' }),
    ).toBe('Chicken & Shrimp Combo');
    expect(
      ticketName({ displayName: 'Steak Combo', categoryName: 'combos' }),
    ).toBe('Steak Combo');
    expect(
      ticketName({
        displayName: 'Chicken & Shrimp Dinner',
        categoryName: 'dinners',
      }),
    ).toBe('Chicken & Shrimp Dinner');
  });
});
