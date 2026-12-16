import { formatPickup, RESTAURANT_TZ } from './pickup-time';
import type { PhoneOrder } from './phone-order.entity';
import {
  DEFAULT_TICKET_SETTINGS,
  type TicketField,
  type TicketSettings,
} from './ticket-settings';

/** Ancho en caracteres: 32 para papel de 58 mm, 42/48 para 80 mm. */
export const DEFAULT_TICKET_WIDTH = 32;

const money = (n: number) => `$${n.toFixed(2)}`;

/** Parte un texto en líneas de como mucho `width` caracteres (corta por palabras); las siguientes llevan `indent`. */
function wrap(text: string, width: number, indent = ''): string[] {
  const out: string[] = [];
  let line = '';
  const room = () => (out.length === 0 ? width : width - indent.length);
  for (let word of text.split(/\s+/).filter(Boolean)) {
    while (word.length > room()) {
      if (line) {
        out.push(line);
        line = '';
      }
      out.push(word.slice(0, room()));
      word = word.slice(room());
    }
    if (!word) continue;
    const next = line ? `${line} ${word}` : word;
    if (next.length <= room()) line = next;
    else {
      out.push(line);
      line = word;
    }
  }
  if (line || out.length === 0) out.push(line);
  return out.map((l, i) => (i === 0 ? l : indent + l));
}

/** Izquierda y derecha en la misma línea, rellenando con espacios. */
function row(left: string, right: string, width: number): string[] {
  const room = width - right.length - 1;
  const lines = wrap(left, room, '  ');
  const last = lines.pop() ?? '';
  return [...lines, last.padEnd(room) + ' ' + right];
}

const LABELS = {
  en: {
    title: 'PHONE ORDER - PICKUP',
    reprint: '** REPRINT **',
    order: 'Order',
    name: 'Name',
    phone: 'Phone',
    time: 'Time',
    total: 'TOTAL (before tax)',
    pickupAt: 'PICKUP AT',
    asap: 'ASAP',
  },
  es: {
    title: 'PEDIDO POR TELEFONO - RECOGER',
    reprint: '** REIMPRESION **',
    order: 'Pedido',
    name: 'Nombre',
    phone: 'Tel',
    time: 'Hora',
    total: 'TOTAL (antes de impuestos)',
    pickupAt: 'RECOGER A LAS',
    asap: 'LO ANTES POSIBLE',
  },
} as const;

/**
 * Ticket de cocina en texto plano, sin acentos raros: lo imprime cualquier impresora térmica.
 * `settings` es la configuración de la sucursal (encabezado, pie, qué mostrar, ancho, idioma).
 */
export function renderTicket(
  order: PhoneOrder,
  restaurantName: string,
  defaultWidth = DEFAULT_TICKET_WIDTH,
  reprint = false,
  settings: TicketSettings = DEFAULT_TICKET_SETTINGS,
  /** Zona horaria de la sucursal (hora del pedido y de recogida). */
  timeZone = RESTAURANT_TZ,
): string {
  const width = settings.width ?? defaultWidth;
  const t = LABELS[settings.language] ?? LABELS.en;
  const rule = '-'.repeat(width);
  const center = (text: string) =>
    text.length >= width
      ? text.slice(0, width)
      : ' '.repeat(Math.floor((width - text.length) / 2)) + text;
  const centered = (text: string) => wrap(text, width).map(center);
  const when = order.createdAt.toLocaleString(
    settings.language === 'es' ? 'es-MX' : 'en-US',
    {
      timeZone,
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    },
  );
  const lines = [
    ...centered(settings.name || restaurantName),
    ...settings.header.flatMap(centered),
    ...centered(settings.title || t.title),
    ...(reprint ? [center(t.reprint)] : []),
    // Recogida programada: bien visible para que la cocina no lo prepare de inmediato.
    ...(order.pickupAt
      ? [
          rule,
          center(
            `*** ${t.pickupAt} ${formatPickup(new Date(order.pickupAt), settings.language === 'es' ? 'es-MX' : 'en-US', timeZone)} ***`,
          ),
        ]
      : []),
    rule,
    ...(settings.fields
      ? settings.fields.flatMap((f) => {
          const value = fieldValue(
            f,
            order,
            when,
            t,
            settings.language,
            timeZone,
          );
          return wrap(f.label ? `${f.label}: ${value}` : value, width, '  ');
        })
      : [
          `${t.order} #${order.number ?? order.id}`,
          ...wrap(`${t.name}: ${order.customerName}`, width, '  '),
          ...(settings.showPhone
            ? [`${t.phone}: ${order.customerPhone || '-'}`]
            : []),
          `${t.time}: ${when}`,
        ]),
    rule,
  ];
  // Alergias: siempre se imprimen (aunque las notas estén apagadas) y con aviso arriba.
  const hasAllergy = order.lines.some((l) => isAllergyNote(l.notes));
  if (hasAllergy) lines.push(center('*** ALLERGY ***'), rule);
  for (const line of order.lines) {
    const item = `${line.quantity} x ${line.name}`;
    lines.push(
      ...(settings.showPrices
        ? row(item, money(line.subtotal), width)
        : wrap(item, width, '  ')),
    );
    const allergy = isAllergyNote(line.notes);
    if (line.notes && (settings.showNotes || allergy)) {
      const note = allergy
        ? `!! ${line.notes.toUpperCase()}`
        : `* ${line.notes}`;
      lines.push(...wrap(note, width - 3).map((l) => `   ${l}`));
    }
  }
  lines.push(rule);
  if (settings.showPrices) {
    lines.push(...row(t.total, money(order.total), width), rule);
  }
  if (settings.footer.length) {
    lines.push(...settings.footer.flatMap(centered));
  }
  lines.push('', '');
  return lines
    .map((l) => l.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
    .join('\n');
}

/** Valor de un campo configurable del ticket. */
function fieldValue(
  f: TicketField,
  order: PhoneOrder,
  when: string,
  t: (typeof LABELS)[keyof typeof LABELS],
  language: 'en' | 'es',
  timeZone: string,
): string {
  switch (f.source) {
    case 'order':
      return `#${order.number ?? order.id}`;
    case 'name':
      return order.customerName;
    case 'phone':
      return order.customerPhone || '-';
    case 'time':
      return when;
    case 'pickup':
      return order.pickupAt
        ? formatPickup(
            new Date(order.pickupAt),
            language === 'es' ? 'es-MX' : 'en-US',
            timeZone,
          )
        : t.asap;
    case 'items':
      return String(order.lines.reduce((n, l) => n + l.quantity, 0));
    case 'total':
      return money(order.total);
    case 'text':
      return f.text ?? '';
  }
}

/** Nota de alergia ("ALLERGY: shellfish", "alergia a nueces"). */
export function isAllergyNote(notes?: string | null): boolean {
  return !!notes && /\balerg|\ballerg/i.test(notes);
}
