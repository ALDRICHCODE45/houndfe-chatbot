import {
  backorderCheckoutFailure,
  checkoutErrorMismatches,
  CheckoutIdempotencyKeySchema,
  CreateCheckoutInputSchema,
  normalizeCheckoutResponse,
  normalizeCheckoutStatus,
} from './checkout.dto';
import { ChatbotApiError } from '../errors';

const id = '11111111-1111-4111-8111-111111111111';
export const checkoutInput = {
  phoneCountryCode: '52',
  phone: '5512345678',
  customer: { mode: 'createIfAbsent' as const, firstName: 'Ana' },
  deliveryAddress: { mode: 'newSaved' as const, address: { street: 'Centro' } },
  sale: {
    cashierUserId: id,
    items: [
      {
        productId: id,
        productName: 'Food',
        quantity: 1,
        unitPriceCents: 60000,
      },
    ],
    expectedTotalCents: 61000,
    shipping: { quoteId: 'quote-1' },
  },
};
export const checkoutResponse = {
  status: 'created',
  customer: {
    resolution: 'created',
    customerId: id,
    firstName: 'Ana',
    lastName: null,
  },
  address: { resolution: 'created', id, version: '2026-06-22T00:00:00.000Z' },
  sale: {
    saleId: id,
    folio: null,
    paymentStatus: 'CREDIT',
    channel: 'ONLINE',
    deliveryStatus: 'PENDING',
    totalCents: 61000,
    discountCents: 0,
    subtotalCents: 60000,
    shippingChargeCents: 1000,
    fulfillmentMode: 'DELIVERY',
    paidCents: 0,
    debtCents: 61000,
    confirmedAt: '2026-06-22T00:00:00.000Z',
  },
};

