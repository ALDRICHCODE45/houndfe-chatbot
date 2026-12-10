import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import type { CustomerCheckoutContext } from '../../chatbot-api/domain/dtos/checkout-context.dto';
import {
  ChatbotApiError,
  UpstreamError,
} from '../../chatbot-api/domain/errors';
import { FakeShippingQuoteClient } from '../../chatbot-api/infrastructure/fake-shipping-quote.client';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import { MINIMAL_ORDER_SUMMARY_HEADING } from '../domain/minimal-order-confirmation';
import { MinimalCartService, parseMinimalCart } from './minimal-cart.service';
import { MinimalCheckoutService } from './minimal-checkout.service';
import {
  MINIMAL_ORDER_AMBIGUOUS_OUTCOME_REPLY,
  MinimalOrderService,
} from './minimal-order.service';
import { MinimalPaymentService } from './minimal-payment.service';
import { MinimalShippingService } from './minimal-shipping.service';

/**
 * natural-language T19j (S23, verify of 59d98d71 B1): an order placed with
 * store credit keeps the credit on every path that completes it — the
 * normal 201, the next turn's recovery (`/checkouts/status` succeeded or
 * succeeded_unverified) and the in-place status read after an uncertain
 * 201. Paid / amount due come from the backend (`paymentStatus`,
 * `debtCents`), else the status `paymentState`, else the credit SENT under
 * the key (persisted next to it). A payload that carried store credit never
 * shows the full total as what is left to pay; when the rest cannot be
 * known, no bank details with a wrong amount are given.
 */
const SENDER = '5215550001111';
const CASHIER = '99999999-9999-4999-8999-999999999999';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const SALE = '55555555-5555-4555-8555-555555555555';
const FOLIO = 'A-202612-000050';
const EVENT = (messageId: string) => ({
  receivingPhoneNumberId: '123456789012345',
  senderId: SENDER,
  messageId,
});

const unique = (): CustomerCheckoutContext => ({
  status: 'unique',
  customer: { customerId: CUSTOMER, firstName: 'Ana', lastName: null },
  addresses: [],
  nextAfterAddressId: null,
});

const fullSale = (patch: Record<string, unknown> = {}) => ({
  saleId: SALE,
  folio: FOLIO,
  paymentStatus: 'CREDIT',
  channel: 'ONLINE',
  deliveryStatus: 'PENDING',
  totalCents: 3000,
  paidCents: 0,
  debtCents: 3000,
  confirmedAt: '2026-12-10T18:00:00.000Z',
  discountCents: 0,
  fulfillmentMode: 'PICKUP',
  ...patch,
});

const succeeded = (
  sale: Record<string, unknown>,
  top: Record<string, unknown> = {},
) => ({
  status: 'succeeded',
  checkout: {
    status: 'created',
    customer: {
      resolution: 'existing',
      customerId: CUSTOMER,
      firstName: 'Ana',
      lastName: null,
    },
    address: null,
    sale: fullSale(sale),
    pickupLocation: null,
  },
  ...top,
});

const unverified = (
  sale: Record<string, unknown> = {},
  top: Record<string, unknown> = {},
) => ({
  status: 'succeeded_unverified',
  checkout: { sale: { saleId: SALE, folio: FOLIO, totalCents: 3000, ...sale } },
  ...top,
});

