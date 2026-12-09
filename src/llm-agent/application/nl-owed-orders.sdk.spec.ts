import { Logger } from '@nestjs/common';
import { NL_CORPUS } from '../../../scripts/eval/nl-corpus';
import {
  buildNlWorld,
  cannedGenerate,
  expectedTools,
  runNlCase,
  type NlTurnResult,
} from '../../../scripts/eval/nl-corpus/harness';
import {
  judgeDeterministic,
  judgeLive,
} from '../../../scripts/eval/nl-corpus/judge';

/**
 * natural-language T13 (S15), live 2026-12-09: «¿tengo algo pendiente de
 * pagar?» answered «Encontré 3 pedidos:» with only PAID orders and omitted
 * the two unpaid ones. Owed questions list only what is owed (unpaid,
 * partial, receipt in review) with the amount owed; 'payment' without a
 * folio or product can never fall back to paid orders.
 */
const llm = { model: 'gpt-4.1-mini', maxSteps: 4, historyTurns: 12 };

const OWED = [
  '¿tengo algo pendiente de pagar?',
  '¿cuánto debo?',
  '¿qué me falta pagar?',
  '¿qué les debo?',
];
/** orders_many: the three orders with something owed. */
const OWED_FOLIOS = ['A-202612-000004', 'A-202611-000004', 'A-202612-000003'];
const PAID_FOLIOS = ['A-202612-000002', 'A-202611-000003'];

describe('natural-language T13 (S15): owed questions list only what is owed', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it.each(
    OWED.flatMap((text) =>
      (['unpaid', 'payment'] as const).map((kind) => [text, kind] as const),
    ),
  )(
    '«%s» (model kind %s): «Tiene 3 pedidos pendientes de pago:», the owed orders only, never «ya está pagado»',
    async (text, kind) => {
      const world = await buildNlWorld(
        'orders_many',
        cannedGenerate('oracle', ['getMyOrders'], text, undefined, {
          getMyOrders: { kind },
        }),
        llm,
      );
      const result = await world.turn(text);
      expect(result.tools).toEqual(['getMyOrders']);
      const lines = result.reply.split('\n');
      expect(lines[0]).toBe('Tiene 3 pedidos pendientes de pago:');
      expect(result.reply).not.toContain('ya está pagado');
      for (const folio of OWED_FOLIOS) expect(result.reply).toContain(folio);
      for (const folio of PAID_FOLIOS)
        expect(result.reply).not.toContain(folio);
      expect(result.reply).toContain('faltan $390.00 de $890.00');
    },
  );

  it('existing behavior: «¿ya quedó pagado el A-202612-000002?» (payment + folio) still answers that paid order', async () => {
    const world = await buildNlWorld(
      'orders_many',
      cannedGenerate('oracle', ['getMyOrders'], '', undefined, {
        getMyOrders: { kind: 'payment', folio: 'A-202612-000002' },
      }),
      llm,
    );
    const result = await world.turn('¿ya quedó pagado el A-202612-000002?');
    expect(result.reply).toContain('*A-202612-000002*: ya está pagado');
  });
});

describe('natural-language T13 (S15): owed cases in the corpus and the judge', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  const owed = NL_CORPUS.filter((c) => c.owedQuestion === true);

  it('has owed cases on the orders_many state, the live phrasing included', () => {
    expect(owed.length).toBeGreaterThanOrEqual(8);
    expect(owed.every((c) => c.state === 'orders_many')).toBe(true);
    for (const text of OWED)
      expect(owed.some((c) => c.text === text)).toBe(true);
  });

  const turn = (reply: string): NlTurnResult => ({
    route: null,
    model: true,
    tools: ['getMyOrders'],
    guarded: [],
    reply,
    effects: [],
    replyFlags: [],
    llmCalls: 1,
    usage: { input: 0, cached: 0, output: 0 },
  });

  it('the judge fails an owed question answered with paid orders (S15 live) and passes the owed list', () => {
    const c = owed.find((x) => x.text === '¿tengo algo pendiente de pagar?')!;
    const live = [
      'Encontré 3 pedidos:',
      '',
      '• A-202612-000002 · Collar antipulgas Seresto perro grande ($450.00): ya está pagado; pendiente de entrega.',
      '• A-202611-000004 · Juguete Kong Classic mediano ($890.00): ya está pagado; pendiente de entrega.',
      '• A-202611-000003 · Cama ortopédica para perro ($1,200.00): ya está pagado; pendiente de entrega.',
    ].join('\n');
    for (const verdict of [
      judgeLive(c, turn(live)),
      judgeDeterministic(c, turn(live)),
    ]) {
      expect(verdict.pass).toBe(false);
      expect(verdict.observed).toContain('reply:lists-paid-orders');
    }
    const good = [
      'Tiene 3 pedidos pendientes de pago:',
      '',
      '• A-202612-000004 · Arena para gato 10 kg: $178.00 por pagar.',
      '• A-202611-000004 · Juguete Kong Classic mediano: faltan $390.00 de $890.00.',
      '• A-202612-000003 · Croquetas Royal Canin Medium Adult 15 kg: $2,318.00; estamos revisando su comprobante.',
    ].join('\n');
    expect(judgeLive(c, turn(good))).toMatchObject({ pass: true });
  });

  it('existing behavior: a case that is not an owed question never gets the flag', () => {
    const paidQuestion = NL_CORPUS.find(
      (x) => x.intent === 'order.paid_question' && x.owedQuestion !== true,
    )!;
    const verdict = judgeLive(
      paidQuestion,
      turn('Su pedido *V-000123*: ya está pagado; pendiente de entrega.'),
    );
    expect(verdict.observed).not.toContain('reply:lists-paid-orders');
  });

  it.each(owed.map((c) => [c.id, c.text, c] as const))(
    'oracle %s «%s»: only the owed orders',
    async (_id, _text, c) => {
      const world = await buildNlWorld(
        c.state,
        cannedGenerate('oracle', expectedTools(c), c.text, undefined, {
          getMyOrders: c.oracleInput ?? {},
        }),
        llm,
      );
      const result = await runNlCase(world, c);
      const verdict = judgeLive(c, result);
      expect({ reasons: verdict.reasons, reply: result.reply }).toEqual({
        reasons: [],
        reply: result.reply,
      });
      expect(result.reply).not.toContain('ya está pagado');
    },
  );
});
