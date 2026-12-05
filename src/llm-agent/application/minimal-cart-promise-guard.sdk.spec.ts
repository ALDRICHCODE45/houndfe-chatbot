import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import {
  toCatalogItem,
  toStockCheck,
  type FixtureProduct,
} from '../../../scripts/eval/fixtures/catalog';
import type { CustomerReplyInteractive } from '../domain/customer-reply';
import { MinimalCartSelections } from '../domain/minimal-cart-selections';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { CostGuardService } from './cost-guard.service';
import { MinimalCartService } from './minimal-cart.service';
import {
  MinimalCatalogAgentService,
  claimsCartAction,
} from './minimal-catalog-agent.service';

/**
 * odd/tasks/audit-fixes.md T1 (S1-S3), manual audit 2026-12-05 (A3): after
 * the Inaba options («4 tubos $79.00, 20 tubos $349.00 ¿Cuál te gustaría
 * llevar?») the customer wrote «quiero el de 4 tubos»; the model called
 * checkStock and wrote «Voy a agregarlo a tu carrito.» with no cart tool, and
 * the cart stayed empty. The server now performs the one deterministic pick
 * the conversation fixes and answers with the real cart; a reply never
 * announces a cart action without a write in that turn.
 */
const SENDER = '5215550003333';
const INABA = 'a0000000-0000-4000-8000-000000000301';
const INABA_4 = 'b0000000-0000-4000-8000-000000301001';
const INABA_20 = 'b0000000-0000-4000-8000-000000301002';

const PRODUCTS: FixtureProduct[] = [
  {
    productId: INABA,
    name: 'Inaba Churu Atún Premio Cremoso para Gato',
    brand: 'Inaba',
    description: 'Premio cremoso de atún para gato.',
    priceCents: null,
    status: 'available',
    quantity: 30,
    variants: [
      {
        variantId: INABA_4,
        option: 'Presentación',
        value: '4 tubos',
        priceCents: 7900,
        status: 'available',
        quantity: 20,
      },
      {
        variantId: INABA_20,
        option: 'Presentación',
        value: '20 tubos',
        priceCents: 34900,
        status: 'available',
        quantity: 10,
      },
    ],
  },
];
const unitPrice = (productId: string, variant?: string | null): number =>
  PRODUCTS.find((product) => product.productId === productId)?.variants.find(
    (candidate) => candidate.variantId === variant,
  )?.priceCents ?? 0;

const registry = new MinimalCartSelections(SENDER);
const ref = (productId: string, variant?: string): string => {
  const reference = registry.register({
    productId,
    productName: 'Fixture',
    ...(variant === undefined
      ? {}
      : { variantId: variant, variantName: 'Fixture variant' }),
  });
  if (reference === null) throw new Error('fixture ref');
  return reference;
};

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
const say = (text = 'Listo.') => step([{ type: 'text', text }], 'stop');
const checkStock = () => call('checkStock', { productId: INABA });
const PROMISE = 'Sí, está disponible. Voy a agregarlo a tu carrito.';

