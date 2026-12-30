import { saysNo } from './negation';
import {
  missingNoteWords,
  requiredNoteWords,
  spokenNotes,
} from '../orders/spoken-notes';

describe('saysNo: un "no" a la lectura o a la confirmación', () => {
  it.each([
    'No.',
    'Yes. And yes. No.', // Homewood, 28 dic., pedido 111
    'Nope',
    "That's not right.",
    'Incorrect',
    'wrong',
    'No, wait',
    "No, it's Mike",
    'Yes, no, the chicken',
  ])('"%s" sí', (t) => expect(saysNo(t)).toBe(true));
  it.each([
    'Yes.',
    "No, that's all",
    'No problem',
    'Yes, no onions on the bowl',
    'nothing else',
    'Yes please, no worries',
  ])('"%s" no', (t) => expect(saysNo(t)).toBe(false));
});

describe('notas al leer el pedido', () => {
  it('pide decir lo que se quita y las alergias', () => {
    expect(requiredNoteWords('ALLERGY: sesame; no onions, extra rice')).toEqual(
      ['sesame', 'onions'],
    );
    expect(requiredNoteWords('medium well, fried rice')).toEqual([]);
  });
  it('detecta la nota que no se dijo (singular/plural da igual)', () => {
    const notes = 'ALLERGY: sesame; no carrots, no onions';
    expect(
      missingNoteWords(
        notes,
        'one Chicken Bowl with no onion and no carrots, for the sesame allergy',
      ),
    ).toEqual([]);
    expect(missingNoteWords(notes, 'one Chicken Bowl with no onions')).toEqual([
      'sesame',
      'carrots',
    ]);
  });
  it('se dicen en voz alta sin "ALLERGY:"', () => {
    expect(spokenNotes('ALLERGY: sesame; no onions')).toBe(
      'for the sesame allergy, no onions',
    );
  });
});
