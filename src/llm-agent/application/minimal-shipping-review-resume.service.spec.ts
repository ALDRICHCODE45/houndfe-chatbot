import type { ConfigService } from '@nestjs/config';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import type {
  CheckoutContextAddress,
  CustomerCheckoutContext,
} from '../../chatbot-api/domain/dtos/checkout-context.dto';
import type { ShippingChargeApprovedResolution } from '../../chatbot-api/domain/dtos/human-decisions-shipping-charge.dto';
import type { ShippingQuoteResponse } from '../../chatbot-api/domain/dtos/shipping-quote.dto';
import { UpstreamError } from '../../chatbot-api/domain/errors';
import { FakeShippingQuoteClient } from '../../chatbot-api/infrastructure/fake-shipping-quote.client';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import type { ShippingChargeReviewIntakeRequest } from '../../shipping-charge-reviews/application/shipping-charge-review-intake.service';
import type { ShippingChargeResumeResult } from '../../shipping-charge-reviews/domain/shipping-charge-review-resume';
import { MINIMAL_ORDER_SUMMARY_HEADING } from '../domain/minimal-order-confirmation';
import { MinimalCartService } from './minimal-cart.service';
import { MinimalCheckoutService } from './minimal-checkout.service';
import { MinimalOrderService } from './minimal-order.service';
import { MinimalShippingReviewResumeService } from './minimal-shipping-review-resume.service';
import { MinimalShippingService } from './minimal-shipping.service';

const SENDER = '5215550001111';
const PHONE_ID = '123456789012345';
const SOURCE = '6f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b';
const CASHIER = '99999999-9999-4999-8999-999999999999';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const ADDRESS = '33333333-3333-4333-8333-333333333333';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const SALE = '55555555-5555-4555-8555-555555555555';
const FUTURE = () => new Date(Date.now() + 30 * 60_000).toISOString();
const PAST = () => new Date(Date.now() - 60_000).toISOString();
const EVENT = (messageId: string) => ({
  receivingPhoneNumberId: PHONE_ID,
  senderId: SENDER,
  messageId,
});
const savedAddress = (): CheckoutContextAddress => ({
  id: ADDRESS,
  version: '2026-10-01T00:00:00.000Z',
  label: 'Casa',
  street: 'Av. Juárez',
  exteriorNumber: '10',
  interiorNumber: null,
  zipCode: '06000',
  neighborhood: 'Centro',
  municipality: 'Cuauhtémoc',
  city: null,
  state: 'Ciudad de México',
  visualReferences: null,
  carrierPhone: null,
});
const unique = (): CustomerCheckoutContext => ({
  status: 'unique',
  customer: { customerId: CUSTOMER, firstName: 'Ana', lastName: null },
  addresses: [savedAddress()],
  nextAfterAddressId: null,
});
const backendQuote = (
  overrides: Record<string, unknown> = {},
): ShippingQuoteResponse => ({
  quoteId: 'quote-fresh',
  expiresAt: FUTURE(),
  zoneStatus: 'CARRIER_ONLY',
  option: { carrier: 'Alpha', service: 'standard', etaDays: 4 },
  costCents: 30000,
  creditCents: 25000,
  customerChargeCents: 5000,
  currency: 'MXN',
  eta: { days: 4, reason: null },
  ...overrides,
});
const reviewAnswer = () =>
  backendQuote({
    quoteId: null,
    expiresAt: null,
    option: null,
    zoneStatus: 'SURCHARGE',
    costCents: 0,
    creditCents: 0,
    customerChargeCents: 0,
    eta: { days: null, reason: null },
    review: { type: 'SHIPPING_CHARGE', reasonCode: 'ORDER_OVER_LIMIT' },
    support: null,
  });
const approved = (
  overrides: Partial<ShippingChargeApprovedResolution> = {},
): ShippingChargeApprovedResolution =>
  ({
    source: 'REVIEW',
    outcome: 'APPROVED',
    resolvedAt: new Date().toISOString(),
    zoneStatus: 'CARRIER_ONLY',
    quoteId: 'shq_approved',
    expiresAt: FUTURE(),
    costCents: 30000,
    creditCents: 25000,
    customerChargeCents: 5000,
    currency: 'MXN',
    option: { carrier: 'Alpha', service: 'standard', etaDays: 4 },
    eta: { days: 4, reason: null },
    support: null,
    ...overrides,
  }) as ShippingChargeApprovedResolution;

