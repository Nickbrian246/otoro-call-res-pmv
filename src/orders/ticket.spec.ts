import type { PhoneOrder } from './phone-order.entity';
import { renderTicket } from './ticket';

const order = {
  id: 42,
  callId: 'c1',
  customerPhone: '+12055551234',
  customerName: 'José',
  lines: [
    {
      itemId: 1,
      name: 'Steak, Salmon & Shrimp',
      unitPrice: 21,
      quantity: 2,
      notes: 'steamed rice, no onions please and extra yum yum sauce',
      subtotal: 42,
    },
    {
      itemId: 2,
      name: 'California Roll',
      unitPrice: 7,
      quantity: 1,
      notes: '',
      subtotal: 7,
    },
  ],
  total: 49,
  status: 'pending',
  createdAt: new Date('2026-12-06T23:00:00Z'),
  closedAt: null,
} as PhoneOrder;

describe('renderTicket', () => {
  it('no pasa del ancho y trae lo esencial', () => {
    const text = renderTicket(order, 'Otoro Hibachi Hoover', 32);
    for (const line of text.split('\n'))
      expect(line.length).toBeLessThanOrEqual(32);
    expect(text).toContain('Order #42');
    expect(text).toContain('Name: Jose'); // sin acentos para impresoras térmicas
    expect(text).toContain('$42.00');
    expect(text).toMatch(/TOTAL \(before tax\)\s+\$49\.00/);
    expect(text).toContain('extra yum yum');
  });

  it('marca las reimpresiones', () => {
    expect(renderTicket(order, 'Otoro', 42, true)).toContain('REPRINT');
  });
});
