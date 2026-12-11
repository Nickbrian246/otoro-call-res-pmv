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
});
