import { isSoldOut } from './menu.entities';
import { formatMenuForPrompt } from './menu-prompt';
import { soldOutUntil } from './sold-out';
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
    const out = item({ soldOutUntil: new Date(Date.now() + 3_600_000) });
    expect(formatMenuForPrompt([out])).toContain('SOLD OUT today');
    expect(formatMenuForPrompt([item()])).not.toContain('SOLD OUT');
    const draft = new OrderDraft([out]);
    expect(() => draft.setItem(7, 1)).toThrow(/sold out today/);
    expect(() => new OrderDraft([item()]).setItem(7, 1)).not.toThrow();
  });
});