describe('atomic checkout DTO', () => {
  it('accepts existingUpdated with exact version and the updated receipt', () => {
    const deliveryAddress = {
      mode: 'existingUpdated',
      addressId: id,
      expectedVersion: checkoutResponse.address.version,
      address: { street: 'Centro', zipCode: '55635' },
    };
    expect(
      CreateCheckoutInputSchema.safeParse({ ...checkoutInput, deliveryAddress })
        .success,
    ).toBe(true);
    const response = {
      ...checkoutResponse,
      address: { ...checkoutResponse.address, resolution: 'updated' },
    };
    expect(normalizeCheckoutResponse(response)?.address?.resolution).toBe(
      'updated',
    );
    expect(
      normalizeCheckoutStatus({ status: 'succeeded', checkout: response })
        ?.status,
    ).toBe('succeeded');
    for (const patch of [
      { expectedVersion: 'bad' },
      { addressId: 'bad' },
      { address: { zipCode: '55635' } },
      { address: { street: 'Centro', latitude: 19 } },
    ]) {
      expect(
        CreateCheckoutInputSchema.safeParse({
          ...checkoutInput,
          deliveryAddress: { ...deliveryAddress, ...patch },
        }).success,
      ).toBe(false);
    }
  });
  it('S1 trims header and shipping identifiers', () => {
    expect(CheckoutIdempotencyKeySchema.parse(' key ')).toBe('key');
    const parsed = CreateCheckoutInputSchema.parse({
      ...checkoutInput,
      sale: {
        ...checkoutInput.sale,
        shipping: { quoteId: ' quote ' },
      },
    });
    expect(parsed.sale.shipping).toEqual({ quoteId: 'quote' });
  });
  it.each([
    { quoteId: 'q', chargeCents: 1000 },
    { quoteId: 'q', approvalId: 'a' },
    { chargeCents: 1000, approvalId: 'a' },
    { mode: 'pickup', quoteId: 'q' },
    { mode: 'delivery' },
    {},
  ])('S2 rejects shipping %j', (shipping) => {
    expect(
      CreateCheckoutInputSchema.safeParse({
        ...checkoutInput,
        sale: { ...checkoutInput.sale, shipping },
      }).success,
    ).toBe(false);
  });
  it('S4 accepts store pickup', () => {
    const { deliveryAddress, ...rest } = checkoutInput;
    const pickup = {
      ...rest,
      sale: { ...checkoutInput.sale, shipping: { mode: 'pickup' } },
    };
    expect(CreateCheckoutInputSchema.parse(pickup)).toEqual(pickup);
    // Pickup with an address is a mixed shape (400 INVALID_CHECKOUT_REQUEST).
    expect(
      CreateCheckoutInputSchema.safeParse({ ...pickup, deliveryAddress })
        .success,
    ).toBe(false);
  });
  it.each([undefined, -1, 1.5, 2147483648])(
    'S1 rejects total %s',
    (expectedTotalCents) => {
      expect(
        CreateCheckoutInputSchema.safeParse({
          ...checkoutInput,
          sale: { ...checkoutInput.sale, expectedTotalCents },
        }).success,
      ).toBe(false);
    },
  );
  it('S1 caps and rejects blank quoteId', () => {
    for (const quoteId of [' ', 'x'.repeat(201), null]) {
      expect(
        CreateCheckoutInputSchema.safeParse({
          ...checkoutInput,
          sale: { ...checkoutInput.sale, shipping: { quoteId } },
        }).success,
      ).toBe(false);
    }
  });
  it('S1 restricts both resolution vocabularies', () => {
    expect(
      normalizeCheckoutResponse({
        ...checkoutResponse,
        customer: { ...checkoutResponse.customer, resolution: 'unknown' },
      }),
    ).toBeNull();
    expect(
      normalizeCheckoutResponse({
        ...checkoutResponse,
        address: { ...checkoutResponse.address, resolution: 'unknown' },
      }),
    ).toBeNull();
  });
  it('accepts both strict modes and zero total without shipping', () => {
    expect(CreateCheckoutInputSchema.parse(checkoutInput)).toEqual(
      checkoutInput,
    );
    expect(
      CreateCheckoutInputSchema.safeParse({
        ...checkoutInput,
        customer: { mode: 'existing', customerId: id },
        deliveryAddress: {
          mode: 'existing',
          addressId: id,
          expectedVersion: checkoutResponse.address.version,
        },
        sale: {
          ...checkoutInput.sale,
          shipping: undefined,
          expectedTotalCents: 0,
        },
      }).success,
    ).toBe(true);
  });
  it.each([
    { ...checkoutInput, extra: true },
    {
      ...checkoutInput,
      customer: { ...checkoutInput.customer, customerId: id },
    },
    {
      ...checkoutInput,
      deliveryAddress: { ...checkoutInput.deliveryAddress, addressId: id },
    },
    {
      ...checkoutInput,
      sale: {
        ...checkoutInput.sale,
        shipping: { ...checkoutInput.sale.shipping, extra: true },
      },
    },
    { ...checkoutInput, phone: '+52' },
    {
      ...checkoutInput,
      deliveryAddress: {
        mode: 'newSaved',
        address: { street: 'Centro', extra: true },
      },
    },
  ])('rejects invalid or mixed fields %#', (input) => {
    expect(CreateCheckoutInputSchema.safeParse(input).success).toBe(false);
  });
  it('requires the delivery freight and discount fields', () => {
    for (const key of ['discountCents', 'shippingChargeCents']) {
      const sale = { ...checkoutResponse.sale };
      Reflect.deleteProperty(sale, key);
      expect(
        normalizeCheckoutResponse({ ...checkoutResponse, sale }),
      ).toBeNull();
    }
  });
  it.each([
    null,
    {},
    { ...checkoutResponse, status: 'succeeded' },
    {
      ...checkoutResponse,
      sale: { ...checkoutResponse.sale, totalCents: '61000' },
    },
    {
      ...checkoutResponse,
      address: { ...checkoutResponse.address, version: 'bad' },
    },
  ])('fails closed on malformed receipt %#', (body) => {
    expect(normalizeCheckoutResponse(body)).toBeNull();
  });
  it('requires status and checkout to agree', () => {
    expect(
      normalizeCheckoutStatus({
        status: 'succeeded',
        checkout: checkoutResponse,
      })?.status,
    ).toBe('succeeded');
    expect(
      normalizeCheckoutStatus({ status: 'not_observed', checkout: null }),
    ).toEqual({ status: 'not_observed', checkout: null });
    expect(
      normalizeCheckoutStatus({ status: 'succeeded', checkout: null }),
    ).toBeNull();
    expect(
      normalizeCheckoutStatus({
        status: 'not_observed',
        checkout: checkoutResponse,
      }),
    ).toBeNull();
  });
});

