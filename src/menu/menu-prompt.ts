import { promptDetails } from './prompt-details';
import { RESTAURANT_TZ } from '../orders/pickup-time';
import { SOLD_OUT_RESET_HOUR } from './sold-out';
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
  tz = RESTAURANT_TZ,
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
    const lines = inCategory.map((item) =>
      [
        `- [id ${item.id}] ${item.displayName}: $${item.price.toFixed(2)}`,
        item.description && `ingredients: ${item.description}`,
        item.details && `details: ${promptDetails(item.details)}`,
        category.slug === 'sushi' && `sauces: ${item.extras ?? 'none'}`,
        isSoldOut(item) && soldOutText(item, tz),
        item.missingSides?.length &&
          `today without ${item.missingSides.map((s) => s.ingredient + (s.note ? ` (${s.note})` : '')).join(', ')}`,
      ]
        .filter(Boolean)
        .join(' | '),
    );
    const rules = category.rules?.trim();
    out.push(
      `## ${category.name}\n${rules ? `Rules for this section: ${rules.replace(/\s*\n\s*/g, ' ')}\n` : ''}${lines.join('\n')}`,
    );
  }
  return out.join('\n\n');
}

/**
 * "SOLD OUT today" (como siempre, si vuelve mañana temprano) o "SOLD OUT until 4:00 PM" si vuelve antes,
 * más el detalle que puso el gerente.
 */
function soldOutText(item: MenuItem, tz: string): string {
  const until = item.soldOutUntil ? new Date(item.soldOutUntil) : null;
  let when = 'today';
  if (until) {
    const hour = Number(
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hour: '2-digit',
        hourCycle: 'h23',
      }).format(until),
    );
    const sameDay =
      until.toLocaleDateString('en-US', { timeZone: tz }) ===
      new Date().toLocaleDateString('en-US', { timeZone: tz });
    // El de siempre (se quita solo a las 5 am en punto): "today".
    const backTomorrowMorning =
      hour === SOLD_OUT_RESET_HOUR &&
      until.getUTCMinutes() === 0 &&
      until.getUTCSeconds() === 0 &&
      until.getUTCMilliseconds() === 0 &&
      until.getTime() - Date.now() < 86_400_000;
    if (!backTomorrowMorning)
      when = `until ${new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        ...(sameDay ? {} : { weekday: 'long', month: 'short', day: 'numeric' }),
        hour: 'numeric',
        minute: '2-digit',
      }).format(until)}`;
  }
  return `SOLD OUT ${when}${item.soldOutNote ? ` (${item.soldOutNote})` : ''}`;
}
