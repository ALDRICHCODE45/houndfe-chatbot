import {
  bulkBackorderOf,
  bulkUnitOf,
  formatBulkQuantity,
  toBaseQuantity,
  validBulkQuantity,
} from './bulk-quantity';

/** natural-language T23 (S25c): bulk («a granel») quantity helpers. */
describe('bulkUnitOf', () => {
  it('reads a real bulk product (soldInBulk + scale 1000 + kg / l)', () => {
    expect(
      bulkUnitOf({ soldInBulk: true, quantityScale: 1000, displayUnit: 'kg' }),
    ).toEqual({ scale: 1000, unit: 'kg' });
    expect(
      bulkUnitOf({ soldInBulk: true, quantityScale: 1000, displayUnit: 'l' }),
    ).toEqual({ scale: 1000, unit: 'l' });
  });

  it.each([
    {},
    { soldInBulk: false, quantityScale: 1000, displayUnit: 'kg' },
    { soldInBulk: true, quantityScale: 1, displayUnit: 'kg' },
    { soldInBulk: true, quantityScale: 1000 },
    { soldInBulk: true, displayUnit: 'kg' },
    { soldInBulk: true, quantityScale: 1000, displayUnit: 'lb' },
    { soldInBulk: 'true', quantityScale: 1000, displayUnit: 'kg' },
    { soldInBulk: true, quantityScale: 10.5, displayUnit: 'kg' },
    null,
    undefined,
    'kg',
  ])('anything else (%p) is not bulk', (value) => {
    expect(bulkUnitOf(value)).toBeNull();
  });

  it('never throws on a hostile getter', () => {
    const hostile = Object.defineProperty({}, 'soldInBulk', {
      get() {
        throw new Error('boom');
      },
    });
    expect(bulkUnitOf(hostile)).toBeNull();
  });
});

describe('validBulkQuantity / toBaseQuantity', () => {
  it.each([0.001, 0.5, 1, 2.5, 12.345, 999])('%p kg is valid', (kg) => {
    expect(validBulkQuantity(kg)).toBe(true);
  });

  it.each([0, -1, 1000, 1.0004, Number.NaN, Infinity, '2', null])(
    '%p is not a valid stated bulk quantity',
    (kg) => {
      expect(validBulkQuantity(kg)).toBe(false);
    },
  );

  it.each([
    [2.5, 1000, 2500],
    [0.5, 1000, 500],
    [1.1, 1000, 1100],
    [0.007, 1000, 7],
    [12.345, 1000, 12345],
  ])('%p × scale %p = %p base units (no float drift)', (kg, scale, base) => {
    expect(toBaseQuantity(kg, scale)).toBe(base);
  });
});

describe('formatBulkQuantity', () => {
  it.each([
    [2, 'kg', '2 kg'],
    [2.5, 'kg', '2.5 kg'],
    [0.5, 'kg', '0.5 kg'],
    [1.25, 'l', '1.25 l'],
    [12.345, 'kg', '12.345 kg'],
  ] as const)('%p %s → %s', (value, unit, text) => {
    expect(formatBulkQuantity(value, unit)).toBe(text);
  });
});

describe('bulkBackorderOf', () => {
  it('reads the bulk read fields of a backorder (grams + display)', () => {
    expect(
      bulkBackorderOf({
        quantity: 2500,
        quantityScale: 1000,
        displayUnit: 'kg',
        quantityDisplay: '2.500',
      }),
    ).toEqual({ amount: 2.5, unit: 'kg', text: '2.5 kg', scale: 1000 });
  });

  it.each([
    { quantity: 2 },
    { quantity: 2, quantityScale: 1, displayUnit: null },
    { quantity: 2500, quantityScale: 1000 },
    { quantity: 2500, displayUnit: 'kg' },
  ])('a unit backorder (%p) is not bulk', (backorder) => {
    expect(bulkBackorderOf(backorder)).toBeNull();
  });
});
