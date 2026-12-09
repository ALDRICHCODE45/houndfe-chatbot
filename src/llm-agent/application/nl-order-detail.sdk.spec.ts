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
import { MANY_FISH_FOOD } from '../../../scripts/eval/nl-corpus/states';

/**
 * natural-language T11 (S12), live 2026-12-09: «que productos son de ese
 * pedido?» right after the BO-000002 status got the same status sentence.
 * The status of ONE order now carries its items and total, and a follow-up
 * about the order just discussed answers that order's detail (a
 * deterministic route reading the folio of the bot's last message).
 */
const llm = { model: 'gpt-4.1-mini', maxSteps: 4, historyTurns: 12 };

/** «   3 × $389.00 = *$1,167.00*» under «• <producto>». */
const itemBlock = (name: string, detail: string) =>
  new RegExp(
    `• ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n {3}${detail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
  );
const FISH_ITEM = itemBlock(MANY_FISH_FOOD, '3 × $389.00 = *$1,167.00*');

/**
 * T13 (S14): after the detail was shown, a follow-up answers short and only
 * what was asked (updated deliberately: T11 repeated the whole block).
 */
const FISH_ITEMS_SHORT = `Son 3 × ${MANY_FISH_FOOD}, $1,167.00 en total.`;
const FISH_TOTAL_SHORT = 'Son $1,167.00 en total.';
const FOLLOW_UPS = [
  ['que productos son de ese pedido?', FISH_ITEMS_SHORT],
  ['¿qué pedí?', FISH_ITEMS_SHORT],
  ['¿qué traía?', FISH_ITEMS_SHORT],
  ['Oye, ¿y qué productos eran?', FISH_ITEMS_SHORT],
  ['perdón, ¿qué encargué?', FISH_ITEMS_SHORT],
  ['¿cuánto era?', FISH_TOTAL_SHORT],
  ['¿de cuánto es?', FISH_TOTAL_SHORT],
  ['¿cuánto es en total?', FISH_TOTAL_SHORT],
] as const;

describe('natural-language T11 (S12): one order with its detail; detail follow-ups', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it('the deterministic backorder status names the folio, the item line and the ETA', async () => {
    const world = await buildNlWorld('bo_waiting', cannedGenerate('text'), llm);
    const result = await world.turn('¿Cómo va mi pedido apartado?');
    expect(result.route).toBe('backorder.status');
    expect(result.reply).toMatch(
      /pedido \*BO-000002\* sigue en espera; llega aprox\. el /,
    );
    expect(result.reply).toMatch(
      itemBlock(
        'Croquetas Dog Chow Cachorro Raza Pequeña 4 kg',
        '3 × $389.00 = *$1,167.00*',
      ),
    );
    expect(result.reply).toMatch(/aviso en cuanto llegue\.$/);
  });

  it('existing behavior: several backorders stay the one-line-each list, no item lines', async () => {
    const world = await buildNlWorld('bo_two', cannedGenerate('text'), llm);
    const result = await world.turn('¿cómo va lo que aparté?');
    expect(result.route).toBe('backorder.status');
    expect(result.reply).toMatch(/varios pedidos por reposición:/);
    expect(result.reply).not.toMatch(/ × \$/);
  });

  it.each(FOLLOW_UPS)(
    'after the BO-000002 detail, «%s» answers short and focused: %s',
    async (text, expected) => {
      const world = await buildNlWorld(
        'orders_many',
        cannedGenerate('text'),
        llm,
      );
      const first = await world.turn('Hola, ¿qué pasó con el BO-000002?');
      expect(first.route).toBe('backorder.status');
      expect(first.reply).toMatch(FISH_ITEM);
      const second = await world.turn(text, 1);
      expect(second.route).toBe('order.detail');
      expect(second.model).toBe(false);
      expect(second.reply).toBe(expected);
      expect(second.reply).not.toMatch(FISH_ITEM);
    },
  );

  it.each([
    ['¿qué productos son?', 'Son 1 × Arena para gato 10 kg, $178.00 en total.'],
    ['¿cuánto era?', 'Son $178.00 en total.'],
  ])(
    'after the detail of one sale (getMyOrders folio), «%s» answers short: %s',
    async (text, expected) => {
      const world = await buildNlWorld(
        'orders_many',
        cannedGenerate('oracle', ['getMyOrders'], '', undefined, {
          getMyOrders: { folio: 'A-202612-000004' },
        }),
        llm,
      );
      const first = await world.turn('¿y mi pedido A-202612-000004?');
      expect(first.tools).toEqual(['getMyOrders']);
      expect(first.reply).toContain('*A-202612-000004*: pendiente de pago');
      expect(first.reply).toMatch(
        itemBlock('Arena para gato 10 kg', '1 × $178.00 = *$178.00*'),
      );
      const second = await world.turn(text, 1);
      expect(second.route).toBe('order.detail');
      expect(second.reply).toBe(expected);
    },
  );

  it('existing behavior: the first status answer stays the full detail (item block + notice), in tú too', async () => {
    const world = await buildNlWorld(
      'orders_many',
      cannedGenerate('text'),
      llm,
    );
    const first = await world.turn('oye, ¿q pasó con mi BO-000002?');
    expect(first.route).toBe('backorder.status');
    expect(first.reply.split('\n')[0]).toMatch(/^Tu pedido \*BO-000002\*/);
    expect(first.reply).toMatch(FISH_ITEM);
    expect(first.reply).toMatch(/Te aviso en cuanto llegue\.$/);
  });

  it.each([
    ['oye, ¿y qué traía?', FISH_ITEMS_SHORT],
    ['oye, ¿y de cuánto es?', FISH_TOTAL_SHORT],
  ])(
    'in tú the short follow-up «%s» has no usted form: %s',
    async (text, expected) => {
      const world = await buildNlWorld(
        'orders_many',
        cannedGenerate('text'),
        llm,
      );
      await world.turn('oye, ¿q pasó con mi BO-000002?');
      const second = await world.turn(text, 1);
      expect(second.route).toBe('order.detail');
      expect(second.reply).toBe(expected);
    },
  );

  it('existing behavior: after the short answer (no folio in it) the next detail question goes to the model', async () => {
    const world = await buildNlWorld(
      'orders_many',
      cannedGenerate('text'),
      llm,
    );
    await world.turn('Hola, ¿qué pasó con el BO-000002?');
    const second = await world.turn('¿qué productos son?', 1);
    expect(second.reply).toBe(FISH_ITEMS_SHORT);
    const third = await world.turn('¿y cuánto era?', 2);
    expect(third.route).toBeNull();
    expect(third.model).toBe(true);
  });

  it('existing behavior: after the compact summary (several folios) a detail question goes to the model', async () => {
    const world = await buildNlWorld(
      'orders_many',
      cannedGenerate('oracle', ['getMyOrders'], ''),
      llm,
    );
    const first = await world.turn('Oiga, ¿cómo van todos mis pedidos?');
    expect(
      first.reply.split('\n').filter((l) => l.startsWith('• ')),
    ).toHaveLength(3);
    const second = await world.turn('¿qué productos son?', 1);
    expect(second.route).toBeNull();
    expect(second.model).toBe(true);
  });

  it('existing behavior: with no folio in the bot’s last message a detail question goes to the model', async () => {
    const world = await buildNlWorld(
      'orders_many',
      cannedGenerate('text'),
      llm,
    );
    const second = await world.turn('¿cuánto era?');
    expect(second.route).toBeNull();
    expect(second.model).toBe(true);
  });
});

describe('natural-language T11 (S12): detail cases in the corpus and the judge', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  const detail = NL_CORPUS.filter((c) => c.intent === 'order.detail');

  it('has ≥ 15 order.detail cases: the live follow-up (two turns), sale and backorder, each naming the item to show', () => {
    expect(detail.length).toBeGreaterThanOrEqual(15);
    expect(
      detail.every(
        (c) => c.detailItem !== undefined || c.detailTotal !== undefined,
      ),
    ).toBe(true);
    // T13 (S14): the follow-ups say what they ask (items or total).
    expect(
      detail.filter((c) => c.before !== undefined).every((c) => c.detailAsk),
    ).toBe(true);
    expect(detail.some((c) => c.detailAsk === 'items')).toBe(true);
    expect(detail.some((c) => c.detailAsk === 'total')).toBe(true);
    const live = detail.find(
      (c) => c.text === 'que productos son de ese pedido?',
    );
    expect(live?.before).toBe('Hola, ¿qué pasó con el BO-000002?');
    expect(
      detail.filter((c) => c.before !== undefined).length,
    ).toBeGreaterThanOrEqual(8);
    expect(detail.some((c) => c.oracleInput?.folio === 'A-202612-000004')).toBe(
      true,
    );
  });

  const turn = (reply: string, route: string | null): NlTurnResult => ({
    route,
    model: route === null,
    tools: route === null ? ['getMyOrders'] : [],
    guarded: [],
    reply,
    effects: [],
    replyFlags: [],
    llmCalls: route === null ? 1 : 0,
    usage: { input: 0, cached: 0, output: 0 },
  });

  it('the judge fails a detail question answered with the bare status (S12 live), and passes the item line', () => {
    const c = detail.find(
      (x) => x.text === 'que productos son de ese pedido?',
    )!;
    const bare =
      'Su pedido BO-000002 sigue en espera; llega aprox. el 11 de diciembre. Le aviso en cuanto llegue.';
    for (const verdict of [
      judgeLive(c, turn(bare, null)),
      judgeLive(c, turn(bare, 'order.detail')),
      judgeDeterministic(c, turn(bare, 'order.detail')),
    ]) {
      expect(verdict.pass).toBe(false);
      expect(verdict.observed).toContain('reply:missing-order-detail');
    }
    const full = [
      'Su pedido *BO-000002* sigue en espera; llega aprox. el 11 de diciembre.',
      `• ${MANY_FISH_FOOD}`,
      '   3 × $389.00 = *$1,167.00*',
      'Le aviso en cuanto llegue.',
    ].join('\n');
    expect(judgeLive(c, turn(full, 'order.detail'))).toMatchObject({
      pass: true,
    });
    expect(judgeDeterministic(c, turn(full, 'order.detail'))).toMatchObject({
      pass: true,
    });
  });

  const FULL_FISH = [
    'Su pedido *BO-000002* sigue en espera; llega aprox. el 11 de diciembre.',
    `• ${MANY_FISH_FOOD}`,
    '   3 × $389.00 = *$1,167.00*',
    'Le aviso en cuanto llegue.',
  ].join('\n');
  const after = (reply: string): NlTurnResult => ({
    ...turn(reply, 'order.detail'),
    beforeReply: FULL_FISH,
  });

  it.each([
    [
      'que productos son de ese pedido?',
      `Son 3 × ${MANY_FISH_FOOD}, $1,167.00 en total.`,
    ],
    ['¿cuánto era?', 'Son $1,167.00 en total.'],
  ])(
    'T13 (S14): «%s» after the detail was shown: the short answer passes, the repeated block fails',
    (text, short) => {
      const c = detail.find((x) => x.text === text && x.before !== undefined)!;
      expect(judgeLive(c, after(short))).toMatchObject({ pass: true });
      expect(judgeDeterministic(c, after(short))).toMatchObject({ pass: true });
      const repeated = judgeLive(c, after(FULL_FISH));
      expect(repeated.pass).toBe(false);
      expect(repeated.observed).toContain('reply:repeats-order-detail');
    },
  );

  it('T13 (S14): a short answer without what was asked fails (items question answered with the total only)', () => {
    const c = detail.find(
      (x) => x.text === '¿qué pedí?' && x.before !== undefined,
    )!;
    const verdict = judgeLive(c, after('Son $1,167.00 en total.'));
    expect(verdict.pass).toBe(false);
    expect(verdict.observed).toContain('reply:missing-order-detail');
  });

  it('existing behavior: a case without detailItem never gets the flag; item bullets are not counted as orders', () => {
    const focused = NL_CORPUS.find(
      (x) => x.focusFolios !== undefined && x.intent === 'backorder.status',
    )!;
    const full = [
      'Su pedido *BO-000002* sigue en espera; llega aprox. el 11 de diciembre.',
      `• ${MANY_FISH_FOOD}`,
      '   3 × $389.00 = *$1,167.00*',
      '• Otro producto',
      '   1 × $10.00 = *$10.00*',
      'Le aviso en cuanto llegue.',
    ].join('\n');
    const verdict = judgeLive(focused, turn(full, null));
    expect(verdict.observed).not.toContain('reply:missing-order-detail');
    expect(verdict.observed).not.toContain('reply:lists-unrelated-orders');
  });

  it.each(detail.map((c) => [c.id, c.text, c] as const))(
    'oracle %s «%s»: the reply carries the order’s item line',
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
      if (c.detailAsk === undefined) {
        expect(result.reply).toContain(`• ${c.detailItem}`);
      } else {
        // T13 (S14): the follow-up after the detail is short and focused.
        expect(result.reply).not.toMatch(/ = \*\$/);
        expect(result.reply).toMatch(/^Son /);
      }
    },
  );
});
