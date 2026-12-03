import {
  SHIPPING_CHARGE_ACK_WINDOW_MS,
  SHIPPING_CHARGE_INTAKE_ERRORS,
  normalizeShippingChargeDecision,
  normalizeShippingChargeIntake,
  toApprovedShippingQuote,
  type ShippingChargeApprovedResolution,
} from './human-decisions-shipping-charge.dto';
import {
  isShippingQuoteReview,
  normalizeShippingQuoteResponse,
} from './shipping-quote.dto';

const SOURCE = '5d0c4c3e-8a43-4d52-9f6a-2c1b7e9a1f10';
const REVIEW = 'c41b2c3d-1111-4222-8333-444455556666';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const VARIANT = '22222222-2222-4222-8222-222222222222';
const ADDRESS = '33333333-3333-4333-8333-333333333333';
const place = {
  zipCode: '64000',
  state: 'Nuevo León',
  municipality: 'Monterrey',
  neighborhood: 'Centro',
};

/** fields-s7.md §7.0 `detail`, verbatim (ids made concrete). */
const intake = () => ({
  sourceRequestId: SOURCE,
  type: 'SHIPPING_CHARGE' as const,
  phoneCountryCode: '52',
  phone: '5512345678',
  conversationRef: 'wa:5215512345678',
  lastCustomerMessageAt: '2026-12-03T17:30:00.000Z',
  items: [{ productId: PRODUCT, quantity: 2 }],
  destination: { ...place },
  expectedTotalCents: 120000,
});

const RESOLVED_AT = '2026-12-03T18:00:00.000Z';
const APPLY_BEFORE = '2026-12-04T18:00:00.000Z';

/** fields-s7.md §7.2 PENDING body, verbatim (ids/instants made concrete). */
const pending = (): Record<string, unknown> => ({
  id: REVIEW,
  sourceRequestId: SOURCE,
  type: 'SHIPPING_CHARGE',
  status: 'PENDING',
  version: 1,
  createdAt: '2026-12-03T17:31:00.000Z',
  decisionId: REVIEW,
  snapshot: {
    branchName: 'Sucursal Centro',
    reasonCode: 'ORDER_OVER_LIMIT',
    expectedTotalCents: 120000,
    items: [{ productId: PRODUCT, variantId: null, quantity: 2 }],
    destination: { ...place },
  },
  resolution: null,
  applyBefore: null,
});
const approvedResolution = (): Record<string, unknown> => ({
  source: 'REVIEW',
  outcome: 'APPROVED',
  resolvedAt: RESOLVED_AT,
  zoneStatus: 'CARRIER_ONLY',
  quoteId: 'shq_1',
  expiresAt: '2026-12-03T20:00:00.000Z',
  costCents: 30000,
  creditCents: 25000,
  customerChargeCents: 5000,
  currency: 'MXN',
  option: { carrier: 'Alpha', service: 'standard', etaDays: 4 },
  eta: { days: 4, reason: null },
  support: null,
});
const rejectedResolution = (): Record<string, unknown> => ({
  source: 'REVIEW',
  outcome: 'REJECTED',
  resolvedAt: RESOLVED_AT,
});
const resolved = (
  resolution: Record<string, unknown>,
): Record<string, unknown> => ({
  ...pending(),
  status: 'RESOLVED',
  version: 2,
  resolution,
  applyBefore: APPLY_BEFORE,
});
const without = (record: Record<string, unknown>, key: string) => {
  const copy = { ...record };
  delete copy[key];
  return copy;
};

