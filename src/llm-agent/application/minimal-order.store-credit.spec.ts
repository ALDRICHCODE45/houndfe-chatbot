import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import type { CustomerCheckoutContext } from '../../chatbot-api/domain/dtos/checkout-context.dto';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import { FakeShippingQuoteClient } from '../../chatbot-api/infrastructure/fake-shipping-quote.client';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import { InMemoryConversationGateStore } from '../../conversation-gates/infrastructure/in-memory-conversation-gate.store';
import { ConversationGates } from '../../conversation-gates/application/conversation-gates';
import { MINIMAL_ORDER_SUMMARY_HEADING } from '../domain/minimal-order-confirmation';
import { MinimalCartService, parseMinimalCart } from './minimal-cart.service';
import { MinimalCheckoutService } from './minimal-checkout.service';
import {
  MINIMAL_ORDER_CHANGED_REPLY,
  MinimalOrderService,
} from './minimal-order.service';
import { MinimalPaymentService } from './minimal-payment.service';
import { MinimalShippingService } from './minimal-shipping.service';

/**
 * natural-language T19i (S23; owner L41; backend contract T4 §8.2): with
 * CHATBOT_API_CANCEL_V2 on and a store credit balance > 0, placing an order
 * first asks «Tiene $X de saldo a favor. ¿Lo usamos en este pedido?» [Sí,
 * usar saldo] [No]; yes → the summary shows the credit and what is left
 * to pay and the checkout sends `sale.storeCreditCents = min(balance,
 * total)`; a fully covered order skips the payment step. No balance, a new
 * customer or the flag off → today's checkout, unchanged.
 */
const SENDER = '5215550001111';
const CASHIER = '99999999-9999-4999-8999-999999999999';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const SALE = '55555555-5555-4555-8555-555555555555';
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

