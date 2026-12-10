import { Logger } from '@nestjs/common';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import {
  buildNlWorld,
  scriptedGenerate,
  type NlWorld,
} from '../../../scripts/eval/nl-corpus/harness';
import type {
  NlBeforeOracle,
  NlStateName,
} from '../../../scripts/eval/nl-corpus/types';

/**
 * natural-language T17 (S20), first simulator run against the local backend
 * (2026-12-10): right after the owed list «• A-202612-000046 · Croquetas
 * Adulto Pollo 4 kg (sim): $459.00 por pagar.», «¿cómo le pago el
 * primero?» answered «No encontré el pedido A-202612-000046…», and «y el
 * otro, ¿lo puedo pagar en la tienda?» then got a free model answer.
 *
 * The orders are the real backend body (test/fixtures/order-history-sim.ts)
 * through the bot's real parser; no order was placed in this chat, so the
 * placed-order payment path never knew them.
 */
const llm = { model: 'gpt-4.1-mini', maxSteps: 4, historyTurns: 12 };

const OWED: NlBeforeOracle = { tool: 'getMyOrders', input: { kind: 'unpaid' } };
const BANK = '*Banco:* BBVA';

/**
 * `turns`: the customer's messages; `modelSteps`: the scripted tool call of
 * each turn that reaches the model, in order (a deterministic route never
 * consumes one).
 */
async function conversation(
  state: NlStateName,
  turns: readonly string[],
  modelSteps: readonly (NlBeforeOracle | null)[],
): Promise<{
  world: NlWorld;
  results: Awaited<ReturnType<NlWorld['turn']>>[];
}> {
  const world = await buildNlWorld(state, scriptedGenerate(modelSteps), llm);
  const results = [];
  for (const [i, text] of turns.entries())
    results.push(await world.turn(text, i));
  return { world, results };
}

describe('natural-language T17 (S20): orders the bot just listed, real backend shape', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it('the owed list shows the two unpaid orders and the receipt in review, as live', async () => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?'],
      [OWED],
    );
    expect(results[0].reply).toBe(
      [
        'Tiene 3 pedidos pendientes de pago:',
        '',
        '• A-202612-000046 · Croquetas Adulto Pollo 4 kg (sim): $459.00 por pagar.',
        '• A-202612-000043 · Croquetas Adulto Pollo 4 kg (sim): $459.00 por pagar.',
        '• A-202612-000047 · Croquetas Adulto Pollo 4 kg (sim): $459.00; estamos revisando su comprobante.',
        '',
        '¿Quiere pagar alguno? Le paso los datos para transferencia.',
      ].join('\n'),
    );
  });

  it('live S20: owed list → «¿cómo le pago el primero?» → the payment of A-202612-000046 (PICKUP: both ways, then the transfer data) → «y el otro, ¿lo puedo pagar en la tienda?» → A-202612-000043 in store', async () => {
    const { results } = await conversation(
      'owed_sim',
      [
        '¿tengo algo pendiente de pagar?',
        '¿cómo le pago el primero?',
        'y el otro, ¿lo puedo pagar en la tienda?',
      ],
      // What the live model did on turn 2 (folio + kind payment), never
      // reached when the order route answers.
      [
        OWED,
        {
          tool: 'getMyOrders',
          input: { folio: 'A-202612-000046', kind: 'payment' },
        },
        null,
      ],
    );
    const pay = results[1];
    expect(pay.route).toBe('order.payment');
    expect(pay.reply).not.toContain('No encontré');
    expect(
      pay.reply.startsWith(
        'Su pedido *A-202612-000046* ($459.00) es para recoger en tienda: puede pagarlo por transferencia o en la tienda al recogerlo. Estos son los datos para transferencia:\n\n',
      ),
    ).toBe(true);
    expect(pay.reply).toContain(BANK);
    expect(pay.effects).toEqual([]);
    const other = results[2];
    expect(other.route).toBe('order.pay-in-store');
    expect(other.reply).toBe(
      'Sí, puede pagarlo en la tienda al recogerlo. Su pedido *A-202612-000043* ($459.00) es para recoger en tienda; lo paga en caja cuando pase por él.',
    );
    expect(other.effects).toEqual([]);
  });

  it.each([
    ['¿cómo le pago el segundo?', 'A-202612-000043'],
    ['¿cómo pago el A-202612-000043?', 'A-202612-000043'],
    ['quiero pagar el primero, ¿me pasa los datos?', 'A-202612-000046'],
  ])('after the owed list: «%s» → the payment of %s', async (text, folio) => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?', text],
      [OWED, null],
    );
    expect(results[1].route).toBe('order.payment');
    expect(results[1].reply).toContain(`*${folio}* ($459.00)`);
    expect(results[1].reply).toContain(BANK);
  });

  it('the receipt in review (A-202612-000047, the third) answers the in-review text, no bank data', async () => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?', '¿cómo le pago el tercero?'],
      [OWED, null],
    );
    expect(results[1].route).toBe('order.payment');
    expect(results[1].reply).toContain('A-202612-000047');
    expect(results[1].reply).not.toContain(BANK);
  });

  it('model path: getMyOrders with a folio AND a kind that does not fit (live: folio + payment) still answers that order', async () => {
    const { results } = await conversation(
      'owed_sim',
      [
        '¿tengo algo pendiente de pagar?',
        '¿ya quedó pagado el A-202612-000046?',
      ],
      [
        OWED,
        {
          tool: 'getMyOrders',
          input: { folio: 'A-202612-000046', kind: 'payment' },
        },
      ],
    );
    expect(results[1].tools).toEqual(['getMyOrders']);
    expect(results[1].reply).not.toContain('No encontré');
    expect(results[1].reply).toContain(
      'Su pedido *A-202612-000046*: pendiente de pago',
    );
  });

  it('model path: getPaymentDetails with the folio of an earlier unpaid order (no order placed in this chat) gives that order’s payment', async () => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?', 'va, ¿me pasa los datos para pagar?'],
      [
        OWED,
        { tool: 'getPaymentDetails', input: { folio: 'A-202612-000043' } },
      ],
    );
    expect(results[1].tools).toEqual(['getPaymentDetails']);
    expect(results[1].reply).toContain('*A-202612-000043* ($459.00)');
    expect(results[1].reply).toContain(BANK);
  });

  it('model path: getPaymentDetails with a partial folio («000043») finds that order', async () => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?', 'va, ¿me pasa los datos para pagar?'],
      [OWED, { tool: 'getPaymentDetails', input: { folio: '000043' } }],
    );
    expect(results[1].reply).toContain('*A-202612-000043* ($459.00)');
    expect(results[1].reply).toContain(BANK);
  });

  it('model path: getPaymentDetails without a folio while two orders can be paid gives no bank data (the model asks which)', async () => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?', 'va, ¿me pasa los datos para pagar?'],
      [OWED, { tool: 'getPaymentDetails', input: {} }],
    );
    expect(results[1].route).toBeNull();
    expect(results[1].reply).not.toContain(BANK);
  });
});