describe('SHIPPING_CHARGE intake detail (§7.0 = §7.1 body)', () => {
  it('accepts the §7.0 detail exactly, keys included', () => {
    expect(normalizeShippingChargeIntake(intake())).toEqual(intake());
  });

  it('accepts a saved-address destination and a nullable/uuid variantId', () => {
    const value = {
      ...intake(),
      items: [
        { productId: PRODUCT, variantId: null, quantity: 1 },
        { productId: PRODUCT, variantId: VARIANT, quantity: 3 },
      ],
      destination: { shippingAddressId: ADDRESS },
    };
    expect(normalizeShippingChargeIntake(value)).toEqual(value);
  });

  it.each(Object.keys(intake()))('rejects a missing %s', (key) => {
    expect(normalizeShippingChargeIntake(without(intake(), key))).toBeNull();
  });

  it('rejects an unknown key (exact body)', () => {
    expect(
      normalizeShippingChargeIntake({ ...intake(), summary: 'x' }),
    ).toBeNull();
  });

  it.each<[string, Record<string, unknown>]>([
    ['type other than SHIPPING_CHARGE', { type: 'DELIVERY_ZONE' }],
    ['non-UUID sourceRequestId', { sourceRequestId: 'abc' }],
    ['non-digit phone', { phone: '55-1234' }],
    ['non-digit phoneCountryCode', { phoneCountryCode: '+52' }],
    ['empty conversationRef', { conversationRef: '' }],
    ['conversationRef over 200 chars', { conversationRef: 'w'.repeat(201) }],
    ['control char in conversationRef', { conversationRef: 'wa:\n1' }],
    ['non-instant lastCustomerMessageAt', { lastCustomerMessageAt: 'ayer' }],
    ['empty items', { items: [] }],
    ['quantity 0', { items: [{ productId: PRODUCT, quantity: 0 }] }],
    ['non-UUID productId', { items: [{ productId: 'p1', quantity: 1 }] }],
    [
      'unknown item key',
      { items: [{ productId: PRODUCT, quantity: 1, priceCents: 1 }] },
    ],
    [
      'repeated product line',
      {
        items: [
          { productId: PRODUCT, quantity: 1 },
          { productId: PRODUCT, variantId: null, quantity: 2 },
        ],
      },
    ],
    [
      'repeated variant line',
      {
        items: [
          { productId: PRODUCT, variantId: VARIANT, quantity: 1 },
          { productId: PRODUCT, variantId: VARIANT, quantity: 2 },
        ],
      },
    ],
    [
      'mixed destination',
      { destination: { ...place, shippingAddressId: ADDRESS } },
    ],
    ['partial place destination', { destination: { zipCode: '64000' } }],
    ['negative expectedTotalCents', { expectedTotalCents: -1 }],
    ['fractional expectedTotalCents', { expectedTotalCents: 1.5 }],
    ['string expectedTotalCents', { expectedTotalCents: '120000' }],
  ])('rejects a %s', (_label, patch) => {
    expect(normalizeShippingChargeIntake({ ...intake(), ...patch })).toBeNull();
  });

  it('rejects non-objects without throwing', () => {
    for (const value of [null, undefined, 'x', 1, [], new Date()])
      expect(normalizeShippingChargeIntake(value)).toBeNull();
  });
});

describe('SHIPPING_CHARGE intake error table (§7.0)', () => {
  it('lists every SHIPPING_CHARGE code with its documented HTTP status', () => {
    expect(SHIPPING_CHARGE_INTAKE_ERRORS).toEqual({
      SHIPPING_CHARGE_REVIEW_NOT_REQUIRED: 422,
      EXPECTED_TOTAL_MISMATCH: 422,
      DELIVERY_ZONE_DENIED: 422,
      PRODUCT_NOT_FOUND: 404,
      VARIANT_NOT_FOUND: 404,
      SHIPPING_ADDRESS_NOT_FOUND: 404,
      CUSTOMER_PHONE_AMBIGUOUS: 409,
      SHIPPING_ADDRESS_INCOMPLETE: 422,
      SHIPPING_ORIGIN_NOT_CONFIGURED: 422,
      PACKAGING_DATA_MISSING: 422,
      NO_SHIPPING_BOX_FITS: 422,
      SHIPPING_QUOTE_UNAVAILABLE: 503,
    });
  });
});