function harness() {
  const store = new InMemoryConversationStore();
  const api = {
    searchCatalog: jest.fn(async () => PRODUCTS.map(toCatalogItem)),
    getStock: jest.fn(async (productId: string) => {
      const product = PRODUCTS.find(
        (candidate) => candidate.productId === productId,
      );
      if (product === undefined) throw new Error('404');
      return toStockCheck(product);
    }),
    evaluateCart: jest.fn(
      async (
        items: Array<{
          productId: string;
          variantId?: string;
          quantity: number;
        }>,
      ) => ({
        items: items.map((item) => {
          const unit = unitPrice(item.productId, item.variantId);
          return {
            productId: item.productId,
            variantId: item.variantId ?? null,
            quantity: item.quantity,
            unitPriceCents: unit,
            originalPriceCents: unit * item.quantity,
            finalPriceCents: unit * item.quantity,
            discountAmountCents: 0,
            appliedPromotionTitle: null,
          };
        }),
        promotionEvaluationStatus: 'fully_evaluated',
      }),
    ),
  };
  const client = api as unknown as ChatbotApiClient;
  const config = {
    get: () => ({ model: 'm', maxSteps: 6, historyTurns: 12 }),
  } as unknown as ConfigService;
  let script: unknown[] = [];
  const generate: GenerateTextFn = async (input) =>
    generateText({
      ...input,
      model: new MockLanguageModelV4({ doGenerate: script } as never),
    });
  const agent = new MinimalCatalogAgentService(
    client,
    generate,
    new CostGuardService(100000),
    config,
    new InMemoryMinimalCatalogSessionStore(),
    undefined,
    undefined,
    new MinimalCartService(client, store),
  );
  let n = 0;
  const send = async (text: string, steps: unknown[] = [say()]) => {
    script = steps;
    const result = await agent.tryHandle({
      senderId: SENDER,
      text,
      inboundEvent: {
        senderId: SENDER,
        messageId: `wamid.${(n += 1)}`,
        receivingPhoneNumberId: '123456789012345',
      },
    });
    if (result.kind !== 'handled') throw new Error('reply');
    result.onSent?.();
    return result as {
      reply: string;
      interactive?: CustomerReplyInteractive;
    };
  };
  const lines = async () => {
    const raw = (await store.get(SENDER))?.data.minimalCart as
      | {
          items: Array<{
            productId: string;
            variantId?: string;
            quantity: number;
          }>;
        }
      | undefined;
    return (raw?.items ?? []).map((item) => ({
      productId: item.productId,
      variantId: item.variantId ?? null,
      quantity: item.quantity,
    }));
  };
  /** The code-rendered options listing both Inaba presentations. */
  const showInaba = async (text = 'Hola, ¿tienes premios Inaba para gato?') => {
    const options = await send(text, [
      call('searchCatalog', { q: 'inaba churu' }),
      say('ok'),
    ]);
    expect(options.reply).toContain('Inaba Churu Atún Premio Cremoso');
    expect(options.reply).toContain('4 tubos');
    expect(options.reply).toContain('20 tubos');
    return options;
  };
  return { send, lines, showInaba };
}

const cartButtons = (interactive: CustomerReplyInteractive | undefined) =>
  interactive?.type === 'buttons'
    ? interactive.buttons.map((button) => button.id.split(':')[0])
    : [];

const TU_NOTE = 'Te agregué 1 unidad; si quieres otra cantidad, dime cuántas.';
const USTED_NOTE =
  'Le agregué 1 unidad; si desea otra cantidad, dígame cuántas.';
// The existing tú copy of MINIMAL_CART_NEXT_STEP_QUESTION (S2 quotes «¿Deseas…»).
const TU_NEXT = '¿Quieres agregar algo más o seguimos con tu compra?';
const USTED_NEXT = '¿Desea agregar algo más o seguimos con su compra?';
const CART_TAIL =
  'No incluye envío y no reserva existencias. Todavía no se ha creado un pedido.';

const ONE = (variantId: string, quantity = 1) => [
  { productId: INABA, variantId, quantity },
];

afterEach(() => jest.restoreAllMocks());