/** docs/contracts/checkout-shipping.md examples; "…" ids replaced by UUIDs. */
export const contractDelivery201 = {
  status: 'created',
  customer: {
    resolution: 'existing',
    customerId: 'c0a1c0a1-0000-4000-8000-000000000001',
    firstName: 'Ana',
    lastName: null,
  },
  address: {
    resolution: 'created',
    id: 'd4e5d4e5-0000-4000-8000-000000000002',
    version: '2026-11-06T18:01:02.345Z',
  },
  sale: {
    saleId: '1e061e06-0000-4000-8000-000000000003',
    folio: 'A-202611-000001',
    paymentStatus: 'CREDIT',
    channel: 'ONLINE',
    deliveryStatus: 'PENDING',
    totalCents: 78000,
    discountCents: 0,
    subtotalCents: 60000,
    shippingChargeCents: 18000,
    fulfillmentMode: 'DELIVERY',
    paidCents: 0,
    debtCents: 78000,
    confirmedAt: '2026-11-06T18:01:02.400Z',
  },
};
export const contractPickup201 = {
  status: 'created',
  customer: {
    resolution: 'created',
    customerId: '77b077b0-0000-4000-8000-000000000004',
    firstName: 'Luis',
    lastName: null,
  },
  address: null,
  sale: {
    saleId: '9c219c21-0000-4000-8000-000000000005',
    folio: 'A-202611-000002',
    paymentStatus: 'CREDIT',
    channel: 'ONLINE',
    deliveryStatus: 'PENDING',
    totalCents: 60000,
    discountCents: 0,
    fulfillmentMode: 'PICKUP',
    paidCents: 0,
    debtCents: 60000,
    confirmedAt: '2026-11-06T18:05:00.000Z',
  },
  pickupLocation: {
    name: 'Sucursal Centro',
    address: {
      addressLine1: 'Av. Juárez 123',
      addressLine2: null,
      neighborhood: 'Centro',
      municipality: 'Cuauhtémoc',
      state: 'Ciudad de México',
      postalCode: '06000',
      formatted:
        'Av. Juárez 123, Centro, Cuauhtémoc, Ciudad de México, C.P. 06000',
    },
    hours: {
      timeZone: 'America/Mexico_City',
      days: [
        ['MONDAY', 'Lunes'],
        ['TUESDAY', 'Martes'],
        ['WEDNESDAY', 'Miércoles'],
        ['THURSDAY', 'Jueves'],
        ['FRIDAY', 'Viernes'],
        ['SATURDAY', 'Sábado'],
      ]
        .map(([day, label]) => ({
          day,
          label,
          closed: false,
          ranges: [{ open: '09:00', close: '18:00' }],
        }))
        .concat([
          { day: 'SUNDAY', label: 'Domingo', closed: true, ranges: [] },
        ]),
      summary: 'Lunes a sábado: 09:00–18:00. Domingo: cerrado.',
    },
  },
};

