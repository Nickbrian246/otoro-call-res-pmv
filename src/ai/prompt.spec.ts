import { buildSystemPrompt } from './prompt';

describe('buildSystemPrompt: reglas de la casa', () => {
  it('sin reglas, el prompt no cambia', () => {
    const base = buildSystemPrompt('Otoro', 'MENU', '10 to 15 minutes');
    expect(buildSystemPrompt('Otoro', 'MENU', '10 to 15 minutes', '  ')).toBe(
      base,
    );
    expect(base).not.toContain('House rules');
  });

  it('con reglas, van antes del menú', () => {
    const p = buildSystemPrompt(
      'Otoro',
      'MENU',
      '',
      'Extra protein on a combo is $8.',
    );
    expect(p).toMatch(
      /# House rules[\s\S]*Extra protein on a combo is \$8\.[\s\S]*# MENU\nMENU$/,
    );
  });

  it('con dirección, la IA la sabe y ya no la trata como pregunta sin respuesta', () => {
    const sin = buildSystemPrompt('Otoro', 'MENU', '');
    expect(sin).toContain('Business questions (address, delivery');
    expect(sin).not.toContain('Our address');
    const con = buildSystemPrompt(
      'Otoro',
      'MENU',
      '',
      '',
      '3435 South Shades Crest Road, Hoover, Alabama',
    );
    expect(con).toContain(
      'Our address is 3435 South Shades Crest Road, Hoover, Alabama.',
    );
    expect(con).toContain('Business questions (delivery');
  });

  it('los alias van solo si la sucursal los tiene', () => {
    const sin = buildSystemPrompt('Otoro', 'MENU', '');
    expect(sin).not.toContain('How callers name dishes:');
    expect(sin).not.toContain('hibachi');
    const con = buildSystemPrompt(
      'Otoro',
      'MENU',
      '',
      '',
      '',
      '- "chicken plate" is the Chicken Special.',
    );
    expect(con).toMatch(
      /How callers name dishes:[\s\S]*"chicken plate" is the Chicken Special\.[\s\S]*# Menu/,
    );
  });
});

describe('buildSystemPrompt: descuentos de la sucursal', () => {
  it('sin descuentos: la regla de siempre, sin sección de descuentos', () => {
    const p = buildSystemPrompt('Otoro Hibachi Hoover', 'MENU');
    expect(p).toContain("I'm not authorized to change or adjust prices.");
    expect(p).not.toContain('Discounts we offer');
  });

  it('con descuentos: los menciona y la regla de siempre queda solo para los demás', () => {
    const p = buildSystemPrompt(
      'Otoro Hibachi Hoover',
      'MENU',
      '',
      '',
      '',
      '',
      'Military\nPolice and firefighters',
    );
    expect(p).toContain(
      '- Discounts we offer (from the restaurant): Military; Police and firefighters',
    );
    expect(p).toContain('that is not in "Discounts we offer" below');
    expect(p).toContain('Never apply it yourself');
    expect(p).toContain(
      'with its percentage or amount if one is written above',
    );
    expect(p).toContain('the total you read stays without the discount');
  });
});

describe('teriyaki chicken (Nick, 29 dic.)', () => {
  it('el prompt explica que "teriyaki chicken dinner/bowl/bento" es el platillo de pollo de esa sección', () => {
    const p = buildSystemPrompt('Otoro', 'MENU', '10 to 15 minutes');
    expect(p).toMatch(/The chicken on this menu is teriyaki chicken/);
    expect(p).toMatch(/the ticket uses its menu name/);
  });
});

describe('"<protein> with salad" (Nick, 29 dic.)', () => {
  it('se toma como Dinner y se confirma antes de la lectura', () => {
    const p = buildSystemPrompt('Otoro', 'MENU', '10 to 15 minutes');
    expect(p).toMatch(/"<protein> with salad" with no section word/);
    expect(p).toMatch(/Just to confirm, you mean the Chicken Dinner\?/);
  });
});
