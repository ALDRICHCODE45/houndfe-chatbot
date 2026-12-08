import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import {
  toCatalogItem,
  toStockCheck,
  type FixtureProduct,
} from '../../../scripts/eval/fixtures/catalog';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { CostGuardService } from './cost-guard.service';
import { MinimalCatalogAgentService } from './minimal-catalog-agent.service';
import { MinimalRestockRequestService } from './minimal-restock-request.service';

/**
 * odd/tasks/audit-fixes.md T22 (S26, S26a), live 2026-12-08:
 *
 *   trace 10a0151e: options with TetraMin (3 presentations, available) + the
 *   agotado «[PRUEBA] Alimento para Peces Tropicales 100 g» (no variants) and
 *   the closing «… con gusto te averiguo cuándo nos vuelve a llegar.»; the
 *   customer «Si, quisiera del alimento que esta agotado, quiero 2.» →
 *   `prepareRestock result=closed code=unexpected_variant` (the model passed
 *   TetraMin's variantId) → «Por ahora no puedo preparar esa consulta de
 *   reposición.» (dead end).
 *
 *   trace 97d0ff92: later, «¿Me avisas cuándo vuelve a llegar el [PRUEBA]
 *   Alimento para Peces Tropicales 100 g?» → the model called prepareRestock
 *   without searching → `closed code=unknown_product` → the same dead end.
 */
const SENDER = '5215550002626';
const TETRA = 'a0000000-0000-4000-8000-000000002601';
const AGOTADO = 'a0000000-0000-4000-8000-000000002602';
const OTRO = 'a0000000-0000-4000-8000-000000002603';
const TETRA_28 = 'b0000000-0000-4000-8000-000000002601';
const AGOTADO_NAME = '[PRUEBA] Alimento para Peces Tropicales 100 g';
const OTRO_NAME = '[PRUEBA] Alimento para Peces Tropicales en Bolitas 50 g';
const DEAD_END = 'Por ahora no puedo preparar esa consulta de reposición.';

const tetraVariant = (n: number, value: string, priceCents: number) => ({
  variantId: `b0000000-0000-4000-8000-00000000260${n}`,
  option: 'Tamaño',
  value,
  priceCents,
  status: 'available' as const,
  quantity: 10,
});
const TETRAMIN: FixtureProduct = {
  productId: TETRA,
  name: 'TetraMin Hojuelas para Peces Tropicales',
  brand: 'Tetra',
  description: 'Alimento en hojuelas para peces tropicales.',
  priceCents: null,
  status: 'available',
  quantity: 30,
  variants: [
    tetraVariant(1, '28 g', 11900),
    tetraVariant(2, '62 g', 21900),
    tetraVariant(3, '200 g', 52900),
  ],
};
const agotado = (productId: string, name: string): FixtureProduct => ({
  productId,
  name,
  brand: 'Genérico',
  description: 'Alimento para peces tropicales.',
  priceCents: 8900,
  status: 'out_of_stock',
  quantity: 0,
  variants: [],
});
const PRODUCTS = [TETRAMIN, agotado(AGOTADO, AGOTADO_NAME)];

const step = (content: unknown[], finish = 'tool-calls') => ({
  content,
  finishReason: { unified: finish, raw: undefined },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  warnings: [],
});
let callN = 0;
const call = (toolName: string, input: Record<string, unknown>) =>
  step([
    {
      type: 'tool-call',
      toolCallId: `${toolName}-${(callN += 1)}`,
      toolName,
      input: JSON.stringify(input),
    },
  ]);
const say = (text = 'ok') => step([{ type: 'text', text }], 'stop');
const SEARCH = call('searchCatalog', { q: 'alimento para peces tropicales' });

