import {
  ChatbotApiError,
  UpstreamError,
} from '../../chatbot-api/domain/errors';
import type { ShippingChargeDecision } from '../../chatbot-api/domain/dtos/human-decisions-shipping-charge.dto';
import type {
  CreateHumanRequestResult,
  HumanRequestCreated,
} from '../../chatbot-api/domain/dtos/human-requests.dto';
import { FakeShippingChargeClient } from '../../chatbot-api/infrastructure/fake-shipping-charge.client';
import type { CustomerInboundObservationLatest } from '../../human-decisions/domain/customer-inbound-observation-store.port';
import {
  SHIPPING_CHARGE_REVIEW_SUMMARY_MAX_LENGTH,
  shippingChargeReviewPinsKey,
  shippingChargeReviewSummary,
} from '../domain/shipping-charge-review-requester';
import { InMemoryShippingChargeReviewRequesterStore } from '../infrastructure/in-memory-shipping-charge-review-requester.store';
import {
  ShippingChargeReviewIntakeService,
  type ShippingChargeReviewIntakeRequest,
} from './shipping-charge-review-intake.service';

const SENDER = '5215512345678';
const PHONE_ID = '123456789';
const NOW = '2026-12-03T17:35:00.000Z';
const INBOUND_AT = '2026-12-03T17:30:00.000Z';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const VARIANT = '44444444-4444-4444-8444-444444444444';
const ADDRESS = '33333333-3333-4333-8333-333333333333';
const REVIEW = 'a1b2c3d4-1111-4222-8333-444455556666';
const OTHER_REVIEW = 'b1b2c3d4-1111-4222-8333-444455556666';
const REQUEST_ID = 'c1b2c3d4-1111-4222-8333-444455556666';
const ids = [
  '6f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b',
  '7f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b',
];

const request = (
  patch: Partial<ShippingChargeReviewIntakeRequest> = {},
): ShippingChargeReviewIntakeRequest => ({
  senderId: SENDER,
  items: [
    { productId: PRODUCT, quantity: 2 },
    { productId: PRODUCT, variantId: VARIANT, quantity: 1 },
  ],
  destination: { shippingAddressId: ADDRESS },
  expectedTotalCents: 120000,
  pins: {
    cartLines: [
      {
        productId: PRODUCT,
        quantity: 2,
        unitPriceCents: 40000,
        finalPriceCents: 80000,
      },
      {
        productId: PRODUCT,
        variantId: VARIANT,
        quantity: 1,
        unitPriceCents: 40000,
        finalPriceCents: 40000,
      },
    ],
    destination: {
      kind: 'saved',
      addressId: ADDRESS,
      version: '2026-06-22T00:00:00.000Z',
    },
  },
  place: { zipCode: '06700', neighborhood: 'Roma Norte' },
  ...patch,
});

function pending(sourceRequestId: string, id = REVIEW): ShippingChargeDecision {
  return {
    id,
    sourceRequestId,
    type: 'SHIPPING_CHARGE',
    status: 'PENDING',
    version: 1,
    createdAt: NOW,
    decisionId: id,
    snapshot: {
      branchName: 'Sucursal Centro',
      reasonCode: 'ORDER_OVER_LIMIT',
      expectedTotalCents: 120000,
      items: [{ productId: PRODUCT, variantId: null, quantity: 2 }],
      destination: { shippingAddressId: ADDRESS },
    },
    resolution: null,
    applyBefore: null,
  };
}

function resolved(sourceRequestId: string): ShippingChargeDecision {
  return {
    ...pending(sourceRequestId),
    status: 'RESOLVED',
    version: 2,
    resolution: {
      source: 'REVIEW',
      outcome: 'REJECTED',
      resolvedAt: '2026-12-03T17:00:00.000Z',
    },
    applyBefore: '2026-12-04T17:00:00.000Z',
  };
}

function ok(
  decision: ShippingChargeDecision,
  response: Partial<HumanRequestCreated> = {},
  status: 201 | 200 = 201,
): CreateHumanRequestResult {
  return {
    kind: 'ok',
    status,
    response: {
      id: REQUEST_ID,
      folio: 'S-000123',
      status: 'NEW',
      outcome: 'CREATED',
      mergedIntoId: null,
      businessHours: null,
      legacy: { ...decision },
      ...response,
    },
    shippingChargeDecision: decision,
  };
}