describe('S2 the model skips the cart tool after a presentation pick', () => {
  it('R1 checkStock + «Voy a agregarlo» adds one «4 tubos» and answers with the real cart (tú)', async () => {
    const logs: string[] = [];
    jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((message: unknown) => {
        logs.push(String(message));
      });
    const h = harness();
    await h.showInaba();
    const added = await h.send('quiero el de 4 tubos', [
      checkStock(),
      say(PROMISE),
    ]);
    expect(await h.lines()).toEqual(ONE(INABA_4));
    expect(added.reply.startsWith(`${TU_NOTE}\n\n`)).toBe(true);
    expect(added.reply).toContain('4 tubos');
    expect(added.reply).toContain(CART_TAIL);
    expect(added.reply.endsWith(`\n\n${TU_NEXT}`)).toBe(true);
    expect(added.reply).not.toContain('Voy a agregarlo');
    expect(cartButtons(added.interactive)).toEqual([
      'cart_continue',
      'cart_add',
    ]);
    expect(logs.join('\n')).toContain(
      'minimal_catalog cart_pick_without_tool result=written',
    );
  });

  it('R1 usted: the same pick with the fixed copy de usted', async () => {
    const h = harness();
    await h.showInaba('Buenas tardes, disculpe, ¿tienen premios Inaba?');
    const added = await h.send('quiero el de 4 tubos', [
      checkStock(),
      say('Sí, está disponible. Voy a agregarlo a su carrito.'),
    ]);
    expect(await h.lines()).toEqual(ONE(INABA_4));
    expect(added.reply.startsWith(`${USTED_NOTE}\n\n`)).toBe(true);
    expect(added.reply.endsWith(`\n\n${USTED_NEXT}`)).toBe(true);
    expect(added.reply).not.toContain('Voy a agregarlo');
  });

  it('R2 no tool call at all: the pick still adds one «4 tubos»', async () => {
    const h = harness();
    await h.showInaba();
    const added = await h.send('quiero el de 4 tubos', [say(PROMISE)]);
    expect(await h.lines()).toEqual(ONE(INABA_4));
    expect(added.reply.startsWith(`${TU_NOTE}\n\n`)).toBe(true);
    expect(added.reply.endsWith(`\n\n${TU_NEXT}`)).toBe(true);
    expect(added.reply).not.toContain('Voy a agregarlo');
  });

  it('R2 a plain non-promise text after the pick is replaced by the real cart too', async () => {
    const h = harness();
    await h.showInaba();
    const added = await h.send('quiero el de 4 tubos', [
      checkStock(),
      say('Sí, el de 4 tubos está disponible.'),
    ]);
    expect(await h.lines()).toEqual(ONE(INABA_4));
    expect(added.reply.startsWith(`${TU_NOTE}\n\n`)).toBe(true);
  });

  it('R3 «quiero el de 20 tubos» adds one «20 tubos», never 20', async () => {
    const h = harness();
    await h.showInaba();
    const added = await h.send('quiero el de 20 tubos', [
      checkStock(),
      say(PROMISE),
    ]);
    expect(await h.lines()).toEqual(ONE(INABA_20));
    expect(added.reply.startsWith(`${TU_NOTE}\n\n`)).toBe(true);
  });

  it('R4 «quiero 2 de 4 tubos» adds two units (no default-unit note)', async () => {
    const h = harness();
    await h.showInaba();
    const added = await h.send('quiero 2 de 4 tubos', [
      checkStock(),
      say(PROMISE),
    ]);
    expect(await h.lines()).toEqual(ONE(INABA_4, 2));
    expect(added.reply).not.toContain(TU_NOTE);
    expect(added.reply).toContain(CART_TAIL);
    expect(added.reply.endsWith(`\n\n${TU_NEXT}`)).toBe(true);
    expect(added.reply).not.toContain('Voy a agregarlo');
  });
});

describe('S3 a cart action is never announced without a write', () => {
  it('R5 nothing shown before: the clarification, never the promise', async () => {
    const logs: string[] = [];
    jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((message: unknown) => {
        logs.push(String(message));
      });
    const h = harness();
    const reply = await h.send('hola, quiero premios para mi gato', [
      say('¡Claro! Voy a agregarlo a tu carrito.'),
    ]);
    expect(await h.lines()).toEqual([]);
    expect(reply.reply).not.toMatch(/voy a agregar/i);
    expect(reply.reply).toContain('No modifiqué el carrito');
    expect(reply.reply).toMatch(/^No pude confirmar esa operación/);
    expect(logs.join('\n')).toContain(
      'minimal_catalog claimed_cart_action_without_write',
    );
  });

  it('R5 a product shown but no presentation chosen: the presentation question', async () => {
    const h = harness();
    await h.showInaba();
    const reply = await h.send('quiero uno', [checkStock(), say(PROMISE)]);
    expect(await h.lines()).toEqual([]);
    expect(reply.reply).not.toMatch(/voy a agregar/i);
    expect(reply.reply).toBe(
      '¿Qué presentación quieres agregar: 4 tubos o 20 tubos? No modifiqué el carrito.',
    );
  });

  it('R5 a non-cart message with a promise: the presentation question of the product in focus', async () => {
    const h = harness();
    await h.showInaba();
    const reply = await h.send('¿y ese es de atún?', [
      say('Sí, es de atún. Ya está en tu carrito.'),
    ]);
    expect(await h.lines()).toEqual([]);
    expect(reply.reply).not.toContain('Ya está en tu carrito');
    expect(reply.reply).toBe(
      '¿Qué presentación quieres agregar: 4 tubos o 20 tubos? No modifiqué el carrito.',
    );
  });

  it.each([
    'Listo, te lo agrego.',
    'Ya lo agregué a tu carrito.',
    'Añadí el de 4 tubos.',
    'Ya quedó en tu carrito.',
  ])('R5 «%s» without a write is never sent', async (promise) => {
    const h = harness();
    const reply = await h.send('hola, quiero premios para mi gato', [
      say(promise),
    ]);
    expect(reply.reply).not.toBe(promise);
    expect(reply.reply).toContain('No modifiqué el carrito');
  });

  it('R6 the question «¿Te lo agrego al carrito?» after checkStock is sent unchanged', async () => {
    const h = harness();
    await h.showInaba();
    const text = 'Sí, el de 4 tubos está disponible. ¿Te lo agrego al carrito?';
    const reply = await h.send('¿Tienes el Inaba de 4 tubos?', [
      checkStock(),
      say(text),
    ]);
    expect(reply.reply).toBe(text);
    expect(await h.lines()).toEqual([]);
  });
});