describe('checkout shipping contract (C1)', () => {
  it('parses the delivery 201 exactly', () => {
    expect(normalizeCheckoutResponse(contractDelivery201)).toEqual(
      contractDelivery201,
    );
  });
  it('parses the pickup 201 exactly, also through /checkouts/status', () => {
    expect(normalizeCheckoutResponse(contractPickup201)).toEqual(
      contractPickup201,
    );
    expect(
      normalizeCheckoutStatus({
        status: 'succeeded',
        checkout: contractPickup201,
      }),
    ).toEqual({ status: 'succeeded', checkout: contractPickup201 });
  });
  it('accepts a formatted-only pickup address and null address/hours', () => {
    const formattedOnly = {
      ...contractPickup201,
      pickupLocation: {
        name: 'Sucursal Centro',
        address: {
          addressLine1: null,
          addressLine2: null,
          neighborhood: null,
          municipality: null,
          state: null,
          postalCode: null,
          formatted: 'Av. Juárez 123, Centro',
        },
        hours: null,
      },
    };
    expect(normalizeCheckoutResponse(formattedOnly)).toEqual(formattedOnly);
    const bare = {
      ...contractPickup201,
      pickupLocation: { name: 'Sucursal Centro', address: null, hours: null },
    };
    expect(normalizeCheckoutResponse(bare)).toEqual(bare);
  });
  it('accepts the additive pickupLocation.location (branch contract): coordinates or null; absent on older replays', () => {
    const pinned = {
      ...contractPickup201,
      pickupLocation: {
        ...contractPickup201.pickupLocation,
        location: { latitude: 19.4326, longitude: -99.1332 },
      },
    };
    expect(normalizeCheckoutResponse(pinned)).toEqual(pinned);
    expect(
      normalizeCheckoutStatus({ status: 'succeeded', checkout: pinned }),
    ).toEqual({ status: 'succeeded', checkout: pinned });
    const unpinned = {
      ...contractPickup201,
      pickupLocation: { ...contractPickup201.pickupLocation, location: null },
    };
    expect(normalizeCheckoutResponse(unpinned)).toEqual(unpinned);
    for (const location of [
      { latitude: 91, longitude: 0 },
      { latitude: 0, longitude: -181 },
      { latitude: 19.4 },
      { latitude: 19.4, longitude: -99.1, extra: 1 },
      { latitude: '19.4', longitude: '-99.1' },
    ])
      expect(
        normalizeCheckoutResponse({
          ...contractPickup201,
          pickupLocation: { ...contractPickup201.pickupLocation, location },
        }),
      ).toBeNull();
  });
  it('pickup request: existing and new customer without deliveryAddress', () => {
    const items = [
      {
        productId: id,
        productName: 'Croquetas',
        quantity: 1,
        unitPriceCents: 60000,
      },
    ];
    const sale = {
      cashierUserId: id,
      items,
      expectedTotalCents: 60000,
      shipping: { mode: 'pickup' },
    };
    const created = {
      phoneCountryCode: '52',
      phone: '5511112222',
      customer: { mode: 'createIfAbsent', firstName: 'Luis' },
      sale,
    };
    expect(CreateCheckoutInputSchema.parse(created)).toEqual(created);
    const existing = {
      ...created,
      customer: { mode: 'existing', customerId: id },
    };
    expect(CreateCheckoutInputSchema.parse(existing)).toEqual(existing);
    // Delivery still needs an address.
    expect(
      CreateCheckoutInputSchema.safeParse({
        ...created,
        sale: { ...sale, shipping: { quoteId: 'q' } },
      }).success,
    ).toBe(false);
  });
  it.each([
    [
      'delivery without subtotal',
      {
        ...contractDelivery201,
        sale: { ...contractDelivery201.sale, subtotalCents: undefined },
      },
    ],
    [
      'delivery with pickup mode',
      {
        ...contractDelivery201,
        sale: { ...contractDelivery201.sale, fulfillmentMode: 'PICKUP' },
      },
    ],
    [
      'delivery with pickupLocation',
      {
        ...contractDelivery201,
        pickupLocation: contractPickup201.pickupLocation,
      },
    ],
    ['delivery without address', { ...contractDelivery201, address: null }],
    [
      'pickup with shipping charge',
      {
        ...contractPickup201,
        sale: { ...contractPickup201.sale, shippingChargeCents: 0 },
      },
    ],
    [
      'pickup with an address',
      { ...contractPickup201, address: contractDelivery201.address },
    ],
    [
      'pickup sale extra key',
      { ...contractPickup201, sale: { ...contractPickup201.sale, extra: 1 } },
    ],
    [
      'pickupLocation extra key',
      {
        ...contractPickup201,
        pickupLocation: { ...contractPickup201.pickupLocation, phone: 'x' },
      },
    ],
    [
      'no fulfillmentMode',
      {
        ...contractDelivery201,
        sale: { ...contractDelivery201.sale, fulfillmentMode: undefined },
      },
    ],
  ])('fails closed: %s', (_name, body) => {
    expect(
      normalizeCheckoutResponse(JSON.parse(JSON.stringify(body))),
    ).toBeNull();
  });
  it('reads mismatches from an error body', () => {
    expect(
      checkoutErrorMismatches({
        statusCode: 409,
        error: 'SHIPPING_QUOTE_MISMATCH',
        message: 'SHIPPING_QUOTE_MISMATCH',
        mismatches: ['LINES', 'DESTINATION'],
      }),
    ).toEqual(['LINES', 'DESTINATION']);
    expect(checkoutErrorMismatches({ statusCode: 409 })).toEqual([]);
    expect(checkoutErrorMismatches(null)).toEqual([]);
  });
});

