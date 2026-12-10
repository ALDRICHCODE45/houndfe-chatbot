import { applyCustomerStyle } from '../domain/customer-style';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import { MinimalCartSelections } from '../domain/minimal-cart-selections';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { CostGuardService } from './cost-guard.service';
import { MinimalCartService } from './minimal-cart.service';
import { MinimalCatalogAgentService } from './minimal-catalog-agent.service';

const PRODUCT = '11111111-1111-4111-8111-111111111111';
const SMALL = '22222222-2222-4222-8222-222222222222';
const LARGE = '33333333-3333-4333-8333-333333333333';
const FOOD = '44444444-4444-4444-8444-444444444444';
const SENDER = '5215550001111';
const stock = { status: 'available', quantity: 10 };
const products = [
  {
    productId: PRODUCT,
    name: 'Ibuprofeno',
    price: { priceCents: null },
    variants: [
      { variantId: SMALL, name: '250mg', priceCents: 13000, stock },
      { variantId: LARGE, name: '500mg', priceCents: 15000, stock },
    ],
  },
  {
    productId: FOOD,
    name: 'Croquetas Nupec',
    price: { priceCents: 45000 },
    variants: [],
  },
];

const REJECTION =
  'No pude completar esa operación del carrito. No confirmé ningún cambio; por favor, intente de nuevo.';
const INSUFFICIENT_STOCK =
  'No hay existencias suficientes para esa cantidad. Su carrito no fue modificado.';
/**
 * natural-language T21 (S24c): more units than the stock for a line not yet
 * in the cart now offers the available quantity (nothing written) instead
 * of the bare refusal.
 */
const AVAILABLE_OFFER =
  /^Solo tengo \d+ de «.+»\. ¿Te agrego (?:las \d+|esa pieza)\?$/;
/** S2: these customers tutea ("Agrega…"), so fixed replies come back in tú. */
const tu = (reply: string) =>
  applyCustomerStyle(reply, { register: 'tu', emojis: false, tone: 'neutral' });
const QUANTITY_QUESTION = /cu[aá]ntas.*unidades/i;

function response(content: unknown[], finish: string) {
  return {
    content,
    finishReason: { unified: finish, raw: undefined },
    usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
    warnings: [],
  };
}
function call(name: string, input: unknown) {
  return response(
    [
      {
        type: 'tool-call',
        toolCallId: name,
        toolName: name,
        input: JSON.stringify(input),
      },
    ],
    'tool-calls',
  );
}
function say(text = 'Unsupported model acknowledgement') {
  return response([{ type: 'text', text }], 'stop');
}

function fixture() {
  const store = new InMemoryConversationStore();
  const api = {
    searchCatalog: jest.fn().mockResolvedValue(products),
    getStock: jest.fn().mockImplementation((id: string) => {
      const item = products.find((candidate) => candidate.productId === id);
      return Promise.resolve({
        productId: id,
        name: item?.name,
        stock,
        variants: item?.variants ?? [],
      });
    }),
    evaluateCart: jest.fn().mockImplementation(
      (
        items: Array<{
          productId: string;
          variantId?: string;
          quantity: number;
          unitPriceCents: number;
        }>,
      ) =>
        Promise.resolve({
          items: items.map((item) => ({
            ...item,
            variantId: item.variantId ?? null,
            originalPriceCents: item.unitPriceCents * item.quantity,
            finalPriceCents: item.unitPriceCents * item.quantity,
            appliedPromotionTitle: null,
            discountAmountCents: 0,
          })),
          promotionEvaluationStatus: 'fully_evaluated',
        }),
    ),
    createSale: jest.fn(),
    getPaymentDetails: jest.fn(),
  } as unknown as jest.Mocked<ChatbotApiClient>;
  const cart = new MinimalCartService(api, store);
  const session = new InMemoryMinimalCatalogSessionStore();
  let steps: unknown[] = [];
  const optionsSeen: Array<{
    system?: unknown;
    tools?: Record<string, unknown>;
  }> = [];
  const generate: GenerateTextFn = (options) => {
    optionsSeen.push(options);
    return generateText({
      ...options,
      model: new MockLanguageModelV4({ doGenerate: steps } as never),
    });
  };
  const config = {
    get: () => ({ model: 'm', maxSteps: 6, historyTurns: 12 }),
  } as unknown as ConfigService;
  const agent = new MinimalCatalogAgentService(
    api,
    generate,
    new CostGuardService(100000),
    config,
    session,
    undefined,
    undefined,
    cart,
  );
  // The reference is a deterministic digest of (sender, productId, variantId),
  // so a fixture can derive the same value the server registers from a
  // successful catalog read. No registry state is forged: every ref used below
  // is produced by a scripted successful read in the same test.
  const registry = new MinimalCartSelections(SENDER);
  const derive = (productId: string, variantId?: string): string => {
    const reference = registry.register({
      productId,
      productName: 'Fixture product',
      ...(variantId === undefined
        ? {}
        : { variantId, variantName: 'Fixture variant' }),
    });
    if (reference === null) throw new Error('fixture ref registration failed');
    return reference;
  };
  const refs = {
    parent: derive(PRODUCT),
    small: derive(PRODUCT, SMALL),
    large: derive(PRODUCT, LARGE),
    food: derive(FOOD),
  };
  return {
    api,
    cart,
    agent,
    refs,
    optionsSeen,
    steps: (value: unknown[]) => {
      steps = value;
    },
  };
}

