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
});
