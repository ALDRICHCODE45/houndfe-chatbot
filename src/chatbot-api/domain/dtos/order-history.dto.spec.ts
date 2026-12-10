import {
  dropInvalidHistoryFulfillmentModes,
  parseOrderHistoryResponse,
} from './sales.dto';

/** Real `GET /chatbot-api/customers/by-phone/:phone/orders` entry (§4.4.9). */
const order = () => ({
  saleId: '5c1a0e4e-1b7b-4c55-9a3f-0f3a1c2b9d10',
  folio: 'B-0042',
  confirmedAt: '2026-10-20T18:00:00.000Z',
  channel: 'ONLINE',
  deliveryStatus: 'DELIVERED',
  paymentStatus: 'PAID',
  totalCents: 259700,
  paidCents: 259700,
  debtCents: 0,
  items: [
    {
      productId: '0b6f2c0e-6a8e-4f7e-9f3a-2d1f6b9c4e11',
      variantId: null,
      productName: 'Croquetas Adulto 18 kg',
      variantName: null,
      quantity: 1,
      unitPriceCents: 159900,
    },
    {
      productId: '1c7f3d1f-7b9f-4a8f-8a4b-3e2a7c0d5f22',
      variantId: '2d8a4e2a-8caa-4b9a-9b5c-4f3b8d1e6a33',
      productName: 'Croquetas Mini',
      variantName: '2 kg',
      quantity: 2,
      unitPriceCents: 49900,
    },
  ],
  payments: [{ method: 'TRANSFER', amountCents: 259700, reference: 'R-1' }],
  shippingAddress: { street: 'Av. Coyoacán', zipCode: '03100' },
});
type Order = ReturnType<typeof order>;
const withItem = (body: Order, patch: Record<string, unknown>) => ({
  ...body,
  items: [{ ...body.items[0], ...patch }],
});

describe('parseOrderHistoryResponse', () => {
  it('parses a real-shaped history', () => {
    expect(parseOrderHistoryResponse([order()])).toEqual({
      value: [order()],
      unknownKeys: [],
    });
  });

  it('parses the empty history of an unknown customer', () => {
    expect(parseOrderHistoryResponse([])).toEqual({
      value: [],
      unknownKeys: [],
    });
  });

  it('accepts nullable folio, confirmedAt, paymentStatus and shippingAddress', () => {
    const body = {
      ...order(),
      folio: null,
      confirmedAt: null,
      paymentStatus: null,
      shippingAddress: null,
    };
    expect(parseOrderHistoryResponse([body])?.value).toEqual([body]);
  });

  it('strips unknown keys and reports their paths', () => {
    const parsed = parseOrderHistoryResponse([
      { ...withItem(order(), { sku: 'X-1' }), branchId: 'b-1' },
    ]);
    expect(parsed?.value).toEqual([withItem(order(), {})]);
    expect(parsed?.unknownKeys.sort()).toEqual(
      ['[].branchId', '[].items[].sku'].sort(),
    );
  });

  it.each([
    ['not an array', { orders: [] }],
    ['missing items', [{ ...order(), items: undefined }]],
    ['zero quantity', [withItem(order(), { quantity: 0 })]],
    ['fractional quantity', [withItem(order(), { quantity: 1.5 })]],
    ['negative unit price', [withItem(order(), { unitPriceCents: -1 })]],
    ['empty productId', [withItem(order(), { productId: '' })]],
    ['numeric folio', [{ ...order(), folio: 42 }]],
    ['string total', [{ ...order(), totalCents: '2597.00' }]],
    ['missing payments', [{ ...order(), payments: undefined }]],
  ])('rejects %s', (_label, body) => {
    expect(parseOrderHistoryResponse(body)).toBeNull();
  });
});

describe('parseOrderHistoryResponse: payment reminders (audit S25a, additive)', () => {
  it.each(['PENDING', 'RECEIPT_PENDING', 'PARTIALLY_PAID', 'PAID', 'CANCELED'])(
    'reads paymentState %s and paymentDueAt when present',
    (paymentState) => {
      const body = {
        ...order(),
        paymentDueAt: '2026-12-10T18:30:00.000Z',
        paymentState,
      };
      const parsed = parseOrderHistoryResponse([body]);
      expect(parsed?.value).toEqual([body]);
      expect(parsed?.unknownKeys).toEqual([]);
    },
  );

  it('a null paymentDueAt is kept as null', () => {
    const body = { ...order(), paymentDueAt: null, paymentState: 'PENDING' };
    expect(parseOrderHistoryResponse([body])?.value).toEqual([body]);
  });

  it('absent fields keep today’s shape (no keys added)', () => {
    const [row] = parseOrderHistoryResponse([order()])!.value;
    expect('paymentState' in row).toBe(false);
    expect('paymentDueAt' in row).toBe(false);
  });

  it('an unknown paymentState or a malformed paymentDueAt never breaks the history', () => {
    const parsed = parseOrderHistoryResponse([
      { ...order(), paymentState: 'REFUNDED', paymentDueAt: 42 },
    ]);
    expect(parsed).not.toBeNull();
    expect(parsed?.value[0].paymentState).toBeUndefined();
    expect(parsed?.value[0].paymentDueAt).toBeUndefined();
  });
});