describe('reported quantity-before-presentation flow', () => {
  it('does not instruct opaque-reference cart tools to send raw UUIDs', async () => {
    const f = fixture();
    f.steps([say('¿Qué producto desea?')]);
    await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Agrega ibuprofeno de otra presentación',
    });
    const options = f.optionsSeen.at(-1);
    expect(String(options?.system)).not.toContain('envíe variantId: null');
    for (const name of ['adjustCartItem', 'setCartItem', 'prepareCartItem']) {
      const description = (options?.tools?.[name] as { description: string })
        .description;
      expect(description).toContain('selectionRef');
      expect(description).not.toContain('envíe variantId: null');
    }
  });

  it('retains verified references and one prepared unit across the exact customer turns', async () => {
    const f = fixture();
    const allowed = new Set([PRODUCT]);
    await f.cart.setItem(
      SENDER,
      { productId: PRODUCT, variantId: SMALL, quantity: 2 },
      allowed,
    );
    await f.cart.setItem(
      SENDER,
      { productId: PRODUCT, variantId: LARGE, quantity: 1 },
      allowed,
    );
    const before = await f.cart.view(SENDER);
    f.steps([call('getCart', {}), say()]);
    await f.agent.tryHandle({ senderId: SENDER, text: 'Muéstrame mi carrito' });
    f.steps([say('¿Cuántas unidades de la nueva presentación desea agregar?')]);
    await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Agrega ibuprofeno de otra presentación',
    });
    const referenceContext = String(f.optionsSeen.at(-1)?.system);
    expect(referenceContext).toContain(f.refs.parent);
    expect(referenceContext).toContain(f.refs.small);
    expect(referenceContext).toContain(f.refs.large);
    const adjust = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('prepareCartItem', {
        selectionRef: f.refs.parent,
        operation: 'add',
        quantity: 1,
        quantityText: 'una',
        continuation: true,
      }),
      call('getCart', {}),
      say('Agregado'),
    ]);
    const prepared = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Solo una',
    });
    expect(prepared).toMatchObject({
      kind: 'handled',
      reply: tu(
        '¿Qué presentación desea agregar: 250mg o 500mg? No modifiqué el carrito.',
      ),
    });
    expect(adjust).not.toHaveBeenCalled();
    expect(await f.cart.view(SENDER)).toEqual(before);
    f.steps([
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'la de 500 esta bien, por favor.',
    });
    const pendingContext = String(f.optionsSeen.at(-1)?.system);
    expect(pendingContext).toContain('con 1 unidad(es) para "Ibuprofeno"');
    expect(pendingContext).toContain(`selectionRef: ${f.refs.parent}`);
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toContain('$560.00*');
    expect(adjust).toHaveBeenCalledTimes(1);
    const after = await f.cart.view(SENDER);
    expect(after).toMatchObject({ ok: true, totalCents: 56000 });
    if (!after.ok) throw new Error('Expected verified cart');
    expect(after.items).toHaveLength(2);
    expect(after.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ variantId: SMALL, quantity: 2 }),
        expect.objectContaining({ variantId: LARGE, quantity: 2 }),
      ]),
    );
    expect(f.api.createSale).not.toHaveBeenCalled();
    expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
  });

  it('does not let a later cart read erase a rejected preparation', async () => {
    const f = fixture();
    f.steps([
      call('prepareCartItem', {
        selectionRef: 'deadbeefdeadbeef',
        operation: 'add',
        quantity: 1,
        quantityText: 'una',
        continuation: true,
      }),
      call('getCart', {}),
      say('Agregado'),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Solo una',
    });
    expect(reply).toMatchObject({ kind: 'handled', reply: REJECTION });
    expect(await f.cart.view(SENDER)).toMatchObject({ ok: true, items: [] });
    expect(f.api.getStock).not.toHaveBeenCalled();
    expect(f.api.evaluateCart).not.toHaveBeenCalled();
    expect(f.api.createSale).not.toHaveBeenCalled();
  });

  it('a prepare on a chosen presentation is a real add, not a silent intention (F7)', async () => {
    const f = fixture();
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('prepareCartItem', {
        selectionRef: f.refs.large,
        operation: 'add',
        quantity: 1,
        quantityText: 'una',
        continuation: false,
      }),
      say('He registrado la intención de agregarlo.'),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Agrega una unidad de ibuprofeno de 500mg',
    });
    expect(reply.kind === 'handled' && reply.reply).not.toMatch(/intenci/);
    const after = await f.cart.view(SENDER);
    if (!after.ok) throw new Error('Expected verified cart');
    expect(after.items).toEqual([
      expect.objectContaining({ variantId: LARGE, quantity: 1 }),
    ]);
    // The write disarmed the request: nothing pending carries to a later turn.
    f.steps([say('¿Algo más?')]);
    await f.agent.tryHandle({ senderId: SENDER, text: '¿Qué agregaste?' });
    expect(String(f.optionsSeen.at(-1)?.system)).not.toContain(
      'Solicitud pendiente en curso',
    );
    expect(f.api.createSale).not.toHaveBeenCalled();
  });
});

