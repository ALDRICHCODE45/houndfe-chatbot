import { Logger } from '@nestjs/common';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import {
  buildNlWorld,
  scriptedGenerate,
  type NlWorld,
} from '../../../scripts/eval/nl-corpus/harness';
import { BO_ID_1 } from '../../../scripts/eval/nl-corpus/states';
import type {
  NlBeforeOracle,
  NlStateName,
} from '../../../scripts/eval/nl-corpus/types';

/**
 * natural-language T18 (S22), noted improvements:
 *  (a) «¿a qué hora me atienden?» got the whole address block: the hours
 *      come first, then a short location line that offers the pin; a «sí»
 *      sends the address and the pin; «¿dónde están?» the address + pin;
 *      both → the full block;
 *  (b) after «¿Quiere pagar alguno? Le paso los datos para transferencia.»
 *      a plain «sí» went to the model: one payable order → its transfer
 *      details; several and no reference → which one (buttons by folio);
 *      «sí, el primero» / «el de 178» → that order;
 *  (c) the status of a RESERVED backorder carries the arrival notice's
 *      buttons ([Confirmar pedido] [Ya no lo quiero], same reply ids).
 */
const llm = { model: 'gpt-4.1-mini', maxSteps: 4, historyTurns: 12 };

const OWED: NlBeforeOracle = { tool: 'getMyOrders', input: { kind: 'unpaid' } };
const STORE: NlBeforeOracle = { tool: 'getStoreInfo', input: {} };
const BANK = '*Banco:* BBVA';
const NAME = 'Tienda de mascotas HoundFe — Sucursal Centro';
const ADDRESS =
  'Av. Insurgentes Sur 1000, Del Valle, Benito Juárez, Ciudad de México, 03100';
const HOURS = '*Horario:* Lunes a sábado: 09:00–19:00. Domingo: 10:00–14:00.';
const PIN = { latitude: 19.3907, longitude: -99.1716 };
const SIM_046 = 'f0000000-0000-4000-8000-000000000003';
const SIM_043 = 'f0000000-0000-4000-8000-000000000006';

async function conversation(
  state: NlStateName,
  turns: readonly (string | { tap: string; title: string })[],
  modelSteps: readonly (NlBeforeOracle | null)[],
): Promise<{
  world: NlWorld;
  results: Awaited<ReturnType<NlWorld['turn']>>[];
}> {
  const world = await buildNlWorld(state, scriptedGenerate(modelSteps), llm);
  const results = [];
  for (const [i, turn] of turns.entries())
    results.push(
      typeof turn === 'string'
        ? await world.turn(turn, i)
        : await world.turn(turn.title, i, turn.tap),
    );
  return { world, results };
}

/**
 * The model of each turn writes `texts[i]` and calls no tool (sim
 * 2026-12-10: with the store or the order already in the history, the live
 * model answered from memory instead of calling the tool).
 */
function writes(texts: readonly string[]): GenerateTextFn {
  let turn = -1;
  const model = new MockLanguageModelV4({
    doGenerate: (options) => {
      const last = options.prompt[options.prompt.length - 1];
      if (last?.role === 'user') turn += 1;
      return Promise.resolve({
        content: [{ type: 'text' as const, text: texts[turn] ?? 'Con gusto.' }],
        finishReason: { unified: 'stop' as const, raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      });
    },
  });
  const wrapped = (input: Parameters<GenerateTextFn>[0]) =>
    generateText({ ...input, model });
  // SAFETY: same input and result as generateText with the mock model.
  return wrapped as unknown as GenerateTextFn;
}

const quiet = () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());
};

