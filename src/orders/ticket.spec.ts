import type { PhoneOrder } from './phone-order.entity';
import { isAllergyNote, renderTicket } from './ticket';
import {
  DEFAULT_TICKET_SETTINGS,
  parseTicketSettings,
  TicketSettingsError,
} from './ticket-settings';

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

describe('renderTicket con la configuración de la sucursal', () => {
  const base = DEFAULT_TICKET_SETTINGS;

  it('agrega encabezado y pie centrados, y respeta el ancho propio', () => {
    const text = renderTicket(order, 'Otoro Hoover', 42, false, {
      ...base,
      header: ['123 Main St, Hoover AL', '(205) 555-0100'],
      footer: ['Thank you!'],
      width: 32,
    });
    const lines = text.split('\n');
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(32);
    expect(lines[1].trim()).toBe('123 Main St, Hoover AL');
    expect(text).toContain('Thank you!');
    expect(lines[0].startsWith(' ')).toBe(true);
  });

  it('puede ocultar teléfono, precios y notas', () => {
    const text = renderTicket(order, 'Otoro', 42, false, {
      ...base,
      showPhone: false,
      showPrices: false,
      showNotes: false,
    });
    expect(text).not.toContain('Phone:');
    expect(text).not.toContain('$');
    expect(text).not.toContain('yum yum');
    expect(text).toContain('2 x Steak, Salmon & Shrimp');
  });

  it('en español', () => {
    const text = renderTicket(order, 'Otoro', 42, true, {
      ...base,
      language: 'es',
    });
    expect(text).toContain('Pedido #42');
    expect(text).toContain('REIMPRESION');
    expect(text).toMatch(/TOTAL \(antes de impuestos\)\s+\$49\.00/);
  });
});

describe('parseTicketSettings', () => {
  it('limpia, valida y completa con los valores por defecto', () => {
    expect(
      parseTicketSettings({ header: 'Linea 1\n\n  Linea\t2  ', width: '40' }),
    ).toEqual({
      ...DEFAULT_TICKET_SETTINGS,
      header: ['Linea 1', 'Linea 2'],
      width: 40,
    });
    expect(parseTicketSettings(null)).toBeNull();
  });

  it('rechaza valores fuera de rango', () => {
    expect(() => parseTicketSettings({ width: 10 })).toThrow(
      TicketSettingsError,
    );
    expect(() =>
      parseTicketSettings({ header: ['a', 'b', 'c', 'd', 'e'] }),
    ).toThrow(TicketSettingsError);
    expect(() => parseTicketSettings({ showPhone: 'yes' })).toThrow(
      TicketSettingsError,
    );
    expect(() => parseTicketSettings({ language: 'fr' })).toThrow(
      TicketSettingsError,
    );
  });

  it('quita caracteres de control', () => {
    expect(parseTicketSettings({ footer: ['Hola\u001b@'] })?.footer).toEqual([
      'Hola@',
    ]);
  });
});

describe('alergias en el ticket', () => {
  it('detecta notas de alergia en inglés y español', () => {
    expect(isAllergyNote('ALLERGY: shellfish')).toBe(true);
    expect(isAllergyNote('alergia a nueces')).toBe(true);
    expect(isAllergyNote('steamed rice')).toBe(false);
    expect(isAllergyNote('')).toBe(false);
  });
});

describe('ticket con alergia', () => {
  const withAllergy = {
    ...order,
    lines: [{ ...order.lines[1], notes: 'ALLERGY: shellfish' }],
  };

  it('avisa arriba y la imprime aunque las notas estén apagadas', () => {
    const text = renderTicket(withAllergy, 'Otoro', 32, false, {
      ...DEFAULT_TICKET_SETTINGS,
      showNotes: false,
    });
    expect(text).toContain('*** ALLERGY ***');
    expect(text).toContain('!! ALLERGY: SHELLFISH');
  });
});

describe('ticket con campos del gerente', () => {
  it('usa el título y los campos configurados, en orden', () => {
    const order = {
      id: 7,
      customerName: 'Maria',
      customerPhone: '+12055550123',
      lines: [{ quantity: 2, name: 'Roll', subtotal: 10, notes: '' }],
      total: 10,
      createdAt: new Date('2026-12-08T18:00:00Z'),
      pickupAt: null,
    } as unknown as PhoneOrder;
    const text = renderTicket(order, 'Otoro', 32, false, {
      ...DEFAULT_TICKET_SETTINGS,
      title: 'TO GO',
      fields: [
        { label: '', source: 'order' },
        { label: 'Cliente', source: 'name' },
        { label: 'Pickup', source: 'pickup' },
        { label: '', source: 'text', text: 'Bag + chopsticks' },
      ],
    });
    expect(text).toContain('TO GO');
    expect(text).not.toContain('PHONE ORDER');
    expect(text).toMatch(/#7\nCliente: Maria\nPickup: ASAP\nBag \+ chopsticks/);
    expect(text).not.toContain('+12055550123');
  });
});