describe('Minimal cart ambiguity through the public SDK route', () => {
  // Retest 2026-11-18 S5 (N14) supersedes the old "ask the count" rule: a
  // countless presentation pick after the options adds ONE unit and says so
  // (never 500, the presentation number); the other lines are untouched.
  it('adds one unit on the reported 500mg confirmation and preserves other lines (S2, retest S5)', async () => {
    const f = fixture();
    const allowed = new Set([PRODUCT, FOOD]);
    expect(
      (
        await f.cart.setItem(
          SENDER,
          { productId: PRODUCT, variantId: SMALL, quantity: 2 },
          allowed,
        )
      ).ok,
    ).toBe(true);
    expect(
      (await f.cart.setItem(SENDER, { productId: FOOD, quantity: 1 }, allowed))
        .ok,
    ).toBe(true);
    const before = await f.cart.view(SENDER);
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      say('¿Buscaba la de 500mg?'),
    ]);
    await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Agrega ibuprofeno de otra presentación',
    });
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      say('250mg y 500mg.'),
    ]);
    await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Cuantas presentaciones tienes de ibuprofeno?',
    });
    const mutation = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Si, la de 500mg por favor.',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toMatch(
      /^Te agregué 1 unidad; si quieres otra cantidad/,
    );
    expect(reply.reply).not.toMatch(QUANTITY_QUESTION);
    expect(mutation).toHaveBeenCalledTimes(1);
    if (!before.ok) throw new Error('Expected verified cart');
    const after = await f.cart.view(SENDER);
    if (!after.ok) throw new Error('Expected verified cart');
    expect(after.items).toEqual([
      ...before.items,
      expect.objectContaining({
        productId: PRODUCT,
        variantId: LARGE,
        quantity: 1,
      }),
    ]);
    expect(f.api.createSale).not.toHaveBeenCalled();
    expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
  });

  it('carries two only from the same prepared request and adds the chosen variant (S3)', async () => {
    const f = fixture();
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('prepareCartItem', {
        selectionRef: f.refs.parent,
        operation: 'add',
        quantity: 2,
        quantityText: '2',
        continuation: false,
      }),
      say('¿De 250mg o de 500mg?'),
    ]);
    await f.agent.tryHandle({ senderId: SENDER, text: 'Agrega 2 ibuprofenos' });
    expect(await f.cart.view(SENDER)).toMatchObject({ ok: true, items: [] });
    f.steps([
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Los de 500mg',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toContain('500mg');
    expect(await f.cart.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ productId: PRODUCT, variantId: LARGE, quantity: 2 }],
      totalCents: 30000,
    });
    expect(f.api.createSale).not.toHaveBeenCalled();
    expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
  });

  it('does not inherit a saved line quantity when no pending request exists (S3)', async () => {
    const f = fixture();
    const allowed = new Set([PRODUCT, FOOD]);
    expect(
      (
        await f.cart.setItem(
          SENDER,
          { productId: PRODUCT, variantId: LARGE, quantity: 2 },
          allowed,
        )
      ).ok,
    ).toBe(true);
    const before = await f.cart.view(SENDER);
    const mutation = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Los de 500mg',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toMatch(QUANTITY_QUESTION);
    expect(mutation).not.toHaveBeenCalled();
    expect(await f.cart.view(SENDER)).toEqual(before);
    expect(f.api.createSale).not.toHaveBeenCalled();
  });

  it("does not carry a pending count into a different product's request (S3)", async () => {
    const f = fixture();
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('prepareCartItem', {
        selectionRef: f.refs.parent,
        operation: 'add',
        quantity: 2,
        quantityText: '2',
        continuation: false,
      }),
      say('¿De 250mg o de 500mg?'),
    ]);
    await f.agent.tryHandle({ senderId: SENDER, text: 'Agrega 2 ibuprofenos' });
    const mutation = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('searchCatalog', { q: 'croquetas' }),
      call('adjustCartItem', {
        selectionRef: f.refs.food,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Las croquetas',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toMatch(QUANTITY_QUESTION);
    expect(mutation).not.toHaveBeenCalled();
    expect(await f.cart.view(SENDER)).toMatchObject({ ok: true, items: [] });
    expect(f.api.createSale).not.toHaveBeenCalled();
  });

  it('lets a new explicit quantity supersede the pending request (S3)', async () => {
    const f = fixture();
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('prepareCartItem', {
        selectionRef: f.refs.parent,
        operation: 'add',
        quantity: 2,
        quantityText: '2',
        continuation: false,
      }),
      say('¿De 250mg o de 500mg?'),
    ]);
    await f.agent.tryHandle({ senderId: SENDER, text: 'Agrega 2 ibuprofenos' });
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: 3,
        quantityText: '3',
        continuation: true,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Los de 500mg, mejor 3',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toContain('500mg');
    expect(await f.cart.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ productId: PRODUCT, variantId: LARGE, quantity: 3 }],
      totalCents: 45000,
    });
    expect(f.api.createSale).not.toHaveBeenCalled();
  });

  it('clears the pending count after a completed mutation (S3)', async () => {
    const f = fixture();
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('prepareCartItem', {
        selectionRef: f.refs.parent,
        operation: 'add',
        quantity: 2,
        quantityText: '2',
        continuation: false,
      }),
      say('¿De 250mg o de 500mg?'),
    ]);
    await f.agent.tryHandle({ senderId: SENDER, text: 'Agrega 2 ibuprofenos' });
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      say(),
    ]);
    const completed = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Los de 500mg',
    });
    expect(completed.kind).toBe('handled');
    expect(await f.cart.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ productId: PRODUCT, variantId: LARGE, quantity: 2 }],
    });
    const mutation = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      say(),
    ]);
    const replay = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Los de 500mg',
    });
    expect(replay.kind).toBe('handled');
    if (replay.kind !== 'handled') throw new Error('Expected handled reply');
    expect(replay.reply).toMatch(QUANTITY_QUESTION);
    expect(mutation).not.toHaveBeenCalled();
    expect(await f.cart.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ productId: PRODUCT, variantId: LARGE, quantity: 2 }],
    });
  });

  it('clears the pending count after a failed mutation and never auto-retries (S3)', async () => {
    const f = fixture();
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('prepareCartItem', {
        selectionRef: f.refs.parent,
        operation: 'add',
        quantity: 2,
        quantityText: '2',
        continuation: false,
      }),
      say('¿De 250mg o de 500mg?'),
    ]);
    await f.agent.tryHandle({ senderId: SENDER, text: 'Agrega 2 ibuprofenos' });
    f.api.getStock.mockImplementation((id: string) => {
      const item = products.find((candidate) => candidate.productId === id);
      return Promise.resolve({
        productId: id,
        name: item?.name ?? '',
        stock,
        variants: (item?.variants ?? []).map((variant) =>
          variant.variantId === LARGE
            ? { ...variant, stock: { status: 'available', quantity: 1 } }
            : variant,
        ),
      } as never);
    });
    const adjust = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      say(),
    ]);
    const failed = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Los de 500mg',
    });
    expect(failed.kind).toBe('handled');
    if (failed.kind !== 'handled') throw new Error('Expected handled reply');
    expect(failed.reply).toMatch(AVAILABLE_OFFER);
    expect(adjust).toHaveBeenCalledTimes(1);
    expect(await f.cart.view(SENDER)).toMatchObject({ ok: true, items: [] });
    adjust.mockClear();
    f.steps([
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      say(),
    ]);
    const replay = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Los de 500mg',
    });
    expect(replay.kind).toBe('handled');
    if (replay.kind !== 'handled') throw new Error('Expected handled reply');
    expect(replay.reply).toMatch(QUANTITY_QUESTION);
    expect(adjust).not.toHaveBeenCalled();
    expect(f.api.createSale).not.toHaveBeenCalled();
  });

  it('rejects an unknown selection reference without writing or echoing the model claim (S2)', async () => {
    const f = fixture();
    const before = await f.cart.view(SENDER);
    const mutation = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('adjustCartItem', {
        selectionRef: 'deadbeefdeadbeef',
        delta: 2,
        quantityText: 'dos',
        continuation: false,
      }),
      say('Agregué dos ibuprofenos a su carrito.'),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Agrega dos ibuprofenos',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).not.toContain('Agregué dos ibuprofenos');
    expect(reply.reply).toBe(tu(REJECTION));
    expect(mutation).not.toHaveBeenCalled();
    expect(await f.cart.view(SENDER)).toEqual(before);
    expect(f.api.createSale).not.toHaveBeenCalled();
    expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
  });

  it("maps 'Agrega 5 unidades' to an additive delta even when stock rejects the write (S4)", async () => {
    const f = fixture();
    f.api.getStock.mockImplementation((id: string) => {
      const item = products.find((candidate) => candidate.productId === id);
      return Promise.resolve({
        productId: id,
        name: item?.name ?? '',
        stock: id === FOOD ? { status: 'available', quantity: 3 } : stock,
        variants: item?.variants ?? [],
      } as never);
    });
    const set = jest.spyOn(f.cart, 'setItem');
    const adjust = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('searchCatalog', { q: 'croquetas' }),
      call('adjustCartItem', {
        selectionRef: f.refs.food,
        delta: 5,
        quantityText: '5',
        continuation: false,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Agrega 5 unidades de croquetas nupec',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toMatch(AVAILABLE_OFFER);
    expect(adjust).toHaveBeenCalledTimes(1);
    expect(adjust.mock.calls[0][1]).toEqual({ productId: FOOD, delta: 5 });
    expect(set).not.toHaveBeenCalled();
    expect(await f.cart.view(SENDER)).toMatchObject({ ok: true, items: [] });
    expect(f.api.createSale).not.toHaveBeenCalled();
  });

  it('keeps a total set idempotent, subtracts one, then adds one again (S4)', async () => {
    const f = fixture();
    const allowed = new Set([PRODUCT, FOOD]);
    expect(
      (await f.cart.setItem(SENDER, { productId: FOOD, quantity: 3 }, allowed))
        .ok,
    ).toBe(true);
    f.steps([
      call('searchCatalog', { q: 'croquetas' }),
      call('setCartItem', {
        selectionRef: f.refs.food,
        quantity: 1,
        quantityText: 'una',
        continuation: false,
      }),
      say(),
    ]);
    await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Déjame una unidad de croquetas',
    });
    expect(await f.cart.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ productId: FOOD, quantity: 1 }],
    });
    f.steps([
      call('searchCatalog', { q: 'croquetas' }),
      call('setCartItem', {
        selectionRef: f.refs.food,
        quantity: 1,
        quantityText: 'una',
        continuation: false,
      }),
      say(),
    ]);
    await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Déjame una unidad de croquetas',
    });
    expect(await f.cart.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ productId: FOOD, quantity: 1 }],
    });
    f.steps([
      call('searchCatalog', { q: 'croquetas' }),
      call('adjustCartItem', {
        selectionRef: f.refs.food,
        delta: -1,
        quantityText: 'una',
        continuation: false,
      }),
      say(),
    ]);
    await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Quita una unidad de croquetas',
    });
    expect(await f.cart.view(SENDER)).toMatchObject({ ok: true, items: [] });
    f.steps([
      call('searchCatalog', { q: 'croquetas' }),
      call('adjustCartItem', {
        selectionRef: f.refs.food,
        delta: 1,
        quantityText: 'una',
        continuation: false,
      }),
      say(),
    ]);
    await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Agrega una unidad de Croquetas Nupec',
    });
    expect(await f.cart.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ productId: FOOD, quantity: 1 }],
      totalCents: 45000,
    });
    expect(f.api.createSale).not.toHaveBeenCalled();
  });

  it('omits variantId from the domain input for a simple product (S6)', async () => {
    const f = fixture();
    const domain = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('searchCatalog', { q: 'croquetas' }),
      call('adjustCartItem', {
        selectionRef: f.refs.food,
        delta: 1,
        quantityText: 'una',
        continuation: false,
      }),
      say(),
    ]);
    await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Agrega una unidad de Croquetas Nupec',
    });
    expect(domain).toHaveBeenCalledTimes(1);
    expect(domain.mock.calls[0][1]).toEqual({ productId: FOOD, delta: 1 });
    const view = await f.cart.view(SENDER);
    expect(view).toMatchObject({ ok: true, items: [{ productId: FOOD }] });
    if (view.ok) expect(view.items[0]).not.toHaveProperty('variantId');
  });

  it('clears a named line proposed as set zero and preserves the other lines (S4)', async () => {
    const f = fixture();
    const allowed = new Set([PRODUCT, FOOD]);
    expect(
      (
        await f.cart.setItem(
          SENDER,
          { productId: PRODUCT, variantId: LARGE, quantity: 2 },
          allowed,
        )
      ).ok,
    ).toBe(true);
    expect(
      (await f.cart.setItem(SENDER, { productId: FOOD, quantity: 1 }, allowed))
        .ok,
    ).toBe(true);
    const set = jest.spyOn(f.cart, 'setItem');
    f.steps([
      call('getCart', {}),
      call('setCartItem', {
        selectionRef: f.refs.large,
        quantity: 0,
        quantityText: null,
        continuation: false,
      }),
      say('Acknowledged model claim'),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Quita el ibuprofeno',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).not.toContain('Acknowledged model claim');
    expect(reply.reply).toContain('Croquetas Nupec');
    expect(reply.reply).not.toContain('Ibuprofeno');
    expect(set).toHaveBeenCalledTimes(1);
    expect(await f.cart.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ productId: FOOD, quantity: 1 }],
      totalCents: 45000,
    });
    expect(f.api.createSale).not.toHaveBeenCalled();
    expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
  });

  it('does not clear a line from a presentation-only confirmation proposed as set zero (S2/S4)', async () => {
    const f = fixture();
    const allowed = new Set([PRODUCT, FOOD]);
    expect(
      (
        await f.cart.setItem(
          SENDER,
          { productId: PRODUCT, variantId: LARGE, quantity: 2 },
          allowed,
        )
      ).ok,
    ).toBe(true);
    const before = await f.cart.view(SENDER);
    const set = jest.spyOn(f.cart, 'setItem');
    const adjust = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('getCart', {}),
      call('setCartItem', {
        selectionRef: f.refs.large,
        quantity: 0,
        quantityText: null,
        continuation: false,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Si, la de 500mg por favor.',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toMatch(QUANTITY_QUESTION);
    expect(set).not.toHaveBeenCalled();
    expect(adjust).not.toHaveBeenCalled();
    expect(await f.cart.view(SENDER)).toEqual(before);
    expect(f.api.createSale).not.toHaveBeenCalled();
  });

  it('does not clear a line when the current text negates the removal (S4)', async () => {
    const f = fixture();
    const allowed = new Set([PRODUCT, FOOD]);
    expect(
      (
        await f.cart.setItem(
          SENDER,
          { productId: PRODUCT, variantId: LARGE, quantity: 2 },
          allowed,
        )
      ).ok,
    ).toBe(true);
    expect(
      (await f.cart.setItem(SENDER, { productId: FOOD, quantity: 1 }, allowed))
        .ok,
    ).toBe(true);
    const before = await f.cart.view(SENDER);
    const set = jest.spyOn(f.cart, 'setItem');
    f.steps([
      call('getCart', {}),
      call('setCartItem', {
        selectionRef: f.refs.large,
        quantity: 0,
        quantityText: null,
        continuation: false,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'No eliminar el ibuprofeno',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toMatch(
      /No pude confirmar esa operación|No pude completar esa operación/,
    );
    expect(set).not.toHaveBeenCalled();
    expect(await f.cart.view(SENDER)).toEqual(before);
    expect(f.api.createSale).not.toHaveBeenCalled();
  });

  it('blocks same-pair set, adjust and prepare after a rejected adjustment without rearming (S3)', async () => {
    const f = fixture();
    f.api.getStock.mockImplementation((id: string) => {
      const item = products.find((candidate) => candidate.productId === id);
      return Promise.resolve({
        productId: id,
        name: item?.name ?? '',
        stock,
        variants: (item?.variants ?? []).map((variant) =>
          variant.variantId === LARGE
            ? { ...variant, stock: { status: 'available', quantity: 1 } }
            : variant,
        ),
      } as never);
    });
    const adjust = jest.spyOn(f.cart, 'adjustItem');
    const set = jest.spyOn(f.cart, 'setItem');
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: 2,
        quantityText: 'dos',
        continuation: false,
      }),
      call('setCartItem', {
        selectionRef: f.refs.large,
        quantity: 1,
        quantityText: 'una',
        continuation: false,
      }),
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: 1,
        quantityText: 'una',
        continuation: false,
      }),
      call('prepareCartItem', {
        selectionRef: f.refs.large,
        operation: 'add',
        quantity: 2,
        quantityText: 'dos',
        continuation: false,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Agrega dos ibuprofenos de 500mg',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toMatch(AVAILABLE_OFFER);
    expect(adjust).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
    expect(await f.cart.view(SENDER)).toMatchObject({ ok: true, items: [] });
    // A later no-count continuation must ask again: the blocked prepare did not
    // rearm the pending intent.
    f.steps([
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      say(),
    ]);
    const replay = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Los de 500mg',
    });
    expect(replay.kind).toBe('handled');
    if (replay.kind !== 'handled') throw new Error('Expected handled reply');
    expect(replay.reply).toMatch(QUANTITY_QUESTION);
    expect(adjust).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
    expect(await f.cart.view(SENDER)).toMatchObject({ ok: true, items: [] });
    expect(f.api.createSale).not.toHaveBeenCalled();
  });

  it('keeps a successful mutation acknowledgement when a later unknown reference is rejected (S2/S4)', async () => {
    const f = fixture();
    const adjust = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('searchCatalog', { q: 'croquetas' }),
      call('adjustCartItem', {
        selectionRef: f.refs.food,
        delta: 2,
        quantityText: 'dos',
        continuation: false,
      }),
      call('adjustCartItem', {
        selectionRef: 'deadbeefdeadbeef',
        delta: 2,
        quantityText: 'dos',
        continuation: false,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Agrega dos de croquetas y dos de otra cosa',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toContain('Croquetas Nupec');
    expect(reply.reply).not.toMatch(/no pude completar|no confirmé/i);
    expect(adjust).toHaveBeenCalledTimes(1);
    expect(await f.cart.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ productId: FOOD, quantity: 2 }],
      totalCents: 90000,
    });
    expect(f.api.createSale).not.toHaveBeenCalled();
  });

  it('asks quantity for a selected presentation, then continues that 500mg line with a literal dos (S3)', async () => {
    const f = fixture();
    const allowed = new Set([PRODUCT, FOOD]);
    expect(
      (
        await f.cart.setItem(
          SENDER,
          { productId: PRODUCT, variantId: SMALL, quantity: 5 },
          allowed,
        )
      ).ok,
    ).toBe(true);
    expect(
      (await f.cart.setItem(SENDER, { productId: FOOD, quantity: 1 }, allowed))
        .ok,
    ).toBe(true);
    const before = await f.cart.view(SENDER);
    const mutation = jest.spyOn(f.cart, 'adjustItem');
    f.steps([
      call('searchCatalog', { q: 'ibuprofeno' }),
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: false,
      }),
      say(),
    ]);
    const asked = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Si, la de 500mg por favor.',
    });
    expect(asked.kind).toBe('handled');
    if (asked.kind !== 'handled') throw new Error('Expected handled reply');
    expect(asked.reply).toMatch(QUANTITY_QUESTION);
    expect(mutation).not.toHaveBeenCalled();
    expect(await f.cart.view(SENDER)).toEqual(before);
    f.steps([
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: 'dos',
        continuation: true,
      }),
      say(),
    ]);
    const added = await f.agent.tryHandle({ senderId: SENDER, text: 'dos' });
    expect(added.kind).toBe('handled');
    if (added.kind !== 'handled') throw new Error('Expected handled reply');
    // The selected 500mg context must survive the acknowledgement branch that
    // dropped the tool messages and be visible to the next run.
    const nextSystem = f.optionsSeen[1]?.system;
    expect(
      typeof nextSystem === 'string' &&
        (nextSystem.includes(f.refs.large) || nextSystem.includes('500mg')),
    ).toBe(true);
    expect(added.reply).toContain('500mg');
    expect(await f.cart.view(SENDER)).toMatchObject({
      ok: true,
      items: [
        { productId: PRODUCT, variantId: SMALL, quantity: 5 },
        { productId: FOOD, quantity: 1 },
        { productId: PRODUCT, variantId: LARGE, quantity: 2 },
      ],
      totalCents: 140000,
    });
    // A completed no-count request clears the selected pending.
    f.steps([
      call('adjustCartItem', {
        selectionRef: f.refs.large,
        delta: null,
        quantityText: null,
        continuation: true,
      }),
      say(),
    ]);
    const replay = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Los de 500mg',
    });
    expect(replay.kind).toBe('handled');
    if (replay.kind !== 'handled') throw new Error('Expected handled reply');
    expect(replay.reply).toMatch(QUANTITY_QUESTION);
    expect(f.api.createSale).not.toHaveBeenCalled();
  });
});

