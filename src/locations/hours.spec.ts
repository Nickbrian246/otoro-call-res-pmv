import {
  closedMessage,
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

describe('mensaje fuera de horario', () => {
  const hours = parseHours({
    days: Array.from({ length: 7 }, () => ({ open: '10:00', close: '21:30' })),
    lastOrderMinutes: 20,
    lastPickupMinutes: 0,
  })!;
  const at = (hhmm: string) => new Date(`2026-12-08T${hhmm}:00-06:00`);
  it('dentro del horario no hay mensaje', () => {
    expect(
      closedMessage(hours, 'Otoro Hibachi Hoover', at('12:00')),
    ).toBeNull();
    expect(
      closedMessage(hours, 'Otoro Hibachi Hoover', at('21:10')),
    ).toBeNull();
    expect(closedMessage(null, 'X', at('23:00'))).toBeNull();
  });
  it('fuera de horario: disculpa y horario para pedir', () => {
    const msg = closedMessage(hours, 'Otoro Hibachi Hoover', at('21:15'))!;
    expect(msg).toMatch(
      /^Thank you for calling Otoro Hibachi Hoover\. We're so sorry/,
    );
    expect(msg).toContain('every day from 10 AM to 9:10 PM');
    expect(closedMessage(hours, 'X', at('09:00'))).toContain('10 AM');
  });
  it('días distintos: dice cuándo vuelve a abrir', () => {
    const h = {
      ...hours,
      days: hours.days.map((d, i) => (i === 2 ? null : d)),
    }; // miércoles cerrado
    expect(closedMessage(h, 'X', at('22:00'))).toContain(
      'again on Thursday, from 10 AM to 9:10 PM',
    );
  });
});

describe('zona horaria por sucursal', () => {
  const eastern = parseHours({
    days: week({ open: '11:00', close: '21:00' }),
    lastOrderMinutes: 0,
    timeZone: 'America/New_York',
  })!;

  it('evalúa el horario en la zona de la sucursal', () => {
    // 8:30 PM en Birmingham = 9:30 PM en Havelock (Este): ya cerró allá.
    expect(closedMessage(eastern, 'Otoro Havelock', at('20:30'))).toMatch(
      /not taking orders right now/,
    );
    // 10:30 AM en Birmingham = 11:30 AM en el Este: ya abrió.
    expect(closedMessage(eastern, 'Otoro Havelock', at('10:30'))).toBeNull();
    expect(hoursNote(eastern, at('10:30'), at('20:20'))).toMatch(
      /Current time at the restaurant: 11:30 AM/,
    );
  });

  it('rechaza zonas inválidas', () => {
    expect(() =>
      parseHours({ days: week(null), timeZone: 'Mars/Base' }),
    ).toThrow(/zona horaria/);
  });
});

describe('cierre por motivo', () => {
  const base = { days: week({ open: '11:00', close: '21:00' }) };

  it('dice el motivo y cuelga aunque esté en horario', () => {
    const h = parseHours({ ...base, closure: { reason: ' the  holiday ' } })!;
    expect(h.closure).toEqual({ reason: 'the holiday' });
    expect(closedMessage(h, 'Otoro Leeds', at('12:00'))).toBe(
      "Thank you for calling Otoro Leeds. We're so sorry, we're closed for the holiday. Please give us a call then. Have a great day!",
    );
    expect(orderWindowError(h, at('12:00'), null)).toMatch(
      /closed for the holiday/,
    );
  });

  it('con "until" avisa cuándo vuelve y se quita solo', () => {
    const h = parseHours({
      ...base,
      closure: { reason: 'the holiday', until: '2026-12-09T11:00:00-06:00' },
    })!;
    expect(closedMessage(h, 'Otoro Leeds', at('12:00'))).toMatch(
      /closed for the holiday\. We'll be taking orders again tomorrow at 11 AM\./,
    );
    // Al día siguiente a mediodía ya pasó: vuelve el horario normal.
    expect(
      closedMessage(h, 'Otoro Leeds', new Date('2026-12-09T12:00:00-06:00')),
    ).toBeNull();
  });

  it('pide motivo', () => {
    expect(() => parseHours({ ...base, closure: { reason: ' ' } })).toThrow(
      /motivo|reason/,
    );
  });
});
