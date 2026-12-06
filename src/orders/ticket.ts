import type { PhoneOrder } from './phone-order.entity';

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

/** Ticket de cocina en texto plano, sin acentos raros: lo imprime cualquier impresora térmica. */
export function renderTicket(
  order: PhoneOrder,
  restaurantName: string,
  width = DEFAULT_TICKET_WIDTH,
  reprint = false,
): string {
  const rule = '-'.repeat(width);
  const center = (t: string) =>
    t.length >= width
      ? t.slice(0, width)
      : ' '.repeat(Math.floor((width - t.length) / 2)) + t;
  const when = order.createdAt.toLocaleString('en-US', {
    timeZone: 'America/Chicago',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  const lines = [
    center(restaurantName),
    center('PHONE ORDER - PICKUP'),
    ...(reprint ? [center('** REPRINT **')] : []),
    rule,
    `Order #${order.id}`,
    `Name: ${order.customerName}`,
    `Phone: ${order.customerPhone || '-'}`,
    `Time: ${when}`,
    rule,
  ];
  for (const line of order.lines) {
    lines.push(
      ...row(`${line.quantity} x ${line.name}`, money(line.subtotal), width),
    );
    if (line.notes)
      lines.push(...wrap(`* ${line.notes}`, width - 3).map((l) => `   ${l}`));
  }
  lines.push(
    rule,
    ...row('TOTAL (before tax)', money(order.total), width),
    rule,
    '',
    '',
  );
  return lines.map((l) => l.normalize('NFD').replace(/[̀-ͯ]/g, '')).join('\n');
}
