import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { AxiosHeaders } from 'axios';
import { of, throwError } from 'rxjs';
import { ChatbotApiError, UpstreamError } from '../domain/errors';
import type { RestockIntakeInput } from '../domain/dtos/human-decisions.dto';
import type { ExpirationIntakeInput } from '../domain/dtos/human-decisions-expiration.dto';
import type { WrappedIntakeEnvelope } from '../domain/dtos/human-requests.dto';
import { ChatbotApiHttpClient } from './chatbot-api-http.client';

/**
 * NL T5 / audit S24a, S28: RESTOCK and EXPIRATION intakes go through
 * `POST /chatbot-api/requests` (wrapped subtypes) with the customer envelope,
 * `detail` = today's human-decisions body, and the legacy receipt in `legacy`
 * stays the historical poll key. Failure paths are the legacy ones: anything
 * but a bound 201/200 receipt rejects, with exactly one attempt.
 */
const SOURCE = '11111111-1111-4111-8111-111111111111';
const PRODUCT = '22222222-2222-4222-8222-222222222222';
const VARIANT = '33333333-3333-4333-8333-333333333333';
const DECISION = '44444444-4444-4444-8444-444444444444';
const BRANCH = '55555555-5555-4555-8555-555555555555';
const REQUEST = '66666666-6666-4666-8666-666666666666';

const envelope: WrappedIntakeEnvelope = {
  customer: { phoneCountryCode: '52', phone: '5585876245' },
  conversationRef: 'wa:5215585876245',
  lastCustomerMessageAt: '2026-12-08T18:00:00.000Z',
  needs:
    'El cliente pregunta cuándo vuelve a haber «Croquetas». Quiere 2 unidades.',
  context: { productIds: [PRODUCT], variantIds: [VARIANT], quantity: 2 },
  triggerWaMessageId: 'wamid.T5',
};

const restock: RestockIntakeInput = {
  sourceRequestId: SOURCE,
  type: 'RESTOCK',
  productId: PRODUCT,
  productName: 'Croquetas',
  variantId: VARIANT,
  sku: null,
  requestedQuantity: 2,
  observedStockAtRequest: 0,
  stockObservedAt: '2026-12-08T17:59:00.000Z',
  supersedesDecisionId: null,
};
const restockReceipt = () => ({
  id: DECISION,
  sourceRequestId: SOURCE,
  type: 'RESTOCK',
  status: 'PENDING',
  version: 1,
  createdAt: '2026-12-08T18:00:01.000Z',
  snapshot: {
    branchId: BRANCH,
    branchName: 'Centro',
    productId: PRODUCT,
    productName: 'Croquetas',
    variantId: VARIANT,
    sku: null,
    requestedQuantity: 2,
    observedStockAtRequest: 0,
    stockObservedAt: '2026-12-08T17:59:00.000Z',
  },
  supersedesDecisionId: null,
  resolution: null,
  applyBefore: null,
});

const expiration: ExpirationIntakeInput = {
  sourceRequestId: SOURCE,
  type: 'EXPIRATION',
  productId: PRODUCT,
  variantId: null,
};
const expirationReceipt = () => ({
  id: DECISION,
  sourceRequestId: SOURCE,
  type: 'EXPIRATION',
  status: 'PENDING',
  version: 1,
  createdAt: '2026-12-08T18:00:01.000Z',
  snapshot: {
    branchId: BRANCH,
    branchName: 'Centro',
    productId: PRODUCT,
    productName: 'Leche',
    unit: 'PZA',
    variantId: null,
    variantName: null,
    variantOption: null,
    variantValue: null,
  },
  supersedesDecisionId: null,
  resolution: null,
  applyBefore: null,
});

const created = (legacy: unknown) => ({
  id: REQUEST,
  folio: 'S-000017',
  status: 'NEW',
  outcome: 'CREATED',
  mergedIntoId: null,
  businessHours: null,
  legacy,
});
const response = (data: unknown, status = 201) => ({
  data,
  status,
  statusText: '',
  headers: {},
  config: { headers: new AxiosHeaders() },
});
const httpError = (status: number, data: unknown) =>
  throwError(() => ({ response: { status, data, headers: {} } }));