function setup(options: { balance?: number; history?: unknown } = {}) {
  const store = new InMemoryConversationStore();
  const balance = options.balance ?? 45900;
  let wamids = 0;
  let lastOutbound: string | null = null;
  const api = {
    searchCatalog: jest.fn(() =>
      Promise.resolve([
        {
          productId: PRODUCT,
          name: 'Ibuprofeno',
          price: { priceCents: 1500 },
          variants: [],
        },
      ]),
    ),
    getStock: jest.fn(() =>
      Promise.resolve({
        productId: PRODUCT,
        name: 'Ibuprofeno',
        stock: { status: 'available', quantity: 10 },
        variants: [],
      }),
    ),
    evaluateCart: jest.fn((items: Array<{ quantity: number }>) =>
      Promise.resolve({
        items: items.map((item) => ({
          productId: PRODUCT,
          variantId: null,
          quantity: item.quantity,
          unitPriceCents: 1500,
          originalPriceCents: 1500 * item.quantity,
          finalPriceCents: 1500 * item.quantity,
          discountAmountCents: 0,
          appliedPromotionTitle: null,
        })),
        promotionEvaluationStatus: 'fully_evaluated',
      }),
    ),
    getCustomerCheckoutContext: jest.fn(() => Promise.resolve(unique())),
    getCustomerByPhone: jest.fn(() =>
      Promise.resolve({
        found: true,
        customer: {
          customerId: CUSTOMER,
          firstName: 'Ana',
          lastName: null,
          phoneCountryCode: '52',
          phone: '5550001111',
          preferredPaymentMethod: null,
          address: null,
          storeCreditBalanceCents: balance,
        },
      }),
    ),
    createCheckout: jest.fn(),
    getCheckoutStatus: jest.fn(),
    getOrderHistory: jest.fn(() =>
      options.history === undefined
        ? Promise.reject(new ChatbotApiError('x', 503, {}, null))
        : Promise.resolve(options.history),
    ),
    getPaymentDetails: jest.fn(() =>
      Promise.resolve({
        id: 'pd',
        bankName: 'BBVA',
        beneficiary: 'HoundFe SA de CV',
        clabe: '012180001234567891',
        accountNumber: '0123456789',
        isActive: true,
        updatedAt: '2026-10-01T00:00:00.000Z',
      }),
    ),
  };
  const client = api as unknown as ChatbotApiClient;
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId'
        ? CASHIER
        : key === 'CHATBOT_API_CANCEL_V2'
          ? true
          : undefined,
  } as unknown as ConfigService;
  const cart = new MinimalCartService(client, store);
  const checkout = new MinimalCheckoutService(client, store);
  const shipping = new MinimalShippingService(
    store,
    cart,
    checkout,
    new FakeShippingQuoteClient(),
    { register: async () => undefined },
  );
  const order = new MinimalOrderService(
    client,
    store,
    cart,
    checkout,
    config,
    shipping,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => Promise.resolve(lastOutbound),
  );
  const payment = new MinimalPaymentService(client, store);
  const deliver = <T extends { onSent?: (ids?: readonly string[]) => void }>(
    reply: T,
  ): T => {
    wamids += 1;
    lastOutbound = `wamid.out${wamids}`;
    reply.onSent?.([lastOutbound]);
    return reply;
  };
  return {
    api,
    store,
    order,
    payment,
    deliver,
    seedCart: (patch: Record<string, unknown> = {}) =>
      store.create(SENDER, {
        lastMessageAt: '2026-12-10T00:00:00.000Z',
        data: {
          minimalCart: {
            items: [{ productId: PRODUCT, quantity: 2, unitPriceCents: 1500 }],
            idempotencyKey: '',
            expectedTotalCents: 3000,
            shipping: {
              mode: 'pickup',
              cartPin: [
                {
                  productId: PRODUCT,
                  quantity: 2,
                  unitPriceCents: 1500,
                  finalPriceCents: 3000,
                },
              ],
            },
            ...patch,
          },
        },
      }),
    minimalCart: async () =>
      parseMinimalCart((await store.get(SENDER))?.data.minimalCart),
    rawCart: async () =>
      (await store.get(SENDER))?.data.minimalCart as Record<string, unknown>,
  };
}

type H = ReturnType<typeof setup>;

/** Summary (with the credit when `use`) → SÍ whose POST is uncertain. */
async function placeUncertain(h: H, use: boolean | null) {
  await h.seedCart();
  const first = h.deliver(await h.order.prepareOrder(SENDER, EVENT('o1')));
  if (use !== null) {
    const reference = h.order.storeCreditOfferStatus(SENDER)?.reference ?? null;
    h.deliver(
      await h.order.answerStoreCredit(SENDER, use, reference, EVENT('c1')),
    );
  } else expect(first.reply).toContain(MINIMAL_ORDER_SUMMARY_HEADING);
  h.api.createCheckout.mockRejectedValueOnce(
    new ChatbotApiError('x', 503, {}, null),
  );
  const uncertain = await h.order.consume({
    senderId: SENDER,
    text: 'SÍ',
    inboundEvent: EVENT('y1'),
  });
  expect(uncertain?.reply).toBe(MINIMAL_ORDER_AMBIGUOUS_OUTCOME_REPLY);
}

const nextTurn = (h: H) =>
  h.order.consume({
    senderId: SENDER,
    text: 'hola',
    inboundEvent: EVENT('n1'),
  });

