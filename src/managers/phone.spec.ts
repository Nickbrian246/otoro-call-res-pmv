import { BadRequestException } from '@nestjs/common';
import { normalizePhone } from './phone';

describe('normalizePhone', () => {
  it('acepta formatos comunes y los deja en E.164', () => {
    expect(normalizePhone('(205) 555-1234')).toBe('+12055551234');
    expect(normalizePhone('1 205 555 1234')).toBe('+12055551234');
    expect(normalizePhone('+52 55 1234 5678')).toBe('+525512345678');
  });

  it('rechaza lo que no es un teléfono', () => {
    for (const bad of ['', '12345', 'abc', '+0123456789', 42]) {
      expect(() => normalizePhone(bad)).toThrow(BadRequestException);
    }
  });
});
