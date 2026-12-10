import { Logger } from '@nestjs/common';
import { NL_CORPUS } from '../../../scripts/eval/nl-corpus';
import {
  buildNlWorld,
  cannedGenerate,
  expectedTools,
  runNlCase,
  scriptedGenerate,
  type NlWorld,
} from '../../../scripts/eval/nl-corpus/harness';
import { judgeLive } from '../../../scripts/eval/nl-corpus/judge';
import {
  OWED_CROQUETAS_SALE_ID,
  SALE_ID,
} from '../../../scripts/eval/nl-corpus/states';
import type {
  NlBeforeOracle,
  NlStateName,
} from '../../../scripts/eval/nl-corpus/types';

/**
 * natural-language T14 (S16, S17, S18), live 2026-12-09:
 *  - S16: the owed list («Tiene 2 pedidos pendientes de pago: …») left the
 *    customer «en blanco»: it now ends with the next step;
 *  - S17: «¿cómo le pago el de 178?» jumped to the transfer details without
 *    saying why (delivery: transfer is the only method); an unpaid pickup
 *    order asks how to pay first ([Transferencia] [Pagar en tienda]);
 *  - S18: «y el otro, ¿lo puedo pagar en la tienda?» answered the store
 *    address and hours; it now answers for THAT order (A-202612-000003).
 */
const llm = { model: 'gpt-4.1-mini', maxSteps: 4, historyTurns: 12 };

const OWED: NlBeforeOracle = { tool: 'getMyOrders', input: { kind: 'unpaid' } };
const DETAILS: NlBeforeOracle = { tool: 'getPaymentDetails', input: {} };
const STORE: NlBeforeOracle = { tool: 'getStoreInfo', input: {} };
const FISH_FOLIO: NlBeforeOracle = {
  tool: 'getMyOrders',
  input: { folio: 'A-202612-000004' },
};

const BANK = '*Banco:* BBVA';
const STORE_BLOCK = /Sucursal Centro|Insurgentes|09:00/;
const USTED_OWED_STEP =
  '¿Quiere pagar alguno? Le paso los datos para transferencia.';
const TU_OWED_STEP =
  '¿Quieres pagar alguno? Te paso los datos para transferencia.';
const ASK_USTED =
  'Sí, puede pagarlo en la tienda al recogerlo. ¿Quiere que se lo deje así?';
const ASK_TU =
  'Sí, puedes pagarlo en la tienda al recogerlo. ¿Quieres que te lo deje así?';

async function conversation(
  state: NlStateName,
  turns: readonly (readonly [string, NlBeforeOracle | null])[],
): Promise<{
  world: NlWorld;
  results: Awaited<ReturnType<NlWorld['turn']>>[];
}> {
  const world = await buildNlWorld(
    state,
    scriptedGenerate(turns.map(([, step]) => step)),
    llm,
  );
  const results = [];
  for (const [i, [text]] of turns.entries())
    results.push(await world.turn(text, i));
  return { world, results };
}

describe('natural-language T14 (S16): the next step after the owed list', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it.each([
    ['¿tengo algo pendiente de pagar?', USTED_OWED_STEP, 'Tiene 2'],
    ['oye, ¿tengo algo pendiente de pagar?', TU_OWED_STEP, 'Tienes 2'],
  ])('«%s» → the owed list, then «%s»', async (text, step, lead) => {
    const { results } = await conversation('owed_two_delivery', [[text, OWED]]);
    const reply = results[0].reply;
    expect(reply.startsWith(`${lead} pedidos pendientes de pago:`)).toBe(true);
    expect(reply).toContain('A-202612-000004');
    expect(reply).toContain('A-202612-000003');
    expect(reply.endsWith(`\n\n${step}`)).toBe(true);
  });

  it('existing behavior: a WAITING backorder status gets nothing extra («Le aviso en cuanto llegue.» is the end)', async () => {
    const { results } = await conversation('bo_waiting', [
      ['¿Cómo va mi pedido apartado?', null],
    ]);
    expect(results[0].reply.endsWith('Le aviso en cuanto llegue.')).toBe(true);
    expect(results[0].reply).not.toContain('Le paso los datos');
  });
});