function harness(
  opts: { products?: FixtureProduct[]; historyTurns?: number } = {},
) {
  const products = opts.products ?? PRODUCTS;
  const api = {
    searchCatalog: jest.fn(async (q: string) => {
      void q;
      return products.map(toCatalogItem);
    }),
    getStock: jest.fn(async (productId: string) => {
      const found = products.find((p) => p.productId === productId);
      if (found === undefined) throw new Error('404');
      return toStockCheck(found);
    }),
  };
  const client = api as unknown as ChatbotApiClient;
  const config = {
    get: () => ({
      model: 'm',
      maxSteps: 6,
      historyTurns: opts.historyTurns ?? 12,
    }),
  } as unknown as ConfigService;
  const coordinate = jest.fn<
    Promise<{ decision: string }>,
    [{ senderId: string; intake: { productId: string; variantId?: string } }]
  >(async () => ({ decision: 'recorded' }));
  const note = jest.fn();
  const restock = new MinimalRestockRequestService({
    chatbotApi: client,
    store: { get: jest.fn(async () => null) } as never,
    restock: {
      markers: {
        readForSender: jest.fn(async () => ({
          legacyRequestPending: false,
          restockIntentPresent: false,
        })),
      },
      coordinator: { coordinate },
      recovery: { recover: jest.fn(async () => ({ outcome: 'unavailable' })) },
    } as never,
    backorderQuantities: { note } as never,
  });
  let script: unknown[] = [];
  let runs = 0;
  const generate: GenerateTextFn = async (input) => {
    runs += 1;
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
    restock,
  );
  let n = 0;
  const send = async (text: string, steps: unknown[]) => {
    script = steps;
    const result = await agent.tryHandle({
      senderId: SENDER,
      text,
      inboundEvent: {
        senderId: SENDER,
        messageId: `wamid.T22.${(n += 1)}`,
        receivingPhoneNumberId: '123456789012345',
      },
    });
    if (result.kind !== 'handled') throw new Error('expected handled');
    result.onSent?.();
    return result as { reply: string };
  };
  return { send, api, coordinate, note, runs: () => runs };
}

const captureLogs = () => {
  const logs: string[] = [];
  jest.spyOn(Logger.prototype, 'log').mockImplementation((m: unknown) => {
    logs.push(String(m));
  });
  return logs;
};

afterEach(() => jest.restoreAllMocks());

/** Turn 1 of the live conversation: options with the agotado restock offer. */
async function optionsTurn(h: ReturnType<typeof harness>) {
  const first = await h.send(
    '¿Tienes Alimento para Peces Tropicales? Quiero 2 por favor 🐟',
    [SEARCH, say('Tengo estas opciones.')],
  );
  expect(first.reply).toContain(
    `Además, tengo ${AGOTADO_NAME}, pero está agotado.`,
  );
  expect(first.reply).toContain(
    `Y si la que buscas es ${AGOTADO_NAME}, con gusto te averiguo cuándo nos vuelve a llegar.`,
  );
  return first;
}

const LISTO = (emoji: boolean, register: 'tu' | 'usted' = 'tu') =>
  `¡Listo!${emoji ? ' 😊' : ''} Ya quedó registrada ${register === 'tu' ? 'tu' : 'su'} consulta sobre la reposición de «${AGOTADO_NAME}». ¡Gracias!`;

