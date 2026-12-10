import { statedBulkQuantity } from './bulk-quantity-text';

/**
 * natural-language T23 (S25c): the amount the customer states for a product
 * sold in bulk, in the product's display unit (kg / l, up to 3 decimals).
 */
describe('statedBulkQuantity (kg)', () => {
  it.each([
    ['quiero 2 kilos', 2],
    ['¿Me avisan cuando llegue? quiero 2 kg', 2],
    ['Quiero 2.5 kg porfa', 2.5],
    ['ocupo 2,5 kilos', 2.5],
    ['medio kilo', 0.5],
    ['quiero medio kilo de la croqueta a granel', 0.5],
    ['un kilo', 1],
    ['kilo y medio', 1.5],
    ['un kilo y medio', 1.5],
    ['dos kilos y medio', 2.5],
    ['3 kilos y medio', 3.5],
    ['un cuarto de kilo', 0.25],
    ['tres kilogramos', 3],
    ['500 gramos', 0.5],
    ['750 g', 0.75],
    ['250gr', 0.25],
    ['1.250 kg', 1.25],
    ['sí, 2 kilos', 2],
    ['Sí, por favor, quisiera 3 kgs', 3],
    ['5kg', 5],
    ['diez kilos', 10],
  ])('%p → %p', (text, value) => {
    expect(statedBulkQuantity(text, 'kg')).toBe(value);
  });

  it.each([
    '',
    'sí',
    'quiero 2',
    'la bolsa de 2 kg',
    'el costal de 5 kilos',
    'quiero 2 kilos de la de 5 kg',
    'quiero 2 litros',
    '0 kilos',
    '1000 kilos',
    '2.5555 kg',
    'kilos',
    'me das 2 kilos o 3 kilos',
  ])('%p → null', (text) => {
    expect(statedBulkQuantity(text, 'kg')).toBeNull();
  });

  it.each([
    ['2', 2],
    ['2.5', 2.5],
    ['medio', 0.5],
    ['uno y medio', 1.5],
  ])(
    'a bare answer %p is accepted only when allowed (answering «¿cuántos kilos?»)',
    (text, value) => {
      expect(statedBulkQuantity(text, 'kg')).toBeNull();
      expect(statedBulkQuantity(text, 'kg', { bare: true })).toBe(value);
    },
  );

  it('non-string input is null', () => {
    expect(statedBulkQuantity(undefined as never, 'kg')).toBeNull();
    expect(statedBulkQuantity('x'.repeat(400) + ' 2 kilos', 'kg')).toBeNull();
  });
});

describe('statedBulkQuantity (l)', () => {
  it.each([
    ['quiero 2 litros', 2],
    ['medio litro', 0.5],
    ['1.5 l', 1.5],
    ['500 ml', 0.5],
    ['litro y medio', 1.5],
  ])('%p → %p', (text, value) => {
    expect(statedBulkQuantity(text, 'l')).toBe(value);
  });

  it('kilos are not litres', () => {
    expect(statedBulkQuantity('2 kilos', 'l')).toBeNull();
  });
});
