import { buildSystemPrompt } from '../ai/prompt';
import type { MenuItem } from '../menu/menu.entities';
import { formatMenuForPrompt } from '../menu/menu-prompt';
import { OrderDraft } from '../orders/order-draft';
import {
  activeShortages,
  parseShortages,
  shortageFor,
  shortageLines,
  type Shortage,
} from './shortages';

const TZ = 'America/Chicago';
const HOUR = 3_600_000;
const item = (id: number, displayName: string): MenuItem => ({
  id,
  locationId: 2,
  displayName,
  price: 10,
  description: null,
  details: null,
  categoryName: 'specials',
  categoryTemperature: 'hot',
  extras: null,
  status: 'active',
  soldOutUntil: null,
});
const menu = [item(1, 'Hibachi Chicken'), item(2, 'Hibachi Steak')];
const notice = (over: Partial<Shortage> = {}): Shortage => ({
  id: 'a',
  what: 'chicken',
  until: new Date(Date.now() + HOUR).toISOString(),
  itemIds: [1],
  ...over,
});

describe('Avisos temporales', () => {
  afterEach(() => jest.useRealTimers());

  it('dice cuándo vuelve en la hora de la sucursal', () => {
    // 21 dic 2026, 1:04 PM en Leeds; vuelve a las 4 PM.
    const now = new Date('2026-12-21T19:04:00Z');
    const s = [notice({ until: '2026-12-21T22:00:00.000Z' })];
    expect(shortageLines(s, TZ, now)).toEqual(['chicken (back at 4 PM)']);
    expect(shortageLines(s, 'America/New_York', now)).toEqual([
      'chicken (back at 5 PM)',
    ]);
    expect(
      shortageLines([notice({ until: '2026-12-22T17:00:00.000Z' })], TZ, now),
    ).toEqual(['chicken (back tomorrow at 11 AM)']);
  });

  it('se quita solo al llegar la hora', () => {
    const s = [notice({ until: '2026-12-21T22:00:00.000Z' })];
    expect(activeShortages(s, new Date('2026-12-21T21:59:59Z'))).toHaveLength(
      1,
    );
    expect(activeShortages(s, new Date('2026-12-21T22:00:00Z'))).toHaveLength(
      0,
    );
    expect(activeShortages(null)).toEqual([]);
  });

  it('con dos avisos para el mismo platillo cuenta el que termina más tarde', () => {
    const late = notice({
      id: 'b',
      what: 'rice',
      until: new Date(Date.now() + 2 * HOUR).toISOString(),
    });
    expect(shortageFor([notice(), late], 1)?.what).toBe('rice');
    expect(shortageFor([notice(), late], 2)).toBeUndefined();
  });

  it('marca solo los platillos afectados y no deja anotarlos', () => {
    const text = formatMenuForPrompt(menu, [], [notice()]);
    expect(text).toMatch(/Hibachi Chicken.*OUT RIGHT NOW: no chicken/);
    expect(text).not.toMatch(/Hibachi Steak.*OUT RIGHT NOW/);
    const draft = new OrderDraft(menu, [notice()], TZ);
    expect(() => draft.setItem(1, 1)).toThrow(
      /out of chicken \(back .*NOT added/,
    );
    expect(draft.isEmpty).toBe(true);
    expect(() => draft.setItem(2, 1)).not.toThrow();
  });

  it('si vence a media llamada, el platillo ya se puede anotar', () => {
    const draft = new OrderDraft(menu, [notice()], TZ);
    jest.useFakeTimers({ now: Date.now() + HOUR + 1000 });
    expect(() => draft.setItem(1, 1)).not.toThrow();
  });

  it('sin avisos (o vencidos) el prompt y el menú quedan idénticos', () => {
    const old = [notice({ until: new Date(Date.now() - 1).toISOString() })];
    expect(formatMenuForPrompt(menu, [], old)).toBe(formatMenuForPrompt(menu));
    const base = buildSystemPrompt('Otoro', 'MENU');
    expect(
      buildSystemPrompt(
        'Otoro',
        'MENU',
        '',
        '',
        '',
        '',
        '',
        shortageLines(old, TZ),
      ),
    ).toBe(base);
    expect(base).not.toContain('temporarily out');
    expect(
      buildSystemPrompt('Otoro', 'MENU', '', '', '', '', '', [
        'chicken (back at 4 PM)',
      ]),
    ).toContain("We're temporarily out of: chicken (back at 4 PM).");
  });

  it('valida lo que manda Staff Manager', () => {
    expect(parseShortages(null)).toBeNull();
    expect(parseShortages([])).toBeNull();
    expect(
      parseShortages([notice({ until: '2020-01-01T00:00:00Z' })]),
    ).toBeNull();
    expect(
      parseShortages([notice({ what: ' chicken\n breast ', itemIds: [1, 1] })]),
    ).toMatchObject([{ what: 'chicken breast', itemIds: [1] }]);
    expect(() => parseShortages('x')).toThrow();
    expect(() => parseShortages([notice({ what: ' ' })])).toThrow();
    expect(() => parseShortages([notice({ until: 'x' })])).toThrow();
    expect(() => parseShortages([notice({ itemIds: [1.5] })])).toThrow();
    expect(() =>
      parseShortages([notice({ until: '2099-01-01T00:00:00Z' })]),
    ).toThrow(/60 days/);
  });
});