describe('T22 (S26a) accepting the offered restock registers that subject', () => {
  it('live F2: the model passes TetraMin’s variantId → the agotado product is registered with quantity 2', async () => {
    const logs = captureLogs();
    const h = harness();
    await optionsTurn(h);
    const second = await h.send(
      'Si, quisiera del alimento que esta agotado, quiero 2. 🙏',
      [
        call('prepareRestock', { productId: AGOTADO, variantId: TETRA_28 }),
        say('Listo.'),
      ],
    );
    expect(second.reply).toBe(LISTO(true));
    expect(second.reply).not.toContain(DEAD_END);
    expect(h.coordinate).toHaveBeenCalledTimes(1);
    const [arg] = h.coordinate.mock.calls[0];
    expect(arg.intake.productId).toBe(AGOTADO);
    expect(arg.intake.variantId ?? null).toBeNull();
    expect(h.note).toHaveBeenCalledWith(SENDER, AGOTADO, null, 2);
    expect(logs.join('\n')).not.toContain('code=unexpected_variant');
  });

  it('the verbatim live text (no emoji) is registered too, with the tú copy', async () => {
    const h = harness();
    await optionsTurn(h);
    const second = await h.send(
      'Si, quisiera del alimento que esta agotado, quiero 2.',
      [say('Claro.')],
    );
    expect(second.reply).toBe(LISTO(false));
    expect(h.coordinate).toHaveBeenCalledTimes(1);
    expect(h.note).toHaveBeenCalledWith(SENDER, AGOTADO, null, 2);
  });

  it('the model calls nothing → the server still consumes the offer', async () => {
    const h = harness();
    await optionsTurn(h);
    const runsBefore = h.runs();
    const second = await h.send('quiero 2 del que está agotado 😊', [
      say('Claro, con gusto lo reviso.'),
    ]);
    expect(second.reply).toBe(LISTO(true));
    expect(h.runs()).toBe(runsBefore);
    expect(h.coordinate).toHaveBeenCalledTimes(1);
    expect(h.coordinate.mock.calls[0][0].intake.productId).toBe(AGOTADO);
    expect(h.note).toHaveBeenCalledWith(SENDER, AGOTADO, null, 2);
  });

  it('a plain «sí» registers the offered subject directly (no second consent question)', async () => {
    const h = harness();
    await optionsTurn(h);
    const second = await h.send('sí', [say('x')]);
    expect(second.reply).toBe(LISTO(false));
    expect(h.coordinate).toHaveBeenCalledTimes(1);
    // The count stated in the turn that led to the options message.
    expect(h.note).toHaveBeenCalledWith(SENDER, AGOTADO, null, 2);
  });

  it('a model call with a foreign variantId is corrected to the offered subject', async () => {
    const logs = captureLogs();
    const h = harness();
    await optionsTurn(h);
    // Not a deterministic acceptance: the model decides and calls the tool.
    const second = await h.send('ese mero', [
      call('prepareRestock', { productId: AGOTADO, variantId: TETRA_28 }),
      say('Listo.'),
    ]);
    expect(second.reply).toContain(`«${AGOTADO_NAME}»`);
    expect(second.reply).toContain('fecha estimada de reposición');
    expect(logs.join('\n')).toContain('tool prepareRestock result=ok');
    const third = await h.send('sí', [say('x')]);
    expect(third.reply).toBe(LISTO(false));
    expect(h.coordinate.mock.calls[0][0].intake.productId).toBe(AGOTADO);
  });

  it('a foreign variantId with no offered subject stays closed, but the reply names the agotado products', async () => {
    const logs = captureLogs();
    const h = harness({
      products: [
        TETRAMIN,
        agotado(AGOTADO, AGOTADO_NAME),
        agotado(OTRO, OTRO_NAME),
      ],
    });
    await optionsTurn(h);
    // OTRO is shown agotado but the closing offered AGOTADO only.
    const second = await h.send('y del otro', [
      call('prepareRestock', { productId: OTRO, variantId: TETRA_28 }),
      say('Listo.'),
    ]);
    expect(logs.join('\n')).toContain(
      'tool prepareRestock result=closed code=unexpected_variant',
    );
    expect(second.reply).not.toContain(DEAD_END);
    expect(second.reply).toBe(
      `¿Me confirmas cuál producto es? Tengo agotados «${AGOTADO_NAME}» y «${OTRO_NAME}», con gusto te averiguo cuándo nos vuelve a llegar.`,
    );
    expect(h.coordinate).not.toHaveBeenCalled();
  });
});

