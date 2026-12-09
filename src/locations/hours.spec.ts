import {
  hoursNote,
  orderWindowError,
  parseHours,
  restaurantWeekday,
} from './hours';

const week = (d: { open: string; close: string } | null) =>
  Array.from({ length: 7 }, () => d);
// Martes 8 de diciembre de 2026, hora de Birmingham (UTC-6).
const at = (hhmm: string) => new Date(`2026-12-08T${hhmm}:00-06:00`);

describe('hours', () => {
  const hours = parseHours({
    days: week({ open: '11:00', close: '20:30' }),
    lastOrderMinutes: 10,
    lastPickupMinutes: 10,
  })!;

  it('valida el horario', () => {
    expect(parseHours(null)).toBeNull();
    expect(() =>
      parseHours({ days: week({ open: '11:00', close: '10:00' }) }),
    ).toThrow(/cierre/);
    expect(() => parseHours({ days: [] })).toThrow(/7 días/);
    expect(restaurantWeekday(at('12:00'))).toBe(1); // martes
  });

  it('dice si se aceptan pedidos', () => {
    expect(hoursNote(hours, at('12:00'), at('20:20'))).toMatch(
      /Taking orders now: yes/,
    );
    expect(hoursNote(hours, at('20:25'), at('20:20'))).toMatch(
      /Taking orders now: no/,
    );
    expect(hoursNote(hours, at('10:00'), at('20:20'))).toMatch(
      /only for pickup at or after 11:00 AM/,
    );
    expect(hoursNote(null, at('12:00'), at('20:20'))).toMatch(
      /latest pickup today: 8:20 PM/,
    );
    const closedTuesday = {
      ...hours,
      days: hours.days.map((d, i) => (i === 1 ? null : d)),
    };
    expect(hoursNote(closedTuesday, at('12:00'), at('20:20'))).toMatch(
      /Closed today/,
    );
  });

  it('bloquea pedidos fuera de horario', () => {
    expect(orderWindowError(hours, at('12:00'), null)).toBeNull();
    expect(orderWindowError(hours, at('20:25'), null)).toMatch(
      /stopped taking orders/,
    );
    expect(orderWindowError(hours, at('10:00'), null)).toMatch(
      /We open at 11:00 AM/,
    );
    expect(orderWindowError(hours, at('10:00'), at('11:30'))).toBeNull();
    expect(orderWindowError(null, at('23:00'), null)).toBeNull();
  });
});
