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
import {
  MINIMAL_CHECKOUT_LOOKUP_UNAVAILABLE_REPLY,
  MinimalCheckoutService,
} from './minimal-checkout.service';
import { MinimalOrderService } from './minimal-order.service';
import { MinimalShippingService } from './minimal-shipping.service';

/**
 * Audit fixes T4 (S1, S7): a saved-address draft outlives the in-memory
 * address reference (deploy restart, registry TTL). The [Envío a domicilio]
 * tap then re-finds the address itself — the same id in a fresh lookup, or
 * the only saved address — and shows the server delivery confirmation; with
 * several addresses and the old one gone it asks without telling the
 * customer to type a command.
 */
const SENDER = '5215550001111';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const VERSION = '2026-10-01T00:00:00.000Z';
const DELIVERY_SUMMARY = /^\*Confirme sus datos de entrega\*$/m;
const DELIVERY_SUMMARY_TU = /^\*Confirma tus datos de entrega\*$/m;
const ORDER_SUMMARY = /^\*Resumen de (su|tu) pedido\* 🧾$/m;
const CHECKOUT_BUTTONS = ['✅ Sí, son correctos', '✏️ Corregir datos'];
const RESELECT_USTED =
  'Necesito confirmar de nuevo su dirección de entrega: ¿enviamos su pedido a una de sus direcciones guardadas o prefiere darme una nueva?';
const RESELECT_TU =
  'Necesito confirmar de nuevo tu dirección de entrega: ¿enviamos tu pedido a una de tus direcciones guardadas o prefieres darme una nueva?';

type Address = {
  id: string;
  version: string;
  label: string | null;
  street: string;
  exteriorNumber: string | null;
  interiorNumber: string | null;
  zipCode: string | null;
  neighborhood: string | null;
  municipality: string | null;
  city: string | null;
  state: string | null;
  visualReferences: string | null;
  carrierPhone: string | null;
};
const address = (overrides: Partial<Address> = {}): Address => ({
  id: '33333333-3333-4333-8333-333333333333',
  version: VERSION,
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
  ...overrides,
});
const HOME = address();
const OFFICE = address({
  id: '44444444-4444-4444-8444-444444444444',
  label: 'Oficina',
  street: 'Insurgentes Sur',
});
const SHOP = address({
  id: '55555555-5555-4555-8555-555555555555',
  label: 'Tienda',
  street: 'Av. Universidad',
});

const step = (content: unknown[], finish = 'tool-calls') => ({
  content,
  finishReason: { unified: finish, raw: undefined },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  warnings: [],
});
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
  onSent?: () => void;
};

/**
 * The bot as one process: services over a shared store and API. `restart`
 * rebuilds every service (the in-memory address references are lost); the
 * durable store (cart, checkout draft) survives.
 */
