import { isSoldOut } from './menu.entities';
import { formatMenuForPrompt } from './menu-prompt';
import { applyOutages, itemHas, parseOutages, soldOutUntil } from './sold-out';
import { OrderDraft } from '../orders/order-draft';
import type { MenuItem } from './menu.entities';

const item = (over: Partial<MenuItem> = {}): MenuItem => ({
  id: 7,
  locationId: 1,
  displayName: 'Spring Rolls',
  price: 4,
  description: null,
  details: null,
  categoryName: 'sides_appetizers',
  categoryTemperature: 'hot',
  extras: null,
  status: 'active',
  soldOutUntil: null,
  ...over,
});

describe('Agotado hoy', () => {
  it('dura hasta el día siguiente a las 5 am, hora de Chicago', () => {
    // 14 dic 2026, 2:00 pm en Chicago (UTC-6) → 15 dic, 5:00 am Chicago = 11:00 UTC.
    expect(soldOutUntil(new Date('2026-12-14T20:00:00Z')).toISOString()).toBe(
      '2026-12-15T11:00:00.000Z',
    );
    // 1:00 am en Chicago: hasta las 5 am de ese mismo día.
    expect(soldOutUntil(new Date('2026-12-15T07:00:00Z')).toISOString()).toBe(
      '2026-12-15T11:00:00.000Z',
    );
    // Verano (UTC-5): 3:00 pm → 5:00 am = 10:00 UTC.
    expect(soldOutUntil(new Date('2026-07-01T20:00:00Z')).toISOString()).toBe(
      '2026-07-02T10:00:00.000Z',
    );
  });

  it('se quita solo cuando pasa la hora', () => {
    const until = new Date('2026-12-15T11:00:00Z');
    expect(
      isSoldOut({ soldOutUntil: until }, new Date('2026-12-15T10:59:00Z')),
    ).toBe(true);
    expect(
      isSoldOut({ soldOutUntil: until }, new Date('2026-12-15T11:01:00Z')),
    ).toBe(false);
    expect(isSoldOut({ soldOutUntil: null })).toBe(false);
  });

  it('el menú de la IA lo marca y no se puede anotar', () => {
    const out = item({ soldOutUntil: soldOutUntil() });
    expect(formatMenuForPrompt([out])).toContain('SOLD OUT today');
    expect(formatMenuForPrompt([item()])).not.toContain('SOLD OUT');
    const draft = new OrderDraft([out]);
    expect(() => draft.setItem(7, 1)).toThrow(/sold out today/);
    expect(() => new OrderDraft([item()]).setItem(7, 1)).not.toThrow();
  });
});

describe('Ingredientes agotados (23 dic.)', () => {
  const soon = () => new Date(Date.now() + 3_600_000).toISOString();
  const bowl = item({
    id: 1,
    displayName: 'Chicken Bowl',
    description: 'rice, broccoli, zucchini',
  });
  const steak = item({
    id: 2,
    displayName: 'Steak Plate',
    description: 'fried rice, broccoli',
  });
  const combo = item({
    id: 3,
    displayName: 'Combo',
    description: 'grilled chicken and shrimp',
  });

  it('base: agota todo lo que lo lleva (nombre o ingredientes), con el motivo y la hora', () => {
    const out = applyOutages(
      [bowl, steak, combo],
      [
        {
          ingredient: 'Chicken',
          kind: 'base',
          until: soon(),
          note: 'more arrives at 4 PM',
        },
      ],
    );
    expect(out.map((i) => isSoldOut(i))).toEqual([true, false, true]);
    const text = formatMenuForPrompt(out);
    expect(text).toMatch(
      /Chicken Bowl.*SOLD OUT until .*we ran out of Chicken \(more arrives at 4 PM\)/,
    );
    expect(() => new OrderDraft(out).setItem(1, 1)).toThrow(
      /ran out of Chicken/,
    );
    // No toca los originales.
    expect(isSoldOut(bowl)).toBe(false);
  });

  it('verdura: el platillo sigue y la IA sabe que va sin ella', () => {
    const out = applyOutages(
      [bowl, steak],
      [{ ingredient: 'broccoli', kind: 'side', until: soon() }],
    );
    expect(out.some((i) => isSoldOut(i))).toBe(false);
    expect(formatMenuForPrompt(out)).toMatch(
      /Chicken Bowl.*today without broccoli/,
    );
    expect(new OrderDraft(out).setItem(2, 1)).toBeTruthy();
  });

  it('vencido no cuenta; plural y singular empatan', () => {
    expect(
      isSoldOut(
        applyOutages(
          [combo],
          [
            {
              ingredient: 'chicken',
              kind: 'base',
              until: new Date(Date.now() - 1000).toISOString(),
            },
          ],
        )[0],
      ),
    ).toBe(false);
    expect(
      itemHas({ displayName: 'Shrimp', description: null }, 'shrimps'),
    ).toBe(true);
    expect(
      itemHas({ displayName: 'Rice bowl', description: null }, 'fried rice'),
    ).toBe(false);
  });

  it('valida lo que manda Staff Manager', () => {
    expect(() =>
      parseOutages([{ ingredient: 'chicken', kind: 'protein', until: soon() }]),
    ).toThrow(/base/);
    expect(() =>
      parseOutages([{ ingredient: 'chicken', kind: 'base', until: 'mañana' }]),
    ).toThrow(/ISO/);
    expect(
      parseOutages([
        { ingredient: ' chicken ', kind: 'base', until: soon(), note: '' },
      ]),
    ).toEqual([
      expect.objectContaining({
        ingredient: 'chicken',
        kind: 'base',
        note: null,
      }),
    ]);
    expect(parseOutages([])).toBeNull();
  });
});
