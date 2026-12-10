import { Logger } from '@nestjs/common';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import {
  STORE_CREDIT_REST_PENDING_REPLY,
  STORE_CREDIT_REST_UNREAD_REPLY,
} from '../domain/store-credit';
import { parseMinimalCart } from './minimal-cart.service';
import { MinimalPaymentService } from './minimal-payment.service';

/**
 * natural-language T19k (S23, re-verify of c338c6cf W-a/W-b): an order
 * placed with store credit whose remaining amount is unknown never shows
 * the payment buttons. The payment-step resume (after a team answer) and
 * the «¿lo puedo pagar en tienda?» question read the order history once
 * (`debtCents`) first; still unknown → no buttons (neutral copy). The
 * checkout copy promises nothing the bot does not do on its own.
 */
const SENDER = '5215550001111';
const SALE = '55555555-5555-4555-8555-555555555555';
const FOLIO = 'A-202612-000050';
const PICKUP = {
  checkoutKey: '33333333-3333-4333-8333-333333333333',
  location: null,
};

function setup(history?: unknown) {
  const store = new InMemoryConversationStore();
  const api = {
    getOrderHistory: jest.fn(() =>
      history === undefined
        ? Promise.reject(new ChatbotApiError('x', 503, {}, null))
        : Promise.resolve(history),
    ),
    getPaymentDetails: jest.fn(),
  };
  const payment = new MinimalPaymentService(
    api as unknown as ChatbotApiClient,
    store,
  );
  return {
    api,
    payment,
    seed: (placedSale: Record<string, unknown>) =>
      store.create(SENDER, {
        lastMessageAt: '2026-12-10T00:00:00.000Z',
        data: {
          minimalCart: { items: [], idempotencyKey: '', placedSale },
        },
      }),
    placed: async () =>
      parseMinimalCart((await store.get(SENDER))?.data.minimalCart)?.placedSale,
  };
}

const unknownDue = {
  saleId: SALE,
  folio: FOLIO,
  totalCents: 3000,
  amountDueUnknown: true,
  pickup: PICKUP,
};
const owes = (debtCents: number) => [
  {
    saleId: SALE,
    folio: FOLIO,
    totalCents: 3000,
    paidCents: 3000 - debtCents,
    debtCents,
    payments: [],
    items: [],
  },
];

describe('amount due unknown: no payment buttons (T19k W-a)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('paymentResume: history unreadable → no step (no buttons)', async () => {
    const h = setup();
    await h.seed(unknownDue);
    expect(await h.payment.paymentResume(SENDER)).toBeNull();
    expect(h.api.getOrderHistory).toHaveBeenCalledTimes(1);
  });

  it('paymentResume: the rest is read from the history first → the step, amount stored', async () => {
    const h = setup(owes(2000));
    await h.seed(unknownDue);
    const resume = await h.payment.paymentResume(SENDER);
    expect(resume?.interactive.type).toBe('buttons');
    expect(resume?.paymentOffer).toEqual({ saleId: SALE });
    expect(h.api.getOrderHistory).toHaveBeenCalledTimes(1);
    const placed = await h.placed();
    expect(placed).toMatchObject({ amountDueCents: 2000 });
    expect(placed).not.toHaveProperty('amountDueUnknown');
  });

  it('paymentResume: the history says nothing is left → paid, no step', async () => {
    const h = setup(owes(0));
    await h.seed(unknownDue);
    expect(await h.payment.paymentResume(SENDER)).toBeNull();
    expect(await h.placed()).toMatchObject({ paid: true });
  });

  it('payInStoreAsk: history unreadable → neutral copy, no buttons, no offer', async () => {
    const h = setup();
    await h.seed(unknownDue);
    const ask = await h.payment.payInStoreAsk(SENDER, SALE);
    expect(ask).toEqual({ reply: STORE_CREDIT_REST_UNREAD_REPLY });
    expect(h.api.getOrderHistory).toHaveBeenCalledTimes(1);
  });

  it('payInStoreAsk: the rest is read from the history first → the confirm buttons', async () => {
    const h = setup(owes(2000));
    await h.seed(unknownDue);
    const ask = await h.payment.payInStoreAsk(SENDER, SALE);
    expect(ask?.interactive?.type).toBe('buttons');
    expect(ask?.paymentOffer).toEqual({ saleId: SALE });
    expect(await h.placed()).toMatchObject({ amountDueCents: 2000 });
  });

  it('placedOrderStatus / paymentDetails: history unreadable → the neutral copy (no promise of a proactive message)', async () => {
    const h = setup();
    await h.seed(unknownDue);
    expect(await h.payment.placedOrderStatus(SENDER)).toEqual({
      reply: STORE_CREDIT_REST_UNREAD_REPLY,
    });
    expect(await h.payment.paymentDetails(SENDER)).toEqual({
      reply: STORE_CREDIT_REST_UNREAD_REPLY,
    });
    expect(h.api.getPaymentDetails).not.toHaveBeenCalled();
  });

  it('still holds: an order without credit → resume and pay-in-store buttons, no history read', async () => {
    const h = setup();
    await h.seed({
      saleId: SALE,
      folio: FOLIO,
      totalCents: 3000,
      pickup: PICKUP,
    });
    const resume = await h.payment.paymentResume(SENDER);
    expect(resume?.interactive.type).toBe('buttons');
    const ask = await h.payment.payInStoreAsk(SENDER, SALE);
    expect(ask?.interactive?.type).toBe('buttons');
    expect(h.api.getOrderHistory).not.toHaveBeenCalled();
  });
});

describe('unknown rest copy (T19k W-b)', () => {
  it('promises nothing proactive: the customer writes and the amount is confirmed then', () => {
    expect(STORE_CREDIT_REST_PENDING_REPLY).toBe(
      'Su pedido quedó registrado con su saldo a favor; cuando quiera pagar lo que resta, escríbame y le confirmo el monto.',
    );
    expect(STORE_CREDIT_REST_PENDING_REPLY).not.toContain('por aquí');
    expect(STORE_CREDIT_REST_UNREAD_REPLY).toBe(
      'Su pedido ya tiene aplicado su saldo a favor, pero en este momento no pude consultar cuánto resta por pagar. Escríbame de nuevo en unos minutos y se lo confirmo.',
    );
  });
});