describe('checkout status recovery (R3-strict-receipt)', () => {
  // A 201 with an unexpected key is an uncertain outcome; the status read
  // embeds the same strict body, so recovery must still find our sale.
  it('recovers our sale from a succeeded status with an unexpected key', () => {
    const body = {
      status: 'succeeded',
      checkout: {
        ...contractPickup201,
        sale: { ...contractPickup201.sale, extra: 1 },
        newField: true,
      },
    };
    expect(normalizeCheckoutStatus(body)).toEqual({
      status: 'succeeded_unverified',
      checkout: {
        sale: {
          saleId: contractPickup201.sale.saleId,
          folio: contractPickup201.sale.folio,
          totalCents: contractPickup201.sale.totalCents,
          // T19j (B1): the valid payment facts are kept too.
          paymentStatus: contractPickup201.sale.paymentStatus,
          paidCents: contractPickup201.sale.paidCents,
          debtCents: contractPickup201.sale.debtCents,
        },
      },
    });
  });

  it('keeps the exact contract body as succeeded', () => {
    expect(
      normalizeCheckoutStatus({
        status: 'succeeded',
        checkout: contractDelivery201,
      })?.status,
    ).toBe('succeeded');
  });

  it.each([
    ['no sale', { status: 'succeeded', checkout: { status: 'created' } }],
    [
      'an invalid sale id',
      {
        status: 'succeeded',
        checkout: {
          sale: { ...contractPickup201.sale, saleId: 'x', extra: 1 },
        },
      },
    ],
    [
      'an invalid total',
      {
        status: 'succeeded',
        checkout: {
          sale: { ...contractPickup201.sale, totalCents: -1, extra: 1 },
        },
      },
    ],
    ['not_observed with a key', { status: 'not_observed', checkout: {} }],
  ])('still fails closed with %s', (_name, body) => {
    expect(normalizeCheckoutStatus(body)).toBeNull();
  });
});