describe('parseOrderHistoryResponse: fulfillmentMode (natural-language T16, additive)', () => {
  it.each(['DELIVERY', 'PICKUP'] as const)(
    'reads fulfillmentMode %s',
    (fulfillmentMode) => {
      const body = { ...order(), fulfillmentMode };
      const parsed = parseOrderHistoryResponse([body]);
      expect(parsed?.value).toEqual([body]);
      expect(parsed?.unknownKeys).toEqual([]);
    },
  );

  it('a null fulfillmentMode is kept as null', () => {
    const body = { ...order(), fulfillmentMode: null };
    expect(parseOrderHistoryResponse([body])?.value).toEqual([body]);
  });

  it('absent keeps today’s shape (no key added)', () => {
    const [row] = parseOrderHistoryResponse([order()])!.value;
    expect('fulfillmentMode' in row).toBe(false);
  });

  it.each([['SHIPPING'], ['pickup'], [42], [{}]])(
    'an unknown fulfillmentMode %j reads as unknown and never drops the order',
    (fulfillmentMode) => {
      const parsed = parseOrderHistoryResponse([
        { ...order(), fulfillmentMode },
        { ...order(), saleId: 's-2', fulfillmentMode: 'PICKUP' },
      ]);
      expect(parsed?.value).toHaveLength(2);
      expect('fulfillmentMode' in parsed!.value[0]).toBe(false);
      expect(parsed?.value[1].fulfillmentMode).toBe('PICKUP');
    },
  );
});

describe('dropInvalidHistoryFulfillmentModes (natural-language T16)', () => {
  it('removes only invalid values and counts them; valid, null and absent untouched', () => {
    const body = [
      { ...order(), fulfillmentMode: 'SHIPPING' },
      { ...order(), fulfillmentMode: 'DELIVERY' },
      { ...order(), fulfillmentMode: null },
      order(),
    ];
    const { body: next, dropped } = dropInvalidHistoryFulfillmentModes(body);
    expect(dropped).toBe(1);
    expect(next).toEqual([order(), body[1], body[2], body[3]]);
  });

  it('returns the same body when nothing is invalid or the shape is not an array', () => {
    const body = [order()];
    expect(dropInvalidHistoryFulfillmentModes(body)).toEqual({
      body,
      dropped: 0,
    });
    const odd = { orders: [] };
    expect(dropInvalidHistoryFulfillmentModes(odd).body).toBe(odd);
  });
});

describe('parseOrderHistoryResponse: cancel v2 fields (natural-language T19b, additive)', () => {
  it('keeps cancellable, cancelBlockReason and pendingCancellation', () => {
    const body = [
      {
        ...order(),
        cancellable: false,
        cancelBlockReason: 'SHIPPED',
        pendingCancellation: null,
      },
      {
        ...order(),
        saleId: 'other-sale',
        cancellable: true,
        cancelBlockReason: null,
        pendingCancellation: {
          requestId: 'req-1',
          folio: 'S-000241',
          requestedAt: '2026-12-10T18:02:11.000Z',
        },
      },
    ];
    const read = parseOrderHistoryResponse(body);
    expect(read?.value[0]).toMatchObject({
      cancellable: false,
      cancelBlockReason: 'SHIPPED',
      pendingCancellation: null,
    });
    expect(read?.value[1]).toMatchObject({
      cancellable: true,
      cancelBlockReason: null,
      pendingCancellation: {
        requestId: 'req-1',
        folio: 'S-000241',
        requestedAt: '2026-12-10T18:02:11.000Z',
      },
    });
  });

  it('every block reason of the contract parses (T1 + T2)', () => {
    for (const reason of [
      'SHIPPED',
      'DELIVERED',
      'SHIPMENT_ACTIVE',
      'CANCELED',
      'NOT_CONFIRMED',
      'CANCEL_PENDING_APPROVAL',
    ])
      expect(
        parseOrderHistoryResponse([
          { ...order(), cancellable: false, cancelBlockReason: reason },
        ])?.value[0].cancelBlockReason,
      ).toBe(reason);
  });

  it('absent keeps today’s shape (no keys added)', () => {
    const value = parseOrderHistoryResponse([order()])?.value[0];
    expect(value).toEqual(order());
    expect(value).not.toHaveProperty('cancellable');
    expect(value).not.toHaveProperty('cancelBlockReason');
    expect(value).not.toHaveProperty('pendingCancellation');
  });

  it('malformed values read as absent and never break the history', () => {
    const value = parseOrderHistoryResponse([
      {
        ...order(),
        cancellable: 'yes',
        cancelBlockReason: 'LOST_IN_SPACE',
        pendingCancellation: { folio: 'S-1' },
      },
    ])?.value[0];
    expect(value).toBeDefined();
    expect(value).not.toHaveProperty('cancellable');
    expect(value).not.toHaveProperty('cancelBlockReason');
    expect(value).not.toHaveProperty('pendingCancellation');
  });

  it('a pending cancellation with extra or missing optional members is tolerated', () => {
    const value = parseOrderHistoryResponse([
      {
        ...order(),
        pendingCancellation: { requestId: 'req-2', extra: 1 },
      },
    ])?.value[0];
    expect(value?.pendingCancellation).toEqual({
      requestId: 'req-2',
      folio: null,
      requestedAt: null,
    });
  });
});
