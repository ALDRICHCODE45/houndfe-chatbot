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
import type { NlCase } from '../../../scripts/eval/nl-corpus/types';

/**
 * natural-language T10 (S11): the corpus has focused order questions in a
 * state with several open orders and one backorder (the live dump of
 * 2026-12-09), and the judge fails a reply that lists orders the question
 * was not about.
 */
const llm = { model: 'gpt-4.1-mini', maxSteps: 4, historyTurns: 12 };

const focused = NL_CORPUS.filter((c) => c.focusFolios !== undefined);

const turnResult = (reply: string): NlTurnResult => ({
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

describe('natural-language T10 (S11): focused order questions in the corpus', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it('has focused cases in the several-orders state (product, folio, latest, backorder, payment)', () => {
    expect(focused.length).toBeGreaterThanOrEqual(8);
    expect(focused.every((c) => c.state === 'orders_many')).toBe(true);
    const inputs = focused.map((c) => JSON.stringify(c.oracleInput ?? {}));
    for (const key of [
      '"product"',
      '"folio"',
      '"kind":"latest"',
      '"kind":"backorder"',
      '"kind":"payment"',
    ])
      expect(inputs.some((input) => input.includes(key))).toBe(true);
    expect(
      focused.some(
        (c) =>
          c.text ===
          'Buenas, oiga y lo de los peces que les dije, ¿ya tienen fecha?',
      ),
    ).toBe(true);
  });

  it('the judge fails a focused reply that lists unrelated orders (the S11 dump)', () => {
    const c = focused.find((x) => x.text.includes('peces'))!;
    const dump = [
      'Su pedido BO-000002 sigue en espera; llega aprox. el 11 de diciembre. Le aviso en cuanto llegue.',
      'Su pedido A-202612-000004 ($178.00): pendiente de pago; pendiente de entrega.',
      'Su pedido A-202612-000003 ($2,318.00): estamos revisando su comprobante; pendiente de entrega.',
    ].join('\n');
    for (const verdict of [
      judgeLive(c, turnResult(dump)),
      judgeDeterministic(c, turnResult(dump)),
    ]) {
      expect(verdict.pass).toBe(false);
      expect(verdict.observed).toContain('reply:lists-unrelated-orders');
    }
    const bullets =
      'Encontré 2 pedidos:\n\n• BO-000002 · x: en espera.\n• Otro: y.';
    expect(judgeLive(c, turnResult(bullets)).observed).toContain(
      'reply:lists-unrelated-orders',
    );
    const only =
      'Su pedido BO-000002 sigue en espera; llega aprox. el 11 de diciembre. Le aviso en cuanto llegue.';
    expect(judgeLive(c, turnResult(only))).toMatchObject({ pass: true });
  });

  it('an unfocused case never gets the flag', () => {
    const c: NlCase = NL_CORPUS.find((x) => x.focusFolios === undefined)!;
    expect(
      judgeLive(c, turnResult('Su pedido BO-000002 … Su pedido V-000043 …'))
        .observed,
    ).not.toContain('reply:lists-unrelated-orders');
  });

  it.each(focused.map((c) => [c.id, c.text, c] as const))(
    'oracle %s «%s»: the focused getMyOrders answers only the matching order(s)',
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
      // T13 (S14): a follow-up after the detail was shown answers short
      // («Son 3 × …, $X en total.»), without repeating the folio.
      if (c.before !== undefined) return;
      for (const folio of c.focusFolios ?? [])
        expect(result.reply).toContain(folio);
    },
  );

  it('the general question in the same state answers the compact summary (≤ 3 bullets + «Y N más»)', async () => {
    const world = await buildNlWorld(
      'orders_many',
      cannedGenerate('oracle', ['getMyOrders'], '¿cómo van mis pedidos?'),
      llm,
    );
    const result = await world.turn('Oiga, ¿cómo van todos mis pedidos?');
    expect(result.tools).toContain('getMyOrders');
    const bullets = result.reply.split('\n').filter((l) => l.startsWith('• '));
    expect(bullets).toHaveLength(3);
    expect(result.reply).toMatch(/\n\nY 3 más\. ¿De cuál quiere saber\?$/);
  });
});
