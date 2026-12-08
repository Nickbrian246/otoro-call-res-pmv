import {
  formatPickup,
  parsePickupTime,
  restaurantDay,
  todayAt,
} from './pickup-time';

describe('parsePickupTime', () => {
  // 2:44 PM en Birmingham (UTC-6)
  const now = new Date('2026-12-08T20:44:00Z');
  it('una hora del mismo día se guarda en hora del restaurante', () => {
    const at = parsePickupTime('18:30', now);
    expect(at?.toISOString()).toBe('2026-12-09T00:30:00.000Z');
    expect(formatPickup(at!)).toBe('6:30 PM');
  });
  it('después de las 8:20 PM no se acepta', () => {
    expect(() => parsePickupTime('20:45', now)).toThrow(/8:20 PM/);
  });
  it('muy pronto o vacío = lo antes posible', () => {
    expect(parsePickupTime('14:55', now)).toBeNull();
    expect(parsePickupTime(null, now)).toBeNull();
  });
  it('todayAt respeta la zona del restaurante', () => {
    expect(todayAt(20, 20, now).toISOString()).toBe('2026-12-09T02:20:00.000Z');
  });
});

describe('restaurantDay', () => {
  it('un día completo en hora de Birmingham', () => {
    const { from, to } = restaurantDay('2026-12-08');
    expect(from.toISOString()).toBe('2026-12-08T06:00:00.000Z');
    expect(to.toISOString()).toBe('2026-12-09T06:00:00.000Z');
  });
  it('sin fecha, hoy', () => {
    const { from } = restaurantDay(undefined, new Date('2026-12-09T03:00:00Z'));
    expect(from.toISOString()).toBe('2026-12-08T06:00:00.000Z');
  });
});