async function setup(options: { failCommit?: boolean } = {}) {
  const store = new InMemoryConversationStore();
  const unit = { price: 1500 };
  const api = {
    searchCatalog: jest.fn(() =>
      Promise.resolve([
        {
          productId: PRODUCT,
          name: 'Ibuprofeno',
          price: { priceCents: unit.price },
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
          unitPriceCents: unit.price,
          originalPriceCents: unit.price * item.quantity,
          finalPriceCents: unit.price * item.quantity,
          discountAmountCents: 0,
          appliedPromotionTitle: null,
        })),
        promotionEvaluationStatus: 'fully_evaluated',
      }),
    ),
    getCustomerCheckoutContext: jest.fn(() => Promise.resolve(unique())),
    createCheckout: jest.fn(() =>
      Promise.resolve({
        status: 'created',
        sale: {
          saleId: SALE,
          folio: 'B-0042',
          paymentStatus: 'CREDIT',
          channel: 'ONLINE',
          deliveryStatus: 'PENDING',
          totalCents: 8000,
          paidCents: 0,
          debtCents: 8000,
          confirmedAt: '2026-12-03T00:00:00.000Z',
          discountCents: 0,
        },
      }),
    ),
    getCheckoutStatus: jest.fn(() =>
      Promise.resolve({ status: 'not_observed', checkout: null }),
    ),
  };
  const client = api as unknown as ChatbotApiClient;
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId' ? CASHIER : undefined,
  } as unknown as ConfigService;
  const cart = new MinimalCartService(client, store);
  const checkout = new MinimalCheckoutService(client, store);
  const quotes = new FakeShippingQuoteClient();
  const zones = { register: jest.fn(() => Promise.resolve()) };
  const reviewRequests: ShippingChargeReviewIntakeRequest[] = [];
  const reviews = {
    register: jest.fn((request: ShippingChargeReviewIntakeRequest) => {
      reviewRequests.push(request);
      return Promise.resolve({
        kind: 'registered' as const,
        decisionId: 'd-1',
        answer: 'CREATED' as const,
      });
    }),
  };
  const shipping = new MinimalShippingService(
    store,
    cart,
    checkout,
    quotes,
    zones,
    undefined,
    reviews,
  );
  const order = new MinimalOrderService(
    client,
    store,
    cart,
    checkout,
    config,
    shipping,
  );
  const resume = new MinimalShippingReviewResumeService(shipping, order);

  await store.create(SENDER, {
    lastMessageAt: new Date().toISOString(),
    data: {
      minimalCart: {
        items: [{ productId: PRODUCT, quantity: 2, unitPriceCents: 1500 }],
        idempotencyKey: '',
        expectedTotalCents: 3000,
      },
    },
  });
  const lookup = await checkout.lookup(SENDER, null);
  if (!lookup.ok || lookup.status !== 'unique') throw new Error('lookup');
  await checkout.selectAddress(SENDER, lookup.addresses[0].addressRef);
  const offer = await checkout.prepareConfirmation(SENDER, EVENT('d1'));
  offer.onSent?.();
  await checkout.consume({
    senderId: SENDER,
    text: 'SÍ',
    inboundEvent: EVENT('d2'),
  });
  // The quote needed a review: T2 registered it with these pins.
  quotes.enqueue(reviewAnswer());
  expect(await shipping.quote(SENDER)).toEqual({
    kind: 'shipping_review',
    review: 'registered',
  });
  const request = reviewRequests[0];
  quotes.calls.length = 0;
  if (options.failCommit === true)
    jest.spyOn(store, 'commitMinimalCart').mockResolvedValue(false);

  const intake = {
    sourceRequestId: SOURCE,
    type: 'SHIPPING_CHARGE' as const,
    phoneCountryCode: '52',
    phone: '5550001111',
    conversationRef: `wa:${SENDER}`,
    lastCustomerMessageAt: new Date().toISOString(),
    items: request.items,
    destination: request.destination,
    expectedTotalCents: request.expectedTotalCents,
  };
  const prepare = (
    resolution: ShippingChargeApprovedResolution = approved(),
    patch: { phone?: string } = {},
  ): Promise<ShippingChargeResumeResult> =>
    resume.prepare({
      senderId: SENDER,
      sourceRequestId: SOURCE,
      intake: { ...intake, ...patch },
      pins: request.pins,
      approved: resolution,
      receivingPhoneNumberId: PHONE_ID,
    });
  const minimalCart = async () =>
    (await store.get(SENDER))?.data.minimalCart as Record<string, unknown>;
  const patchCart = async (patch: Record<string, unknown>) => {
    const raw = (await store.get(SENDER))!.data.minimalCart;
    const ok = await store.commitMinimalCart(
      SENDER,
      raw,
      { ...(raw as object), ...patch },
      new Date().toISOString(),
    );
    if (!ok) throw new Error('fixture CAS failed');
  };
  return {
    store,
    api,
    unit,
    quotes,
    order,
    checkout,
    request,
    prepare,
    minimalCart,
    patchCart,
  };
}