describe('wrapped RESTOCK / EXPIRATION intake through /chatbot-api/requests', () => {
  let request: jest.SpiedFunction<HttpService['request']>;
  let sleep: jest.Mock;
  let client: ChatbotApiHttpClient;
  beforeEach(() => {
    const http = new HttpService();
    request = jest
      .spyOn(http, 'request')
      .mockImplementation(() => throwError(() => new Error('unexpected HTTP')));
    sleep = jest.fn().mockResolvedValue(undefined);
    client = new ChatbotApiHttpClient(
      http,
      new ConfigService({
        chatbotApi: {
          baseUrl: 'https://example.invalid',
          serviceKey: 'svc_test',
          branchId: 'branch',
        },
      }),
      sleep,
    );
  });
  const sent = (i = 0) =>
    request.mock.calls[i][0] as {
      url: string;
      headers: Record<string, string>;
      data: { detail: Record<string, unknown> };
    };

  it('EXPIRATION: POSTs subtype EXPIRATION with the envelope and the exact 4-key detail, key = sourceRequestId, and resolves the legacy receipt', async () => {
    request.mockReturnValue(of(response(created(expirationReceipt()))));
    await expect(
      client.createExpirationRequest(expiration, envelope),
    ).resolves.toEqual(expirationReceipt());
    expect(request).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(
      expect.objectContaining({
        method: 'POST',
        url: '/chatbot-api/requests',
        data: {
          sourceRequestId: SOURCE,
          subtype: 'EXPIRATION',
          ...envelope,
          detail: expiration,
        },
      }),
    );
    expect(Object.keys(sent().data.detail).sort()).toEqual([
      'productId',
      'sourceRequestId',
      'type',
      'variantId',
    ]);
    expect(sent().headers).toEqual(
      expect.objectContaining({ 'X-Idempotency-Key': SOURCE }),
    );
    expect(sent().url).not.toBe('/chatbot-api/human-decisions');
  });

  it('RESTOCK: POSTs subtype RESTOCK with the customer link, needs and context, the exact 10-key detail carrying requestedQuantity, and resolves the legacy receipt', async () => {
    request.mockReturnValue(of(response(created(restockReceipt()), 200)));
    await expect(
      client.createRestockRequest(restock, envelope),
    ).resolves.toEqual(restockReceipt());
    expect(request).toHaveBeenCalledTimes(1);
    const cfg = sent();
    expect(cfg.url).toBe('/chatbot-api/requests');
    expect(cfg.data).toEqual({
      sourceRequestId: SOURCE,
      subtype: 'RESTOCK',
      ...envelope,
      detail: restock,
    });
    expect(cfg.data.detail.requestedQuantity).toBe(2);
    expect(cfg.headers).toEqual(
      expect.objectContaining({ 'X-Idempotency-Key': SOURCE }),
    );
  });

  it('omits envelope keys that are absent (an unlinked sender still posts the detail)', async () => {
    request.mockReturnValue(of(response(created(expirationReceipt()))));
    await client.createExpirationRequest(expiration, {});
    expect(sent().data).toEqual({
      sourceRequestId: SOURCE,
      subtype: 'EXPIRATION',
      detail: expiration,
    });
  });

  it('rejects an invalid intake or envelope before any HTTP request', async () => {
    const bad: Array<() => Promise<unknown>> = [
      () =>
        client.createExpirationRequest(
          { ...expiration, variantId: 'nope' },
          envelope,
        ),
      () =>
        client.createRestockRequest({ ...restock, productName: ' ' }, envelope),
      () =>
        client.createExpirationRequest(expiration, {
          ...envelope,
          needs: 'x'.repeat(1001),
        }),
      () =>
        client.createExpirationRequest(expiration, {
          ...envelope,
          extra: 1,
        } as unknown as WrappedIntakeEnvelope),
    ];
    for (const call of bad)
      await expect(call()).rejects.toBeInstanceOf(ChatbotApiError);
    expect(request).not.toHaveBeenCalled();
  });

  it('failure paths stay the legacy ones: documented errors, 5xx and network reject after one attempt, no retry', async () => {
    const failures = [
      httpError(409, {
        statusCode: 409,
        code: 'CUSTOMER_OPEN_LIMIT',
        limit: 20,
        open: 20,
      }),
      httpError(429, {
        statusCode: 429,
        code: 'CUSTOMER_RATE_LIMITED',
        limit: 10,
      }),
      httpError(400, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'bad',
      }),
      httpError(503, { statusCode: 503, code: 'INTERNAL_ERROR' }),
      throwError(() => ({ code: 'ECONNRESET', message: 'down' })),
    ];
    for (const failure of failures) {
      request.mockReturnValueOnce(failure);
      await expect(
        client.createExpirationRequest(expiration, envelope),
      ).rejects.toBeInstanceOf(ChatbotApiError);
    }
    expect(request).toHaveBeenCalledTimes(failures.length);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('rejects a 2xx answer without a legacy receipt bound to the sent intake', async () => {
    const answers = [
      response(created(undefined)),
      response(created({ ...restockReceipt(), sourceRequestId: REQUEST })),
      response(created({ ...restockReceipt(), status: 'RESOLVED' })),
      response(created(restockReceipt()), 202),
      response({ nope: true }),
    ];
    for (const answer of answers) {
      request.mockReturnValueOnce(of(answer));
      await expect(
        client.createRestockRequest(restock, envelope),
      ).rejects.toBeInstanceOf(UpstreamError);
    }
    expect(request).toHaveBeenCalledTimes(answers.length);
  });
});
