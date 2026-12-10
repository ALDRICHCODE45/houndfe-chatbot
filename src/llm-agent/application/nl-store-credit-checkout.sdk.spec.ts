import type { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import type { ShippingQuoteResponse } from '../../chatbot-api/domain/dtos/shipping-quote.dto';
import { FakeShippingQuoteClient } from '../../chatbot-api/infrastructure/fake-shipping-quote.client';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import type { CustomerReplyInteractive } from '../domain/customer-reply';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { CostGuardService } from './cost-guard.service';
import { MinimalCartService } from './minimal-cart.service';
import { MinimalCatalogAgentService } from './minimal-catalog-agent.service';
import { MinimalCheckoutService } from './minimal-checkout.service';
import { MinimalOrderService } from './minimal-order.service';
import { MinimalShippingService } from './minimal-shipping.service';

/**
 * natural-language T19i (S23) through the real customer turn: with
 * CHATBOT_API_CANCEL_V2 on and a store credit balance, choosing store pickup
 * gets «Tiene $X de saldo a favor. ¿Lo usamos en este pedido?» with [Sí,
 * usar saldo] [No] before the summary; [Sí, usar saldo] → the summary with
 * the credit (✅ buttons) → ✅ → the order paid with credit (no payment
 * step). Flag off or no balance → today's pickup summary.
 */
const SENDER = '5215550001111';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const ADDRESS = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const QUESTION =
  '¿Se lo enviamos a su dirección o prefiere recogerlo en tienda?';
const QUESTION_TU =
  '¿Te lo enviamos a tu dirección o prefieres recogerlo en tienda?';
// Message formatting F3a: the bold heading line, usted or tú.
const DELIVERY_SUMMARY = /^\*Confirm[ae] (sus|tus) datos de entrega\*$/m;
const ORDER_ENDING =
  '¿Está todo bien? Responda *SÍ* para crear el pedido, o dígame qué cambiar.';

const step = (content: unknown[], finish = 'tool-calls') => ({
  content,
  finishReason: { unified: finish, raw: undefined },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  warnings: [],
});
const call = (toolName: string, input: unknown = {}) =>
  step([
    {
      type: 'tool-call',
      toolCallId: `${toolName}-${Math.random()}`,
      toolName,
      input: JSON.stringify(input),
    },
  ]);
const say = (text = 'Texto del modelo.') =>
  step([{ type: 'text', text }], 'stop');
const freeQuote = (): ShippingQuoteResponse => ({
  quoteId: 'q1',
  expiresAt: new Date(Date.now() + 30 * 60000).toISOString(),
  zoneStatus: 'FREE',
  option: null,
  costCents: 0,
  creditCents: 0,
  customerChargeCents: 0,
  currency: 'MXN',
  eta: { days: 1, reason: null },
});

type Decision = {
  reply: string;
  interactive?: CustomerReplyInteractive;
  onSent?: (providerMessageIds?: readonly string[]) => void;
};

async function setup(
  options: {
    pickup?: boolean;
    cart?: boolean;
    flag?: boolean;
    balance?: number;
  } = {},
) {
  const pickup = options.pickup ?? true;
  const store = new InMemoryConversationStore();
  const api = {
    searchCatalog: jest.fn(async () => [
      {
        productId: PRODUCT,
        name: 'Croquetas',
        price: { priceCents: 1500 },
        variants: [],
      },
    ]),
    getStock: jest.fn(async () => ({
      productId: PRODUCT,
      name: 'Croquetas',
      stock: { status: 'available', quantity: 10 },
      variants: [],
    })),
    evaluateCart: jest.fn(async (items: Array<{ quantity: number }>) => ({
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
    })),
    getCustomerCheckoutContext: jest.fn(async () => ({
      status: 'unique',
      customer: { customerId: CUSTOMER, firstName: 'Mariana', lastName: null },
      addresses: [
        {
          id: ADDRESS,
          version: '2026-10-01T00:00:00.000Z',
          label: 'Casa',
          street: 'Av. Coyoacán',
          exteriorNumber: '1200',
          interiorNumber: null,
          zipCode: '03100',
          neighborhood: 'Del Valle Centro',
          municipality: 'Benito Juárez',
          city: null,
          state: 'Ciudad de México',
          visualReferences: null,
          carrierPhone: null,
        },
      ],
      nextAfterAddressId: null,
    })),
    getCustomerByPhone: jest.fn(async () => ({
      found: true,
      customer: {
        customerId: CUSTOMER,
        firstName: 'Mariana',
        lastName: null,
        phoneCountryCode: '52',
        phone: '5550001111',
        preferredPaymentMethod: null,
        address: null,
        storeCreditBalanceCents: options.balance ?? 45900,
      },
    })),
    createSale: jest.fn(),
    createCheckout: jest.fn(
      async (payload: { sale: { storeCreditCents?: number } }) => ({
        status: 'created',
        sale: {
          saleId: '55555555-5555-4555-8555-555555555555',
          folio: 'B-42',
          paymentStatus: 'CREDIT',
          channel: 'ONLINE',
          deliveryStatus: 'PENDING',
          totalCents: 1500,
          paidCents: payload.sale.storeCreditCents ?? 0,
          debtCents: 1500 - (payload.sale.storeCreditCents ?? 0),
          confirmedAt: null,
          discountCents: 0,
          ...(payload.sale.storeCreditCents === undefined
            ? {}
            : {
                paymentStatus: 'PAID',
                storeCreditAppliedCents: payload.sale.storeCreditCents,
                storeCreditBalanceCents: 0,
              }),
        },
      }),
    ),
    getPaymentDetails: jest.fn(),
  };
  const client = api as unknown as ChatbotApiClient;
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId'
        ? '99999999-9999-4999-8999-999999999999'
        : key === 'CHATBOT_API_CANCEL_V2'
          ? (options.flag ?? true)
          : { model: 'm', maxSteps: 6, historyTurns: 12 },
  } as unknown as ConfigService;
  const cart = new MinimalCartService(client, store);
  const checkout = new MinimalCheckoutService(client, store);
  const quotes = new FakeShippingQuoteClient();
  const shipping = new MinimalShippingService(store, cart, checkout, quotes, {
    register: async () => undefined,
  });
  // T19j (W2): the newest outbound id Meta accepted (T19d rule).
  let lastOutbound: string | null = null;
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
  let script: unknown[] = [];
  let calls = 0;
  const generate: GenerateTextFn = async (input) => {
    calls += 1;
    return generateText({
      ...input,
      model: new MockLanguageModelV4({ doGenerate: script } as never),
    });
  };
  const agent = new MinimalCatalogAgentService(
    client,
    generate,
    new CostGuardService(100000),
    config,
    new InMemoryMinimalCatalogSessionStore(),
    undefined,
    undefined,
    cart,
    checkout,
    order,
    pickup ? shipping : undefined,
  );
  await store.create(SENDER, {
    lastMessageAt: new Date().toISOString(),
    data:
      options.cart === false
        ? {}
        : {
            minimalCart: {
              items: [
                { productId: PRODUCT, quantity: 1, unitPriceCents: 1500 },
              ],
              idempotencyKey: '',
              expectedTotalCents: 1500,
            },
          },
  });
  let n = 0;
  const send = async (
    text: string,
    steps: unknown[] = [say()],
    interactiveReplyId?: string,
  ): Promise<Decision> => {
    script = steps;
    const result = await agent.tryHandle({
      senderId: SENDER,
      text,
      inboundEvent: {
        senderId: SENDER,
        messageId: `wamid.${(n += 1)}`,
        receivingPhoneNumberId: '123456789012345',
      },
      ...(interactiveReplyId === undefined ? {} : { interactiveReplyId }),
    });
    if (result.kind !== 'handled') throw new Error('reply');
    lastOutbound = `wamid.out${n}`;
    result.onSent?.([lastOutbound]);
    return result;
  };
  /** Delivery flow scripted the way the model runs it today. */
  const deliverySteps = async () => {
    const lookup = await checkout.lookup(SENDER, null);
    if (!lookup.ok || lookup.status !== 'unique') throw new Error('lookup');
    return [
      call('selectCheckoutAddress', {
        addressRef: lookup.addresses[0].addressRef,
      }),
      call('confirmCheckoutDetails'),
      say(),
    ];
  };
  return {
    api,
    store,
    cart,
    checkout,
    quotes,
    send,
    deliverySteps,
    llmCalls: () => calls,
  };
}

