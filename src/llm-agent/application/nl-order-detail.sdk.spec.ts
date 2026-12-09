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

const FOLLOW_UPS = [
  'que productos son de ese pedido?',
  '¿qué pedí?',
  '¿cuánto era?',
  '¿de cuánto es?',
  '¿qué traía?',
  'Oye, ¿y qué productos eran?',
  'perdón, ¿qué encargué?',
  '¿cuánto es en total?',
];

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
    'after the BO-000002 status, «%s» answers that order’s detail (never the bare status)',
    async (text) => {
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
      expect(second.reply).toContain('*BO-000002*');
      expect(second.reply).toMatch(FISH_ITEM);
      expect(second.reply).not.toMatch(/A-2026/);
    },
  );

  it.each(['¿qué productos son?', '¿cuánto era?'])(
    'after the status of one sale (getMyOrders folio), «%s» answers its items and total',
    async (text) => {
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
      const second = await world.turn(text, 1);
      expect(second.route).toBe('order.detail');
      expect(second.reply).toMatch(
        itemBlock('Arena para gato 10 kg', '1 × $178.00 = *$178.00*'),
      );
      expect(second.reply).toMatch(/Total: \*\$178\.00\*$/);
    },
  );

  it('in tú the follow-up keeps the customer’s register', async () => {
    const world = await buildNlWorld(
      'orders_many',
      cannedGenerate('text'),
      llm,
    );
    const first = await world.turn('oye, ¿q pasó con mi BO-000002?');
    expect(first.route).toBe('backorder.status');
    const second = await world.turn('oye, ¿y qué traía?', 1);
    expect(second.route).toBe('order.detail');
    expect(second.reply.split('\n')[0]).toMatch(/^Tu pedido \*BO-000002\*/);
    expect(second.reply).toMatch(/Te aviso en cuanto llegue\.$/);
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
    expect(detail.every((c) => c.detailItem !== undefined)).toBe(true);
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
      expect(result.reply).toContain(`• ${c.detailItem}`);
    },
  );
});