describe('Minimal cart singular "otra unidad" add phrasing (S4)', () => {
  // Both reported live texts, each exercised on its own isolated cart so a
  // pass cannot come from a compounded increment in another case.
  const phraseCases: ReadonlyArray<{
    label: string;
    text: string;
    quantityText: string;
  }> = [
    {
      label: 'full phrase',
      text: 'Agrega otra unidad de Croquetas Nupec',
      quantityText: 'otra unidad',
    },
    {
      label: 'context-bound short citation',
      text: 'Quiero que agregues otra unidad de croquetas nupec',
      quantityText: 'otra',
    },
  ];

  const seedReportedCart = async (f: ReturnType<typeof fixture>) => {
    const allowed = new Set([PRODUCT, FOOD]);
    expect(
      (
        await f.cart.setItem(
          SENDER,
          { productId: PRODUCT, variantId: SMALL, quantity: 2 },
          allowed,
        )
      ).ok,
    ).toBe(true);
    expect(
      (await f.cart.setItem(SENDER, { productId: FOOD, quantity: 1 }, allowed))
        .ok,
    ).toBe(true);
  };

  it.each(phraseCases)(
    'adds exactly one grounded unit for the $label and keeps the other line',
    async ({ text, quantityText }) => {
      const f = fixture();
      await seedReportedCart(f);
      const before = await f.cart.view(SENDER);
      expect(before).toMatchObject({
        ok: true,
        items: [
          { productId: PRODUCT, variantId: SMALL, quantity: 2 },
          { productId: FOOD, quantity: 1 },
        ],
        totalCents: 71000,
      });

      f.steps([call('getCart', {}), say('Su carrito actual.')]);
      const viewed = await f.agent.tryHandle({
        senderId: SENDER,
        text: 'Muéstrame mi carrito',
      });
      expect(viewed.kind).toBe('handled');

      const adjust = jest.spyOn(f.cart, 'adjustItem');
      const set = jest.spyOn(f.cart, 'setItem');
      f.steps([
        call('getCart', {}),
        call('adjustCartItem', {
          selectionRef: f.refs.food,
          delta: 1,
          quantityText,
          continuation: false,
        }),
        say('Agregué otra unidad de croquetas a su carrito.'),
      ]);
      const reply = await f.agent.tryHandle({ senderId: SENDER, text });
      expect(reply.kind).toBe('handled');
      if (reply.kind !== 'handled') throw new Error('Expected handled reply');
      expect(reply.reply).not.toContain('Agregué otra unidad');
      expect(reply.reply).toContain('Croquetas Nupec');
      expect(adjust).toHaveBeenCalledTimes(1);
      expect(adjust.mock.calls[0][1]).toEqual({ productId: FOOD, delta: 1 });
      expect(set).not.toHaveBeenCalled();
      expect(await f.cart.view(SENDER)).toMatchObject({
        ok: true,
        items: [
          { productId: PRODUCT, variantId: SMALL, quantity: 2 },
          { productId: FOOD, quantity: 2 },
        ],
        totalCents: 116000,
      });
      expect(f.api.createSale).not.toHaveBeenCalled();
      expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
    },
  );

  it.each(phraseCases)(
    'rejects a set total of one on the $label without writing',
    async ({ text, quantityText }) => {
      const f = fixture();
      await seedReportedCart(f);
      const before = await f.cart.view(SENDER);
      const set = jest.spyOn(f.cart, 'setItem');
      const adjust = jest.spyOn(f.cart, 'adjustItem');
      f.steps([
        call('getCart', {}),
        call('setCartItem', {
          selectionRef: f.refs.food,
          quantity: 1,
          quantityText,
          continuation: false,
        }),
        say('Fijé una unidad de croquetas.'),
      ]);
      const reply = await f.agent.tryHandle({ senderId: SENDER, text });
      expect(reply.kind).toBe('handled');
      if (reply.kind !== 'handled') throw new Error('Expected handled reply');
      expect(reply.reply).toMatch(/No pude confirmar esa operación/);
      expect(set).not.toHaveBeenCalled();
      expect(adjust).not.toHaveBeenCalled();
      expect(await f.cart.view(SENDER)).toEqual(before);
      expect(f.api.createSale).not.toHaveBeenCalled();
    },
  );
});

