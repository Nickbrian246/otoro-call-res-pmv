import { promptDetails } from './prompt-details';

describe('promptDetails', () => {
  it('quita "ask which rice" (fried rice por defecto)', () => {
    expect(
      promptDetails(
        'Comes with fried rice (egg only) or steamed rice; ask which rice.',
      ),
    ).toBe('Comes with fried rice (egg only) or steamed rice.');
    expect(
      promptDetails(
        'Comes with fried rice (egg only) or steamed rice; ask which rice. Cooked to order / may contain raw ingredients.',
      ),
    ).toBe(
      'Comes with fried rice (egg only) or steamed rice. Cooked to order / may contain raw ingredients.',
    );
  });
  it('alitas: solo pregunta el sabor', () => {
    expect(
      promptDetails(
        'flavors: Teriyaki; comes with fried rice (egg only) or steamed rice. Ask flavor and rice.',
      ),
    ).toBe(
      'flavors: Teriyaki; comes with fried rice (egg only) or steamed rice. Ask flavor.',
    );
    expect(
      promptDetails(
        'Comes with fried rice (egg only) or steamed rice; ask which rice and the wing flavor: Teriyaki.',
      ),
    ).toBe(
      'Comes with fried rice (egg only) or steamed rice; ask the wing flavor: Teriyaki.',
    );
  });

  it('quita las sustituciones de los bentos (por ahora sin cambios)', () => {
    expect(
      promptDetails(
        'Comes with fried rice. Substitutions: rice or vegetables only.',
      ),
    ).toBe('Comes with fried rice.');
  });
});