describe('natural-language T18 (S22a): the store answer starts with what was asked', () => {
  quiet();

  it.each([
    ['¿a qué hora me atienden?', '¿Le comparto la ubicación?'],
    ['oye, ¿a qué hora abren?', '¿Te comparto la ubicación?'],
    ['¿hasta qué hora están?', '¿Le comparto la ubicación?'],
  ])(
    '«%s» → the hours, then «Estamos en …» + «%s» (no address, no pin)',
    async (text, offer) => {
      const { results } = await conversation('none', [text], [STORE]);
      expect(results[0].reply).toBe(
        `${HOURS}\n\nEstamos en *${NAME}*. ${offer}`,
      );
      expect(results[0].reply).not.toContain('Insurgentes');
      expect(results[0].location).toBeUndefined();
    },
  );

  it('«sí» to «¿Le comparto la ubicación?» → the address and the pin, without the model', async () => {
    const { results } = await conversation(
      'none',
      ['¿a qué hora me atienden?', 'sí, porfa'],
      [STORE],
    );
    expect(results[1].route).toBe('store.location-offer');
    expect(results[1].model).toBe(false);
    expect(results[1].reply).toBe(`Nos encuentra en *${NAME}*\n${ADDRESS}`);
    expect(results[1].location).toEqual(PIN);
  });

  it('a «sí» that does not follow the offer is not a location request', async () => {
    const { results } = await conversation(
      'none',
      ['¿dónde están?', 'sí'],
      [STORE, null],
    );
    expect(results[1].route).not.toBe('store.location-offer');
  });

  it('«¿dónde están?» → the name and the address with the pin (no hours line)', async () => {
    const { results } = await conversation('none', ['¿dónde están?'], [STORE]);
    expect(results[0].reply).toBe(`Nos encuentra en *${NAME}*\n${ADDRESS}`);
    expect(results[0].location).toEqual(PIN);
  });

  it('existing behavior: both asked → the full block and the pin', async () => {
    const { results } = await conversation(
      'none',
      ['¿Dónde están y a qué hora abren?'],
      [STORE],
    );
    expect(results[0].reply).toBe(
      `Nos encuentra en *${NAME}*\n${ADDRESS}\n${HOURS}`,
    );
    expect(results[0].location).toEqual(PIN);
  });
});

describe('natural-language T18 (S22a/S22c), sim: the model answers from memory without the tool', () => {
  quiet();

  it('hours written by the model without getStoreInfo → the server hours answer (read now)', async () => {
    const world = await buildNlWorld(
      'none',
      writes([
        'Mañana abrimos de 09:00 a 14:00 y de 16:00 a 19:30.\n\n¿Le gustaría saber algo más?',
      ]),
      llm,
    );
    const result = await world.turn('¿hasta qué hora están?', 0);
    expect(result.reply).toBe(
      `${HOURS}\n\nEstamos en *${NAME}*. ¿Le comparto la ubicación?`,
    );
  });

  it('an address and hours written by the model for «¿dónde están y a qué hora abren?» → the full block and the pin', async () => {
    const world = await buildNlWorld(
      'none',
      writes([
        'Estamos en *Sucursal Centro*:\n\n*Ubicación:*\nAv. Inventada 1\n\n*Horario:*\nLunes a viernes: 09:00–14:00',
      ]),
      llm,
    );
    const result = await world.turn('¿dónde están y a qué hora abren?', 0);
    expect(result.reply).toBe(
      `Nos encuentra en *${NAME}*\n${ADDRESS}\n${HOURS}`,
    );
    expect(result.location).toEqual(PIN);
  });

  it('existing behavior: a model reply about something else keeps its text', async () => {
    const world = await buildNlWorld(
      'none',
      writes(['Con gusto, ¿qué producto busca?']),
      llm,
    );
    const result = await world.turn('¿a qué hora me atienden?', 0);
    expect(result.reply).toBe('Con gusto, ¿qué producto busca?');
  });

  it('a RESERVED status paraphrased by the model with an invented folio → the server copy with the confirm buttons', async () => {
    const world = await buildNlWorld(
      'bo_reserved',
      writes([
        'Su pedido *A-000002* de croquetas ya llegó y está apartado hasta mañana.',
      ]),
      llm,
    );
    const result = await world.turn('oiga, ¿y las croquetas ya llegaron?', 0);
    expect(result.route).toBeNull();
    expect(result.reply).toMatch(/^¡Ya llegó su pedido \*BO-000002\*!/);
    expect(result.buttons?.map((b) => b.title)).toEqual([
      'Confirmar pedido',
      'Ya no lo quiero',
    ]);
  });
});

