import { BadRequestException } from '@nestjs/common';
import { parsePrice } from './menu-input';

describe('parsePrice', () => {
  it('acepta números y texto con $', () => {
    expect(parsePrice(12)).toBe(12);
    expect(parsePrice('12.5')).toBe(12.5);
    expect(parsePrice('$4.50')).toBe(4.5);
  });

  it('rechaza negativos, montos enormes y más de 2 decimales', () => {
    for (const bad of [-1, 1200, '12.345', 'abc', null]) {
      expect(() => parsePrice(bad)).toThrow(BadRequestException);
    }
  });
});
