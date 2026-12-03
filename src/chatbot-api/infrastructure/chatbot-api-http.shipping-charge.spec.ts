import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { AxiosHeaders } from 'axios';
import { of, throwError } from 'rxjs';
import {
  ChatbotApiError,
  ForbiddenError,
  UpstreamError,
} from '../domain/errors';
import type { CreateHumanRequestInput } from '../domain/dtos/human-requests.dto';
import { ChatbotApiHttpClient } from './chatbot-api-http.client';
import { FakeShippingChargeClient } from './fake-shipping-charge.client';

const SOURCE = '5d0c4c3e-8a43-4d52-9f6a-2c1b7e9a1f10';
const OTHER_SOURCE = '6f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b';
const REVIEW = 'c41b2c3d-1111-4222-8333-444455556666';
const REQUEST = '9a7e0000-1111-4222-8333-444455556666';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const ATTEMPT = '0b8f5c0e-6d7a-4c1e-9a52-3f1d2b6a7c10';
const RESOLVED_AT = '2026-12-03T18:00:00.000Z';

const detail = {
  sourceRequestId: SOURCE,
  type: 'SHIPPING_CHARGE' as const,
  phoneCountryCode: '52',
  phone: '5512345678',
  conversationRef: 'wa:5215512345678',
  lastCustomerMessageAt: '2026-12-03T17:30:00.000Z',
  items: [{ productId: PRODUCT, quantity: 2 }],
  destination: {
    zipCode: '64000',
    state: 'Nuevo León',
    municipality: 'Monterrey',
    neighborhood: 'Centro',
  },
  expectedTotalCents: 120000,
};
/** fields-s7.md §7.0 request, verbatim (ids made concrete). */
const input: CreateHumanRequestInput = {
  sourceRequestId: SOURCE,
  subtype: 'SHIPPING_CHARGE',
  customer: { phoneCountryCode: '52', phone: '5512345678' },
  triggerWaMessageId: 'wamid.HBg1',
  detail,
};
const pending = (sourceRequestId = SOURCE) => ({
  id: REVIEW,
  sourceRequestId,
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
    destination: detail.destination,
  },
  resolution: null,
  applyBefore: null,
});
const resolved = (resolution: Record<string, unknown>) => ({
  ...pending(),
  status: 'RESOLVED',
  version: 2,
  resolution,
  applyBefore: '2026-12-04T18:00:00.000Z',
});
const approved = resolved({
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
const rejected = resolved({
  source: 'REVIEW',
  outcome: 'REJECTED',
  resolvedAt: RESOLVED_AT,
});
const created = (patch: Record<string, unknown> = {}) => ({
  id: REQUEST,
  folio: 'S-000123',
  status: 'NEW',
  outcome: 'CREATED',
  mergedIntoId: null,
  businessHours: null,
  legacy: pending(),
  ...patch,
});

const response = (data: unknown, status = 200) => ({
  data,
  status,
  statusText: '',
  headers: {},
  config: { headers: new AxiosHeaders() },
});
const httpError = (
  status: number,
  data: unknown,
  headers: Record<string, string> = {},
) => throwError(() => ({ response: { status, data, headers } }));

describe('SHIPPING_CHARGE contract (mocked HTTP)', () => {
  let request: jest.SpiedFunction<HttpService['request']>;
  let client: ChatbotApiHttpClient;
  beforeEach(() => {
    const http = new HttpService();
    request = jest
      .spyOn(http, 'request')
      .mockImplementation(() => throwError(() => new Error('unexpected HTTP')));
    client = new ChatbotApiHttpClient(
      http,
      new ConfigService({
        chatbotApi: {
          baseUrl: 'https://example.invalid',
          serviceKey: 'svc_test',
          branchId: 'branch',
        },
      }),
      jest.fn().mockResolvedValue(undefined),
    );
  });
  const sent = (i = 0) => request.mock.calls[i][0];

  describe('intake through POST /chatbot-api/requests (§7.0)', () => {
    it('posts the §7.0 body once with X-Idempotency-Key = sourceRequestId', async () => {
      request.mockReturnValue(of(response(created(), 201)));
      await client.createHumanRequest(input);
      expect(request).toHaveBeenCalledTimes(1);
      expect(sent()).toEqual(
        expect.objectContaining({
          method: 'POST',
          url: '/chatbot-api/requests',
          data: {
            sourceRequestId: SOURCE,
            subtype: 'SHIPPING_CHARGE',
            customer: { phoneCountryCode: '52', phone: '5512345678' },
            triggerWaMessageId: 'wamid.HBg1',
            detail,
          },
          headers: {
            'X-Idempotency-Key': SOURCE,
            Authorization: 'Bearer svc_test',
            'X-Branch-Id': 'branch',
          },
        }),
      );
      expect(Object.keys((sent().data as { detail: object }).detail)).toEqual(
        expect.arrayContaining(Object.keys(detail)),
      );
      expect(
        Object.keys((sent().data as { detail: object }).detail),
      ).toHaveLength(Object.keys(detail).length);
    });

    it('rejects a detail that fails §7.1 validation before any HTTP', async () => {
      await expect(
        client.createHumanRequest({
          ...input,
          detail: { ...detail, sourceRequestId: OTHER_SOURCE },
        }),
      ).rejects.toBeInstanceOf(ChatbotApiError);
      await expect(
        client.createHumanRequest({
          ...input,
          detail: { ...detail, items: [] },
        }),
      ).rejects.toBeInstanceOf(ChatbotApiError);
      expect(request).not.toHaveBeenCalled();
    });

    it('201 CREATED resolves with the parsed legacy review', async () => {
      request.mockReturnValue(of(response(created(), 201)));
      await expect(client.createHumanRequest(input)).resolves.toEqual({
        kind: 'ok',
        status: 201,
        response: created(),
        shippingChargeDecision: pending(),
      });
    });

    it('200 REPLAYED resolves with the parsed legacy review', async () => {
      const body = created({ outcome: 'REPLAYED' });
      request.mockReturnValue(of(response(body, 200)));
      await expect(client.createHumanRequest(input)).resolves.toEqual({
        kind: 'ok',
        status: 200,
        response: body,
        shippingChargeDecision: pending(),
      });
    });

    it('200 MERGED resolves with the existing review to poll', async () => {
      const body = created({
        outcome: 'MERGED',
        mergedIntoId: REQUEST,
        legacy: pending(OTHER_SOURCE),
      });
      request.mockReturnValue(of(response(body, 200)));
      await expect(client.createHumanRequest(input)).resolves.toEqual({
        kind: 'ok',
        status: 200,
        response: body,
        shippingChargeDecision: pending(OTHER_SOURCE),
      });
    });

    it('200 with no request (id null, RESOLVED) resolves with the review to poll', async () => {
      const body = created({
        id: null,
        folio: null,
        status: 'RESOLVED',
        legacy: pending(OTHER_SOURCE),
      });
      request.mockReturnValue(of(response(body, 200)));
      await expect(client.createHumanRequest(input)).resolves.toMatchObject({
        kind: 'ok',
        shippingChargeDecision: pending(OTHER_SOURCE),
      });
    });

    it.each<[string, unknown]>([
      ['no legacy', { ...created(), legacy: undefined }],
      ['a malformed legacy', created({ legacy: { ...pending(), extra: 1 } })],
      [
        'a CREATED legacy for another sourceRequestId',
        created({ legacy: pending(OTHER_SOURCE) }),
      ],
      [
        'a MERGED answer with mergedIntoId ≠ id',
        created({ outcome: 'MERGED', mergedIntoId: REVIEW }),
      ],
    ])('a success body with %s is UpstreamError', async (_label, body) => {
      request.mockReturnValue(of(response(body, 201)));
      await expect(client.createHumanRequest(input)).rejects.toBeInstanceOf(
        UpstreamError,
      );
      expect(request).toHaveBeenCalledTimes(1);
    });

    it.each<[number, Record<string, unknown>, Record<string, string>, unknown]>(
      [
        // wrapper errors, identical to DELIVERY_ZONE
        [
          400,
          { code: 'VALIDATION_ERROR', message: 'bad key' },
          {},
          { kind: 'VALIDATION_ERROR', message: 'bad key' },
        ],
        [
          409,
          { code: 'IDEMPOTENCY_CONFLICT' },
          {},
          { kind: 'IDEMPOTENCY_CONFLICT' },
        ],
        [
          409,
          { code: 'CUSTOMER_OPEN_LIMIT', limit: 20, open: 20 },
          {},
          { kind: 'CUSTOMER_OPEN_LIMIT', limit: 20, open: 20 },
        ],
        [
          429,
          { code: 'CUSTOMER_RATE_LIMITED', limit: 10 },
          { 'retry-after': '1800' },
          { kind: 'CUSTOMER_RATE_LIMITED', limit: 10, retryAfterSeconds: 1800 },
        ],
        [409, { code: 'VERSION_CONFLICT' }, {}, { kind: 'VERSION_CONFLICT' }],
        [
          429,
          { code: 'RATE_LIMITED' },
          { 'retry-after': '3' },
          { kind: 'RATE_LIMITED', retryAfterSeconds: 3 },
        ],
        // T5 codes under `code`
        [
          422,
          { code: 'SHIPPING_CHARGE_REVIEW_NOT_REQUIRED' },
          {},
          { kind: 'SHIPPING_CHARGE_REVIEW_NOT_REQUIRED' },
        ],
        [
          422,
          {
            code: 'EXPECTED_TOTAL_MISMATCH',
            message: 'The merchandise total changed',
            currentTotalCents: 118000,
          },
          {},
          { kind: 'EXPECTED_TOTAL_MISMATCH', currentTotalCents: 118000 },
        ],
        [
          422,
          { code: 'DELIVERY_ZONE_DENIED' },
          {},
          { kind: 'DELIVERY_ZONE_DENIED' },
        ],
        [
          404,
          { code: 'PRODUCT_NOT_FOUND' },
          {},
          { kind: 'SHIPPING_QUOTE_ERROR', code: 'PRODUCT_NOT_FOUND' },
        ],
        [
          404,
          { code: 'VARIANT_NOT_FOUND' },
          {},
          { kind: 'SHIPPING_QUOTE_ERROR', code: 'VARIANT_NOT_FOUND' },
        ],
        [
          404,
          { code: 'SHIPPING_ADDRESS_NOT_FOUND' },
          {},
          { kind: 'SHIPPING_QUOTE_ERROR', code: 'SHIPPING_ADDRESS_NOT_FOUND' },
        ],
        [
          409,
          { code: 'CUSTOMER_PHONE_AMBIGUOUS' },
          {},
          { kind: 'SHIPPING_QUOTE_ERROR', code: 'CUSTOMER_PHONE_AMBIGUOUS' },
        ],
        [
          422,
          { code: 'SHIPPING_ADDRESS_INCOMPLETE' },
          {},
          { kind: 'SHIPPING_QUOTE_ERROR', code: 'SHIPPING_ADDRESS_INCOMPLETE' },
        ],
        [
          422,
          { code: 'SHIPPING_ORIGIN_NOT_CONFIGURED' },
          {},
          {
            kind: 'SHIPPING_QUOTE_ERROR',
            code: 'SHIPPING_ORIGIN_NOT_CONFIGURED',
          },
        ],
        [
          422,
          { code: 'PACKAGING_DATA_MISSING' },
          {},
          { kind: 'SHIPPING_QUOTE_ERROR', code: 'PACKAGING_DATA_MISSING' },
        ],
        [
          422,
          { code: 'NO_SHIPPING_BOX_FITS' },
          {},
          { kind: 'SHIPPING_QUOTE_ERROR', code: 'NO_SHIPPING_BOX_FITS' },
        ],
        [
          503,
          { code: 'SHIPPING_QUOTE_UNAVAILABLE' },
          {},
          { kind: 'SHIPPING_QUOTE_ERROR', code: 'SHIPPING_QUOTE_UNAVAILABLE' },
        ],
      ],
    )(
      '%i %j maps to a typed result without retry',
      async (status, code, headers, expected) => {
        request.mockReturnValue(
          httpError(
            status,
            { statusCode: status, message: 'x', ...code },
            headers,
          ),
        );
        await expect(client.createHumanRequest(input)).resolves.toEqual(
          expected,
        );
        expect(request).toHaveBeenCalledTimes(1);
      },
    );

    it('EXPECTED_TOTAL_MISMATCH without currentTotalCents keeps it null', async () => {
      request.mockReturnValue(
        httpError(422, { statusCode: 422, code: 'EXPECTED_TOTAL_MISMATCH' }),
      );
      await expect(client.createHumanRequest(input)).resolves.toEqual({
        kind: 'EXPECTED_TOTAL_MISMATCH',
        currentTotalCents: null,
      });
    });

    it('a shipping code with an undocumented status fails closed (throws)', async () => {
      request.mockReturnValueOnce(
        httpError(422, { statusCode: 422, code: 'PRODUCT_NOT_FOUND' }),
      );
      await expect(client.createHumanRequest(input)).rejects.toMatchObject({
        statusCode: 422,
        errorCode: 'PRODUCT_NOT_FOUND',
      });
      request.mockReturnValueOnce(
        httpError(503, { statusCode: 503, code: 'SOMETHING_ELSE' }),
      );
      await expect(client.createHumanRequest(input)).rejects.toBeInstanceOf(
        UpstreamError,
      );
    });

    it('401/403 still throw', async () => {
      request.mockReturnValueOnce(
        httpError(403, { statusCode: 403, code: 'INSUFFICIENT_SCOPE' }),
      );
      await expect(client.createHumanRequest(input)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    });

    it('other subtypes never map shipping codes (regression)', async () => {
      request.mockReturnValueOnce(
        httpError(422, { statusCode: 422, code: 'EXPECTED_TOTAL_MISMATCH' }),
      );
      await expect(
        client.createHumanRequest({
          sourceRequestId: SOURCE,
          subtype: 'DELIVERY_ZONE',
          detail: { sourceRequestId: SOURCE } as never,
        }),
      ).rejects.toMatchObject({ statusCode: 422 });
      request.mockReturnValueOnce(
        httpError(404, { statusCode: 404, code: 'PRODUCT_NOT_FOUND' }),
      );
      await expect(
        client.createHumanRequest({
          sourceRequestId: SOURCE,
          subtype: 'RESTOCK',
          detail: { sourceRequestId: SOURCE } as never,
        }),
      ).resolves.toEqual({ kind: 'NOT_FOUND' });
    });

    it('a DELIVERY_ZONE success keeps the raw legacy and adds no decision (regression)', async () => {
      const body = created({ legacy: { id: REVIEW, status: 'PENDING' } });
      request.mockReturnValue(of(response(body, 201)));
      await expect(
        client.createHumanRequest({
          sourceRequestId: SOURCE,
          subtype: 'DELIVERY_ZONE',
          detail: { sourceRequestId: SOURCE } as never,
        }),
      ).resolves.toEqual({ kind: 'ok', status: 201, response: body });
    });
  });

  describe('poll GET /chatbot-api/human-decisions/:id (§7.2)', () => {
    it.each([
      ['PENDING', pending()],
      ['RESOLVED APPROVED', approved],
      ['RESOLVED REJECTED', rejected],
    ])('resolves %s bound to the requested id', async (_label, body) => {
      request.mockReturnValue(of(response(body, 200)));
      await expect(client.getShippingChargeDecision(REVIEW)).resolves.toEqual(
        body,
      );
      expect(sent()).toEqual(
        expect.objectContaining({
          method: 'GET',
          url: `/chatbot-api/human-decisions/${REVIEW}`,
        }),
      );
    });

    it('rejects a body for another id, a malformed body or a non-200', async () => {
      request.mockReturnValueOnce(
        of(response({ ...pending(), id: REQUEST, decisionId: REQUEST }, 200)),
      );
      await expect(
        client.getShippingChargeDecision(REVIEW),
      ).rejects.toBeInstanceOf(UpstreamError);
      request.mockReturnValueOnce(
        of(
          response(
            {
              ...rejected,
              resolution: { ...rejected.resolution, costCents: 0 },
            },
            200,
          ),
        ),
      );
      await expect(
        client.getShippingChargeDecision(REVIEW),
      ).rejects.toBeInstanceOf(UpstreamError);
      request.mockReturnValueOnce(of(response(pending(), 201)));
      await expect(
        client.getShippingChargeDecision(REVIEW),
      ).rejects.toBeInstanceOf(UpstreamError);
    });

    it('rejects a DELIVERY_ZONE requester body', async () => {
      request.mockReturnValue(
        of(response({ ...pending(), type: 'DELIVERY_ZONE' }, 200)),
      );
      await expect(
        client.getShippingChargeDecision(REVIEW),
      ).rejects.toBeInstanceOf(UpstreamError);
    });

    it('rejects a non-UUID id before any HTTP', async () => {
      await expect(
        client.getShippingChargeDecision('../x'),
      ).rejects.toBeInstanceOf(ChatbotApiError);
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe('ACK POST /human-decisions/:id/application-outcome (§7.3, identical to DELIVERY_ZONE)', () => {
    it.each([
      [
        'PROVIDER_ACCEPTED',
        {
          attemptId: ATTEMPT,
          expectedResolutionVersion: 2 as const,
          outcome: 'PROVIDER_ACCEPTED' as const,
          attemptedAt: '2026-12-03T18:01:00.000Z',
          providerMessageId: 'wamid.1',
          providerAcceptedObservedAt: '2026-12-03T18:01:01.000Z',
        },
      ],
      [
        'PROVIDER_ACCEPTED_LATE',
        {
          attemptId: ATTEMPT,
          expectedResolutionVersion: 2 as const,
          outcome: 'PROVIDER_ACCEPTED_LATE' as const,
          attemptedAt: '2026-12-04T19:01:00.000Z',
          providerMessageId: 'wamid.1',
          providerAcceptedObservedAt: '2026-12-04T19:01:01.000Z',
        },
      ],
      [
        'DELIVERY_UNKNOWN',
        {
          attemptId: ATTEMPT,
          expectedResolutionVersion: 2 as const,
          outcome: 'DELIVERY_UNKNOWN' as const,
          attemptedAt: '2026-12-03T18:01:00.000Z',
        },
      ],
      [
        'STALE',
        {
          attemptId: ATTEMPT,
          expectedResolutionVersion: 2 as const,
          outcome: 'STALE' as const,
        },
      ],
    ])('%s posts the exact DELIVERY_ZONE body once', async (outcome, body) => {
      const ack = {
        id: REVIEW,
        version: 2,
        attemptId: ATTEMPT,
        outcome,
        ackReceivedAt: '2026-12-03T18:01:02.000Z',
      };
      request.mockReturnValue(of(response(ack, 200)));
      await expect(
        client.recordRestockApplicationOutcome(REVIEW, body),
      ).resolves.toEqual(ack);
      expect(request).toHaveBeenCalledTimes(1);
      expect(sent()).toEqual(
        expect.objectContaining({
          method: 'POST',
          url: `/chatbot-api/human-decisions/${REVIEW}/application-outcome`,
          data: body,
        }),
      );
    });

    it('409 OUTCOME_ALREADY_RECORDED rejects without retry', async () => {
      request.mockReturnValue(
        httpError(409, { statusCode: 409, error: 'OUTCOME_ALREADY_RECORDED' }),
      );
      await expect(
        client.recordRestockApplicationOutcome(REVIEW, {
          attemptId: ATTEMPT,
          expectedResolutionVersion: 2,
          outcome: 'STALE',
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
      expect(request).toHaveBeenCalledTimes(1);
    });
  });
});

describe('FakeShippingChargeClient', () => {
  it('records calls and replays queued answers in order', async () => {
    const fake = new FakeShippingChargeClient();
    fake.enqueueCreate({ kind: 'SHIPPING_CHARGE_REVIEW_NOT_REQUIRED' });
    fake.enqueueDecision(new Error('down'));
    await expect(fake.createHumanRequest(input)).resolves.toEqual({
      kind: 'SHIPPING_CHARGE_REVIEW_NOT_REQUIRED',
    });
    await expect(fake.getShippingChargeDecision(REVIEW)).rejects.toThrow(
      'down',
    );
    expect(fake.createCalls).toEqual([input]);
    expect(fake.decisionCalls).toEqual([REVIEW]);
  });

  it('rejects when nothing is queued and records ACKs', async () => {
    const fake = new FakeShippingChargeClient();
    await expect(fake.createHumanRequest(input)).rejects.toThrow();
    await expect(fake.getShippingChargeDecision(REVIEW)).rejects.toThrow();
    await expect(
      fake.recordRestockApplicationOutcome(REVIEW, {
        attemptId: ATTEMPT,
        expectedResolutionVersion: 2,
        outcome: 'STALE',
      }),
    ).rejects.toThrow();
    expect(fake.ackCalls).toEqual([
      {
        decisionId: REVIEW,
        request: {
          attemptId: ATTEMPT,
          expectedResolutionVersion: 2,
          outcome: 'STALE',
        },
      },
    ]);
  });
});
