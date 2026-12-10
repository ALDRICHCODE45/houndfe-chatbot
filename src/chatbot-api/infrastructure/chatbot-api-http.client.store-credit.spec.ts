import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { AxiosHeaders, type AxiosResponse } from 'axios';
import { of } from 'rxjs';
import { ChatbotApiError } from '../domain/errors';
import {
  CreateCheckoutInputSchema,
  normalizeCheckoutResponse,
  normalizeCheckoutStatus,
  storeCreditCheckoutFailure,
  type CreateCheckoutInput,
} from '../domain/dtos/checkout.dto';
import { CancelSaleInputSchema } from '../domain/dtos/sales.dto';
import { ChatbotApiHttpClient } from './chatbot-api-http.client';

/**
 * natural-language T19i (S23; backend sale-cancel contract T4 §8):
 *  - by-phone `customer.storeCreditBalanceCents` (tolerant: a malformed value
 *    reads as absent = unknown, never breaks the lookup);
 *  - checkout `sale.storeCreditCents` (sent only when present) and the
 *    response's `sale.storeCreditAppliedCents` / `storeCreditBalanceCents`
 *    (the strict checkout parse accepts them; absent keeps today's shape);
 *  - STORE_CREDIT_INSUFFICIENT {availableCents} / STORE_CREDIT_EXCEEDS_TOTAL
 *    {totalCents} read from the root or `details`;
 *  - the v2 cancel body with `refundDestination: {type: 'STORE_CREDIT'}`.
 */
function axiosResponse<T>(data: T, status = 200): AxiosResponse<T> {
  return {
    data,
    status,
    statusText: '',
    headers: {},
    config: { headers: new AxiosHeaders() },
  };
}

const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const CASHIER = '99999999-9999-4999-8999-999999999999';
const SALE = '55555555-5555-4555-8555-555555555555';

const checkoutInput = (sale: Record<string, unknown> = {}) =>
  ({
    phoneCountryCode: '52',
    phone: '5512345678',
    customer: { mode: 'existing', customerId: CUSTOMER },
    sale: {
      cashierUserId: CASHIER,
      items: [
        {
          productId: PRODUCT,
          productName: 'Croquetas',
          quantity: 1,
          unitPriceCents: 45900,
        },
      ],
      expectedTotalCents: 45900,
      shipping: { mode: 'pickup' },
      ...sale,
    },
  }) as CreateCheckoutInput;

const pickupResponse = (sale: Record<string, unknown> = {}) => ({
  status: 'created',
  customer: {
    resolution: 'existing',
    customerId: CUSTOMER,
    firstName: 'Ana',
    lastName: null,
  },
  address: null,
  sale: {
    saleId: SALE,
    folio: 'A-202612-000050',
    paymentStatus: 'PAID',
    channel: 'ONLINE',
    deliveryStatus: 'PENDING',
    totalCents: 45900,
    discountCents: 0,
    paidCents: 45900,
    debtCents: 0,
    confirmedAt: '2026-12-10T18:00:00.000Z',
    fulfillmentMode: 'PICKUP',
    ...sale,
  },
  pickupLocation: { name: 'Centro', address: null, hours: null },
});