// Retest 2026-11-18 S5 (N14) + presentation-pick-grounding S2: the countless
// pick adds the default ONE unit (`one`), also when the model cites the
// presentation's own number (500); that number is never adopted. A
// model-guessed count is not adopted either: the count is asked (`ask`).
describe('reported presentation-only confirmation after the full cart sequence', () => {
  it.each([
    ['adjustCartItem', { delta: 1, quantityText: '500mg' }, 'one'],
    ['adjustCartItem', { delta: 1, quantityText: null }, 'one'],
    // odd/tasks/presentation-pick-grounding.md S2: the presentation's own
    // number proposed as the count, with no count said, is a one-unit pick.
    ['adjustCartItem', { delta: 500, quantityText: '500mg' }, 'one'],
    ['adjustCartItem', { delta: 2, quantityText: null }, 'ask'],
    ['setCartItem', { quantity: 0, quantityText: null }, 'ask'],
  ])(
    'retains 500mg without adopting a guessed count through %s %j',
    async (toolName, proposal, outcome) => {
      const f = fixture();
      const allowed = new Set([PRODUCT, FOOD]);
      await f.cart.setItem(
        SENDER,
        { productId: PRODUCT, variantId: SMALL, quantity: 2 },
        allowed,
      );
      await f.cart.setItem(SENDER, { productId: FOOD, quantity: 1 }, allowed);
      const turn = async (text: string, steps: unknown[]) => {
        f.steps(steps);
        const result = await f.agent.tryHandle({ senderId: SENDER, text });
        if (result.kind !== 'handled')
          throw new Error('Expected handled reply');
        return result.reply;
      };
      await turn('Muéstrame mi carrito', [call('getCart', {}), say()]);
      expect(await f.cart.view(SENDER)).toMatchObject({ totalCents: 71000 });
      await turn('Agrega otra unidad de Croquetas Nupec', [
        call('adjustCartItem', {
          selectionRef: f.refs.food,
          delta: 1,
          quantityText: 'otra unidad',
          continuation: false,
        }),
        say(),
      ]);
      expect(await f.cart.view(SENDER)).toMatchObject({ totalCents: 116000 });
      const ordinaryStock = f.api.getStock.getMockImplementation()!;
      f.api.getStock.mockImplementation((id: string) =>
        id === FOOD
          ? (Promise.resolve({
              productId: FOOD,
              name: 'Croquetas Nupec',
              stock: { status: 'available', quantity: 3 },
              variants: [],
            }) as never)
          : ordinaryStock(id),
      );
      const beforeFailure = await f.cart.view(SENDER);
      expect(
        await turn('Agrega 5 croquetas', [
          call('adjustCartItem', {
            selectionRef: f.refs.food,
            delta: 5,
            quantityText: '5',
            continuation: false,
          }),
          say(),
        ]),
      ).toBe(tu(INSUFFICIENT_STOCK));
      expect(await f.cart.view(SENDER)).toEqual(beforeFailure);
      await turn('Deja una croqueta', [
        call('setCartItem', {
          selectionRef: f.refs.food,
          quantity: 1,
          quantityText: 'una',
          continuation: false,
        }),
        say(),
      ]);
      expect(await f.cart.view(SENDER)).toMatchObject({ totalCents: 71000 });
      await turn('Quita una croqueta', [
        call('adjustCartItem', {
          selectionRef: f.refs.food,
          delta: -1,
          quantityText: 'una',
          continuation: false,
        }),
        say(),
      ]);
      expect(await f.cart.view(SENDER)).toMatchObject({ totalCents: 26000 });
      await turn('Agrega una croqueta', [
        call('searchCatalog', { q: 'croquetas nupec' }),
        call('adjustCartItem', {
          selectionRef: f.refs.food,
          delta: 1,
          quantityText: 'una',
          continuation: false,
        }),
        say(),
      ]);
      const beforeSelection = await f.cart.view(SENDER);
      expect(beforeSelection).toMatchObject({ totalCents: 71000 });
      const adjust = jest.spyOn(f.cart, 'adjustItem');
      const set = jest.spyOn(f.cart, 'setItem');
      // The actual introduction is a text-only clarification, not an invented preparation.
      await turn('Agrega ibuprofeno de otra presentación', [
        say('¿Cuál presentación desea?'),
      ]);
      expect(adjust).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
      await turn('Cuantas presentaciones tienes de ibuprofeno?', [
        call('searchCatalog', { q: 'ibuprofeno' }),
        say('250mg y 500mg'),
      ]);
      const picked = await turn('Si, la de 500mg por favor.', [
        call(toolName, {
          selectionRef: f.refs.large,
          continuation: true,
          ...proposal,
        }),
        say(),
      ]);
      if (outcome === 'ask') {
        expect(picked).toMatch(QUANTITY_QUESTION);
        expect(adjust).not.toHaveBeenCalled();
        expect(set).not.toHaveBeenCalled();
        expect(await f.cart.view(SENDER)).toEqual(beforeSelection);
      } else {
        expect(picked).toMatch(/^Te agregué 1 unidad/);
        expect(adjust).toHaveBeenCalledTimes(1);
        expect(set).not.toHaveBeenCalled();
        expect(await f.cart.view(SENDER)).toMatchObject({
          totalCents: 86000,
        });
      }
      const picks = outcome === 'one' ? 1 : 0;
      // The next turn sees the server-retained chosen presentation, not a saved 250mg count.
      const reply = await turn('Quiero agregar un ibuprofeno de 500', [
        call('adjustCartItem', {
          selectionRef: f.refs.large,
          delta: 1,
          quantityText: 'un ibuprofeno de 500',
          continuation: false,
        }),
        say(),
      ]);
      expect(String(f.optionsSeen.at(-1)?.system)).toContain(f.refs.large);
      expect(reply).toContain('500mg');
      // The explicit count lands exactly once on top of the pick.
      expect(adjust).toHaveBeenCalledTimes(1 + picks);
      expect(set).not.toHaveBeenCalled();
      const after = await f.cart.view(SENDER);
      expect(after).toMatchObject({ totalCents: 86000 + picks * 15000 });
      if (!after.ok) throw new Error('Expected verified cart');
      expect(after.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            productId: PRODUCT,
            variantId: SMALL,
            quantity: 2,
          }),
          expect.objectContaining({ productId: FOOD, quantity: 1 }),
          expect.objectContaining({
            productId: PRODUCT,
            variantId: LARGE,
            quantity: 1 + picks,
          }),
        ]),
      );
      expect(f.api.createSale).not.toHaveBeenCalled();
      expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
      const beforeStockFailure = await f.cart.view(SENDER);
      f.api.getStock.mockImplementation((id: string) =>
        id === PRODUCT
          ? (Promise.resolve({
              productId: PRODUCT,
              name: 'Ibuprofeno',
              stock,
              variants: products[0].variants.map((v) =>
                v.variantId === LARGE
                  ? {
                      ...v,
                      // Exactly the units already in the cart.
                      stock: { status: 'available', quantity: 1 + picks },
                    }
                  : v,
              ),
            }) as never)
          : ordinaryStock(id),
      );
      expect(
        await turn('Agrega un ibuprofeno de 500', [
          call('adjustCartItem', {
            selectionRef: f.refs.large,
            delta: 1,
            quantityText: 'un',
            continuation: false,
          }),
          say(),
        ]),
      ).toBe(tu(INSUFFICIENT_STOCK));
      expect(await f.cart.view(SENDER)).toEqual(beforeStockFailure);
    },
  );
});

