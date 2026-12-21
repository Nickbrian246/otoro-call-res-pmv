import { shortageFor, type Shortage } from '../locations/shortages';
import { promptDetails } from './prompt-details';
import {
  DEFAULT_CATEGORY_NAMES,
  MENU_CATEGORIES,
  type MenuCategory,
  isSoldOut,
  type MenuItem,
} from './menu.entities';

/** Secciones de siempre, para sucursales que todavía no tienen categorías en la base. */
const DEFAULT_SECTIONS = MENU_CATEGORIES.map((slug) => ({
  slug,
  name: DEFAULT_CATEGORY_NAMES[slug],
  rules: null as string | null,
  active: true,
}));

/**
 * Menú en texto plano para el system prompt. El [id] es el que usan las tools.
 * Cada categoría activa es una sección con su nombre y, si el gerente las escribió, sus reglas.
 */
export function formatMenuForPrompt(
  items: MenuItem[],
  categories: Pick<MenuCategory, 'slug' | 'name' | 'rules' | 'active'>[] = [],
  shortages: Shortage[] | null = null,
): string {
  const sections = categories.length ? [...categories] : [...DEFAULT_SECTIONS];
  // Platillos con una categoría que no existe (no debería pasar): al final, para no perderlos.
  for (const slug of new Set(items.map((i) => i.categoryName))) {
    if (!sections.some((c) => c.slug === slug)) {
      sections.push({ slug, name: slug, rules: null, active: true });
    }
  }
  const out: string[] = [];
  for (const category of sections) {
    if (!category.active) continue;
    const inCategory = items.filter(
      (item) => item.categoryName === category.slug,
    );
    if (inCategory.length === 0) continue;
    const lines = inCategory.map((item) => {
      const out = isSoldOut(item) ? undefined : shortageFor(shortages, item.id);
      return [
        `- [id ${item.id}] ${item.displayName}: $${item.price.toFixed(2)}`,
        item.description && `ingredients: ${item.description}`,
        item.details && `details: ${promptDetails(item.details)}`,
        category.slug === 'sushi' && `sauces: ${item.extras ?? 'none'}`,
        isSoldOut(item) && 'SOLD OUT today',
        out && `OUT RIGHT NOW: no ${out.what}`,
      ]
        .filter(Boolean)
        .join(' | ');
    });
    const rules = category.rules?.trim();
    out.push(
      `## ${category.name}\n${rules ? `Rules for this section: ${rules.replace(/\s*\n\s*/g, ' ')}\n` : ''}${lines.join('\n')}`,
    );
  }
  return out.join('\n\n');
}