describe('SHIPPING_CHARGE decision (§7.2)', () => {
  it('ACK window is 24 h', () => {
    expect(SHIPPING_CHARGE_ACK_WINDOW_MS).toBe(86_400_000);
  });

  describe('PENDING', () => {
    it('parses the §7.2 body exactly', () => {
      expect(normalizeShippingChargeDecision(pending())).toEqual(pending());
    });

    it('accepts SUPPORT_OVER_LIMIT, a null branchName and a saved destination', () => {
      const value = pending();
      value.snapshot = {
        ...(value.snapshot as object),
        branchName: null,
        reasonCode: 'SUPPORT_OVER_LIMIT',
        destination: { shippingAddressId: ADDRESS },
      };
      expect(normalizeShippingChargeDecision(value)).toEqual(value);
    });

    it.each<[string, Record<string, unknown>]>([
      ['version 2', { version: 2 }],
      ['a non-null resolution', { resolution: rejectedResolution() }],
      ['a non-null applyBefore', { applyBefore: APPLY_BEFORE }],
      ['a decisionId other than id', { decisionId: SOURCE }],
      ['type DELIVERY_ZONE', { type: 'DELIVERY_ZONE' }],
      ['an unknown status', { status: 'OPEN' }],
      ['an unknown top-level key', { phone: '5512345678' }],
      ['a non-UUID id', { id: 'x', decisionId: 'x' }],
      ['a bad createdAt', { createdAt: 'hoy' }],
    ])('rejects %s', (_label, patch) => {
      expect(
        normalizeShippingChargeDecision({ ...pending(), ...patch }),
      ).toBeNull();
    });

    it.each(Object.keys(pending()))('rejects a missing %s', (key) => {
      expect(
        normalizeShippingChargeDecision(without(pending(), key)),
      ).toBeNull();
    });

    it.each<[string, Record<string, unknown>]>([
      ['an unknown reasonCode', { reasonCode: 'OTHER' }],
      ['an unknown snapshot key', { phone: '5512345678' }],
      [
        'an item without variantId',
        { items: [{ productId: PRODUCT, quantity: 2 }] },
      ],
      ['empty items', { items: [] }],
      ['a negative expectedTotalCents', { expectedTotalCents: -5 }],
    ])('rejects a snapshot with %s', (_label, patch) => {
      const value = pending();
      value.snapshot = { ...(value.snapshot as object), ...patch };
      expect(normalizeShippingChargeDecision(value)).toBeNull();
    });
  });

  describe('RESOLVED APPROVED', () => {
    it('parses the §7.2 CARRIER_ONLY approval exactly', () => {
      const value = resolved(approvedResolution());
      expect(normalizeShippingChargeDecision(value)).toEqual(value);
    });

    it.each(['FREE', 'SURCHARGE'])(
      'parses a %s approval with a null option',
      (zoneStatus) => {
        const value = resolved({
          ...approvedResolution(),
          zoneStatus,
          option: null,
        });
        expect(normalizeShippingChargeDecision(value)).toEqual(value);
      },
    );

    it.each<[string, Record<string, unknown>]>([
      ['CARRIER_ONLY without option', { option: null }],
      [
        'FREE with an option',
        {
          zoneStatus: 'FREE',
          option: { carrier: 'A', service: 's', etaDays: 1 },
        },
      ],
      ['zoneStatus PENDING', { zoneStatus: 'PENDING', option: null }],
      ['zoneStatus DENIED', { zoneStatus: 'DENIED', option: null }],
      ['a non-null support', { support: { policy: 'PER_UNIT', label: 'x' } }],
      ['source VALIDATION', { source: 'VALIDATION' }],
      ['an unknown outcome', { outcome: 'PARTIAL' }],
      ['currency USD', { currency: 'USD' }],
      ['an empty quoteId', { quoteId: '' }],
      ['a null quoteId', { quoteId: null }],
      ['a non-canonical expiresAt', { expiresAt: '2026-12-03T20:00:00Z' }],
      ['negative costCents', { costCents: -1 }],
      ['fractional customerChargeCents', { customerChargeCents: 1.5 }],
      ['an unknown eta reason', { eta: { days: 4, reason: 'LATE' } }],
      [
        'an unknown option key',
        { option: { carrier: 'A', service: 's', etaDays: 1, x: 1 } },
      ],
      ['an unknown resolution key', { reviewer: 'Ana' }],
      ['a review key', { review: null }],
    ])('rejects %s', (_label, patch) => {
      expect(
        normalizeShippingChargeDecision(
          resolved({ ...approvedResolution(), ...patch }),
        ),
      ).toBeNull();
    });

    it.each(Object.keys(approvedResolution()))(
      'rejects an approval missing %s',
      (key) => {
        expect(
          normalizeShippingChargeDecision(
            resolved(without(approvedResolution(), key)),
          ),
        ).toBeNull();
      },
    );

    it('rejects applyBefore other than resolvedAt + 24 h', () => {
      expect(
        normalizeShippingChargeDecision({
          ...resolved(approvedResolution()),
          applyBefore: '2026-12-04T17:59:59.999Z',
        }),
      ).toBeNull();
    });

    it('rejects version 1 or a null applyBefore', () => {
      expect(
        normalizeShippingChargeDecision({
          ...resolved(approvedResolution()),
          version: 1,
        }),
      ).toBeNull();
      expect(
        normalizeShippingChargeDecision({
          ...resolved(approvedResolution()),
          applyBefore: null,
        }),
      ).toBeNull();
    });
  });

  describe('RESOLVED REJECTED', () => {
    it('parses the three-key rejection exactly', () => {
      const value = resolved(rejectedResolution());
      expect(normalizeShippingChargeDecision(value)).toEqual(value);
    });

    it.each([
      ['quoteId', 'shq_1'],
      ['costCents', 0],
      ['customerChargeCents', 0],
      ['currency', 'MXN'],
      ['zoneStatus', 'FREE'],
      ['support', null],
    ])('rejects a rejection carrying %s', (key, value) => {
      expect(
        normalizeShippingChargeDecision(
          resolved({ ...rejectedResolution(), [key]: value }),
        ),
      ).toBeNull();
    });

    it('rejects a null resolution on RESOLVED', () => {
      expect(
        normalizeShippingChargeDecision({
          ...resolved(rejectedResolution()),
          resolution: null,
        }),
      ).toBeNull();
    });
  });

  it('rejects non-objects without throwing', () => {
    for (const value of [null, undefined, 'x', 1, [], new Map()])
      expect(normalizeShippingChargeDecision(value)).toBeNull();
  });
});