const resumedOf = (result: ShippingChargeResumeResult) => {
  if (result.kind !== 'resumed') throw new Error(`not resumed: ${result.kind}`);
  return result.resume;
};

describe('MinimalShippingReviewResumeService (phase 2 S5: approved charge resumes checkout)', () => {
  it('the T2 pins are the cart lines with prices and the confirmed destination', async () => {
    const h = await setup();
    expect(h.request.pins).toEqual({
      cartLines: [
        {
          productId: PRODUCT,
          quantity: 2,
          unitPriceCents: 1500,
          finalPriceCents: 3000,
        },
      ],
      destination: {
        kind: 'saved',
        addressId: ADDRESS,
        version: '2026-10-01T00:00:00.000Z',
      },
    });
  });

  it('stores the approved quote like a normal quote (no backend call) and returns the unarmed summary with confirm buttons', async () => {
    const h = await setup();
    const resume = resumedOf(await h.prepare());
    expect(h.quotes.calls).toHaveLength(0);
    expect((await h.minimalCart()).shipping).toMatchObject({
      quoteId: 'shq_approved',
      zoneStatus: 'CARRIER_ONLY',
      customerChargeCents: 5000,
      support: null,
      cartPin: h.request.pins.cartLines,
      destinationPin: h.request.pins.destination,
    });
    expect(resume.summary.text).toContain(MINIMAL_ORDER_SUMMARY_HEADING);
    expect(resume.summary.text).toContain('*Total a pagar: $80.00*');
    const status = h.order.offerStatus(SENDER)!;
    expect(status).toMatchObject({ armed: false });
    expect(resume.summary.buttons).toEqual([
      { id: `order_confirm:${status.reference}`, title: '✅ Confirmar pedido' },
      { id: 'order_change', title: '✏️ Cambiar algo' },
    ]);
    expect(resume.summary.prompt).toBe('¿Confirma su pedido?');
  });

  it('is armed only by the send: a SÍ before arm() creates nothing', async () => {
    const h = await setup();
    resumedOf(await h.prepare());
    const early = await h.order.consume({
      senderId: SENDER,
      text: 'SÍ',
      inboundEvent: EVENT('wamid.early'),
    });
    expect(early?.reply).toContain('Por ahora no puedo confirmar su pedido');
    expect(h.api.createCheckout).not.toHaveBeenCalled();
  });

  it('after arm() a later SÍ creates the order once, with the approved quote', async () => {
    const h = await setup();
    resumedOf(await h.prepare()).arm();
    const placed = await h.order.consume({
      senderId: SENDER,
      text: 'SÍ',
      inboundEvent: EVENT('wamid.yes'),
    });
    expect(placed?.reply).toContain('B-0042');
    expect(h.api.createCheckout).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.api.createCheckout.mock.calls[0])).toContain(
      'shq_approved',
    );
  });

  it('discard() drops its own pending summary', async () => {
    const h = await setup();
    resumedOf(await h.prepare()).discard();
    expect(h.order.offerStatus(SENDER)).toBeNull();
  });

  describe('the approved quote already expired: one re-quote with the same pins', () => {
    it('a deliverable non-review answer is stored and summarised', async () => {
      const h = await setup();
      h.quotes.enqueue(backendQuote());
      const resume = resumedOf(
        await h.prepare(approved({ expiresAt: PAST() })),
      );
      expect(h.quotes.calls).toHaveLength(1);
      expect(h.quotes.calls[0]).toMatchObject({
        items: h.request.items,
        destination: h.request.destination,
      });
      expect((await h.minimalCart()).shipping).toMatchObject({
        quoteId: 'quote-fresh',
      });
      expect(resume.summary.text).toContain('*Total a pagar: $80.00*');
    });

    it.each([
      ['the review variant again', reviewAnswer()],
      [
        'a PENDING zone',
        backendQuote({
          zoneStatus: 'PENDING',
          quoteId: null,
          expiresAt: null,
          option: null,
          costCents: 0,
          creditCents: 0,
          customerChargeCents: 0,
          eta: { days: null, reason: null },
        }),
      ],
      ['an already expired quote', backendQuote({ expiresAt: PAST() })],
      ['a failure', new UpstreamError('down', 503)],
    ])('%s: unavailable, nothing stored', async (_label, answer) => {
      const h = await setup();
      const before = structuredClone(await h.minimalCart());
      h.quotes.enqueue(answer);
      expect(await h.prepare(approved({ expiresAt: PAST() }))).toEqual({
        kind: 'unavailable',
      });
      expect(h.quotes.calls).toHaveLength(1);
      expect(await h.minimalCart()).toStrictEqual(before);
      expect(h.order.offerStatus(SENDER)).toBeNull();
    });
  });

  describe('S6 stale: the cart changed since the review (ACK STALE)', () => {
    const expectStale = async (
      h: Awaited<ReturnType<typeof setup>>,
      result: Promise<ShippingChargeResumeResult>,
    ) => {
      const before = structuredClone(await h.minimalCart());
      expect(await result).toEqual({ kind: 'stale' });
      expect(await h.minimalCart()).toStrictEqual(before);
      expect(h.order.offerStatus(SENDER)).toBeNull();
      expect(h.quotes.calls).toHaveLength(0);
    };

    it('another quantity', async () => {
      const h = await setup();
      await h.patchCart({
        items: [{ productId: PRODUCT, quantity: 3, unitPriceCents: 1500 }],
        expectedTotalCents: 4500,
      });
      await expectStale(h, h.prepare());
    });

    it('the prices changed', async () => {
      const h = await setup();
      h.unit.price = 1600;
      await expectStale(h, h.prepare());
    });

    it('the cart is empty', async () => {
      const h = await setup();
      await h.patchCart({ items: [], expectedTotalCents: 0 });
      await expectStale(h, h.prepare());
    });

    it('the customer chose store pickup meanwhile', async () => {
      const h = await setup();
      await h.patchCart({
        shipping: {
          mode: 'pickup',
          cartPin: h.request.pins.cartLines,
        },
      });
      await expectStale(h, h.prepare());
    });

    it('the delivery data are no longer confirmed (address edited)', async () => {
      const h = await setup();
      const fields = Object.fromEntries(
        Object.keys(savedAddress())
          .filter((key) => key !== 'id' && key !== 'version')
          .map((key) => [key, null]),
      );
      await h.checkout.updateDetails(SENDER, {
        ...fields,
        firstName: null,
        lastName: null,
        zipCode: '55635',
        useNewAddress: false,
      } as Parameters<MinimalCheckoutService['updateDetails']>[1]);
      await expectStale(h, h.prepare());
    });

    it('another customer phone than the review', async () => {
      const h = await setup();
      await expectStale(h, h.prepare(approved(), { phone: '5550002222' }));
    });
  });

  describe('unavailable: the checkout cannot resume for another reason', () => {
    it('an earlier order request is still unresolved', async () => {
      const h = await setup();
      await h.patchCart({ idempotencyKey: 'k-1' });
      expect(await h.prepare()).toEqual({ kind: 'unavailable' });
      expect(h.order.offerStatus(SENDER)).toBeNull();
    });

    it('the cart write loses its CAS', async () => {
      const h = await setup({ failCommit: true });
      expect(await h.prepare()).toEqual({ kind: 'unavailable' });
      expect(h.order.offerStatus(SENDER)).toBeNull();
    });
  });
});