const buttonByTitle = (decision: Decision, title: string): string => {
  const id =
    decision.interactive?.type === 'buttons'
      ? decision.interactive.buttons.find((button) => button.title === title)
          ?.id
      : undefined;
  if (id === undefined) throw new Error(`no ${title} button`);
  return id;
};
const titles = (decision: Decision) =>
  decision.interactive?.type === 'buttons'
    ? decision.interactive.buttons.map((button) => button.title)
    : [];

void freeQuote;
void DELIVERY_SUMMARY;
void QUESTION_TU;
void ORDER_ENDING;

const OFFER = 'Tiene $459.00 de saldo a favor. ¿Lo usamos en este pedido?';

describe('store credit offer through the customer turn (T19i)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  async function toOffer(options: { balance?: number; flag?: boolean } = {}) {
    const h = await setup(options);
    const asked = await h.send('quiero comprar');
    expect(asked.reply).toBe(QUESTION);
    const offer = await h.send(
      'Recoger en tienda',
      [say()],
      buttonByTitle(asked, 'Recoger en tienda'),
    );
    return { h, offer };
  }

  it('[Recoger en tienda] → the offer with [Sí, usar saldo] [No]; [Sí, usar saldo] → summary with the credit; ✅ → paid with credit, no payment step', async () => {
    const { h, offer } = await toOffer();
    expect(offer.reply).toContain(OFFER);
    expect(offer.reply).not.toContain('*Resumen de su pedido*');
    expect(titles(offer)).toEqual(['Sí, usar saldo', 'No']);
    expect(h.llmCalls()).toBe(0);
    const summary = await h.send(
      'Sí, usar saldo',
      [say()],
      buttonByTitle(offer, 'Sí, usar saldo'),
    );
    expect(summary.reply).toContain('*Resumen de su pedido* 🧾');
    expect(summary.reply).toContain('*Saldo a favor:* -$15.00');
    expect(summary.reply).toContain(
      '*Resta por pagar: $0.00* (se paga completo con su saldo a favor)',
    );
    expect(titles(summary)[0]).toBe('✅ Confirmar pedido');
    const created = await h.send(
      'SÍ',
      [say()],
      summary.interactive?.type === 'buttons'
        ? summary.interactive.buttons[0].id
        : '',
    );
    expect(h.api.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        sale: expect.objectContaining({ storeCreditCents: 1500 }) as unknown,
      }),
      expect.any(String),
    );
    expect(created.reply).toContain('*¡Pedido registrado!* ✅');
    expect(created.reply).toContain(
      'Su pedido quedó pagado con su saldo a favor.',
    );
    expect(created.interactive).toBeUndefined();
    expect(h.llmCalls()).toBe(0);
  });

  it('[No] → today’s summary (no credit lines); ✅ → the payment step as today', async () => {
    const { h, offer } = await toOffer();
    const summary = await h.send('No', [say()], buttonByTitle(offer, 'No'));
    expect(summary.reply).toContain('*Resumen de su pedido* 🧾');
    expect(summary.reply).not.toContain('Saldo a favor');
    const created = await h.send(
      'SÍ',
      [say()],
      summary.interactive?.type === 'buttons'
        ? summary.interactive.buttons[0].id
        : '',
    );
    expect(created.reply).toContain('¿Cómo desea pagar?');
    expect(
      (h.api.createCheckout.mock.calls[0] as unknown as [{ sale: object }])[0]
        .sale,
    ).not.toHaveProperty('storeCreditCents');
  });

  it('a typed «sí» to the offer gives the summary with the credit (no model)', async () => {
    const { h } = await toOffer();
    const summary = await h.send('sí');
    expect(summary.reply).toContain('*Saldo a favor:* -$15.00');
    expect(h.llmCalls()).toBe(0);
  });

  it.each([
    ['no balance', { balance: 0 }],
    ['flag off', { flag: false }],
  ])('%s: today’s pickup summary right away', async (_label, options) => {
    const { h, offer } = await toOffer(options);
    expect(offer.reply).toContain('*Resumen de su pedido* 🧾');
    expect(offer.reply).not.toContain('saldo a favor');
    expect(titles(offer)[0]).toBe('✅ Confirmar pedido');
    if ('flag' in options)
      expect(h.api.getCustomerByPhone).not.toHaveBeenCalled();
  });
});
