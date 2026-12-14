import { slugify, uniqueSlug } from './category-input';
import { formatMenuForPrompt } from './menu-prompt';
import type { MenuItem } from './menu.entities';

const item = (id: number, categoryName: string): MenuItem => ({
  id,
  displayName: `Item ${id}`,
  price: 10,
  categoryName,
  categoryTemperature: 'hot',
  description: null,
  details: null,
  extras: null,
  status: 'active',
  soldOutUntil: null,
  locationId: 1,
});

describe('categorías', () => {
  it('arma el slug', () => {
    expect(slugify('Sides & Appetizers')).toBe('sides_appetizers');
    expect(slugify('Postres Típicos')).toBe('postres_tipicos');
    expect(uniqueSlug('bowls', ['bowls', 'bowls_2'])).toBe('bowls_3');
  });

  it('el menú sale por categoría, en orden, con sus reglas y sin las inactivas', () => {
    const text = formatMenuForPrompt(
      [item(1, 'combos'), item(2, 'tacos'), item(3, 'drinks')],
      [
        {
          slug: 'tacos',
          name: 'Tacos',
          rules: 'Come with salsa.\nNo swaps.',
          active: true,
        },
        { slug: 'combos', name: 'Combos', rules: null, active: true },
        { slug: 'drinks', name: 'Drinks', rules: null, active: false },
      ],
    );
    expect(text).toBe(
      '## Tacos\nRules for this section: Come with salsa. No swaps.\n- [id 2] Item 2: $10.00\n\n## Combos\n- [id 1] Item 1: $10.00',
    );
  });

  it('sin categorías en la base usa las de siempre', () => {
    expect(formatMenuForPrompt([item(1, 'sides_appetizers')])).toMatch(
      /^## Sides & Appetizers\n/,
    );
  });
});