describe('R7 regressions', () => {
  it('a model that calls the cart tool gets the same server reply as before', async () => {
    const h = harness();
    await h.showInaba();
    const added = await h.send('quiero el de 4 tubos', [
      checkStock(),
      call('adjustCartItem', {
        selectionRef: ref(INABA, INABA_4),
        delta: null,
        quantityText: null,
        continuation: false,
      }),
      say(PROMISE),
    ]);
    expect(await h.lines()).toEqual(ONE(INABA_4));
    expect(added.reply.startsWith(`${TU_NOTE}\n\n`)).toBe(true);
    expect(added.reply.endsWith(`\n\n${TU_NEXT}`)).toBe(true);
    expect(cartButtons(added.interactive)).toEqual([
      'cart_continue',
      'cart_add',
    ]);
  });

  it('a greeting keeps the model text', async () => {
    const h = harness();
    const reply = await h.send('Hola', [
      say('¡Hola! ¿En qué te puedo ayudar?'),
    ]);
    expect(reply.reply).toBe('¡Hola! ¿En qué te puedo ayudar?');
  });

  it('a question about the product after the options keeps the model text', async () => {
    const h = harness();
    await h.showInaba();
    const text = 'Es un premio cremoso de atún para gato.';
    const reply = await h.send('¿de qué sabor es?', [say(text)]);
    expect(reply.reply).toBe(text);
    expect(await h.lines()).toEqual([]);
  });

  it('«quiero los de 4 tubos» (plural, no count) adds nothing and keeps the model question', async () => {
    const h = harness();
    await h.showInaba();
    const text = '¿Cuántos paquetes de 4 tubos quieres?';
    const reply = await h.send('quiero los de 4 tubos', [say(text)]);
    expect(reply.reply).toBe(text);
    expect(await h.lines()).toEqual([]);
  });

  it('«quita uno» without a cart tool never adds', async () => {
    const h = harness();
    await h.showInaba();
    await h.send('quita uno', [say('¿Cuál quieres quitar?')]);
    expect(await h.lines()).toEqual([]);
  });
});

describe('claimsCartAction (S3)', () => {
  it.each([
    'Voy a agregarlo a tu carrito.',
    'Sí, está disponible.\n\nVoy a agregarlo a tu carrito.',
    'Te lo agrego.',
    'Se lo agrego enseguida.',
    'Listo, lo agrego.',
    'Ya lo agregué.',
    'Agregué 1 unidad.',
    'Añadí el de 4 tubos.',
    'Ya está en tu carrito.',
    'Ya quedó en su carrito.',
    'Quedó agregado.',
    'Te lo agregaré.',
  ])('«%s» announces a cart action', (text) => {
    expect(claimsCartAction(text)).toBe(true);
  });

  it.each([
    '¿Te lo agrego al carrito?',
    '¿Se lo agrego al carrito?',
    'Sí, está disponible. ¿Quieres que lo agregue?',
    'No lo agregué al carrito.',
    'No modifiqué el carrito.',
    'Sí, lo tenemos disponible.',
    'Encontré estas opciones.',
    'Agrégalo cuando quieras.',
  ])('«%s» does not', (text) => {
    expect(claimsCartAction(text)).toBe(false);
  });
});
