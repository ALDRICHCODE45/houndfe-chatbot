import type { ConfigService } from '@nestjs/config';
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
 * Audit fixes T3 (S5, S6): the [Envío a domicilio] tap is handled by the
 * server (order summary for confirmed data, the delivery confirmation for a
 * ready draft or the only saved address), and model text that presents
 * delivery data for the customer to confirm is replaced by the server
 * confirmation, whose SÍ gate is armed. Several or no saved addresses stay
 * with the model.
 */
const SENDER = '5215550001111';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const QUESTION =
  '¿Se lo enviamos a su dirección o prefiere recogerlo en tienda?';
const QUESTION_TU =
  '¿Te lo enviamos a tu dirección o prefieres recogerlo en tienda?';
const DELIVERY_SUMMARY = /^\*Confirm[ae] (sus|tus) datos de entrega\*$/m;
const DELIVERY_SUMMARY_TU = /^\*Confirma tus datos de entrega\*$/m;
const ORDER_SUMMARY = /^\*Resumen de (su|tu) pedido\* 🧾$/m;
const CHECKOUT_BUTTONS = ['✅ Sí, son correctos', '✏️ Corregir datos'];
// S5 verbatim paraphrase (the address of the test fixture).
const S5_PARAPHRASE =
  'Ya encontré tus datos de entrega:\n\nDirección de envío:\nAv. Coyoacán 1200\nDel Valle Centro\nC.P. 03100, Benito Juárez, Ciudad de México\n\n¿Confirmas que esta es la dirección a la que deseas que enviemos tu pedido?';
const S5_MISSING =
  'Parece que hay un problema con la información de entrega. Necesito que confirmes o añadas los siguientes datos que faltan:\n- Calle\n- Número exterior\n- Colonia\n- Código postal\n- Municipio\n- Estado';

const address = (id: string, label: string, street: string) => ({
  id,
  version: '2026-10-01T00:00:00.000Z',
  label,
  street,
  exteriorNumber: '1200',
  interiorNumber: null,
  zipCode: '03100',
  neighborhood: 'Del Valle Centro',
  municipality: 'Benito Juárez',
  city: null,
  state: 'Ciudad de México',
  visualReferences: null,
  carrierPhone: null,
});
const HOME = address(
  '33333333-3333-4333-8333-333333333333',
  'Casa',
  'Av. Coyoacán',
);
const OFFICE = address(
  '44444444-4444-4444-8444-444444444444',
  'Oficina',
  'Insurgentes Sur',
);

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
const lookupThenSay = (text: string) => [
  call('lookupCheckoutCustomer', { nextPageRef: null }),
  say(text),
];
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
  onSent?: () => void;
};

async function setup(addresses: Array<typeof HOME> = [HOME]) {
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
    getCustomerCheckoutContext: jest.fn(async () =>
      addresses.length === 0
        ? { status: 'not_found', customer: null, addresses: [] }
        : {
            status: 'unique',
            customer: {
              customerId: CUSTOMER,
              firstName: 'Mariana',
              lastName: null,
            },
            addresses,
            nextAfterAddressId: null,
          },
    ),
    createSale: jest.fn(),
    createCheckout: jest.fn(),
    getPaymentDetails: jest.fn(),
  };
  const client = api as unknown as ChatbotApiClient;
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId'
        ? '99999999-9999-4999-8999-999999999999'
        : { model: 'm', maxSteps: 6, historyTurns: 12 },
  } as unknown as ConfigService;
  const cart = new MinimalCartService(client, store);
  const checkout = new MinimalCheckoutService(client, store);
  const quotes = new FakeShippingQuoteClient();
  const shipping = new MinimalShippingService(store, cart, checkout, quotes, {
    register: async () => undefined,
  });
  const order = new MinimalOrderService(
    client,
    store,
    cart,
    checkout,
    config,
    shipping,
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
    shipping,
  );
  await store.create(SENDER, {
    lastMessageAt: new Date().toISOString(),
    data: {
      minimalCart: {
        items: [{ productId: PRODUCT, quantity: 1, unitPriceCents: 1500 }],
        idempotencyKey: '',
        expectedTotalCents: 1500,
      },
    },
  });
  let n = 0;
  const send = async (
    text: string,
    steps: unknown[] = [],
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
    result.onSent?.();
    return result;
  };
  return { api, cart, checkout, quotes, send, llmCalls: () => calls };
}