// F6: when the customer's own text carries the count ("solo 1") the missing
// or bad citation no longer blocks the write; the strict detail stays traced.
// Retest S5: the plural pick («los de 500mg») still asks the count (a singular
// countless pick now adds one unit), so the follow-up count is the first write.
it.each([
  [null, 'missing_citation'],
  ['500mg', 'citation_not_literal'],
  ['por favor', 'invalid_citation'],
])(
  'a follow-up count the customer wrote lands once despite citation %s',
  async (quantityText, detail) => {
    const logs = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    try {
      const f = fixture();
      await f.cart.setItem(
        SENDER,
        { productId: PRODUCT, variantId: SMALL, quantity: 2 },
        new Set([PRODUCT]),
      );
      f.steps([call('searchCatalog', { q: 'ibuprofeno' }), say()]);
      await f.agent.tryHandle({
        senderId: SENDER,
        text: 'Cuantas presentaciones tienes de ibuprofeno?',
      });
      f.steps([
        call('adjustCartItem', {
          selectionRef: f.refs.large,
          delta: null,
          quantityText: null,
          continuation: true,
        }),
        say(),
      ]);
      await f.agent.tryHandle({
        senderId: SENDER,
        text: 'Si, los de 500mg por favor.',
      });
      const adjust = jest.spyOn(f.cart, 'adjustItem');
      logs.mockClear();
      f.steps([
        call('adjustCartItem', {
          selectionRef: f.refs.large,
          delta: 1,
          quantityText,
          continuation: true,
        }),
        call('prepareCartItem', {
          selectionRef: f.refs.large,
          operation: 'add',
          quantity: 1,
          quantityText,
          continuation: true,
        }),
        say(),
      ]);
      await f.agent.tryHandle({ senderId: SENDER, text: 'solo 1 por favor.' });
      expect(adjust).toHaveBeenCalledTimes(1);
      const after = await f.cart.view(SENDER);
      if (!after.ok) throw new Error('Expected verified cart');
      expect(after.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ variantId: SMALL, quantity: 2 }),
          expect.objectContaining({ variantId: LARGE, quantity: 1 }),
        ]),
      );
      const diagnostics = logs.mock.calls
        .map((args) => String(args[0]))
        .filter((line) => line.includes('cart_grounding'));
      expect(diagnostics[0]).toMatch(
        new RegExp(
          `^minimal_catalog cart_grounding tool=adjustCartItem mode=add result=ready reason=evidence_rejected detail=${detail} trace=[a-f0-9-]+$`,
        ),
      );
      expect(f.api.createSale).not.toHaveBeenCalled();
    } finally {
      logs.mockRestore();
    }
  },
);