describe('natural-language T17 (S20): a backend without fulfillmentMode (today’s production) never claims pickup', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it('«¿cómo le pago el primero?» → folio and amount, then the transfer data; «y el otro…» → says it cannot tell and asks', async () => {
    const { results } = await conversation(
      'owed_sim_no_mode',
      [
        '¿tengo algo pendiente de pagar?',
        '¿cómo le pago el primero?',
        'y el otro, ¿lo puedo pagar en la tienda?',
      ],
      [OWED, null, null],
    );
    const pay = results[1];
    expect(pay.route).toBe('order.payment');
    expect(
      pay.reply.startsWith(
        'Pedido con folio A-202612-000046. Total a pagar: $459.00.\n\n',
      ),
    ).toBe(true);
    expect(pay.reply).toContain(BANK);
    expect(pay.reply).not.toMatch(/recoger/);
    const other = results[2];
    expect(other.route).toBe('order.pay-in-store');
    expect(other.reply).toBe(
      'No alcanzo a ver si su pedido *A-202612-000043* ($459.00) es para recoger en tienda o con envío a domicilio. Si es para recoger, puede pagarlo en la tienda al recogerlo; si es con envío, se paga por transferencia. ¿Cuál es su caso?',
    );
    expect(other.effects).toEqual([]);
  });
});

/** A model that answers every turn with `text` and calls no tool. */
function textOnlyGenerate(text: string) {
  const model = new MockLanguageModelV4({
    doGenerate: () =>
      Promise.resolve({
        content: [{ type: 'text' as const, text }],
        finishReason: { unified: 'stop' as const, raw: undefined },
        usage: {
          inputTokens: {
            total: 100,
            noCache: 100,
            cacheRead: 0,
            cacheWrite: 0,
          },
          outputTokens: { total: 40, text: 40, reasoning: 0 },
        },
        warnings: [],
      }),
  });
  const wrapped = (input: Parameters<typeof generateText>[0]) =>
    generateText({ ...input, model });
  // SAFETY: same input and result as generateText with the canned model.
  return wrapped as unknown as Parameters<typeof buildNlWorld>[1];
}

describe('natural-language T17 (S20): the model never states an order amount of its own', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it('live sim: a RESERVED backorder status written by the model with an invented price → the server copy (real price)', async () => {
    const world = await buildNlWorld(
      'bo_reserved',
      textOnlyGenerate(
        'Sí, su pedido *BO-000002* ya llegó.\n\n• Croquetas\n   3 × $129.00 = *$387.00*\n\nSi desea recogerlo, avíseme.',
      ),
      llm,
    );
    const result = await world.turn(
      'oiga, ¿y las croquetas del perro ya están?',
      0,
    );
    expect(result.route).toBeNull();
    expect(result.reply).not.toContain('$129.00');
    expect(result.reply).toContain('¡Ya llegó su pedido *BO-000002*!');
    expect(result.reply).toContain('3 × $389.00 = *$1,167.00*');
  });

  // natural-language T18 (S22c) changed this on purpose: an ARRIVED
  // backorder paraphrased without an amount is the server copy too, so its
  // confirm buttons are never lost (sim 2026-12-10: «Su pedido *A-000010*
  // … ya llegó»). A sale or a WAITING backorder keeps the T2/T17 rule.
  it('T18 (S22c): an arrived backorder paraphrased without an amount → the server copy with the confirm buttons', async () => {
    const world = await buildNlWorld(
      'bo_reserved',
      textOnlyGenerate('Con gusto, su pedido BO-000002 ya llegó.'),
      llm,
    );
    const result = await world.turn(
      'oiga, ¿y las croquetas del perro ya están?',
      0,
    );
    expect(result.reply).toContain('¡Ya llegó su pedido *BO-000002*!');
    expect(result.reply.endsWith('¿Lo confirmamos?')).toBe(true);
    expect(result.buttons?.map((b) => b.title)).toEqual([
      'Confirmar pedido',
      'Ya no lo quiero',
    ]);
  });

  it('existing behavior: a WAITING backorder text without an amount stays', async () => {
    const world = await buildNlWorld(
      'bo_waiting',
      textOnlyGenerate('Con gusto, su pedido BO-000002 sigue en espera.'),
      llm,
    );
    const result = await world.turn(
      'oiga, ¿y las croquetas del perro ya están?',
      0,
    );
    expect(result.reply).toBe(
      'Con gusto, su pedido BO-000002 sigue en espera.',
    );
  });
});