const titles = (decision: Decision) =>
  decision.interactive?.type === 'buttons'
    ? decision.interactive.buttons.map((button) => button.title)
    : [];
const buttonByTitle = (decision: Decision, title: string): string => {
  const id =
    decision.interactive?.type === 'buttons'
      ? decision.interactive.buttons.find((button) => button.title === title)
          ?.id
      : undefined;
  if (id === undefined) throw new Error(`no ${title} button`);
  return id;
};

describe('T3 (S5) the [Envío a domicilio] tap is handled by the server', () => {
  it('R1: one saved address, a model that would only paraphrase → the server confirmation, then «sí» → order summary', async () => {
    const h = await setup();
    await h.send('hola, tienes croquetas?', [say('Sí, tenemos.')]);
    const asked = await h.send('quiero comprar porfa');
    expect(asked.reply).toBe(QUESTION_TU);
    const tap = await h.send(
      'Envío a domicilio',
      lookupThenSay(S5_PARAPHRASE),
      buttonByTitle(asked, 'Envío a domicilio'),
    );
    expect(tap.reply).toMatch(DELIVERY_SUMMARY_TU);
    expect(tap.reply).toContain('Av. Coyoacán');
    expect(tap.reply).not.toContain('¿Confirmas que esta es la dirección');
    expect(titles(tap)).toEqual(CHECKOUT_BUTTONS);
    h.quotes.enqueue(freeQuote());
    const yes = await h.send('sí', [say('Texto del modelo.')]);
    expect(yes.reply).toMatch(ORDER_SUMMARY);
    expect(titles(yes)[0]).toBe('✅ Confirmar pedido');
  });

  it('R2: the tap needs no model call (usted)', async () => {
    const h = await setup();
    const asked = await h.send('quiero comprar');
    expect(asked.reply).toBe(QUESTION);
    const tap = await h.send(
      'Envío a domicilio',
      [],
      buttonByTitle(asked, 'Envío a domicilio'),
    );
    expect(h.llmCalls()).toBe(0);
    expect(tap.reply).toMatch(DELIVERY_SUMMARY);
    expect(titles(tap)).toEqual(CHECKOUT_BUTTONS);
    h.quotes.enqueue(freeQuote());
    // The dispatcher passes a confirm tap as INTERACTIVE_CONFIRM_TEXT.
    const yes = await h.send(
      'SÍ',
      [],
      buttonByTitle(tap, '✅ Sí, son correctos'),
    );
    expect(yes.reply).toMatch(ORDER_SUMMARY);
    expect(titles(yes)[0]).toBe('✅ Confirmar pedido');
    expect(h.llmCalls()).toBe(0);
  });

  it('R3: confirmed delivery data → the tap goes straight to the order summary', async () => {
    const h = await setup();
    const lookup = await h.checkout.lookup(SENDER, null);
    if (!lookup.ok || lookup.status !== 'unique') throw new Error('lookup');
    await h.checkout.selectAddress(SENDER, lookup.addresses[0].addressRef);
    const event = (messageId: string) => ({
      senderId: SENDER,
      messageId,
      receivingPhoneNumberId: '123456789012345',
    });
    const offer = await h.checkout.prepareConfirmation(SENDER, event('w.a'));
    offer.onSent?.();
    const confirmed = await h.checkout.consume({
      senderId: SENDER,
      text: 'sí',
      inboundEvent: event('w.b'),
    });
    expect(confirmed?.confirmed).toBe(true);
    const asked = await h.send('quiero comprar');
    expect(asked.reply).toBe(QUESTION);
    h.quotes.enqueue(freeQuote());
    const tap = await h.send(
      'Envío a domicilio',
      [],
      buttonByTitle(asked, 'Envío a domicilio'),
    );
    expect(h.llmCalls()).toBe(0);
    expect(tap.reply).not.toMatch(DELIVERY_SUMMARY);
    expect(tap.reply).toMatch(ORDER_SUMMARY);
    expect(titles(tap)[0]).toBe('✅ Confirmar pedido');
  });

  it('R4: several saved addresses → the model asks which (unchanged)', async () => {
    const h = await setup([HOME, OFFICE]);
    const asked = await h.send('quiero comprar');
    const which =
      'Tengo estas direcciones de entrega guardadas:\n1. Casa: Av. Coyoacán 1200, C.P. 03100\n2. Oficina: Insurgentes Sur 1200, C.P. 03100\n\n¿Cuál de estas direcciones quiere usar? ¿Confirma cuál prefiere?';
    const tap = await h.send(
      'Envío a domicilio',
      lookupThenSay(which),
      buttonByTitle(asked, 'Envío a domicilio'),
    );
    expect(h.llmCalls()).toBe(1);
    expect(tap.reply).toBe(which);
    expect(tap.reply).not.toMatch(DELIVERY_SUMMARY);
  });

  it('R5: no saved address → the model asks for it (unchanged)', async () => {
    const h = await setup([]);
    const asked = await h.send('quiero comprar');
    const ask =
      'Para el envío necesito su dirección de entrega: calle, número, colonia, código postal y ciudad.';
    const tap = await h.send(
      'Envío a domicilio',
      lookupThenSay(ask),
      buttonByTitle(asked, 'Envío a domicilio'),
    );
    expect(h.llmCalls()).toBe(1);
    expect(tap.reply).toBe(ask);
  });
});

