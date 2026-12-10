import type { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import { EvalFakeApi } from '../../../scripts/eval/fixtures/fake-api';
import { applyCustomerStyle } from '../domain/customer-style';
import { MinimalCartSelections } from '../domain/minimal-cart-selections';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { CostGuardService } from './cost-guard.service';
import { MinimalCartService } from './minimal-cart.service';
import {
  CART_ALREADY_EMPTY_REPLY,
  CART_CLEAR_CONFIRM_PROMPT,
  CART_CLEAR_KEPT_REPLY,
  CART_CLEARED_REPLY,
  CART_KEEP_REPLY,
  MinimalCatalogAgentService,
} from './minimal-catalog-agent.service';

/**
 * natural-language T21 (S24b, S24c): «vacíame el carrito» asks with buttons
 * and only a clear yes empties the cart; «guárdamelo para mañana» says how
 * long the cart is kept (it lives in the conversation state with no expiry;
 * it never reserves stock). «quiero 5» with 3 in stock offers the 3 with
 * buttons; only a yes writes them.
 */
const SENDER = '5215550001111';
const product = (n: number) =>
  `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const variant = (p: number, v: number) =>
  `b0000000-0000-4000-8000-${String(p * 100 + v).padStart(12, '0')}`;
const registry = new MinimalCartSelections(SENDER);
const ref = (p: number, v?: number): string => {
  const reference = registry.register({
    productId: product(p),
    productName: 'Fixture',
    ...(v === undefined
      ? {}
      : { variantId: variant(p, v), variantName: 'Fixture variant' }),
  });
  if (reference === null) throw new Error('fixture ref');
  return reference;
};
// Catalog fixture: 1 Nupec 18 kg (8 in stock), 4 Dog Chow (out of stock),
// 6 Royal Canin Indoor gato 1.5 kg (low stock: 3), 9 sílice.
const NUPEC = 1;
const DOG_CHOW = 4;
const INDOOR = 6;
const SILICE = 9;
const TU = { register: 'tu', emojis: false, tone: 'casual' } as const;
const INDOOR_NAME = 'Croquetas Royal Canin Indoor para Gato 1.5 kg';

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
const setItem = (selectionRef: string, quantity: number, text: string) =>
  call('setCartItem', {
    selectionRef,
    quantity,
    quantityText: text,
    continuation: false,
  });

function harness() {
  const api = new EvalFakeApi({ kind: 'new' });
  const store = new InMemoryConversationStore();
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId'
        ? ''
        : { model: 'm', maxSteps: 6, historyTurns: 12 },
  } as unknown as ConfigService;
  const cart = new MinimalCartService(api, store);
  let scripts: unknown[][] = [];
  const seen: unknown[] = [];
  const generate: GenerateTextFn = async (input) => {
    seen.push(input);
    const script = scripts.shift() ?? [say()];
    return generateText({
      ...input,
      model: new MockLanguageModelV4({ doGenerate: script } as never),
    });
  };
  const agent = new MinimalCatalogAgentService(
    api,
    generate,
    new CostGuardService(100000),
    config,
    new InMemoryMinimalCatalogSessionStore(),
    undefined,
    undefined,
    cart,
  );
  let n = 0;
  const turn = async (
    text: string,
    options: { tap?: string; runs?: unknown[][] } = {},
  ) => {
    scripts = options.runs ?? [[say()]];
    const result = await agent.tryHandle({
      senderId: SENDER,
      text,
      ...(options.tap === undefined ? {} : { interactiveReplyId: options.tap }),
      inboundEvent: {
        senderId: SENDER,
        messageId: `wamid.${(n += 1)}`,
        receivingPhoneNumberId: '123456789012345',
      },
    });
    result.onSent?.();
    return result;
  };
  const lines = async () =>
    ((await cart.storedLines(SENDER)) ?? []).map((line) => ({
      productId: line.productId,
      quantity: line.quantity,
    }));
  const fill = async () => {
    for (const p of [NUPEC, SILICE]) {
      const result = await cart.setItem(
        SENDER,
        { productId: product(p), quantity: 1 },
        new Set([product(p)]),
      );
      if (!result.ok) throw new Error(`fill ${p}: ${result.error}`);
    }
  };
  return { turn, lines, fill, seen };
}

const buttonIds = (decision: { interactive?: unknown }) =>
  (
    (decision.interactive as { buttons?: Array<{ id: string }> } | undefined)
      ?.buttons ?? []
  ).map((button) => button.id);

describe('S24b: clear the cart with a confirmation', () => {
  it.each([
    'vacíame el carrito',
    'borra todo el carrito',
    'quita todo',
    'Oye, vacía mi carrito porfa',
    'elimina todo lo del carrito',
  ])('%j asks with [Sí, vaciar] [No] and deletes nothing yet', async (text) => {
    const h = harness();
    await h.fill();
    const asked = await h.turn(text);
    // Usted or tú (per the message), never a mixed register.
    expect([
      CART_CLEAR_CONFIRM_PROMPT,
      applyCustomerStyle(CART_CLEAR_CONFIRM_PROMPT, TU),
    ]).toContain(asked.reply);
    expect(buttonIds(asked)).toEqual(['cart_clear:yes', 'cart_clear:no']);
    expect(await h.lines()).toHaveLength(2);
    expect(h.seen).toHaveLength(0);
  });

  it('a tapped «Sí, vaciar» empties the cart', async () => {
    const h = harness();
    await h.fill();
    await h.turn('vacíame el carrito');
    const done = await h.turn('SÍ', { tap: 'cart_clear:yes' });
    expect(done.reply).toBe(CART_CLEARED_REPLY);
    expect(await h.lines()).toEqual([]);
  });

  it('a typed «sí» right after the question empties the cart', async () => {
    const h = harness();
    await h.fill();
    await h.turn('borra todo el carrito');
    const done = await h.turn('sí, porfa');
    expect(done.reply).toBe(CART_CLEARED_REPLY);
    expect(await h.lines()).toEqual([]);
  });

  it('«No» keeps every line', async () => {
    const h = harness();
    await h.fill();
    await h.turn('vacíame el carrito');
    const kept = await h.turn('No', { tap: 'cart_clear:no' });
    expect(kept.reply).toBe(CART_CLEAR_KEPT_REPLY);
    expect(await h.lines()).toHaveLength(2);
  });

  it('a stale «Sí, vaciar» (no live question) deletes nothing', async () => {
    const h = harness();
    await h.fill();
    const stale = await h.turn('SÍ', { tap: 'cart_clear:yes' });
    expect(stale.reply).not.toBe(CART_CLEARED_REPLY);
    expect(await h.lines()).toHaveLength(2);
  });

  it('another message spends the question: a later «sí» deletes nothing', async () => {
    const h = harness();
    await h.fill();
    await h.turn('vacíame el carrito');
    await h.turn('¿tienen arena de sílice?');
    await h.turn('sí');
    expect(await h.lines()).toHaveLength(2);
  });

  it('an empty cart says so without asking', async () => {
    const h = harness();
    const reply = await h.turn('vacíame el carrito');
    expect(reply.reply).toBe(CART_ALREADY_EMPTY_REPLY);
    expect(reply.interactive).toBeUndefined();
  });

  it.each([
    'quita todo lo demás',
    'quita todo menos las croquetas',
    'quita uno',
  ])(
    'existing behavior: %j is not a clear-cart request (model turn)',
    async (text) => {
      const h = harness();
      await h.fill();
      const reply = await h.turn(text);
      expect(reply.reply).not.toBe(CART_CLEAR_CONFIRM_PROMPT);
      expect(h.seen.length).toBeGreaterThan(0);
    },
  );

  it.each([
    'guárdamelo para mañana',
    '¿me guardas el carrito para mañana?',
    'déjamelo guardado, mañana lo pido',
  ])('%j explains how long the cart is kept; nothing changes', async (text) => {
    const h = harness();
    await h.fill();
    const reply = await h.turn(text);
    expect(reply.reply).toBe(CART_KEEP_REPLY);
    expect(await h.lines()).toHaveLength(2);
    expect(h.seen).toHaveLength(0);
  });
});

describe('S24b: MinimalCartService.clear', () => {
  it('empties the lines and keeps nothing else of the order attempt', async () => {
    const api = new EvalFakeApi({ kind: 'new' });
    const store = new InMemoryConversationStore();
    const cart = new MinimalCartService(api, store);
    await cart.setItem(
      SENDER,
      { productId: product(NUPEC), quantity: 1 },
      new Set([product(NUPEC)]),
    );
    expect(await cart.clear(SENDER)).toMatchObject({ ok: true, items: [] });
    expect(await cart.storedLines(SENDER)).toEqual([]);
  });

  it('refuses while an order attempt is unresolved (never drops its key)', async () => {
    const api = new EvalFakeApi({ kind: 'new' });
    const store = new InMemoryConversationStore();
    const cart = new MinimalCartService(api, store);
    await cart.setItem(
      SENDER,
      { productId: product(NUPEC), quantity: 1 },
      new Set([product(NUPEC)]),
    );
    const state = await store.get(SENDER);
    const raw = state!.data.minimalCart as Record<string, unknown>;
    await store.commitMinimalCart(
      SENDER,
      raw,
      { ...raw, idempotencyKey: '11111111-1111-4111-8111-111111111111' },
      new Date().toISOString(),
    );
    expect(await cart.clear(SENDER)).toEqual({
      ok: false,
      error: 'order_unresolved',
    });
    expect(await cart.storedLines(SENDER)).toHaveLength(1);
  });
});

describe('S24c: more than the stock offers the available quantity', () => {
  const showIndoor = (h: ReturnType<typeof harness>, text = 'quiero 5') =>
    h.turn(text, {
      runs: [
        [
          call('searchCatalog', { q: 'royal canin indoor gato' }),
          setItem(ref(INDOOR), 5, '5'),
          say('Listo, agregué 5.'),
        ],
      ],
    });

  it('«quiero 5» with 3 in stock: «Solo tengo 3 de «X». ¿Le agrego las 3?» with buttons; nothing written', async () => {
    const h = harness();
    const offer = await showIndoor(h, 'quiero 5 royal canin indoor de gato');
    expect(offer.reply).toBe(
      `Solo tengo 3 de «${INDOOR_NAME}». ¿Le agrego las 3?`,
    );
    expect(buttonIds(offer)).toEqual(['stock_partial:yes', 'stock_partial:no']);
    expect(await h.lines()).toEqual([]);
  });

  it('a presentation is named like the cart line («Producto — 7.5 kg»)', async () => {
    const h = harness();
    const offer = await h.turn('quiero 4 pro plan mediana de 7.5 kg', {
      runs: [
        [
          call('searchCatalog', { q: 'pro plan adulto raza mediana' }),
          setItem(ref(2, 2), 4, '4'),
          say('Listo.'),
        ],
      ],
    });
    expect(offer.reply).toBe(
      'Solo tengo 2 de «Croquetas Pro Plan Adulto Raza Mediana — 7.5 kg». ¿Le agrego las 2?',
    );
  });

  it('a tapped yes adds the 3', async () => {
    const h = harness();
    await showIndoor(h, 'quiero 5 royal canin indoor de gato');
    const added = await h.turn('SÍ', { tap: 'stock_partial:yes' });
    expect(await h.lines()).toEqual([
      { productId: product(INDOOR), quantity: 3 },
    ]);
    expect(added.reply).toContain(INDOOR_NAME);
  });

  it('a typed «sí, agrégalas» adds the 3', async () => {
    const h = harness();
    await showIndoor(h, 'quiero 5 royal canin indoor de gato');
    await h.turn('sí, agrégalas');
    expect(await h.lines()).toEqual([
      { productId: product(INDOOR), quantity: 3 },
    ]);
  });

  it('«no» adds nothing', async () => {
    const h = harness();
    await showIndoor(h, 'quiero 5 royal canin indoor de gato');
    await h.turn('No', { tap: 'stock_partial:no' });
    expect(await h.lines()).toEqual([]);
  });

  it('existing behavior: out of stock keeps the refusal, no partial offer', async () => {
    const h = harness();
    const reply = await h.turn('quiero 2 dog chow cachorro', {
      runs: [
        [
          call('searchCatalog', { q: 'dog chow cachorro' }),
          setItem(ref(DOG_CHOW), 2, '2'),
          say('Listo.'),
        ],
      ],
    });
    expect(buttonIds(reply)).not.toContain('stock_partial:yes');
    expect(await h.lines()).toEqual([]);
  });

  it('existing behavior: a quantity within the stock is added as before', async () => {
    const h = harness();
    await h.turn('quiero 2 royal canin indoor de gato', {
      runs: [
        [
          call('searchCatalog', { q: 'royal canin indoor gato' }),
          setItem(ref(INDOOR), 2, '2'),
          say('Listo.'),
        ],
      ],
    });
    expect(await h.lines()).toEqual([
      { productId: product(INDOOR), quantity: 2 },
    ]);
  });
});
