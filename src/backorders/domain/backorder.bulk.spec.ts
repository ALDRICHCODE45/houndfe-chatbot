import { parseBackorderEnvelope, parseBackorderList } from './backorder';

/**
 * natural-language T23 (S25c): a backorder of a product sold in bulk is read
 * with `quantity` in grams plus `quantityScale`, `displayUnit` and
 * `quantityDisplay` (backend doc 73 §10.7). The fields are kept when valid
 * and read as undefined (never rejecting the backorder) when unknown.
 */
const base = {
  id: '8c1d0000-1111-4222-8333-444455556666',
  folio: 'BO-000020',
  status: 'WAITING',
  productId: '99999999-9999-4999-8999-999999999999',
  productName: 'Croqueta a Granel Cachorro',
  variantId: null,
  variantName: null,
  quantity: 2500,
  referencePriceCents: 8500,
  currentPriceCents: null,
  finalPriceCents: null,
  scheduledAt: '2026-11-20T12:00:00.000Z',
  estimatedAt: '2026-11-27T03:00:00.000Z',
  estimatedArrivalDays: 7,
  reservedAt: null,
  reservedUntil: null,
  reminderAt: null,
  queuePosition: 1,
  saleId: null,
  cancelledByKind: null,
  cancelReason: null,
  branchName: 'Centro',
  customerFirstName: 'Rosa',
};
const bulk = {
  ...base,
  quantityScale: 1000,
  displayUnit: 'kg',
  quantityDisplay: '2.500',
};

describe('backorder bulk read fields (T23/S25c)', () => {
  it('keeps the bulk fields of a bulk backorder', () => {
    expect(parseBackorderEnvelope({ backorder: bulk })).toMatchObject({
      quantity: 2500,
      quantityScale: 1000,
      displayUnit: 'kg',
      quantityDisplay: '2.500',
    });
    expect(parseBackorderList({ items: [bulk] })?.[0]).toMatchObject({
      displayUnit: 'kg',
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['quantityScale', { quantityScale: 0 }],
    ['quantityScale', { quantityScale: '1000' }],
    ['displayUnit', { displayUnit: 'lb' }],
    ['quantityDisplay', { quantityDisplay: 2.5 }],
  ])(
    'reads an unknown %s value as undefined without rejecting',
    (key, patch) => {
      const parsed = parseBackorderEnvelope({
        backorder: { ...bulk, ...patch },
      });
      expect(parsed).not.toBeNull();
      expect((parsed as Record<string, unknown>)[key]).toBeUndefined();
    },
  );

  it('existing behavior: a unit backorder gains no bulk keys', () => {
    const parsed = parseBackorderEnvelope({
      backorder: { ...base, quantity: 2 },
    });
    expect(parsed).not.toHaveProperty('quantityScale');
    expect(parsed).not.toHaveProperty('displayUnit');
    expect(parsed).not.toHaveProperty('quantityDisplay');
    expect(parsed?.quantity).toBe(2);
  });
});