describe('restock backorder checkout line (backorderId)', () => {
  const withLine = (line: Record<string, unknown>) => ({
    ...checkoutInput,
    sale: {
      ...checkoutInput.sale,
      items: [{ ...checkoutInput.sale.items[0], ...line }],
    },
  });
  it('accepts an optional backorderId uuid, null or absent', () => {
    expect(
      CreateCheckoutInputSchema.safeParse(withLine({ backorderId: id }))
        .success,
    ).toBe(true);
    expect(
      CreateCheckoutInputSchema.safeParse(withLine({ backorderId: null }))
        .success,
    ).toBe(true);
    expect(CreateCheckoutInputSchema.safeParse(checkoutInput).success).toBe(
      true,
    );
  });
  it('still rejects a non-uuid backorderId and unknown line keys', () => {
    expect(
      CreateCheckoutInputSchema.safeParse(withLine({ backorderId: 'nope' }))
        .success,
    ).toBe(false);
    expect(
      CreateCheckoutInputSchema.safeParse(withLine({ extra: 1 })).success,
    ).toBe(false);
  });
});

describe('backorderCheckoutFailure (contract T3 error table)', () => {
  const failure = (
    statusCode: number | null,
    errorCode: string | null,
    body?: unknown,
  ) =>
    backorderCheckoutFailure(
      new ChatbotApiError('x', statusCode, body, errorCode),
    );

  it.each([
    [404, 'BACKORDER_NOT_FOUND'],
    [409, 'BACKORDER_RESERVATION_EXPIRED'],
    [409, 'BACKORDER_RESERVATION_LOST'],
    [409, 'BACKORDER_RESERVATION_UNAVAILABLE'],
    [400, 'INVALID_CHECKOUT_REQUEST'],
    [503, 'BACKORDER_CHECKOUT_UNAVAILABLE'],
  ])('maps %s %s', (status, code) => {
    expect(failure(status, code, { statusCode: status })).toEqual({
      code,
      status,
    });
  });
  it('carries the status of BACKORDER_NOT_RESERVED', () => {
    expect(
      failure(409, 'BACKORDER_NOT_RESERVED', {
        statusCode: 409,
        error: 'BACKORDER_NOT_RESERVED',
        status: 'CONFIRMED',
      }),
    ).toEqual({
      code: 'BACKORDER_NOT_RESERVED',
      status: 409,
      backorderStatus: 'CONFIRMED',
    });
    expect(failure(409, 'BACKORDER_NOT_RESERVED', {})).toEqual({
      code: 'BACKORDER_NOT_RESERVED',
      status: 409,
      backorderStatus: null,
    });
  });
  it('carries the field of BACKORDER_MISMATCH', () => {
    expect(failure(409, 'BACKORDER_MISMATCH', { field: 'quantity' })).toEqual({
      code: 'BACKORDER_MISMATCH',
      status: 409,
      field: 'quantity',
    });
    expect(failure(409, 'BACKORDER_MISMATCH', null)).toEqual({
      code: 'BACKORDER_MISMATCH',
      status: 409,
      field: null,
    });
  });
  it('carries currentPriceCents of PRICE_OUT_OF_DATE (null when absent)', () => {
    expect(
      failure(409, 'PRICE_OUT_OF_DATE', { currentPriceCents: 109900 }),
    ).toEqual({
      code: 'PRICE_OUT_OF_DATE',
      status: 409,
      currentPriceCents: 109900,
    });
    expect(failure(409, 'PRICE_OUT_OF_DATE', { statusCode: 409 })).toEqual({
      code: 'PRICE_OUT_OF_DATE',
      status: 409,
      currentPriceCents: null,
    });
    expect(
      failure(409, 'PRICE_OUT_OF_DATE', { currentPriceCents: -5 }),
    ).toEqual({
      code: 'PRICE_OUT_OF_DATE',
      status: 409,
      currentPriceCents: null,
    });
  });
  it('is null for other errors, non-API errors and transport failures', () => {
    expect(failure(409, 'PROMO_RE_QUOTE')).toBeNull();
    expect(failure(null, 'BACKORDER_NOT_FOUND')).toBeNull();
    expect(failure(500, null)).toBeNull();
    expect(backorderCheckoutFailure(new Error('boom'))).toBeNull();
    expect(backorderCheckoutFailure('BACKORDER_NOT_FOUND')).toBeNull();
  });
});