describe('store credit survives checkout recovery (T19j B1)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('the credit SENT is persisted next to the idempotency key (and only when sent)', async () => {
    const withCredit = setup({ balance: 1000 });
    await placeUncertain(withCredit, true);
    expect(await withCredit.rawCart()).toMatchObject({
      idempotencyStoreCreditCents: 1000,
    });
    const without = setup({ balance: 0 });
    await placeUncertain(without, null);
    expect(await without.rawCart()).not.toHaveProperty(
      'idempotencyStoreCreditCents',
    );
  });

  it('full credit, recovery `succeeded` with the credit fields: paid, no payment step', async () => {
    const h = setup();
    await placeUncertain(h, true);
    h.api.getCheckoutStatus.mockResolvedValueOnce(
      succeeded({
        paymentStatus: 'PAID',
        paidCents: 3000,
        debtCents: 0,
        storeCreditAppliedCents: 3000,
        storeCreditBalanceCents: 42900,
      }),
    );
    const done = await nextTurn(h);
    expect(done?.reply).toContain(
      'Su pedido quedó pagado con su saldo a favor.',
    );
    expect(done?.reply).not.toContain('¿Cómo desea pagar?');
    expect(done?.interactive).toBeUndefined();
    expect((await h.minimalCart())?.placedSale).toMatchObject({
      paid: true,
      storeCreditCents: 3000,
    });
  });

  it('full credit, recovery `succeeded` WITHOUT the credit fields: paid from paymentStatus/debtCents', async () => {
    const h = setup();
    await placeUncertain(h, true);
    h.api.getCheckoutStatus.mockResolvedValueOnce(
      succeeded({ paymentStatus: 'PAID', paidCents: 3000, debtCents: 0 }),
    );
    const done = await nextTurn(h);
    expect(done?.reply).toContain(
      'Su pedido quedó pagado con su saldo a favor.',
    );
    expect(done?.reply).not.toContain('¿Cómo desea pagar?');
    expect(done?.interactive).toBeUndefined();
    expect((await h.minimalCart())?.placedSale).toMatchObject({ paid: true });
    expect((await h.payment.paymentDetails(SENDER))?.reply).toBe(
      'Su pedido ya está pagado.',
    );
  });

  it('partial credit, recovery `succeeded` WITHOUT the credit fields: what is left = debtCents', async () => {
    const h = setup({ balance: 1000 });
    await placeUncertain(h, true);
    h.api.getCheckoutStatus.mockResolvedValueOnce(
      succeeded({ paymentStatus: 'PARTIAL', paidCents: 1000, debtCents: 2000 }),
    );
    const done = await nextTurn(h);
    expect(done?.reply).toContain('*Saldo a favor:* -$10.00');
    expect(done?.reply).toContain('*Resta por pagar: $20.00*');
    expect(done?.interactive?.type).toBe('buttons');
    expect((await h.minimalCart())?.placedSale).toMatchObject({
      storeCreditCents: 1000,
      amountDueCents: 2000,
    });
    const details = await h.payment.paymentDetails(SENDER);
    expect(details?.reply).toContain('Resta por pagar: $20.00');
    expect(details?.reply).not.toContain('Total a pagar: $30.00');
  });

  it('full credit, recovery `succeeded_unverified` (identity only): the credit sent under the key → paid', async () => {
    const h = setup();
    await placeUncertain(h, true);
    h.api.getCheckoutStatus.mockResolvedValueOnce(unverified());
    const done = await nextTurn(h);
    expect(done?.reply).toContain(
      'Su pedido quedó pagado con su saldo a favor.',
    );
    expect(done?.reply).not.toContain('¿Cómo desea pagar?');
    expect(done?.interactive).toBeUndefined();
    expect((await h.minimalCart())?.placedSale).toMatchObject({
      paid: true,
      storeCreditCents: 3000,
    });
  });

  it('partial credit, recovery `succeeded_unverified`: what is left = total − credit sent', async () => {
    const h = setup({ balance: 1000 });
    await placeUncertain(h, true);
    h.api.getCheckoutStatus.mockResolvedValueOnce(unverified());
    const done = await nextTurn(h);
    expect(done?.reply).toContain('*Resta por pagar: $20.00*');
    expect(done?.reply).not.toContain('*Total a pagar:* $30.00\n\n');
    expect((await h.minimalCart())?.placedSale).toMatchObject({
      storeCreditCents: 1000,
      amountDueCents: 2000,
    });
    const details = await h.payment.paymentDetails(SENDER);
    expect(details?.reply).toContain('Resta por pagar: $20.00');
  });

  it('`succeeded_unverified` with the backend fields (additive): they win over the local credit', async () => {
    const h = setup({ balance: 1000 });
    await placeUncertain(h, true);
    h.api.getCheckoutStatus.mockResolvedValueOnce(
      unverified({
        paymentStatus: 'PARTIAL',
        paidCents: 1200,
        debtCents: 1800,
        storeCreditAppliedCents: 1000,
      }),
    );
    const done = await nextTurn(h);
    expect(done?.reply).toContain('*Resta por pagar: $18.00*');
    expect((await h.minimalCart())?.placedSale).toMatchObject({
      amountDueCents: 1800,
    });
  });

  it('`succeeded_unverified` + top-level paymentState PAID: paid', async () => {
    const h = setup({ balance: 1000 });
    await placeUncertain(h, true);
    h.api.getCheckoutStatus.mockResolvedValueOnce(
      unverified({}, { paymentState: 'PAID' }),
    );
    const done = await nextTurn(h);
    expect(done?.reply).not.toContain('¿Cómo desea pagar?');
    expect(done?.interactive).toBeUndefined();
    expect((await h.minimalCart())?.placedSale).toMatchObject({ paid: true });
  });

  it('the rest cannot be known (no credit recorded, partially paid, no amounts): no full total, no bank details', async () => {
    const h = setup();
    // A slot written before the credit was persisted next to the key.
    await h.seedCart({
      idempotencyKey: '33333333-3333-4333-8333-333333333333',
      idempotencyFingerprint: 'a'.repeat(64),
      idempotencyAttempts: 1,
    });
    h.api.getCheckoutStatus.mockResolvedValueOnce(
      unverified({}, { paymentState: 'PARTIALLY_PAID' }),
    );
    const done = await nextTurn(h);
    expect(done?.reply).toContain(
      'Su pedido quedó registrado con su saldo a favor; cuando quiera pagar lo que resta, escríbame y le confirmo el monto.',
    );
    expect(done?.reply).not.toContain('Total a pagar');
    expect(done?.reply).not.toContain('¿Cómo desea pagar?');
    expect(done?.interactive).toBeUndefined();
    const details = await h.payment.paymentDetails(SENDER);
    expect(details?.reply).not.toContain('CLABE');
    expect(details?.reply).toContain(
      'no pude consultar cuánto resta por pagar',
    );
    expect(h.api.getPaymentDetails).not.toHaveBeenCalled();
  });

  it('the unknown rest is read from the order history when asked to pay (then the right amount)', async () => {
    const h = setup({
      history: [
        {
          saleId: SALE,
          folio: FOLIO,
          totalCents: 3000,
          paidCents: 1000,
          debtCents: 2000,
          payments: [],
          items: [],
        },
      ],
    });
    await h.seedCart({
      idempotencyKey: '33333333-3333-4333-8333-333333333333',
      idempotencyFingerprint: 'a'.repeat(64),
      idempotencyAttempts: 1,
    });
    h.api.getCheckoutStatus.mockResolvedValueOnce(
      unverified({}, { paymentState: 'PARTIALLY_PAID' }),
    );
    await nextTurn(h);
    const details = await h.payment.paymentDetails(SENDER);
    expect(details?.reply).toContain('Resta por pagar: $20.00');
    expect(details?.reply).toContain('CLABE');
    expect((await h.minimalCart())?.placedSale).toMatchObject({
      amountDueCents: 2000,
    });
  });

  it('in-place status read after an uncertain 201 (ownCheckout) keeps the credit', async () => {
    const h = setup({ balance: 1000 });
    await h.seedCart();
    h.deliver(await h.order.prepareOrder(SENDER, EVENT('o1')));
    const reference = h.order.storeCreditOfferStatus(SENDER)?.reference ?? null;
    h.deliver(
      await h.order.answerStoreCredit(SENDER, true, reference, EVENT('c1')),
    );
    h.api.createCheckout.mockRejectedValueOnce(new UpstreamError('bad', 201));
    h.api.getCheckoutStatus.mockResolvedValueOnce(unverified());
    const done = await h.order.consume({
      senderId: SENDER,
      text: 'SÍ',
      inboundEvent: EVENT('y1'),
    });
    expect(done?.reply).toContain('*Resta por pagar: $20.00*');
    expect((await h.minimalCart())?.placedSale).toMatchObject({
      storeCreditCents: 1000,
      amountDueCents: 2000,
    });
  });

  it('normal 201: «fully covered» comes from paymentStatus/debtCents (the applied field absent)', async () => {
    const h = setup();
    await h.seedCart();
    h.deliver(await h.order.prepareOrder(SENDER, EVENT('o1')));
    const reference = h.order.storeCreditOfferStatus(SENDER)?.reference ?? null;
    h.deliver(
      await h.order.answerStoreCredit(SENDER, true, reference, EVENT('c1')),
    );
    h.api.createCheckout.mockResolvedValueOnce({
      status: 'created',
      sale: fullSale({ paymentStatus: 'PAID', paidCents: 3000, debtCents: 0 }),
      pickupLocation: null,
    });
    const done = await h.order.consume({
      senderId: SENDER,
      text: 'SÍ',
      inboundEvent: EVENT('y1'),
    });
    expect(done?.reply).toContain(
      'Su pedido quedó pagado con su saldo a favor.',
    );
    expect(done?.interactive).toBeUndefined();
  });

  it('normal 201 partial: the amount due is debtCents (not total − applied)', async () => {
    const h = setup({ balance: 1000 });
    await h.seedCart();
    h.deliver(await h.order.prepareOrder(SENDER, EVENT('o1')));
    const reference = h.order.storeCreditOfferStatus(SENDER)?.reference ?? null;
    h.deliver(
      await h.order.answerStoreCredit(SENDER, true, reference, EVENT('c1')),
    );
    h.api.createCheckout.mockResolvedValueOnce({
      status: 'created',
      sale: fullSale({
        paymentStatus: 'PARTIAL',
        paidCents: 1000,
        debtCents: 2000,
        storeCreditAppliedCents: 1000,
        storeCreditBalanceCents: 0,
      }),
      pickupLocation: null,
    });
    const done = await h.order.consume({
      senderId: SENDER,
      text: 'SÍ',
      inboundEvent: EVENT('y1'),
    });
    expect(done?.reply).toContain('*Resta por pagar: $20.00*');
    expect(done?.interactive?.type).toBe('buttons');
    expect((await h.minimalCart())?.placedSale).toMatchObject({
      storeCreditCents: 1000,
      amountDueCents: 2000,
    });
  });

  it('still holds: a checkout without credit (normal 201) → full total and the payment step, placedSale unchanged', async () => {
    const h = setup({ balance: 0 });
    await h.seedCart();
    h.deliver(await h.order.prepareOrder(SENDER, EVENT('o1')));
    h.api.createCheckout.mockResolvedValueOnce({
      status: 'created',
      sale: fullSale(),
      pickupLocation: null,
    });
    const done = await h.order.consume({
      senderId: SENDER,
      text: 'SÍ',
      inboundEvent: EVENT('y1'),
    });
    expect(done?.reply).toContain('*Total a pagar:* $30.00');
    expect(done?.reply).toContain('¿Cómo desea pagar?');
    expect(done?.reply).not.toContain('saldo a favor');
    const placed = (await h.minimalCart())?.placedSale;
    expect(placed).not.toHaveProperty('amountDueCents');
    expect(placed).not.toHaveProperty('storeCreditCents');
    expect(placed).not.toHaveProperty('paid');
  });

  it.each([
    ['succeeded', () => succeeded({})],
    ['succeeded_unverified', () => unverified()],
  ])(
    'still holds: recovery (%s) of a checkout without credit → full total and the payment step',
    async (_label, status) => {
      const h = setup({ balance: 0 });
      await placeUncertain(h, null);
      h.api.getCheckoutStatus.mockResolvedValueOnce(status());
      const done = await nextTurn(h);
      expect(done?.reply).toContain('*Total a pagar:* $30.00');
      expect(done?.reply).toContain('¿Cómo desea pagar?');
      expect(done?.interactive?.type).toBe('buttons');
      const placed = (await h.minimalCart())?.placedSale;
      expect(placed).not.toHaveProperty('amountDueCents');
      expect(placed).not.toHaveProperty('paid');
      const details = await h.payment.paymentDetails(SENDER);
      expect(details?.reply).toContain('Total a pagar: $30.00');
    },
  );
});

describe('live payment state at recovery (T19j B1; contract T4.1)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('checkout-time debt but a live paymentState PAID (the rest was paid since): paid, no payment step', async () => {
    const h = setup({ balance: 1000 });
    await placeUncertain(h, true);
    h.api.getCheckoutStatus.mockResolvedValueOnce(
      succeeded(
        {
          paymentStatus: 'PARTIAL',
          paidCents: 1000,
          debtCents: 2000,
          storeCreditAppliedCents: 1000,
        },
        { paymentState: 'PAID' },
      ),
    );
    const done = await nextTurn(h);
    expect(done?.reply).toContain('Su pedido ya está pagado.');
    expect(done?.interactive).toBeUndefined();
    expect((await h.minimalCart())?.placedSale).toMatchObject({ paid: true });
  });
});
