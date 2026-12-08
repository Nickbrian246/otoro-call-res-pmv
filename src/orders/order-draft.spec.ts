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

  it('con line 0 no duplica ni pisa una línea igual: pide usar su número', () => {
    const draft = new OrderDraft(menu);
    draft.setItem(1, 2);
    expect(() => draft.setItem(1, 1)).toThrow(/Line 1 already has 2/);
    draft.setItem(1, 3, '', 1);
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

  it('el mismo platillo con notas distintas va en líneas separadas', () => {
    const draft = new OrderDraft(menu);
    draft.setItem(1, 1, 'medium rare');
    draft.setItem(1, 1, 'well done');
    const { lines } = draft.snapshot();
    expect(lines.map((l) => [l.line, l.notes])).toEqual([
      [1, 'medium rare'],
      [2, 'well done'],
    ]);
    draft.setItem(1, 2, 'well done', 2);
    expect(draft.snapshot().lines[1].quantity).toBe(2);
    expect(() => draft.setItem(1, 1, '', 9)).toThrow(/Line 9/);
  });

  it('junta alergias viejas y nuevas al cambiar las notas', () => {
    const draft = new OrderDraft(menu);
    draft.setItem(1, 1, 'ALLERGY: shellfish');
    draft.setItem(1, 1, 'ALLERGY: peanut; no onions', 1);
    expect(draft.snapshot().lines[0].notes).toBe(
      'ALLERGY: shellfish; ALLERGY: peanut; no onions',
    );
  });

  it('no borra la alergia al cambiar las notas de una línea', () => {
    const draft = new OrderDraft(menu);
    draft.setItem(1, 1, 'ALLERGY: shellfish; fried rice');
    draft.setItem(1, 1, 'steamed rice', 1);
    expect(draft.snapshot().lines[0].notes).toBe(
      'ALLERGY: shellfish; steamed rice',
    );
  });

  it('la alergia de toda la orden llega a todas las líneas, también a las nuevas', () => {
    const draft = new OrderDraft(menu);
    draft.setItem(1, 1);
    draft.addAllergy('peanuts');
    draft.setItem(2, 1, 'no onions');
    const { lines, allergies } = draft.snapshot();
    expect(allergies).toEqual(['peanuts']);
    expect(lines.map((l) => l.notes)).toEqual([
      'ALLERGY: peanuts',
      'ALLERGY: peanuts; no onions',
    ]);
  });

  it('quita una alergia que el cliente retiró (se equivocó o bromeaba)', () => {
    const draft = new OrderDraft(menu);
    draft.setItem(1, 1, 'ALLERGY: shellfish; no onions');
    draft.addAllergy('peanuts');
    draft.removeAllergy('shellfish');
    draft.addAllergy('nuts');
    draft.removeAllergy('nut'); // no borra "nuts" ni "peanuts"
    expect(draft.snapshot().allergies).toEqual(['peanuts', 'nuts']);
    draft.removeAllergy('nuts');
    draft.removeAllergy('peanuts');
    const { lines, allergies } = draft.snapshot();
    expect(allergies).toEqual([]);
    expect(lines[0].notes).toBe('no onions');
  });
});