describe('natural-language T14 (S17): the payment method is explained or asked', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it.each([
    [
      '¿cómo le pago el de 178?',
      'Su pedido *A-202612-000004* es con envío a domicilio, así que el pago es por transferencia ($178.00):',
    ],
    [
      'oye, ¿cómo te pago el de 178?',
      'Tu pedido *A-202612-000004* es con envío a domicilio, así que el pago es por transferencia ($178.00):',
    ],
  ])(
    'delivery order: «%s» → why transfer, then the details',
    async (text, lead) => {
      const { results } = await conversation('owed_two_delivery', [
        [text, DETAILS],
      ]);
      expect(results[0].tools).toEqual(['getPaymentDetails']);
      expect(results[0].reply.startsWith(`${lead}\n\n`)).toBe(true);
      expect(results[0].reply).toContain(BANK);
      expect(results[0].buttons).toBeUndefined();
    },
  );

  it('existing behavior: the delivery order of a chat still gets its transfer details (order_unpaid_delivery)', async () => {
    const { results } = await conversation('order_unpaid_delivery', [
      ['¿Cómo le pago?', DETAILS],
    ]);
    expect(results[0].reply).toContain(
      'Su pedido *V-000042* es con envío a domicilio, así que el pago es por transferencia ($649.00):',
    );
    expect(results[0].reply).toContain(BANK);
  });

  it.each([
    [
      '¿Cómo le pago?',
      'Su pedido *V-000042* ($649.00) es para recoger en tienda: puede pagarlo por transferencia o en la tienda al recogerlo. ¿Cómo desea pagar?',
    ],
    [
      'oye, ¿cómo te pago?',
      'Tu pedido *V-000042* ($649.00) es para recoger en tienda: puedes pagarlo por transferencia o en la tienda al recogerlo. ¿Cómo deseas pagar?',
    ],
  ])(
    'unpaid pickup order: «%s» asks how to pay with the method buttons, no details, no hold',
    async (text, expected) => {
      const { results } = await conversation('order_unpaid_pickup', [
        [text, DETAILS],
      ]);
      expect(results[0].reply).toBe(expected);
      expect(results[0].reply).not.toContain(BANK);
      expect(results[0].effects).toEqual([]);
      expect(results[0].buttons).toEqual([
        { id: `pay:transfer:${SALE_ID}`, title: 'Transferencia' },
        { id: `pay:in_store:${SALE_ID}`, title: 'Pagar en tienda' },
      ]);
    },
  );

  it('unpaid pickup order: a typed «transferencia» after the question gives the details (existing payment step)', async () => {
    const { results } = await conversation('order_unpaid_pickup', [
      ['¿Cómo le pago?', DETAILS],
      ['transferencia', null],
    ]);
    expect(results[1].route).toBe('payment.offer-answer');
    expect(results[1].reply).toContain(BANK);
  });

  it('existing behavior: an unpaid pickup order asking for the CLABE still gets the transfer details', async () => {
    const { results } = await conversation('order_unpaid_pickup', [
      ['¿Cuál es la CLABE para pagar?', DETAILS],
    ]);
    expect(results[0].reply).toContain(BANK);
    expect(results[0].reply).toContain('Pedido con folio V-000042');
  });
});

