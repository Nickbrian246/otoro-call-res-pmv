import { promptDetails } from './prompt-details';

describe('promptDetails', () => {
  it('deja el texto del restaurante tal cual (solo limpia espacios)', () => {
    expect(
      promptDetails(
        'Comes with fried rice.  Substitutions: rice or vegetables only. ',
      ),
    ).toBe('Comes with fried rice. Substitutions: rice or vegetables only.');
  });
});