describe('store credit wire (T19i)', () => {
  let request: jest.SpiedFunction<HttpService['request']>;
  let client: ChatbotApiHttpClient;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = new HttpService();
    request = jest.spyOn(service, 'request');
    const config = new ConfigService({
      chatbotApi: {
        baseUrl: 'https://backend.example.com',
        serviceKey: 'svc_test_key',
        branchId: 'branch-123',
      },
      CHATBOT_API_CANCEL_V2: true,
    });
    client = new ChatbotApiHttpClient(
      service,
      config,
      jest.fn().mockResolvedValue(undefined),
    );
  });
  afterEach(() => jest.restoreAllMocks());

  const lookup = (customer: Record<string, unknown>) => {
    request.mockReturnValueOnce(
      of(
        axiosResponse({
          found: true,
          customer: {
            customerId: CUSTOMER,
            firstName: 'Ana',
            lastName: null,
            phoneCountryCode: '52',
            phone: '5512345678',
            preferredPaymentMethod: null,
            address: null,
            ...customer,
          },
        }),
      ) as never,
    );
    return client.getCustomerByPhone('52', '5512345678');
  };

  it('by-phone keeps a valid storeCreditBalanceCents (0 included)', async () => {
    await expect(
      lookup({ storeCreditBalanceCents: 45900 }),
    ).resolves.toMatchObject({ customer: { storeCreditBalanceCents: 45900 } });
    await expect(lookup({ storeCreditBalanceCents: 0 })).resolves.toMatchObject(
      { customer: { storeCreditBalanceCents: 0 } },
    );
  });

  it.each([[-1], [1.5], ['459'], [null]])(
    'by-phone drops a malformed storeCreditBalanceCents (%p) as unknown',
    async (value) => {
      const read = await lookup({ storeCreditBalanceCents: value });
      expect(read.found).toBe(true);
      expect(read.customer).not.toHaveProperty('storeCreditBalanceCents');
    },
  );

  it('by-phone without the key (older backend) stays absent', async () => {
    const read = await lookup({});
    expect(read.customer).not.toHaveProperty('storeCreditBalanceCents');
  });

  it('checkout input: storeCreditCents 1..2147483647 is accepted and sent; absent is not sent', async () => {
    expect(
      CreateCheckoutInputSchema.safeParse(
        checkoutInput({ storeCreditCents: 45900 }),
      ).success,
    ).toBe(true);
    for (const bad of [0, -5, 1.5, 2147483648])
      expect(
        CreateCheckoutInputSchema.safeParse(
          checkoutInput({ storeCreditCents: bad }),
        ).success,
      ).toBe(false);
    request.mockReturnValueOnce(
      of(
        axiosResponse(
          pickupResponse({
            storeCreditAppliedCents: 45900,
            storeCreditBalanceCents: 0,
          }),
          201,
        ),
      ) as never,
    );
    const response = await client.createCheckout(
      checkoutInput({ storeCreditCents: 45900 }),
      'key-1',
    );
    const sent = request.mock.calls[0][0] as { data: { sale: object } };
    expect(sent.data.sale).toMatchObject({ storeCreditCents: 45900 });
    expect(response.sale).toMatchObject({
      storeCreditAppliedCents: 45900,
      storeCreditBalanceCents: 0,
      paymentStatus: 'PAID',
    });
    request.mockReturnValueOnce(
      of(axiosResponse(pickupResponse(), 201)) as never,
    );
    await client.createCheckout(checkoutInput(), 'key-2');
    const plain = request.mock.calls[1][0] as { data: { sale: object } };
    expect(plain.data.sale).not.toHaveProperty('storeCreditCents');
  });

  it('checkout response without the store credit keys keeps today’s exact shape', () => {
    const parsed = normalizeCheckoutResponse(pickupResponse());
    expect(parsed?.sale).not.toHaveProperty('storeCreditAppliedCents');
    expect(parsed?.sale).not.toHaveProperty('storeCreditBalanceCents');
  });

  it('checkout status replay with the store credit keys is a verified sale (not succeeded_unverified)', () => {
    expect(
      normalizeCheckoutStatus({
        status: 'succeeded',
        checkout: pickupResponse({
          storeCreditAppliedCents: 20000,
          storeCreditBalanceCents: 0,
          paymentStatus: 'PARTIAL',
          paidCents: 20000,
          debtCents: 25900,
        }),
      }),
    ).toMatchObject({ status: 'succeeded' });
  });

  it('STORE_CREDIT_INSUFFICIENT / STORE_CREDIT_EXCEEDS_TOTAL are read from the root or details', () => {
    const err = (body: unknown, code: string) =>
      new ChatbotApiError('x', 422, body, code);
    expect(
      storeCreditCheckoutFailure(
        err(
          { error: 'STORE_CREDIT_INSUFFICIENT', availableCents: 12000 },
          'STORE_CREDIT_INSUFFICIENT',
        ),
      ),
    ).toEqual({ code: 'STORE_CREDIT_INSUFFICIENT', availableCents: 12000 });
    expect(
      storeCreditCheckoutFailure(
        err(
          {
            error: 'STORE_CREDIT_INSUFFICIENT',
            details: { availableCents: 0 },
          },
          'STORE_CREDIT_INSUFFICIENT',
        ),
      ),
    ).toEqual({ code: 'STORE_CREDIT_INSUFFICIENT', availableCents: 0 });
    expect(
      storeCreditCheckoutFailure(
        err(
          {
            error: 'STORE_CREDIT_EXCEEDS_TOTAL',
            details: { totalCents: 30000 },
          },
          'STORE_CREDIT_EXCEEDS_TOTAL',
        ),
      ),
    ).toEqual({ code: 'STORE_CREDIT_EXCEEDS_TOTAL', totalCents: 30000 });
    expect(
      storeCreditCheckoutFailure(err({}, 'STORE_CREDIT_INSUFFICIENT')),
    ).toEqual({ code: 'STORE_CREDIT_INSUFFICIENT', availableCents: null });
    expect(storeCreditCheckoutFailure(err({}, 'PROMO_RE_QUOTE'))).toBeNull();
    expect(storeCreditCheckoutFailure(new Error('x'))).toBeNull();
  });

  it('cancel v2 sends refundDestination {type: STORE_CREDIT} (and nothing else in it)', async () => {
    expect(
      CancelSaleInputSchema.safeParse({
        reason: 'CUSTOMER_REQUEST',
        refundDestination: { type: 'STORE_CREDIT', clabe: '1' },
      }).success,
    ).toBe(false);
    request.mockReturnValueOnce(
      of(
        axiosResponse({
          outcome: 'CANCELED',
          saleId: SALE,
          status: 'CANCELED',
          refundedCents: 45900,
          restockedItems: [],
          canceledAt: '2026-12-10T18:00:00.000Z',
          refund: null,
        }),
      ) as never,
    );
    await client.cancelSale(SALE, {
      reason: 'CUSTOMER_REQUEST',
      cashierUserId: CASHIER,
      customer: { phoneCountryCode: '52', phone: '5512345678' },
      idempotencyKey: 'k1',
      refundDestination: { type: 'STORE_CREDIT' },
    });
    const sent = request.mock.calls[0][0] as { data: unknown };
    expect(sent.data).toEqual({
      phoneCountryCode: '52',
      phone: '5512345678',
      reason: 'CUSTOMER_REQUEST',
      cashierUserId: CASHIER,
      refundDestination: { type: 'STORE_CREDIT' },
    });
  });
});
