import type { PhoneOrderLine } from '../orders/phone-order.entity';
import { nextList, WHITELIST_AFTER_PICKUPS } from './list-rules';
import {
  asksForUsual,
  callerContext,
  usualOrder,
  usualOrderContext,
} from './usual-order';

const line = (
  itemId: number,
  quantity: number,
  notes = '',
): PhoneOrderLine => ({
  itemId,
  name: `Item ${itemId}`,
  unitPrice: 5,
  quantity,
  notes,
  subtotal: 5 * quantity,
});

describe('usualOrder', () => {
  it('encuentra el pedido que se repite, sin importar orden ni notas', () => {
    const usual = usualOrder(
      [
        { lines: [line(1, 2), line(3, 1, 'steamed rice')] },
        { lines: [line(4, 1)] },
        { lines: [line(3, 1), line(1, 2)] },
      ],
      new Set([1, 3, 4]),
    );
    expect(usual?.times).toBe(2);
    expect(usual?.lines.map((l) => l.itemId)).toEqual([1, 3]);
  });

  it('no hay "lo de siempre" con una sola vez o si un platillo ya no está en el menú', () => {
    expect(usualOrder([{ lines: [line(1, 1)] }], new Set([1]))).toBeNull();
    expect(
      usualOrder(
        [{ lines: [line(1, 1)] }, { lines: [line(1, 1)] }],
        new Set([2]),
      ),
    ).toBeNull();
  });
});

describe('nextList', () => {
  const base = {
    list: 'none' as const,
    listManual: false,
    pickedUpCount: 1,
    noShowCount: 0,
  };

  it('no recoger → blacklist', () => {
    expect(nextList({ ...base, noShowCount: 1 }, 'no_show')?.list).toBe(
      'blacklist',
    );
  });

  it('puntual varias veces sin faltar → whitelist', () => {
    expect(nextList(base, 'picked_up')).toBeNull();
    expect(
      nextList({ ...base, pickedUpCount: WHITELIST_AFTER_PICKUPS }, 'picked_up')
        ?.list,
    ).toBe('whitelist');
    expect(
      nextList(
        { ...base, pickedUpCount: WHITELIST_AFTER_PICKUPS, noShowCount: 1 },
        'picked_up',
      ),
    ).toBeNull();
  });

  it('si una persona lo movió a mano, las reglas no lo tocan', () => {
    expect(nextList({ ...base, listManual: true }, 'no_show')).toBeNull();
  });
});

describe('callerContext', () => {
  it('blacklist: no tomar pedido', () => {
    const note = callerContext({
      name: 'Nick',
      list: 'blacklist',
      usual: null,
    });
    expect(note).toMatch(/Do NOT take an order/);
    expect(note).not.toMatch(/Nick/);
  });

  it('cliente conocido: nombre y lo de siempre', () => {
    const note = callerContext({
      name: 'Nick',
      list: 'whitelist',
      usual: {
        times: 3,
        lines: [{ itemId: 7, name: 'Rainbow Roll', quantity: 2, notes: '' }],
      },
    });
    expect(note).toMatch(/"Nick"/);
    // Lo de siempre ya no va en el contexto fijo: el modelo lo mezclaba con el pedido nuevo.
    expect(note).not.toMatch(/Rainbow Roll/);
  });

  it('lo de siempre solo cuando lo pide', () => {
    const profile = {
      name: 'Nick',
      list: 'whitelist' as const,
      usual: {
        times: 3,
        lines: [{ itemId: 7, name: 'Rainbow Roll', quantity: 2, notes: '' }],
      },
    };
    expect(asksForUsual("I'll get the usual")).toBe(true);
    expect(asksForUsual('quiero lo de siempre')).toBe(true);
    expect(asksForUsual('steak and chicken combo')).toBe(false);
    expect(usualOrderContext(profile)).toMatch(/2 x Rainbow Roll \[id 7\]/);
  });

  it('nunca ha llamado: sin contexto', () => {
    expect(callerContext(null)).toBeNull();
  });
});