describe('toApprovedShippingQuote (APPROVED → phase-1 quote shape)', () => {
  const approval = (patch: Record<string, unknown> = {}) => {
    const parsed = normalizeShippingChargeDecision(
      resolved({ ...approvedResolution(), ...patch }),
    );
    if (
      parsed?.status !== 'RESOLVED' ||
      parsed.resolution.outcome !== 'APPROVED'
    )
      throw new Error('fixture did not parse as APPROVED');
    const resolution: ShippingChargeApprovedResolution = parsed.resolution;
    return resolution;
  };

  it('yields a deliverable quote that the phase-1 parser accepts unchanged', () => {
    const quote = toApprovedShippingQuote(approval());
    expect(quote).toEqual({
      quoteId: 'shq_1',
      expiresAt: '2026-12-03T20:00:00.000Z',
      zoneStatus: 'CARRIER_ONLY',
      option: { carrier: 'Alpha', service: 'standard', etaDays: 4 },
      costCents: 30000,
      creditCents: 25000,
      customerChargeCents: 5000,
      currency: 'MXN',
      eta: { days: 4, reason: null },
      review: null,
      support: null,
    });
    expect(normalizeShippingQuoteResponse(quote)).toEqual(quote);
    expect(isShippingQuoteReview(quote!)).toBe(false);
  });

  it('keeps a FREE approval (null option, zero charge) deliverable', () => {
    const quote = toApprovedShippingQuote(
      approval({ zoneStatus: 'FREE', option: null, customerChargeCents: 0 }),
    );
    expect(quote).toMatchObject({ zoneStatus: 'FREE', option: null });
    expect(normalizeShippingQuoteResponse(quote)).toEqual(quote);
  });
});