describe('T22 (S26a) a later restock question for a product shown earlier', () => {
  it('live 97d0ff92: the model calls prepareRestock without searching → the server re-finds the product, never the dead end', async () => {
    const logs = captureLogs();
    // A short history: the options turn is no longer in the model's window.
    const h = harness({ historyTurns: 1 });
    await optionsTurn(h);
    await h.send('gracias, lo pienso', [say('Claro.')]);
    await h.send('¿qué horario tienen?', [say('De 9 a 7.')]);
    const searchesBefore = h.api.searchCatalog.mock.calls.length;
    const asked = await h.send(
      `¿Me avisas cuándo vuelve a llegar el ${AGOTADO_NAME}?`,
      [call('prepareRestock', { productId: AGOTADO }), say('Listo.')],
    );
    expect(asked.reply).not.toContain(DEAD_END);
    expect(asked.reply).toContain(`«${AGOTADO_NAME}»`);
    expect(asked.reply).toContain('fecha estimada de reposición');
    expect(h.api.searchCatalog.mock.calls.length).toBe(searchesBefore + 1);
    expect(h.api.searchCatalog.mock.calls.at(-1)?.[0]).toBe(AGOTADO_NAME);
    expect(logs.join('\n')).toContain('tool prepareRestock result=ok');
    const yes = await h.send('sí', [say('x')]);
    // The 1-turn window no longer holds the customer's tú turn: usted copy.
    expect(yes.reply).toBe(LISTO(false, 'usted'));
    expect(h.coordinate.mock.calls[0][0].intake.productId).toBe(AGOTADO);
  });

  it('a product the search does not find stays closed with the helpful product question', async () => {
    const h = harness({ historyTurns: 1 });
    await h.send('hola', [say('¡Hola!')]);
    const asked = await h.send('¿me avisas cuándo vuelve a llegar el atún?', [
      call('prepareRestock', { productId: OTRO }),
      say('Listo.'),
    ]);
    expect(asked.reply).not.toContain(DEAD_END);
    expect(asked.reply).toBe(
      'No alcancé a identificar el producto de esa consulta de reposición. ¿Me confirma el nombre del producto que busca?',
    );
    expect(h.coordinate).not.toHaveBeenCalled();
  });
});

/**
 * odd/tasks/audit-fixes.md T24 (S27, S30), live 2026-12-08: the model itself
 * offered the restock («X está agotado. ¿Quieres que le pregunte al equipo
 * cuándo vuelve a llegar?»), the customer accepted with a quantity («Sí, por
 * favor, quisiera 2.») and the server asked its consent question again (S27);
 * the same accepting text to that question got «Perdón, no estoy seguro de
 * haberte entendido…» (S30).
 */
