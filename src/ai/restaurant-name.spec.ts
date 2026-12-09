import { spokenRestaurantName } from './restaurant-name';

describe('spokenRestaurantName', () => {
  it('marca y sucursal de corrido', () => {
    expect(spokenRestaurantName('Otoro Hibachi', 'Hoover')).toBe(
      'Otoro Hibachi Hoover',
    );
    expect(spokenRestaurantName('Otoro Hibachi', '280')).toBe(
      'Otoro Hibachi 280',
    );
  });
  it('no repite la marca si la sucursal ya la trae', () => {
    expect(spokenRestaurantName('Otoro Hibachi', 'Otoro Hibachi, Hoover')).toBe(
      'Otoro Hibachi, Hoover',
    );
    expect(spokenRestaurantName('Otoro Hibachi', 'Otoro Hibachi')).toBe(
      'Otoro Hibachi',
    );
  });
  it('sin marca, solo la sucursal', () => {
    expect(spokenRestaurantName('', 'Hoover')).toBe('Hoover');
  });
});

import { greetingName } from './restaurant-name';
describe('greetingName', () => {
  it('marca, sucursal', () => {
    expect(greetingName('Otoro Hibachi', 'Hoover')).toBe(
      'Otoro Hibachi, Hoover',
    );
    expect(greetingName('Otoro Hibachi', 'Otoro Hibachi Hoover')).toBe(
      'Otoro Hibachi, Hoover',
    );
    expect(greetingName('Otoro Hibachi', '')).toBe('Otoro Hibachi');
  });
});