describe('natural-language T18 (S22b): «sí» to «¿Quiere pagar alguno?»', () => {
  quiet();

  it('several payable orders, a plain «sí» → which one, with a button per payable order (folio), never bank data', async () => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?', 'sí'],
      [OWED],
    );
    const which = results[1];
    expect(which.route).toBe('order.pay-offer');
    expect(which.model).toBe(false);
    expect(which.reply).toBe(
      [
        '¿Cuál quiere pagar?',
        '',
        '• A-202612-000046 · $459.00',
        '• A-202612-000043 · $459.00',
      ].join('\n'),
    );
    expect(which.reply).not.toContain(BANK);
    expect(which.reply).not.toContain('A-202612-000047');
    expect(which.buttons).toEqual([
      { id: `order_pay:${SIM_046}`, title: 'A-202612-000046' },
      { id: `order_pay:${SIM_043}`, title: 'A-202612-000043' },
    ]);
  });

  it('a tap on one folio → that order’s payment (transfer details)', async () => {
    const { results } = await conversation(
      'owed_sim',
      [
        '¿tengo algo pendiente de pagar?',
        'sí',
        { tap: `order_pay:${SIM_043}`, title: 'A-202612-000043' },
      ],
      [OWED],
    );
    expect(results[2].route).toBe('order.pay-offer');
    expect(results[2].reply).toContain('*A-202612-000043* ($459.00)');
    expect(results[2].reply).toContain(BANK);
    expect(results[2].effects).toEqual([]);
  });

  it('after the which question, a typed «el segundo» → that order', async () => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?', 'sí', 'el segundo'],
      [OWED],
    );
    expect(results[2].route).toBe('order.pay-offer');
    expect(results[2].reply).toContain('*A-202612-000043* ($459.00)');
    expect(results[2].reply).toContain(BANK);
  });

  it('«sí, el primero» → the first order of the list, its transfer details', async () => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?', 'sí, el primero'],
      [OWED],
    );
    expect(results[1].route).toBe('order.pay-offer');
    expect(results[1].reply).toContain('*A-202612-000046* ($459.00)');
    expect(results[1].reply).toContain(BANK);
  });

  it('«el de 459» matches two orders → which one (buttons), no bank data', async () => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?', 'el de 459'],
      [OWED],
    );
    expect(results[1].route).toBe('order.pay-offer');
    expect(results[1].reply.startsWith('¿Cuál quiere pagar?')).toBe(true);
    expect(results[1].reply).not.toContain(BANK);
    expect(results[1].buttons).toHaveLength(2);
  });

  it.each([
    [
      'sí, el de 178',
      'Pedido con folio A-202612-000004. Total a pagar: $178.00.',
    ],
    [
      'el de 2318',
      'Su pedido *A-202612-000003* es con envío a domicilio, así que el pago es por transferencia ($2,318.00):',
    ],
  ])(
    '«%s» → that order’s lead, then the transfer details',
    async (text, lead) => {
      const { results } = await conversation(
        'owed_two_delivery',
        ['¿tengo algo pendiente de pagar?', text],
        [OWED],
      );
      expect(results[1].route).toBe('order.pay-offer');
      expect(results[1].reply.startsWith(lead)).toBe(true);
      expect(results[1].reply).toContain(BANK);
    },
  );

  it('tú customer: «sí» → «¿Cuál quieres pagar?»', async () => {
    const { results } = await conversation(
      'owed_two_delivery',
      ['oye, ¿tengo algo pendiente de pagar?', 'sip'],
      [OWED],
    );
    expect(results[1].reply.startsWith('¿Cuál quieres pagar?')).toBe(true);
  });

  it('one payable order (this chat’s delivery order): «sí» → its transfer details', async () => {
    const { results } = await conversation(
      'order_unpaid_delivery',
      ['¿tengo algo pendiente de pagar?', 'sí'],
      [OWED],
    );
    expect(results[0].reply).toContain(
      '¿Quiere pagarlo? Le paso los datos para transferencia.',
    );
    expect(results[1].model).toBe(false);
    expect(results[1].reply).toContain('V-000042');
    expect(results[1].reply).toContain(BANK);
  });

  it('a «no» is not answered by the offer route (the model answers)', async () => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?', 'no, gracias'],
      [OWED, null],
    );
    expect(results[1].route).not.toBe('order.pay-offer');
    expect(results[1].reply).not.toContain(BANK);
  });

  it('a tap of a folio whose order is not the customer’s → never its bank data', async () => {
    const { results } = await conversation(
      'owed_sim',
      [
        '¿tengo algo pendiente de pagar?',
        'sí',
        {
          tap: 'order_pay:f0000000-0000-4000-8000-0000000000ff',
          title: 'A-202612-999999',
        },
      ],
      [OWED, null],
    );
    expect(results[2].reply).not.toContain(BANK);
  });

  it('existing behavior: «va, ¿me pasa los datos para pagar?» after the owed list stays on the model path', async () => {
    const { results } = await conversation(
      'owed_sim',
      ['¿tengo algo pendiente de pagar?', 'va, ¿me pasa los datos para pagar?'],
      [OWED, { tool: 'getPaymentDetails', input: {} }],
    );
    expect(results[1].route).toBeNull();
  });
});