function setup(
  latest: CustomerInboundObservationLatest = {
    kind: 'found',
    observation: {
      senderId: SENDER,
      receivingPhoneNumberId: PHONE_ID,
      messageId: 'wamid.1',
      providerTimestampSeconds: String(Date.parse(INBOUND_AT) / 1000),
    } as never,
  },
) {
  const store = new InMemoryShippingChargeReviewRequesterStore();
  const client = new FakeShippingChargeClient();
  const inbound = { readLatest: jest.fn(async () => latest) };
  let next = 0;
  const service = new ShippingChargeReviewIntakeService(
    store,
    client,
    inbound,
    PHONE_ID,
    () => new Date(NOW),
    () => ids[next++],
  );
  return { store, client, inbound, service };
}

describe('ShippingChargeReviewIntakeService (S2)', () => {
  it('[S2] sends the wrapper envelope with subtype SHIPPING_CHARGE and the exact §7.1 detail', async () => {
    const h = setup();
    h.client.enqueueCreate(ok(pending(ids[0])));
    await h.service.register(request());
    expect(h.client.createCalls).toEqual([
      {
        sourceRequestId: ids[0],
        subtype: 'SHIPPING_CHARGE',
        customer: { phoneCountryCode: '52', phone: '5512345678' },
        summary: '3 productos · CP 06700, Roma Norte',
        // The backend re-quotes synchronously (carrier included): same
        // budget as the quote itself.
        timeoutMs: 45_000,
        detail: {
          sourceRequestId: ids[0],
          type: 'SHIPPING_CHARGE',
          phoneCountryCode: '52',
          phone: '5512345678',
          conversationRef: `wa:${SENDER}`,
          lastCustomerMessageAt: INBOUND_AT,
          items: [
            { productId: PRODUCT, quantity: 2 },
            { productId: PRODUCT, variantId: VARIANT, quantity: 1 },
          ],
          destination: { shippingAddressId: ADDRESS },
          expectedTotalCents: 120000,
        },
      },
    ]);
    expect(Object.keys(h.client.createCalls[0].detail ?? {})).toEqual([
      'sourceRequestId',
      'type',
      'phoneCountryCode',
      'phone',
      'conversationRef',
      'lastCustomerMessageAt',
      'items',
      'destination',
      'expectedTotalCents',
    ]);
  });

  it('[S2] sends the four place fields for a new address', async () => {
    const h = setup();
    h.client.enqueueCreate(ok(pending(ids[0])));
    const destination = {
      zipCode: '64000',
      state: 'Nuevo León',
      municipality: 'Monterrey',
      neighborhood: 'Centro',
    };
    await h.service.register(
      request({
        destination,
        place: { zipCode: '64000', neighborhood: 'Centro' },
      }),
    );
    const sent = h.client.createCalls[0];
    expect(
      sent.subtype === 'SHIPPING_CHARGE' && sent.detail.destination,
    ).toEqual(destination);
    expect(sent.summary).toBe('3 productos · CP 64000, Centro');
  });

  it('[S2] lastCustomerMessageAt falls back to now without a verified inbound', async () => {
    const h = setup({ kind: 'missing' });
    h.client.enqueueCreate(ok(pending(ids[0])));
    await h.service.register(request());
    const sent = h.client.createCalls[0];
    expect(
      sent.subtype === 'SHIPPING_CHARGE' && sent.detail.lastCustomerMessageAt,
    ).toBe(NOW);
  });

  it('[S2] the summary says what was ordered and where, at most 140 chars, no street', () => {
    expect(
      shippingChargeReviewSummary({
        units: 1,
        zipCode: '06700',
        neighborhood: null,
      }),
    ).toBe('1 producto · CP 06700');
    expect(
      shippingChargeReviewSummary({
        units: 2,
        zipCode: null,
        neighborhood: null,
      }),
    ).toBe('2 productos · envío a domicilio');
    const long = shippingChargeReviewSummary({
      units: 5,
      zipCode: '06700',
      neighborhood: `Colonia\u0007 ${'x'.repeat(300)}`,
    });
    expect(long.length).toBeLessThanOrEqual(
      SHIPPING_CHARGE_REVIEW_SUMMARY_MAX_LENGTH,
    );
    expect(SHIPPING_CHARGE_REVIEW_SUMMARY_MAX_LENGTH).toBe(140);
    expect(long).not.toMatch(/\p{Cc}/u);
  });

  it('[S2] 201 CREATED persists a PENDING requester with the legacy decision id, pins and conversation data', async () => {
    const h = setup();
    h.client.enqueueCreate(ok(pending(ids[0])));
    expect(await h.service.register(request())).toEqual({
      kind: 'registered',
      decisionId: REVIEW,
      answer: 'CREATED',
    });
    const row = h.store.rows.get(ids[0])!;
    expect(row).toMatchObject({
      sourceRequestId: ids[0],
      senderId: SENDER,
      decisionId: REVIEW,
      requestId: REQUEST_ID,
      folio: 'S-000123',
      intakeOutcome: 'CREATED',
      status: 'PENDING',
      summary: '3 productos · CP 06700, Roma Norte',
      pins: request().pins,
      pinsKey: shippingChargeReviewPinsKey(
        h.client.createCalls[0].detail as never,
      ),
      resolution: null,
      applyBefore: null,
      lastPolledAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(row.intake).toEqual(h.client.createCalls[0].detail);
    expect(row.intake.conversationRef).toBe(`wa:${SENDER}`);
  });

  it('[S2] 200 REPLAYED persists the requester as REPLAYED', async () => {
    const h = setup();
    h.client.enqueueCreate(ok(pending(ids[0]), { outcome: 'REPLAYED' }, 200));
    expect(await h.service.register(request())).toEqual({
      kind: 'registered',
      decisionId: REVIEW,
      answer: 'REPLAYED',
    });
    expect(h.store.rows.get(ids[0])).toMatchObject({
      intakeOutcome: 'REPLAYED',
      decisionId: REVIEW,
    });
  });

  it('[S2] 200 MERGED persists the existing review id (poll it)', async () => {
    const h = setup();
    h.client.enqueueCreate(
      ok(
        pending('9f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b', OTHER_REVIEW),
        { outcome: 'MERGED', mergedIntoId: REQUEST_ID },
        200,
      ),
    );
    expect(await h.service.register(request())).toEqual({
      kind: 'merged',
      decisionId: OTHER_REVIEW,
    });
    expect(h.store.rows.get(ids[0])).toMatchObject({
      intakeOutcome: 'MERGED',
      decisionId: OTHER_REVIEW,
      requestId: REQUEST_ID,
      status: 'PENDING',
    });
  });

  it('[S2] the request-less answer persists the review with no request', async () => {
    const h = setup();
    h.client.enqueueCreate(
      ok(
        pending('9f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b', OTHER_REVIEW),
        { id: null, folio: null, status: 'RESOLVED' },
        200,
      ),
    );
    expect(await h.service.register(request())).toEqual({
      kind: 'registered',
      decisionId: OTHER_REVIEW,
      answer: 'NO_REQUEST',
    });
    expect(h.store.rows.get(ids[0])).toMatchObject({
      intakeOutcome: 'NO_REQUEST',
      requestId: null,
      folio: null,
      decisionId: OTHER_REVIEW,
    });
  });

  it('[S2] an already resolved legacy review is stored RESOLVED with its resolution', async () => {
    const h = setup();
    const decision = resolved(ids[0]);
    h.client.enqueueCreate(ok(decision, { outcome: 'REPLAYED' }, 200));
    await h.service.register(request());
    expect(h.store.rows.get(ids[0])).toMatchObject({
      status: 'RESOLVED',
      resolution: decision.resolution,
      applyBefore: decision.applyBefore,
    });
  });

  it('[S2] once per cart + destination: a PENDING requester for the same pins is reused without a POST', async () => {
    const h = setup();
    h.client.enqueueCreate(ok(pending(ids[0])));
    await h.service.register(request());
    expect(await h.service.register(request())).toEqual({
      kind: 'registered',
      decisionId: REVIEW,
      answer: 'ALREADY_OPEN',
    });
    expect(h.client.createCalls).toHaveLength(1);
    expect(h.store.rows.size).toBe(1);
  });

  it('[S2] other pins register a new review', async () => {
    const h = setup();
    h.client
      .enqueueCreate(ok(pending(ids[0])))
      .enqueueCreate(ok(pending(ids[1], OTHER_REVIEW)));
    await h.service.register(request());
    await h.service.register(request({ expectedTotalCents: 130000 }));
    expect(h.client.createCalls).toHaveLength(2);
    expect(h.store.rows.size).toBe(2);
  });

  it.each([
    [{ kind: 'SHIPPING_CHARGE_REVIEW_NOT_REQUIRED' }, 'review_not_required'],
    [
      { kind: 'EXPECTED_TOTAL_MISMATCH', currentTotalCents: 118000 },
      'expected_total_mismatch',
    ],
    [{ kind: 'DELIVERY_ZONE_DENIED' }, 'delivery_zone_denied'],
    [
      { kind: 'SHIPPING_QUOTE_ERROR', code: 'NO_SHIPPING_BOX_FITS' },
      'quote_error',
    ],
    [
      { kind: 'CUSTOMER_OPEN_LIMIT', limit: 20, open: 20 },
      'customer_open_limit',
    ],
    [
      { kind: 'CUSTOMER_RATE_LIMITED', limit: 10, retryAfterSeconds: 60 },
      'customer_rate_limited',
    ],
    [{ kind: 'RATE_LIMITED', retryAfterSeconds: 30 }, 'rate_limited'],
    [{ kind: 'IDEMPOTENCY_CONFLICT' }, 'idempotency_conflict'],
    [{ kind: 'VERSION_CONFLICT' }, 'version_conflict'],
    [{ kind: 'VALIDATION_ERROR', message: 'bad' }, 'validation_error'],
    [{ kind: 'NOT_FOUND' }, 'not_found'],
    [{ kind: 'SUBTYPE_DISABLED' }, 'unexpected_answer'],
    [{ kind: 'SCHEDULING_DISABLED' }, 'unexpected_answer'],
  ] as const)(
    '[S2,S3] %o maps to failed %s and stores no requester',
    async (result, reason) => {
      const h = setup();
      h.client.enqueueCreate(result);
      expect(await h.service.register(request())).toEqual({
        kind: 'failed',
        reason,
      });
      expect(h.store.rows.size).toBe(0);
    },
  );

  it('[S2] an ok answer without a parsed review is unexpected_answer', async () => {
    const h = setup();
    const result = ok(pending(ids[0]));
    if (result.kind === 'ok') delete result.shippingChargeDecision;
    h.client.enqueueCreate(result);
    expect(await h.service.register(request())).toEqual({
      kind: 'failed',
      reason: 'unexpected_answer',
    });
    expect(h.store.rows.size).toBe(0);
  });

  it.each([
    new ChatbotApiError('down', 503, undefined, 'SERVICE_UNAVAILABLE'),
    new UpstreamError('invalid', 200, {}, null),
    new Error('socket hang up'),
  ])(
    '[S2] a thrown client error (%s) is backend_unavailable and never throws',
    async (error) => {
      const h = setup();
      h.client.enqueueCreate(error);
      await expect(h.service.register(request())).resolves.toEqual({
        kind: 'failed',
        reason: 'backend_unavailable',
      });
      expect(h.store.rows.size).toBe(0);
    },
  );

  it('[S2] an unparseable sender or a contract-breaking intake is invalid_input with no POST', async () => {
    const h = setup();
    expect(
      await h.service.register(request({ senderId: 'not-a-phone' })),
    ).toEqual({ kind: 'failed', reason: 'invalid_input' });
    expect(await h.service.register(request({ items: [] }))).toEqual({
      kind: 'failed',
      reason: 'invalid_input',
    });
    expect(h.client.createCalls).toHaveLength(0);
    expect(h.store.rows.size).toBe(0);
  });

  it('[S2] a store failure never throws (store_unavailable)', async () => {
    const h = setup();
    h.client.enqueueCreate(ok(pending(ids[0])));
    jest
      .spyOn(h.store, 'insertOrGet')
      .mockRejectedValueOnce(new Error('pool down'));
    await expect(h.service.register(request())).resolves.toEqual({
      kind: 'failed',
      reason: 'store_unavailable',
    });
    jest
      .spyOn(h.store, 'findPending')
      .mockRejectedValueOnce(new Error('pool down'));
    await expect(h.service.register(request())).resolves.toEqual({
      kind: 'failed',
      reason: 'store_unavailable',
    });
  });

  it('[S2] an inbound read failure still registers (now as lastCustomerMessageAt)', async () => {
    const h = setup();
    h.inbound.readLatest.mockRejectedValueOnce(new Error('db'));
    h.client.enqueueCreate(ok(pending(ids[0])));
    expect(await h.service.register(request())).toMatchObject({
      kind: 'registered',
    });
  });
});