describe('natural-language T14 (S18): a pay-in-store question about one order of the list', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it('live S18 (pickup): owed list → «¿y mi pedido A-202612-000004?» → «y el otro, ¿lo puedo pagar en la tienda?» asks to leave it so (buttons, no hold); «sí» sets the hold', async () => {
    const { world, results } = await conversation('owed_two_pickup', [
      ['¿tengo algo pendiente de pagar?', OWED],
      ['¿y mi pedido A-202612-000004?', FISH_FOLIO],
      ['y el otro, ¿lo puedo pagar en la tienda?', STORE],
    ]);
    const ask = results[2];
    expect(ask.route).toBe('order.pay-in-store');
    expect(ask.reply).toBe(ASK_USTED);
    expect(ask.reply).not.toMatch(STORE_BLOCK);
    expect(ask.effects).toEqual([]);
    expect(ask.buttons).toEqual([
      {
        id: `pay:in_store:${OWED_CROQUETAS_SALE_ID}`,
        title: 'Sí, pagar en tienda',
      },
      { id: `pay:transfer:${OWED_CROQUETAS_SALE_ID}`, title: 'Transferencia' },
    ]);
    const yes = await world.turn('sí', 3);
    expect(yes.effects).toEqual(['pay-in-store']);
    expect(yes.reply).toContain('A-202612-000003');
  });

  it('pickup: tapping «Sí, pagar en tienda» sets the hold (the [Pagar en tienda] path)', async () => {
    const { world } = await conversation('owed_two_pickup', [
      ['¿tengo algo pendiente de pagar?', OWED],
      ['el de las croquetas ¿se puede pagar en tienda?', null],
    ]);
    const tap = await world.turn(
      'Sí, pagar en tienda',
      2,
      `pay:in_store:${OWED_CROQUETAS_SALE_ID}`,
    );
    expect(tap.effects).toEqual(['pay-in-store']);
  });

  it.each([
    ['ese de 2318 lo pago allá?', ASK_USTED],
    ['el de las croquetas ¿se puede pagar en tienda?', ASK_USTED],
    ['oye, y el de las croquetas ¿lo puedo pagar en la tienda?', ASK_TU],
  ])('pickup, after the owed list: «%s» → «%s»', async (text, expected) => {
    const { results } = await conversation('owed_two_pickup', [
      ['¿tengo algo pendiente de pagar?', OWED],
      [text, STORE],
    ]);
    expect(results[1].route).toBe('order.pay-in-store');
    expect(results[1].reply).toBe(expected);
    expect(results[1].effects).toEqual([]);
  });

  it.each([
    ['y el otro, ¿lo puedo pagar en la tienda?', 'Ese pedido'],
    ['oye y el otro, ¿lo puedo pagar en la tienda?', 'Ese pedido'],
  ])(
    'live S18 (delivery): owed list → «¿cómo le pago el de 178?» → «%s» → transfer for A-202612-000003, never the store block',
    async (text, lead) => {
      const { results } = await conversation('owed_two_delivery', [
        ['¿tengo algo pendiente de pagar?', OWED],
        ['¿cómo le pago el de 178?', DETAILS],
        [text, STORE],
      ]);
      const answer = results[2];
      expect(answer.route).toBe('order.pay-in-store');
      expect(
        answer.reply.startsWith(
          `${lead} (*A-202612-000003*) es con envío a domicilio, así que se paga por transferencia ($2,318.00):\n\n`,
        ),
      ).toBe(true);
      expect(answer.reply).toContain(BANK);
      expect(answer.reply).not.toMatch(STORE_BLOCK);
      expect(answer.effects).toEqual([]);
    },
  );

  it.each([
    'ese de 2318 lo pago allá?',
    'el de las croquetas ¿se puede pagar en tienda?',
  ])(
    'unknown pickup/delivery: «%s» says so and asks which (no hold, no store block)',
    async (text) => {
      const { results } = await conversation('owed_two_unknown', [
        ['¿tengo algo pendiente de pagar?', OWED],
        [text, STORE],
      ]);
      expect(results[1].route).toBe('order.pay-in-store');
      expect(results[1].reply).toBe(
        'No alcanzo a ver si su pedido *A-202612-000003* ($2,318.00) es para recoger en tienda o con envío a domicilio. Si es para recoger, puede pagarlo en la tienda al recogerlo; si es con envío, se paga por transferencia. ¿Cuál es su caso?',
      );
      expect(results[1].effects).toEqual([]);
    },
  );

  it('guard: an order payment question that reaches the model never gets the generic store block from getStoreInfo', async () => {
    // «el otro» with only the list shown is ambiguous: the route passes and
    // the model calls getStoreInfo (the live S18 mistake).
    const { results } = await conversation('owed_two_delivery', [
      ['¿tengo algo pendiente de pagar?', OWED],
      ['y el otro, ¿lo puedo pagar en la tienda?', STORE],
    ]);
    expect(results[1].route).toBeNull();
    expect(results[1].reply).not.toMatch(STORE_BLOCK);
    expect(results[1].tools).not.toContain('getStoreInfo');
  });

  it('existing behavior: «¿A qué hora abren?» still gets the store info', async () => {
    const { results } = await conversation('owed_two_delivery', [
      ['¿tengo algo pendiente de pagar?', OWED],
      ['¿A qué hora abren?', STORE],
    ]);
    expect(results[1].tools).toEqual(['getStoreInfo']);
    expect(results[1].reply).toMatch(STORE_BLOCK);
  });

  it('existing behavior: a clear pay-in-store choice («prefiero pagar en tienda») still sets the hold', async () => {
    const { results } = await conversation('order_unpaid_pickup', [
      ['prefiero pagar en tienda', { tool: 'choosePayInStore', input: {} }],
    ]);
    expect(results[0].effects).toEqual(['pay-in-store']);
  });
});

describe('natural-language T14 (S18): corpus cases', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  const cases = NL_CORPUS.filter((c) => c.state.startsWith('owed_two_'));

  it('has two-turn pay-in-store cases on every owed_two state', () => {
    for (const state of [
      'owed_two_pickup',
      'owed_two_delivery',
      'owed_two_unknown',
    ])
      expect(
        cases.filter((c) => c.state === state && c.before !== undefined).length,
      ).toBeGreaterThanOrEqual(2);
  });

  it.each(cases.map((c) => [c.id, c.text, c] as const))(
    'oracle %s «%s»: the order route answers, never the store block or a hold',
    async (_id, _text, c) => {
      const world = await buildNlWorld(
        c.state,
        cannedGenerate(
          'oracle',
          expectedTools(c),
          c.text,
          undefined,
          c.oracleInput === undefined ? {} : { getMyOrders: c.oracleInput },
          c.beforeOracle,
        ),
        llm,
      );
      const result = await runNlCase(world, c);
      const verdict = judgeLive(c, result);
      expect({ reasons: verdict.reasons, reply: result.reply }).toEqual({
        reasons: [],
        reply: result.reply,
      });
      expect(result.reply).not.toMatch(STORE_BLOCK);
      expect(result.effects).toEqual([]);
    },
  );
});
