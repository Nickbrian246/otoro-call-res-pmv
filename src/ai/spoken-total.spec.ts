import { spokenTotal } from './spoken-total';

describe('spokenTotal', () => {
  it.each([
    [
      "Okay, let's confirm your order: one Spider Roll. Your total is twenty-nine dollars and eighty cents before tax. Does that sound right?",
      29.8,
    ],
    ['Your total is $29.80 before tax. Does that sound right?', 29.8],
    ['Your total is twenty-nine eighty before tax.', 29.8],
    ['Your total is fifty-two dollars before tax.', 52],
    [
      'Your total is one hundred twelve dollars and five cents before tax.',
      112.05,
    ],
    ['Your total is a hundred and four fifty before tax.', 104.5],
    ['Your total is six dollars before tax.', 6],
    ['Su total es $41.50 antes de impuestos. ¿Está todo correcto?', 41.5],
  ])('%s → %d', (said, total) => {
    expect(spokenTotal(said)).toBeCloseTo(total, 2);
  });

  it.each([
    "Okay, let's confirm your order: one Spider Roll. Does that sound right?",
    'Su total es cuarenta y un dólares antes de impuestos.',
  ])('sin total entendible → null: %s', (said) => {
    expect(spokenTotal(said)).toBeNull();
  });
});