describe('T24 (S27, S30) accepting a restock offer with a quantity', () => {
  const ONLY_AGOTADO = [agotado(AGOTADO, AGOTADO_NAME)];
  const MODEL_OFFER = `${AGOTADO_NAME} está agotado. ¿Quieres que le pregunte al equipo cuándo vuelve a llegar?`;
  const CONSENT = 'fecha estimada de reposición';
  const CLARIFY = 'Perdón, no estoy seguro de haber';
  const REGISTERED = new RegExp(
    `^¡Listo! Ya quedó registrada (tu|su) consulta sobre la reposición de «${AGOTADO_NAME.replace(/[[\]]/g, '\\$&')}». ¡Gracias!$`,
  );
  const intakeOf = (h: ReturnType<typeof harness>, i = 0) =>
    h.coordinate.mock.calls[i][0].intake as unknown as Record<string, unknown>;

  async function modelOfferTurn(h: ReturnType<typeof harness>) {
    const first = await h.send(`Quiero 2 de ${AGOTADO_NAME} por favor.`, [
      call('searchCatalog', { q: AGOTADO_NAME }),
      say(MODEL_OFFER),
    ]);
    expect(first.reply).toContain('agotado');
    expect(first.reply).toContain('cuándo vuelve a llegar');
    expect(h.coordinate).not.toHaveBeenCalled();
    return first;
  }

  it('S27: model offer → «Sí, por favor, quisiera 2.» → registered once with quantity 2, no second question', async () => {
    const h = harness({ products: ONLY_AGOTADO });
    await modelOfferTurn(h);
    const second = await h.send('Sí, por favor, quisiera 2.', [
      call('prepareRestock', { productId: AGOTADO }),
      say('Listo.'),
    ]);
    expect(second.reply).toMatch(REGISTERED);
    expect(second.reply).not.toContain('fecha estimada de reposición');
    expect(h.coordinate).toHaveBeenCalledTimes(1);
    expect(intakeOf(h)).toMatchObject({
      productId: AGOTADO,
      requestedQuantity: 2,
    });
    expect(h.note).toHaveBeenCalledWith(SENDER, AGOTADO, null, 2);
    // Spent: a later «sí» writes nothing more.
    await h.send('sí', [say('¿Algo más?')]);
    expect(h.coordinate).toHaveBeenCalledTimes(1);
  });

  it('S27: an offer written by the model itself (no stored offer) → «Sí, por favor, quisiera 2.» registers directly', async () => {
    const logs = captureLogs();
    const h = harness({ products: ONLY_AGOTADO });
    await modelOfferTurn(h);
    // The next bot message is the model's own text (no tool, no options).
    const again = await h.send('¿y cuánto costaba?', [say(MODEL_OFFER)]);
    expect(again.reply).toContain('cuándo vuelve a llegar');
    const yes = await h.send('Sí, por favor, quisiera 2.', [
      call('prepareRestock', { productId: AGOTADO }),
      say('Listo.'),
    ]);
    expect(yes.reply).toMatch(REGISTERED);
    expect(yes.reply).not.toContain(CONSENT);
    expect(h.coordinate).toHaveBeenCalledTimes(1);
    expect(intakeOf(h)).toMatchObject({
      productId: AGOTADO,
      requestedQuantity: 2,
    });
    expect(logs.join('\n')).toContain('tool prepareRestock result=registered');
  });

  it('S27 negative: a model offer about another product → the consent question stays', async () => {
    const h = harness({ products: ONLY_AGOTADO });
    await modelOfferTurn(h);
    await h.send('¿y el atún?', [
      say(
        'El atún está agotado. ¿Quieres que le pregunte al equipo cuándo vuelve a llegar?',
      ),
    ]);
    const yes = await h.send('Sí, por favor, quisiera 2.', [
      call('prepareRestock', { productId: AGOTADO }),
      say('Listo.'),
    ]);
    expect(yes.reply).toContain(CONSENT);
    expect(h.coordinate).not.toHaveBeenCalled();
  });

  it('S27: a plain «Si por favor.» after the model offer registers with the count of the offer turn', async () => {
    const h = harness({ products: ONLY_AGOTADO });
    await modelOfferTurn(h);
    const second = await h.send('Si por favor.', [
      call('prepareRestock', { productId: AGOTADO }),
      say('Listo.'),
    ]);
    expect(second.reply).toMatch(REGISTERED);
    expect(h.coordinate).toHaveBeenCalledTimes(1);
    expect(intakeOf(h)).toMatchObject({ requestedQuantity: 2 });
  });

  it.each<[string, number | null]>([
    ['Sí, 3', 3],
    ['sí, quiero 1', null],
  ])(
    'S27/S30: «%s» to the offer records requestedQuantity %p (never the older count for one unit)',
    async (text, quantity) => {
      const h = harness({ products: ONLY_AGOTADO });
      await modelOfferTurn(h);
      const second = await h.send(text, [
        call('prepareRestock', { productId: AGOTADO }),
        say('Listo.'),
      ]);
      expect(second.reply).toMatch(REGISTERED);
      expect(h.coordinate).toHaveBeenCalledTimes(1);
      expect(intakeOf(h)).toMatchObject({ requestedQuantity: quantity });
    },
  );

  it('S27 negative: the previous message offered nothing → the consent question stays', async () => {
    const h = harness({ products: ONLY_AGOTADO });
    await h.send('hola', [say('¡Hola! ¿En qué te ayudo?')]);
    const second = await h.send('Sí, por favor, quisiera 2.', [
      call('searchCatalog', { q: AGOTADO_NAME }),
      call('prepareRestock', { productId: AGOTADO }),
      say('Listo.'),
    ]);
    expect(second.reply).toContain(CONSENT);
    expect(second.reply).toContain(`«${AGOTADO_NAME}»`);
    expect(h.coordinate).not.toHaveBeenCalled();
  });

  it('S27 negative: «sí, pero el de 200 g» after the model offer → the consent question stays', async () => {
    const h = harness({ products: ONLY_AGOTADO });
    await modelOfferTurn(h);
    const second = await h.send('sí, pero el de 200 g', [
      call('prepareRestock', { productId: AGOTADO }),
      say('Listo.'),
    ]);
    expect(second.reply).toContain(CONSENT);
    expect(second.reply).toContain(`«${AGOTADO_NAME}»`);
    expect(h.coordinate).not.toHaveBeenCalled();
  });

  it('S30: server consent pending → «Sí, por favor, quisiera 2.» → registered with quantity 2', async () => {
    const h = harness({ products: ONLY_AGOTADO });
    await h.send('hola', [say('¡Hola! ¿En qué te ayudo?')]);
    const asked = await h.send(`¿me avisas cuando llegue el ${AGOTADO_NAME}?`, [
      call('searchCatalog', { q: AGOTADO_NAME }),
      call('prepareRestock', { productId: AGOTADO }),
      say('Listo.'),
    ]);
    expect(asked.reply).toContain(CONSENT);
    const yes = await h.send('Sí, por favor, quisiera 2.', [say('x')]);
    expect(yes.reply).toMatch(REGISTERED);
    expect(yes.reply).not.toContain(CLARIFY);
    expect(h.coordinate).toHaveBeenCalledTimes(1);
    expect(intakeOf(h)).toMatchObject({
      productId: AGOTADO,
      requestedQuantity: 2,
    });
    expect(h.note).toHaveBeenCalledWith(SENDER, AGOTADO, null, 2);
  });

  it.each(['sí, quiero 3', 'sí, serían 3', 'Sí, 3'])(
    'S30: «%s» to the consent question records quantity 3',
    async (text) => {
      const h = harness({ products: ONLY_AGOTADO });
      await h.send('hola', [say('¡Hola!')]);
      await h.send(`¿me avisas cuando llegue el ${AGOTADO_NAME}?`, [
        call('searchCatalog', { q: AGOTADO_NAME }),
        call('prepareRestock', { productId: AGOTADO }),
        say('Listo.'),
      ]);
      await h.send(text, [say('x')]);
      expect(h.coordinate).toHaveBeenCalledTimes(1);
      expect(intakeOf(h)).toMatchObject({ requestedQuantity: 3 });
    },
  );

  it.each([
    ['no, gracias', 'no registraré'],
    ['¿cuánto tarda?', CLARIFY],
    ['sí, pero el de 200 g', CLARIFY],
  ])('S30 negative: «%s» keeps today’s handling', async (text, expected) => {
    const h = harness({ products: ONLY_AGOTADO });
    await h.send('hola', [say('¡Hola!')]);
    await h.send(`¿me avisas cuando llegue el ${AGOTADO_NAME}?`, [
      call('searchCatalog', { q: AGOTADO_NAME }),
      call('prepareRestock', { productId: AGOTADO }),
      say('Listo.'),
    ]);
    const reply = await h.send(text, [say('x')]);
    expect(reply.reply).toContain(expected);
    expect(h.coordinate).not.toHaveBeenCalled();
  });
});