const createdSale = (patch: Record<string, unknown> = {}) => ({
  saleId: SALE,
  folio: 'A-202612-000050',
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

function setup(
  options: {
    flag?: boolean;
    balance?: number | 'absent' | 'error';
    newCustomer?: boolean;
    gates?: boolean;
  } = {},
) {
  const store = new InMemoryConversationStore();
  let balance = options.balance ?? 45900;
  // T19j (W2): the newest outbound id the sender got (T19d rule).
  const outbound = { last: null as string | null, n: 0 };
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
    getCustomerCheckoutContext: jest.fn(() =>
      Promise.resolve(
        options.newCustomer === true
          ? ({ status: 'not_found' } as CustomerCheckoutContext)
          : unique(),
      ),
    ),
    getCustomerByPhone: jest.fn(() =>
      balance === 'error'
        ? Promise.reject(new ChatbotApiError('x', 503, {}, null))
        : Promise.resolve({
            found: true,
            customer: {
              customerId: CUSTOMER,
              firstName: 'Ana',
              lastName: null,
              phoneCountryCode: '52',
              phone: '5550001111',
              preferredPaymentMethod: null,
              address: null,
              ...(balance === 'absent'
                ? {}
                : { storeCreditBalanceCents: balance }),
            },
          }),
    ),
    createCheckout: jest.fn(),
    getCheckoutStatus: jest.fn(() =>
      Promise.resolve({ status: 'not_observed', checkout: null }),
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
  api.createCheckout.mockImplementation((payload: unknown) => {
    const credit = (payload as { sale: { storeCreditCents?: number } }).sale
      .storeCreditCents;
    return Promise.resolve({
      status: 'created',
      sale: createdSale(
        credit === undefined
          ? {}
          : {
              storeCreditAppliedCents: credit,
              storeCreditBalanceCents:
                (typeof balance === 'number' ? balance : 0) - credit,
              paidCents: credit,
              debtCents: 3000 - credit,
              paymentStatus: credit >= 3000 ? 'PAID' : 'PARTIAL',
            },
      ),
      pickupLocation: null,
    });
  });
  const client = api as unknown as ChatbotApiClient;
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId'
        ? CASHIER
        : key === 'CHATBOT_API_CANCEL_V2'
          ? (options.flag ?? true)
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
  const gates =
    options.gates === true
      ? new ConversationGates(new InMemoryConversationGateStore())
      : undefined;
  const order = new MinimalOrderService(
    client,
    store,
    cart,
    checkout,
    config,
    shipping,
    undefined,
    undefined,
    gates,
    undefined,
    undefined,
    () => Promise.resolve(outbound.last),
  );
  const payment = new MinimalPaymentService(client, store);
  if (options.newCustomer === true)
    // A prospect: the pickup name is known locally.
    void checkout;
  return {
    api,
    store,
    order,
    payment,
    checkout,
    gates,
    outbound,
    /** Meta accepted `reply` (its onSent gets the new outbound id). */
    deliver: <T extends { onSent?: (ids?: readonly string[]) => void }>(
      reply: T,
    ): T => {
      outbound.n += 1;
      outbound.last = `wamid.out${outbound.n}`;
      reply.onSent?.([outbound.last]);
      return reply;
    },
    /** Another message reached the customer after the question. */
    sendOther: () => {
      outbound.n += 1;
      outbound.last = `wamid.other${outbound.n}`;
    },
    setCartQuantity: async (quantity: number) => {
      const raw = (await store.get(SENDER))?.data.minimalCart as Record<
        string,
        unknown
      >;
      await store.commitMinimalCart(
        SENDER,
        raw,
        {
          ...(raw as object),
          items: [{ productId: PRODUCT, quantity, unitPriceCents: 1500 }],
          expectedTotalCents: 1500 * quantity,
          shipping: {
            mode: 'pickup',
            cartPin: [
              {
                productId: PRODUCT,
                quantity,
                unitPriceCents: 1500,
                finalPriceCents: 1500 * quantity,
              },
            ],
          },
        },
        '2026-12-10T00:00:01.000Z',
      );
    },
    setBalance: (cents: number) => {
      balance = cents;
    },
    seedCart: (quantity = 2) =>
      store.create(SENDER, {
        lastMessageAt: '2026-12-10T00:00:00.000Z',
        data: {
          minimalCart: {
            items: [{ productId: PRODUCT, quantity, unitPriceCents: 1500 }],
            idempotencyKey: '',
            expectedTotalCents: 1500 * quantity,
            shipping: {
              mode: 'pickup',
              cartPin: [
                {
                  productId: PRODUCT,
                  quantity,
                  unitPriceCents: 1500,
                  finalPriceCents: 1500 * quantity,
                },
              ],
            },
          },
        },
      }),
    minimalCart: async () =>
      parseMinimalCart((await store.get(SENDER))?.data.minimalCart),
  };
}

type H = ReturnType<typeof setup>;
const OFFER = 'Tiene $459.00 de saldo a favor. ¿Lo usamos en este pedido?';
const payloadOf = (h: H, n = 0) =>
  (h.api.createCheckout.mock.calls as unknown as Array<[{ sale: object }]>)[
    n
  ][0];

async function prepare(h: H, id = 'wamid.o1') {
  return h.deliver(await h.order.prepareOrder(SENDER, EVENT(id)));
}
const yes = (h: H, id = 'wamid.o9') =>
  h.order.consume({ senderId: SENDER, text: 'SÍ', inboundEvent: EVENT(id) });
async function answerCredit(h: H, use: boolean, id = 'wamid.c1') {
  const reference = h.order.storeCreditOfferStatus(SENDER)?.reference ?? null;
  return h.deliver(
    await h.order.answerStoreCredit(SENDER, use, reference, EVENT(id)),
  );
}

describe('store credit at checkout (T19i)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('balance > 0: the offer comes before the summary (no summary pending yet, nothing created)', async () => {
    const h = setup();
    await h.seedCart();
    const offer = await prepare(h);
    expect(offer.reply).toBe(OFFER);
    expect(offer.onSent).toBeDefined();
    expect(h.order.offerStatus(SENDER)).toBeNull();
    expect(h.order.storeCreditOfferStatus(SENDER)).toMatchObject({
      armed: true,
    });
    expect(h.api.getCustomerByPhone).toHaveBeenCalledWith('52', '5550001111');
    expect(h.api.createCheckout).not.toHaveBeenCalled();
  });

  it('yes, fully covered: the summary shows the credit; SÍ sends storeCreditCents = total; the order is paid (no payment step)', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    const summary = await answerCredit(h, true);
    expect(summary.reply).toContain(MINIMAL_ORDER_SUMMARY_HEADING);
    expect(summary.reply).toContain('*Total a pagar: $30.00*');
    expect(summary.reply).toContain('*Saldo a favor:* -$30.00');
    expect(summary.reply).toContain(
      '*Resta por pagar: $0.00* (se paga completo con su saldo a favor)',
    );
    const done = await yes(h);
    expect(payloadOf(h).sale).toMatchObject({
      expectedTotalCents: 3000,
      storeCreditCents: 3000,
    });
    expect(done?.reply).toContain('*Saldo a favor:* -$30.00');
    expect(done?.reply).toContain(
      'Su pedido quedó pagado con su saldo a favor.',
    );
    expect(done?.reply).not.toContain('¿Cómo desea pagar?');
    expect(done?.interactive).toBeUndefined();
    expect(done?.paymentOffer).toBeUndefined();
    expect((await h.minimalCart())?.placedSale).toMatchObject({
      saleId: SALE,
      paid: true,
      storeCreditCents: 3000,
    });
  });

  it('yes, partly covered: min(balance, total); what is left goes to the payment step with the remaining amount', async () => {
    const h = setup({ balance: 1000 });
    await h.seedCart();
    expect((await prepare(h)).reply).toBe(
      'Tiene $10.00 de saldo a favor. ¿Lo usamos en este pedido?',
    );
    const summary = await answerCredit(h, true);
    expect(summary.reply).toContain('*Saldo a favor:* -$10.00');
    expect(summary.reply).toContain('*Resta por pagar: $20.00*');
    const done = await yes(h);
    expect(payloadOf(h).sale).toMatchObject({ storeCreditCents: 1000 });
    expect(done?.reply).toContain('*Resta por pagar: $20.00*');
    expect(done?.interactive?.type).toBe('buttons');
    expect(done?.paymentOffer).toEqual({ saleId: SALE });
    expect((await h.minimalCart())?.placedSale).toMatchObject({
      storeCreditCents: 1000,
    });
    expect((await h.minimalCart())?.placedSale).not.toHaveProperty('paid');
    const details = await h.payment.paymentDetails(SENDER);
    expect(details?.reply).toContain('Resta por pagar: $20.00');
    expect(details?.reply).not.toContain('Total a pagar: $30.00');
  });

  it('no: the summary and the checkout as today (no credit lines, no storeCreditCents); not asked again', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    const summary = await answerCredit(h, false);
    expect(summary.reply).toContain(MINIMAL_ORDER_SUMMARY_HEADING);
    expect(summary.reply).not.toContain('Saldo a favor');
    expect((await prepare(h, 'wamid.o2')).reply).toContain(
      MINIMAL_ORDER_SUMMARY_HEADING,
    );
    await yes(h);
    expect(payloadOf(h).sale).not.toHaveProperty('storeCreditCents');
  });

  it.each([
    ['sí', true],
    ['sí, úsalo', true],
    ['no', false],
    ['no, gracias', false],
  ])('typed «%s» answers the armed offer', async (text, use) => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    const summary = await h.order.consume({
      senderId: SENDER,
      text,
      inboundEvent: EVENT('wamid.t1'),
    });
    expect(summary?.reply).toContain(MINIMAL_ORDER_SUMMARY_HEADING);
    expect(summary?.reply.includes('*Saldo a favor:*')).toBe(use);
  });

  it('an unrelated message spends the offer (not ours: null)', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    expect(
      await h.order.consume({
        senderId: SENDER,
        text: '¿a qué hora abren?',
        inboundEvent: EVENT('wamid.t1'),
      }),
    ).toBeNull();
    expect(h.order.storeCreditOfferStatus(SENDER)).toBeNull();
  });

  it('a typed «sí» before the offer was sent (not armed) does not answer it', async () => {
    const h = setup();
    await h.seedCart();
    await h.order.prepareOrder(SENDER, EVENT('wamid.o1'));
    expect(
      await h.order.consume({
        senderId: SENDER,
        text: 'sí',
        inboundEvent: EVENT('wamid.t1'),
      }),
    ).toBeNull();
  });

  it.each([
    ['balance 0', { balance: 0 }],
    ['older backend (no balance key)', { balance: 'absent' as const }],
    ['balance read failed', { balance: 'error' as const }],
    ['flag off', { flag: false }],
  ])(
    '%s: the summary comes directly and the checkout is unchanged',
    async (_label, options) => {
      const h = setup(options);
      await h.seedCart();
      const offer = await prepare(h);
      expect(offer.reply).toContain(MINIMAL_ORDER_SUMMARY_HEADING);
      expect(offer.reply).not.toContain('saldo a favor');
      const done = await yes(h);
      expect(payloadOf(h).sale).not.toHaveProperty('storeCreditCents');
      expect(done?.reply).toContain('¿Cómo desea pagar?');
      if ('flag' in options)
        expect(h.api.getCustomerByPhone).not.toHaveBeenCalled();
    },
  );

  it('STORE_CREDIT_INSUFFICIENT {availableCents}: nothing created; the offer again with the available amount; yes sends it', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    await answerCredit(h, true);
    // The balance changes between the read and the checkout (a POS sale).
    h.api.createCheckout.mockImplementationOnce(() => {
      h.setBalance(1000);
      return Promise.reject(
        new ChatbotApiError(
          'x',
          422,
          { error: 'STORE_CREDIT_INSUFFICIENT', availableCents: 1000 },
          'STORE_CREDIT_INSUFFICIENT',
        ),
      );
    });
    const again = await yes(h);
    expect(again?.reply).toBe(
      'Su saldo a favor cambió; no se creó ningún pedido. Tiene $10.00 de saldo a favor. ¿Lo usamos en este pedido?',
    );
    if (again !== null) h.deliver(again);
    expect((await h.minimalCart())?.placedSale).toBeUndefined();
    expect((await h.minimalCart())?.idempotencyKey).toBe('');
    await answerCredit(h, true, 'wamid.c2');
    await yes(h, 'wamid.o10');
    expect(payloadOf(h, 1).sale).toMatchObject({ storeCreditCents: 1000 });
  });

  it('STORE_CREDIT_INSUFFICIENT with nothing available: the summary without credit for a fresh SÍ', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    await answerCredit(h, true);
    h.api.createCheckout.mockImplementationOnce(() => {
      h.setBalance(0);
      return Promise.reject(
        new ChatbotApiError(
          'x',
          422,
          {
            error: 'STORE_CREDIT_INSUFFICIENT',
            details: { availableCents: 0 },
          },
          'STORE_CREDIT_INSUFFICIENT',
        ),
      );
    });
    const again = await yes(h);
    expect(again?.reply).toContain(
      'Su saldo a favor cambió; no se creó ningún pedido.',
    );
    expect(again?.reply).toContain(MINIMAL_ORDER_SUMMARY_HEADING);
    expect(again?.reply).not.toContain('*Saldo a favor:*');
  });

  it('STORE_CREDIT_EXCEEDS_TOTAL: nothing created; the updated summary for a fresh SÍ', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    await answerCredit(h, true);
    h.api.createCheckout.mockRejectedValueOnce(
      new ChatbotApiError(
        'x',
        422,
        { error: 'STORE_CREDIT_EXCEEDS_TOTAL', totalCents: 2500 },
        'STORE_CREDIT_EXCEEDS_TOTAL',
      ),
    );
    const again = await yes(h);
    expect(again?.reply.startsWith(MINIMAL_ORDER_CHANGED_REPLY)).toBe(true);
    expect(again?.reply).toContain(MINIMAL_ORDER_SUMMARY_HEADING);
  });

  it('a new customer (createIfAbsent) is never offered credit', async () => {
    const h = setup({ newCustomer: true });
    await h.seedCart();
    await h.checkout.updateDetails(SENDER, {
      label: null,
      firstName: 'Ana',
      lastName: null,
      street: null,
      exteriorNumber: null,
      interiorNumber: null,
      zipCode: null,
      neighborhood: null,
      municipality: null,
      city: null,
      state: null,
      visualReferences: null,
      carrierPhone: null,
      useNewAddress: false,
    });
    const offer = await prepare(h);
    expect(offer.reply).not.toContain('saldo a favor');
    expect(h.api.getCustomerByPhone).not.toHaveBeenCalled();
  });

  it('durable gates: the credit summary survives the gate round trip (restart-safe) and SÍ still places it', async () => {
    const h = setup({ gates: true });
    await h.seedCart();
    await h.gates!.begin(SENDER);
    await prepare(h);
    await answerCredit(h, true);
    await h.gates!.settle(SENDER);
    await h.gates!.begin(SENDER);
    expect(h.order.offerStatus(SENDER)).not.toBeNull();
    const done = await yes(h);
    await h.gates!.settle(SENDER);
    expect(payloadOf(h).sale).toMatchObject({ storeCreditCents: 3000 });
    expect(done?.reply).toContain(
      'Su pedido quedó pagado con su saldo a favor.',
    );
  });
});