it.each([['1', 2, 'count_mismatch']])(
  'traces private follow-up evidence detail %s without changing the cart',
  async (quantityText, quantity, detail) => {
    const logs = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    try {
      const f = fixture();
      await f.cart.setItem(
        SENDER,
        { productId: PRODUCT, variantId: SMALL, quantity: 2 },
        new Set([PRODUCT]),
      );
      f.steps([call('searchCatalog', { q: 'ibuprofeno' }), say()]);
      await f.agent.tryHandle({
        senderId: SENDER,
        text: 'Cuantas presentaciones tienes de ibuprofeno?',
      });
      f.steps([
        call('adjustCartItem', {
          selectionRef: f.refs.large,
          delta: null,
          quantityText: null,
          continuation: true,
        }),
        say(),
      ]);
      const question = await f.agent.tryHandle({
        senderId: SENDER,
        text: 'Si, los de 500mg por favor.',
      });
      expect(question).toMatchObject({
        kind: 'handled',
        reply: tu(
          '¿Cuántas unidades desea agregar? Dígame un número, por favor.',
        ),
      });
      const before = await f.cart.view(SENDER);
      const adjust = jest.spyOn(f.cart, 'adjustItem');
      const set = jest.spyOn(f.cart, 'setItem');
      const stockReads = f.api.getStock.mock.calls.length;
      const evaluations = f.api.evaluateCart.mock.calls.length;
      logs.mockClear();
      f.steps([
        call('adjustCartItem', {
          selectionRef: f.refs.large,
          delta: quantity,
          quantityText,
          continuation: true,
        }),
        call('prepareCartItem', {
          selectionRef: f.refs.large,
          operation: 'add',
          quantity,
          quantityText,
          continuation: true,
        }),
        say(),
      ]);
      const reply = await f.agent.tryHandle({
        senderId: SENDER,
        text: 'solo 1 por favor.',
      });
      expect(reply).toMatchObject({
        kind: 'handled',
        reply: tu(
          'No pude confirmar esa operación con la información de su mensaje. No modifiqué el carrito; ¿puede indicarme de nuevo qué desea?',
        ),
      });
      expect(adjust).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
      expect(f.api.getStock).toHaveBeenCalledTimes(stockReads);
      expect(f.api.evaluateCart).toHaveBeenCalledTimes(evaluations);
      expect(await f.cart.view(SENDER)).toEqual(before);
      const diagnostics = logs.mock.calls
        .map((args) => String(args[0]))
        .filter((line) => line.includes('cart_grounding'));
      expect(diagnostics).toHaveLength(2);
      for (const [index, toolName] of [
        'adjustCartItem',
        'prepareCartItem',
      ].entries()) {
        expect(diagnostics[index]).toMatch(
          new RegExp(
            `^minimal_catalog cart_grounding tool=${toolName} mode=add result=invalid_evidence reason=evidence_rejected detail=${detail} trace=[a-f0-9-]+$`,
          ),
        );
        const fields = diagnostics[index].split(' trace=')[0];
        for (const secret of [
          SENDER,
          PRODUCT,
          LARGE,
          f.refs.large,
          'ibuprofeno',
          '500',
          'solo 1',
          'quantityText',
        ])
          expect(fields).not.toContain(secret);
      }
      expect(f.api.createSale).not.toHaveBeenCalled();
      expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
    } finally {
      logs.mockRestore();
    }
  },
);

