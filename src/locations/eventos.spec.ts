import {
  closedMessage,
  hoursNote,
  orderWindowError,
  parseHours,
  todaySchedule,
  type Hours,
} from './hours';

const week = (d: { open: string; close: string } | null) =>
  Array.from({ length: 7 }, () => d);
// Lunes 21 de diciembre de 2026 a jueves 24, hora de Birmingham (UTC-6).
const at = (day: string, hhmm: string) =>
  new Date(`2026-12-${day}T${hhmm}:00-06:00`);

const base: Hours = {
  days: week({ open: '11:00', close: '21:00' }),
  lastOrderMinutes: 10,
  lastPickupMinutes: 10,
};

describe('Eventos (días especiales)', () => {
  const xmasEve: Hours = {
    ...base,
    events: [
      {
        date: '2026-12-24',
        hours: { open: '11:00', close: '15:00' },
        message: 'Christmas Eve',
      },
      { date: '2026-12-25', hours: null, message: 'Christmas' },
    ],
  };

  it('ese día reemplaza el horario normal', () => {
    const s = todaySchedule(xmasEve, at('24', '12:00'));
    expect(s.openToday).toBe(true);
    expect(s.closesAt).toEqual(at('24', '15:00'));
    expect(s.lastOrderAt).toEqual(at('24', '14:50'));
    expect(hoursNote(xmasEve, at('24', '12:00'), at('24', '20:50'))).toMatch(
      /Special hours today for Christmas Eve\. Today's hours: 11:00 AM to 3:00 PM.*Taking orders now: yes/,
    );
    // Otro día, el horario de siempre.
    expect(todaySchedule(xmasEve, at('23', '12:00')).closesAt).toEqual(
      at('23', '21:00'),
    );
  });

  it('después de la hora del evento ya no toma pedidos y lo dice al contestar', () => {
    expect(orderWindowError(xmasEve, at('24', '16:00'), null)).toMatch(
      /stopped taking orders today at 2:50 PM/,
    );
    const msg = closedMessage(xmasEve, 'Otoro Hoover', at('24', '16:00'))!;
    expect(msg).toMatch(/special hours today for Christmas Eve/);
    // El 25 está cerrado: el siguiente día que abre es el 26.
    expect(msg).toMatch(/again on Saturday, from 11 AM to 8:50 PM/);
  });

  it('cerrado todo el día: "we\'re closed today for Christmas"', () => {
    expect(closedMessage(xmasEve, 'Otoro Hoover', at('25', '12:00'))).toMatch(
      /we're closed today for Christmas\. We take phone orders again tomorrow, from 11 AM/,
    );
    expect(orderWindowError(xmasEve, at('25', '12:00'), null)).toMatch(
      /closed today for Christmas/,
    );
    expect(hoursNote(xmasEve, at('25', '12:00'), at('25', '20:50'))).toMatch(
      /Closed today for Christmas/,
    );
  });

  it('antes del día, la IA lo tiene para avisar (desde activeFrom)', () => {
    expect(hoursNote(xmasEve, at('22', '12:00'), at('22', '20:50'))).toMatch(
      /Upcoming special days.*Thursday, December 24 \(Christmas Eve\): open 11:00 AM to 3:00 PM; Friday, December 25 \(Christmas\): closed all day/,
    );
    const later: Hours = {
      ...base,
      events: [
        { ...xmasEve.events![0], activeFrom: at('23', '00:00').toISOString() },
      ],
    };
    expect(hoursNote(later, at('22', '12:00'), at('22', '20:50'))).not.toMatch(
      /Upcoming/,
    );
    expect(hoursNote(later, at('23', '12:00'), at('23', '20:50'))).toMatch(
      /Upcoming/,
    );
    // Con un evento en la semana ya no dice "every day".
    expect(closedMessage(xmasEve, 'Otoro', at('22', '22:00'))).not.toMatch(
      /every day/,
    );
    expect(closedMessage(base, 'Otoro', at('22', '22:00'))).toMatch(
      /every day/,
    );
  });

  it('valida y limpia lo que manda Staff Manager', () => {
    const iso = (n: number) =>
      new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const parsed = parseHours({
      ...base,
      events: [
        { date: iso(3), hours: null, message: '  Christmas  ' },
        { date: iso(1), hours: { open: '11:00', close: '15:00' } },
        { date: '2020-01-01', hours: null },
      ],
    })!;
    expect(parsed.events!.map((e) => e.date)).toEqual([iso(1), iso(3)]); // ordenados, sin el pasado
    expect(parsed.events![1].message).toBe('Christmas');
    expect(() =>
      parseHours({ ...base, events: [{ date: '12/24', hours: null }] }),
    ).toThrow(/YYYY-MM-DD/);
    expect(() =>
      parseHours({ ...base, events: [{ date: '2026-02-30', hours: null }] }),
    ).toThrow(/YYYY-MM-DD/);
    expect(() =>
      parseHours({ ...base, events: [{ date: iso(400), hours: null }] }),
    ).toThrow(/366/);
    expect(() =>
      parseHours({
        ...base,
        events: [{ date: iso(2), hours: { open: '15:00', close: '11:00' } }],
      }),
    ).toThrow(/cierre/);
    expect(() =>
      parseHours({
        ...base,
        events: [
          { date: iso(2), hours: null },
          { date: iso(2), hours: null },
        ],
      }),
    ).toThrow(/dos eventos/);
    expect(parseHours({ ...base, events: [] })!.events).toBeUndefined();
  });
});