describe('natural-language T18 (S22c): a RESERVED backorder status carries the confirm buttons', () => {
  quiet();

  const CONFIRM_BUTTONS = [
    { id: `backorder_confirm:${BO_ID_1}`, title: 'Confirmar pedido' },
    { id: `backorder_cancel:pick:${BO_ID_1}`, title: 'Ya no lo quiero' },
  ];

  it('deterministic route: «¿ya llegó mi pedido apartado?» → the status, «¿Lo confirmamos?» and the notice buttons', async () => {
    const { results } = await conversation(
      'bo_reserved',
      ['¿ya llegó mi pedido apartado?'],
      [],
    );
    expect(results[0].route).toBe('backorder.status');
    expect(results[0].reply).toMatch(/^¡Ya llegó su pedido \*BO-000002\*!/);
    expect(results[0].reply.endsWith('\n\n¿Lo confirmamos?')).toBe(true);
    expect(results[0].buttons).toEqual(CONFIRM_BUTTONS);
  });

  it('model path: getMyOrders with ONE matching RESERVED backorder → the same buttons', async () => {
    const { results } = await conversation(
      'bo_reserved',
      ['oiga, ¿qué onda con lo de las croquetas que encargué?'],
      [{ tool: 'getMyOrders', input: { product: 'croquetas' } }],
    );
    expect(results[0].route).toBeNull();
    expect(results[0].tools).toEqual(['getMyOrders']);
    expect(results[0].reply).toContain('BO-000002');
    expect(results[0].reply.endsWith('\n\n¿Lo confirmamos?')).toBe(true);
    expect(results[0].buttons).toEqual(CONFIRM_BUTTONS);
  });

  it('a tap of [Confirmar pedido] goes through the existing confirm path', async () => {
    const { results } = await conversation(
      'bo_reserved',
      [
        '¿ya llegó mi pedido apartado?',
        { tap: `backorder_confirm:${BO_ID_1}`, title: 'Confirmar pedido' },
      ],
      [],
    );
    expect(results[1].route).toBe('backorder.confirm');
  });

  it('existing behavior: a WAITING backorder status has no buttons', async () => {
    const { results } = await conversation(
      'bo_waiting',
      ['¿Cómo va mi pedido apartado?'],
      [],
    );
    expect(results[0].buttons).toBeUndefined();
    expect(results[0].reply.endsWith('Le aviso en cuanto llegue.')).toBe(true);
  });
});