describe('private selection-stage rejection diagnostics', () => {
  it.each(['adjustCartItem', 'setCartItem', 'prepareCartItem'])(
    'traces an unknown selection before grounding through %s',
    async (toolName) => {
      const logs = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
      try {
        const f = fixture();
        const before = await f.cart.view(SENDER);
        const adjust = jest.spyOn(f.cart, 'adjustItem');
        const set = jest.spyOn(f.cart, 'setItem');
        const proposal =
          toolName === 'adjustCartItem'
            ? { delta: null }
            : toolName === 'setCartItem'
              ? { quantity: null }
              : { operation: 'add', quantity: null };
        f.steps([
          call('searchCatalog', { q: 'ibuprofeno' }),
          call(toolName, {
            selectionRef: 'deadbeefdeadbeef',
            ...proposal,
            quantityText: null,
            continuation: true,
          }),
          say('Agregado'),
        ]);
        const reply = await f.agent.tryHandle({
          senderId: SENDER,
          text: 'La de 500mg por favor.',
        });
        expect(reply).toMatchObject({ kind: 'handled', reply: REJECTION });
        expect(adjust).not.toHaveBeenCalled();
        expect(set).not.toHaveBeenCalled();
        expect(f.api.getStock).not.toHaveBeenCalled();
        expect(f.api.evaluateCart).not.toHaveBeenCalled();
        expect(await f.cart.view(SENDER)).toEqual(before);
        const lines = logs.mock.calls.map((args) => String(args[0]));
        expect(lines.filter((line) => line.includes('cart_grounding'))).toEqual(
          [],
        );
        const diagnostics = lines.filter((line) =>
          line.includes('cart_selection'),
        );
        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]).toMatch(
          new RegExp(
            `^minimal_catalog cart_selection stage=resolve tool=${toolName} result=rejected code=unknown_selection trace=[a-f0-9-]+$`,
          ),
        );
        const fields = diagnostics[0].split(' trace=')[0];
        for (const secret of [
          SENDER,
          PRODUCT,
          LARGE,
          f.refs.large,
          'deadbeefdeadbeef',
          '500',
          'ibuprofeno',
        ])
          expect(fields).not.toContain(secret);
        expect(f.api.createSale).not.toHaveBeenCalled();
        expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
      } finally {
        logs.mockRestore();
      }
    },
  );

  it('keeps unknown-reference rejection safe when diagnostic logging throws', async () => {
    const logs = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {
      throw new Error('logger unavailable');
    });
    try {
      const f = fixture();
      f.steps([
        call('searchCatalog', { q: 'ibuprofeno' }),
        call('adjustCartItem', {
          selectionRef: 'deadbeefdeadbeef',
          delta: null,
          quantityText: null,
          continuation: true,
        }),
        say('Agregado'),
      ]);
      const reply = await f.agent.tryHandle({
        senderId: SENDER,
        text: 'La de 500mg por favor.',
      });
      expect(reply).toMatchObject({ kind: 'handled', reply: REJECTION });
      expect(await f.cart.view(SENDER)).toMatchObject({ ok: true, items: [] });
      expect(f.api.getStock).not.toHaveBeenCalled();
      expect(f.api.evaluateCart).not.toHaveBeenCalled();
      expect(f.api.createSale).not.toHaveBeenCalled();
      expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
    } finally {
      logs.mockRestore();
    }
  });

  it('traces a refused catalog binding at the registry cap without logging identities', async () => {
    const logs = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    try {
      const f = fixture();
      // S10b caps a search at 3 options, so the 50-reference registry is
      // filled by one product with 50 variants (1 product ref + 50 variant refs).
      f.api.searchCatalog.mockResolvedValue([
        {
          ...products[1],
          variants: Array.from({ length: 50 }, (_, index) => ({
            variantId: `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, '0')}`,
            name: `Presentación ${index + 1}`,
            priceCents: 45000,
            stock,
          })),
        },
      ] as never);
      f.steps([
        call('searchCatalog', { q: 'croquetas' }),
        say('Productos encontrados'),
      ]);
      const reply = await f.agent.tryHandle({
        senderId: SENDER,
        text: 'Busca croquetas',
      });
      // S13: the search turn's reply is the application's options message.
      if (reply.kind !== 'handled') throw new Error('expected handled');
      expect(reply.reply).toContain('Encontré estas opciones:');
      expect(f.api.searchCatalog).toHaveBeenCalledTimes(1);
      expect(f.api.getStock).not.toHaveBeenCalled();
      expect(f.api.evaluateCart).not.toHaveBeenCalled();
      expect(await f.cart.view(SENDER)).toMatchObject({ ok: true, items: [] });
      const diagnostics = logs.mock.calls
        .map((args) => String(args[0]))
        .filter((line) => line.includes('cart_selection'));
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatch(
        /^minimal_catalog cart_selection stage=register tool=searchCatalog result=rejected code=selection_unavailable trace=[a-f0-9-]+$/,
      );
      const fields = diagnostics[0].split(' trace=')[0];
      for (const secret of [
        SENDER,
        '00000000-',
        'croquetas',
        '51',
        'quantityText',
      ])
        expect(fields).not.toContain(secret);
      expect(f.api.createSale).not.toHaveBeenCalled();
      expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
    } finally {
      logs.mockRestore();
    }
  });
});

it('rejects wrong SET and emits only closed private grounding diagnostics', async () => {
  const logs = jest
    .spyOn(Logger.prototype, 'log')
    .mockImplementation(() => undefined);
  try {
    const f = fixture();
    f.steps([call('searchCatalog', { q: 'ibuprofeno' }), say()]);
    await f.agent.tryHandle({ senderId: SENDER, text: 'Busca ibuprofeno' });
    const before = await f.cart.view(SENDER);
    f.steps([
      call('setCartItem', {
        selectionRef: f.refs.large,
        quantity: 1,
        quantityText: 'un ibuprofeno de 500',
        continuation: false,
      }),
      say(),
    ]);
    const reply = await f.agent.tryHandle({
      senderId: SENDER,
      text: 'Quiero agregar un ibuprofeno de 500',
    });
    expect(reply.kind).toBe('handled');
    if (reply.kind !== 'handled') throw new Error('Expected handled reply');
    expect(reply.reply).toContain('No pude confirmar');
    expect(await f.cart.view(SENDER)).toEqual(before);
    const diagnostics = logs.mock.calls
      .map((args) => String(args[0]))
      .filter((line) => line.includes('cart_grounding'));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatch(
      /^minimal_catalog cart_grounding tool=setCartItem mode=set result=invalid_evidence reason=operation_mismatch detail=none trace=[a-f0-9-]+$/,
    );
    // A generated UUID may coincidentally contain dose digits; compare only
    // the semantic fields, after validating the trace format above.
    const fields = diagnostics[0].split(' trace=')[0];
    for (const secret of [
      SENDER,
      PRODUCT,
      LARGE,
      f.refs.large,
      'ibuprofeno',
      '500',
      'quantityText',
    ])
      expect(fields).not.toContain(secret);
    expect(f.api.createSale).not.toHaveBeenCalled();
    expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
  } finally {
    logs.mockRestore();
  }
});

it('rejects mixed-dose selection without consuming or mutating a prepared quantity', async () => {
  const f = fixture();
  f.steps([
    call('searchCatalog', { q: 'ibuprofeno' }),
    call('prepareCartItem', {
      selectionRef: f.refs.parent,
      operation: 'add',
      quantity: 2,
      quantityText: '2',
      continuation: false,
    }),
    say('¿De 250mg o de 500mg?'),
  ]);
  await f.agent.tryHandle({ senderId: SENDER, text: 'Agrega 2 ibuprofenos' });
  const before = await f.cart.view(SENDER);
  const adjust = jest.spyOn(f.cart, 'adjustItem');
  f.steps([
    call('adjustCartItem', {
      selectionRef: f.refs.large,
      delta: 1,
      quantityText: '500mg',
      continuation: true,
    }),
    say(),
  ]);
  const reply = await f.agent.tryHandle({
    senderId: SENDER,
    text: 'Si, la de 500mg o 250mg por favor.',
  });
  expect(reply.kind).toBe('handled');
  if (reply.kind !== 'handled') throw new Error('Expected handled reply');
  expect(reply.reply).toContain('No pude confirmar');
  expect(adjust).not.toHaveBeenCalled();
  expect(await f.cart.view(SENDER)).toEqual(before);
  f.steps([
    call('adjustCartItem', {
      selectionRef: f.refs.large,
      delta: null,
      quantityText: null,
      continuation: true,
    }),
    say(),
  ]);
  await f.agent.tryHandle({ senderId: SENDER, text: 'Los de 500mg' });
  expect(adjust).toHaveBeenCalledTimes(1);
  expect(await f.cart.view(SENDER)).toMatchObject({
    ok: true,
    items: [{ productId: PRODUCT, variantId: LARGE, quantity: 2 }],
    totalCents: 30000,
  });
  expect(f.api.createSale).not.toHaveBeenCalled();
  expect(f.api.getPaymentDetails).not.toHaveBeenCalled();
});