describe('T3 (S6) model text presenting delivery data to confirm is replaced', () => {
  it.each([
    S5_PARAPHRASE,
    'Av. Coyoacán 1200, Del Valle Centro, C.P. 03100, Benito Juárez. ¿Es correcta esta dirección?',
    'Dirección de entrega: Av. Coyoacán 1200, C.P. 03100. ¿Confirmas?',
    'Estos son sus datos de entrega: Av. Coyoacán 1200. ¿Son correctos?',
  ])('R6: «%s» → the server confirmation', async (text) => {
    const h = await setup();
    const reply = await h.send('a domicilio porfa', lookupThenSay(text));
    expect(h.llmCalls()).toBe(1);
    expect(reply.reply).toMatch(DELIVERY_SUMMARY);
    expect(reply.reply).not.toBe(text);
    expect(titles(reply)).toEqual(CHECKOUT_BUTTONS);
    h.quotes.enqueue(freeQuote());
    const yes = await h.send('sí', [say('Texto del modelo.')]);
    expect(yes.reply).toMatch(ORDER_SUMMARY);
  });

  it('S5 second message: «faltan datos» with a complete saved address → the server confirmation', async () => {
    const h = await setup();
    const reply = await h.send('sí', lookupThenSay(S5_MISSING));
    expect(reply.reply).toMatch(DELIVERY_SUMMARY);
    expect(reply.reply).not.toContain('Parece que hay un problema');
    expect(titles(reply)).toEqual(CHECKOUT_BUTTONS);
  });

  it('several addresses: a model question naming the addresses is sent as is', async () => {
    const h = await setup([HOME, OFFICE]);
    const text =
      'Su dirección de entrega puede ser Casa (C.P. 03100) u Oficina (C.P. 03100). ¿Confirma cuál usamos?';
    const reply = await h.send('a domicilio porfa', lookupThenSay(text));
    expect(reply.reply).toBe(text);
  });

  it('R7: the confirmCheckoutDetails path is unchanged', async () => {
    const h = await setup();
    const lookup = await h.checkout.lookup(SENDER, null);
    if (!lookup.ok || lookup.status !== 'unique') throw new Error('lookup');
    const reply = await h.send('a domicilio porfa', [
      call('selectCheckoutAddress', {
        addressRef: lookup.addresses[0].addressRef,
      }),
      call('confirmCheckoutDetails'),
      say('¿Confirmas tu dirección de entrega?'),
    ]);
    expect(reply.reply).toMatch(DELIVERY_SUMMARY);
    expect(titles(reply)).toEqual(CHECKOUT_BUTTONS);
  });

  it('R7: the [Recoger en tienda] tap is unchanged', async () => {
    const h = await setup();
    const asked = await h.send('quiero comprar');
    const pickup = await h.send(
      'Recoger en tienda',
      [],
      buttonByTitle(asked, 'Recoger en tienda'),
    );
    expect(h.llmCalls()).toBe(0);
    expect(pickup.reply).toMatch(
      /^Listo, usted recoge su pedido en tienda, sin costo de envío\./,
    );
    expect(await h.cart.shippingMode(SENDER)).toBe('pickup');
  });
});