describe('checkout status: payment reminders (audit S25a, additive)', () => {
  it('reads the top-level paymentDueAt / paymentState next to hold (still a verified status)', () => {
    const status = normalizeCheckoutStatus({
      status: 'succeeded',
      checkout: checkoutResponse,
      hold: null,
      paymentDueAt: '2026-12-10T18:30:00.000Z',
      paymentState: 'RECEIPT_PENDING',
    });
    expect(status?.status).toBe('succeeded');
    expect(status).toMatchObject({
      paymentDueAt: '2026-12-10T18:30:00.000Z',
      paymentState: 'RECEIPT_PENDING',
    });
  });

  it('a null paymentDueAt is accepted', () => {
    expect(
      normalizeCheckoutStatus({
        status: 'succeeded',
        checkout: checkoutResponse,
        paymentDueAt: null,
        paymentState: 'PENDING',
      }),
    ).toMatchObject({ status: 'succeeded', paymentDueAt: null });
  });

  it('absent fields keep today’s status unchanged', () => {
    const status = normalizeCheckoutStatus({
      status: 'succeeded',
      checkout: checkoutResponse,
    });
    expect(status).toEqual({ status: 'succeeded', checkout: checkoutResponse });
  });

  it('an unknown paymentState does not degrade the status to unverified', () => {
    const status = normalizeCheckoutStatus({
      status: 'succeeded',
      checkout: checkoutResponse,
      paymentState: 'REFUNDED',
    });
    expect(status?.status).toBe('succeeded');
    expect(status).not.toHaveProperty('paymentState', 'REFUNDED');
  });
});

describe('checkout status: store credit facts (T19j B1; contract T4.1)', () => {
  const SALE_ID = '55555555-5555-4555-8555-555555555555';
  // A body the strict contract refuses (an unknown key) is recovered with
  // the identity and, when valid, the payment facts.
  const odd = (
    sale: Record<string, unknown>,
    top: Record<string, unknown> = {},
  ) => ({
    status: 'succeeded',
    checkout: {
      unexpected: true,
      sale: { saleId: SALE_ID, folio: 'A-1', totalCents: 3000, ...sale },
    },
    ...top,
  });

  it('still holds: identity only → exactly today’s succeeded_unverified shape', () => {
    expect(normalizeCheckoutStatus(odd({}))).toEqual({
      status: 'succeeded_unverified',
      checkout: { sale: { saleId: SALE_ID, folio: 'A-1', totalCents: 3000 } },
    });
  });

  it('valid facts and paymentState are kept (additive, optional)', () => {
    expect(
      normalizeCheckoutStatus(
        odd(
          {
            paymentStatus: 'PARTIAL',
            paidCents: 1000,
            debtCents: 2000,
            storeCreditAppliedCents: 1000,
          },
          { paymentState: 'PARTIALLY_PAID' },
        ),
      ),
    ).toEqual({
      status: 'succeeded_unverified',
      checkout: {
        sale: {
          saleId: SALE_ID,
          folio: 'A-1',
          totalCents: 3000,
          paymentStatus: 'PARTIAL',
          paidCents: 1000,
          debtCents: 2000,
          storeCreditAppliedCents: 1000,
        },
      },
      paymentState: 'PARTIALLY_PAID',
    });
  });

  it('malformed facts read as absent (the identity still recovers)', () => {
    expect(
      normalizeCheckoutStatus(
        odd(
          {
            paymentStatus: 'MAYBE',
            debtCents: -1,
            storeCreditAppliedCents: 'x',
          },
          { paymentState: 'LATER' },
        ),
      ),
    ).toEqual({
      status: 'succeeded_unverified',
      checkout: { sale: { saleId: SALE_ID, folio: 'A-1', totalCents: 3000 } },
    });
  });
});