describe('store credit offer binding (T19j W1, W2)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('W1: a tap on an older offer records nothing and re-shows the current offer (same reference)', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    const older = h.order.storeCreditOfferStatus(SENDER)!.reference;
    // The offer is presented again (another route, a later «hacer pedido»).
    h.order.dismiss(SENDER);
    await prepare(h, 'wamid.o2');
    const current = h.order.storeCreditOfferStatus(SENDER)!.reference;
    expect(current).not.toBe(older);
    const tapped = h.deliver(
      await h.order.answerStoreCredit(SENDER, true, older, EVENT('wamid.c1')),
    );
    expect(tapped.reply).toBe(OFFER);
    expect(tapped.interactive).toMatchObject({
      buttons: [{ id: `store_credit:yes:${current}` }, expect.anything()],
    });
    expect(h.order.offerStatus(SENDER)).toBeNull();
    expect(h.order.storeCreditOfferStatus(SENDER)).toMatchObject({
      reference: current,
      armed: true,
    });
    // Nothing was recorded: the current offer still decides.
    const summary = await answerCredit(h, false);
    expect(summary.reply).toContain(MINIMAL_ORDER_SUMMARY_HEADING);
    expect(summary.reply).not.toContain('*Saldo a favor:*');
  });

  it('W1: a tap on an older offer with no live one asks again (nothing recorded, no summary)', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    const older = h.order.storeCreditOfferStatus(SENDER)!.reference;
    h.order.dismiss(SENDER);
    const tapped = h.deliver(
      await h.order.answerStoreCredit(SENDER, true, older, EVENT('wamid.c1')),
    );
    expect(tapped.reply).toBe(OFFER);
    expect(h.order.offerStatus(SENDER)).toBeNull();
    expect(h.order.storeCreditOfferStatus(SENDER)?.reference).not.toBe(older);
  });

  it('W1: the answer is bound to the cart it was given for (a changed cart is offered again)', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    await answerCredit(h, true);
    await h.setCartQuantity(3);
    h.order.dismiss(SENDER);
    const again = await prepare(h, 'wamid.o2');
    expect(again.reply).toBe(OFFER);
    expect(h.order.offerStatus(SENDER)).toBeNull();
  });

  it('still holds: the same cart re-presented keeps the answer (no second offer)', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    await answerCredit(h, true);
    h.order.dismiss(SENDER);
    const again = await prepare(h, 'wamid.o2');
    expect(again.reply).toContain(MINIMAL_ORDER_SUMMARY_HEADING);
    expect(again.reply).toContain('*Saldo a favor:* -$30.00');
  });

  it('W2: a typed «sí» after another outbound message is not an answer (spent, nothing recorded)', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    h.sendOther();
    expect(
      await h.order.consume({
        senderId: SENDER,
        text: 'sí',
        inboundEvent: EVENT('wamid.t1'),
      }),
    ).toBeNull();
    expect(h.order.storeCreditOfferStatus(SENDER)).toBeNull();
    // Not recorded: the next «hacer pedido» asks again.
    expect((await prepare(h, 'wamid.o2')).reply).toBe(OFFER);
  });

  it('W2: the outbound record unreadable → fails closed (null)', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    h.outbound.last = null;
    expect(
      await h.order.consume({
        senderId: SENDER,
        text: 'sí',
        inboundEvent: EVENT('wamid.t1'),
      }),
    ).toBeNull();
  });

  it('still holds: a tap is not gated by the last outbound (the button binds it)', async () => {
    const h = setup();
    await h.seedCart();
    await prepare(h);
    h.sendOther();
    const summary = await answerCredit(h, true);
    expect(summary.reply).toContain('*Saldo a favor:* -$30.00');
  });
});