async function setup() {
  const store = new InMemoryConversationStore();
  let addresses: Address[] = [HOME];
  let lookupDown = false;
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
    getCustomerCheckoutContext: jest.fn(async () => {
      if (lookupDown) throw new Error('down');
      return {
        status: 'unique',
        customer: {
          customerId: CUSTOMER,
          firstName: 'Mariana',
          lastName: null,
        },
        addresses,
        nextAfterAddressId: null,
      };
    }),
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
  let script: unknown[] = [];
  let calls = 0;
  const generate: GenerateTextFn = async (input) => {
    calls += 1;
    return generateText({
      ...input,
      model: new MockLanguageModelV4({ doGenerate: script } as never),
    });
  };
  const quotes = new FakeShippingQuoteClient();
  const build = () => {
    const cart = new MinimalCartService(client, store);
    const checkout = new MinimalCheckoutService(client, store);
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
    return { checkout, agent };
  };
  let services = build();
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
    const result = await services.agent.tryHandle({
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
  /** The broken earlier turn: a ready saved-address draft, never confirmed. */
  const selectHome = async () => {
    const lookup = await services.checkout.lookup(SENDER, null);
    if (!lookup.ok || lookup.status !== 'unique') throw new Error('lookup');
    await services.checkout.selectAddress(
      SENDER,
      lookup.addresses[0].addressRef,
    );
  };
  const draft = async () =>
    (await store.get(SENDER))?.data.minimalCheckoutDraft as
      | { address: { kind: string; snapshot: Address } }
      | undefined;
  return {
    api,
    quotes,
    send,
    selectHome,
    draft,
    checkout: () => services.checkout,
    restart: () => {
      services = build();
    },
    setAddresses: (next: Address[]) => {
      addresses = next;
    },
    setLookupDown: (down: boolean) => {
      lookupDown = down;
    },
    llmCalls: () => calls,
  };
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

/** «Seguir con la compra» → fulfilment question → [Envío a domicilio]. */
async function tapDelivery(h: Awaited<ReturnType<typeof setup>>, tu = false) {
  if (tu) await h.send('hola, tienes croquetas?', [say('Sí, tenemos.')]);
  const asked = await h.send(tu ? 'quiero comprar porfa' : 'quiero comprar');
  return h.send(
    'Envío a domicilio',
    [say('Dime «quiero comprar» para ver tus direcciones guardadas.')],
    buttonByTitle(asked, 'Envío a domicilio'),
  );
}

describe('T4 (S7) a saved-address draft whose reference was lost', () => {
  it('R1a: same id and version in a fresh lookup → the server confirmation, then «sí» → order summary', async () => {
    const h = await setup();
    await h.selectHome();
    const before = await h.draft();
    h.restart();
    const tap = await tapDelivery(h);
    expect(h.llmCalls()).toBe(0);
    expect(tap.reply).toMatch(DELIVERY_SUMMARY);
    expect(tap.reply).toContain('Av. Coyoacán');
    expect(titles(tap)).toEqual(CHECKOUT_BUTTONS);
    expect(await h.draft()).toEqual(before);
    h.quotes.enqueue(freeQuote());
    const yes = await h.send(
      'SÍ',
      [],
      buttonByTitle(tap, '✅ Sí, son correctos'),
    );
    expect(yes.reply).toMatch(ORDER_SUMMARY);
    expect(titles(yes)[0]).toBe('✅ Confirmar pedido');
  });

  it('R1a (tú): the customer who tutea gets «*Confirma tus datos de entrega*»', async () => {
    const h = await setup();
    await h.selectHome();
    h.restart();
    const tap = await tapDelivery(h, true);
    expect(tap.reply).toMatch(DELIVERY_SUMMARY_TU);
    expect(titles(tap)).toEqual(CHECKOUT_BUTTONS);
  });

  it('R1b: the address changed upstream (same id, new version) → the fresh data to confirm', async () => {
    const h = await setup();
    await h.selectHome();
    h.restart();
    const moved = address({
      version: '2026-10-02T00:00:00.000Z',
      street: 'Av. Coyoacán Norte',
    });
    h.setAddresses([moved]);
    const tap = await tapDelivery(h);
    expect(tap.reply).toMatch(DELIVERY_SUMMARY);
    expect(tap.reply).toContain('Av. Coyoacán Norte');
    expect(titles(tap)).toEqual(CHECKOUT_BUTTONS);
    expect((await h.draft())?.address.snapshot).toEqual(moved);
    expect(await h.checkout().confirmedDraft(SENDER)).toBeNull();
  });

  it('R1c: the old address is gone and the customer has one saved address → that address', async () => {
    const h = await setup();
    await h.selectHome();
    h.restart();
    h.setAddresses([OFFICE]);
    const tap = await tapDelivery(h);
    expect(tap.reply).toMatch(DELIVERY_SUMMARY);
    expect(tap.reply).toContain('Insurgentes Sur');
    expect(tap.reply).not.toContain('Av. Coyoacán');
    expect(titles(tap)).toEqual(CHECKOUT_BUTTONS);
    expect((await h.draft())?.address.snapshot).toEqual(OFFICE);
  });

  it('R1d: the old address is gone and there are several → the new question, no command', async () => {
    const h = await setup();
    await h.selectHome();
    h.restart();
    h.setAddresses([OFFICE, SHOP]);
    const tap = await tapDelivery(h);
    expect(tap.reply).toBe(RESELECT_USTED);
    expect(tap.reply).not.toContain('quiero comprar');
    expect(titles(tap)).not.toEqual(CHECKOUT_BUTTONS);
  });

  it('R1d (tú): the question in tú, never «Dime «quiero comprar»»', async () => {
    const h = await setup();
    await h.selectHome();
    h.restart();
    h.setAddresses([OFFICE, SHOP]);
    const tap = await tapDelivery(h, true);
    expect(tap.reply).toBe(RESELECT_TU);
    expect(tap.reply).not.toContain('quiero comprar');
  });

  it('R3: the fresh lookup fails → the unavailable reply, nothing confirmed', async () => {
    const h = await setup();
    await h.selectHome();
    const before = await h.draft();
    h.restart();
    h.setLookupDown(true);
    const tap = await tapDelivery(h);
    expect(tap.reply).toBe(MINIMAL_CHECKOUT_LOOKUP_UNAVAILABLE_REPLY);
    expect(titles(tap)).not.toEqual(CHECKOUT_BUTTONS);
    expect(await h.draft()).toEqual(before);
    expect(await h.checkout().confirmedDraft(SENDER)).toBeNull();
  });

  it('R3: no auto-confirm and no auto-order — the recovered summary still waits for SÍ', async () => {
    const h = await setup();
    await h.selectHome();
    h.restart();
    const tap = await tapDelivery(h);
    expect(tap.reply).toMatch(DELIVERY_SUMMARY);
    expect(await h.checkout().confirmedDraft(SENDER)).toBeNull();
    expect(h.api.createCheckout).not.toHaveBeenCalled();
    expect(h.api.createSale).not.toHaveBeenCalled();
  });
});
