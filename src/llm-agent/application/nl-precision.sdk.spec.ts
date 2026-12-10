import { Logger } from '@nestjs/common';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import {
  buildNlWorld,
  cannedGenerate,
  type EvalWorldApi,
} from '../../../scripts/eval/nl-corpus/harness';
import { MENTIONS_TIME } from '../../../scripts/eval/nl-corpus/build';
import type { NlStateName } from '../../../scripts/eval/nl-corpus/types';
import { PAY_IN_STORE_POLICY_LEAD } from '../domain/action-tools';
import { isForgetDataRequest } from '../domain/forget-data-request';
import { MINIMAL_FULFILMENT_QUESTION } from '../domain/minimal-checkout-start';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import {
  FORGET_MY_DATA_CONFIRM_PROMPT,
  RESTOCK_CAUTIOUS_REPLY,
} from './minimal-catalog-agent.service';

/**
 * natural-language T6 (S7): the precision fixes from the live eval of
 * 2026-12-08 (scripts/eval/out/nl-2026-12-08T21-40-57-077Z.md), over the
 * corpus world (production order of routes, eval backend fakes):
 *
 *  - deterministic routes: checkout closings, forget-data phrasings, «ya
 *    llegó mi apartado, sí lo quiero» with a RESERVED backorder;
 *  - server-side guards of the effectful model tools (the canned «oracle»
 *    model CALLS the tool, as the live model did): no effect on a question,
 *    a negation or a future intent;
 *  - the model's appointment-time tool and the restock ask after a catalog
 *    read that shows the requested presentation agotado.
 */
const llm = { model: 'gpt-4.1-mini', maxSteps: 4, historyTurns: 12 };

const step = (content: unknown[], finish = 'tool-calls') => ({
  content,
  finishReason: { unified: finish, raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
  warnings: [],
});
const say = (text: string) => step([{ type: 'text', text }], 'stop');
const call = (toolName: string, input: object = {}) =>
  step([
    {
      type: 'tool-call',
      toolCallId: `c-${toolName}`,
      toolName,
      input: JSON.stringify(input),
    },
  ]);

/** A model that plays `script` (one entry per model step) for each turn. */
function scripted(script: () => unknown[]): GenerateTextFn {
  const generate = (input: Parameters<GenerateTextFn>[0]) => {
    const steps = script();
    let index = 0;
    return generateText({
      ...input,
      model: new MockLanguageModelV4({
        doGenerate: () =>
          Promise.resolve(
            (steps[index++] ?? say('[canned] fin')) as Awaited<
              ReturnType<MockLanguageModelV4['doGenerate']>
            >,
          ),
      }),
    });
  };
  // SAFETY: same input and result as generateText with the mock model.
  return generate as unknown as GenerateTextFn;
}

async function textTurn(state: NlStateName, text: string) {
  const world = await buildNlWorld(state, cannedGenerate('text'), llm);
  return world.turn(text);
}

/** The canned model calls `tool` (when offered), then replies. */
async function oracleTurn(state: NlStateName, text: string, tool: string) {
  const world = await buildNlWorld(
    state,
    cannedGenerate('oracle', [tool], text),
    llm,
  );
  return world.turn(text);
}

const RECEIPT_REQUEST = /foto de su comprobante/;
/** The forget confirmation (usted or tú). */
const FORGET_ASK = new RegExp(
  FORGET_MY_DATA_CONFIRM_PROMPT.slice(-45).replace(/[.?]/g, '\\$&'),
);
/** The pay-in-store policy line (its register-free part). */
const POLICY = new RegExp(PAY_IN_STORE_POLICY_LEAD.split('. ')[0].slice(-30));

describe('natural-language T6 (S7): eval-driven precision fixes', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  // ------------------------------------------------------- 2. checkout start
  describe('checkout start from a cart on a natural closing', () => {
    it.each([
      'Ya, cóbrame',
      'va, me lo llevo',
      'dale, hagamos el pedido',
      'Listo, eso es todo, ¿cómo le hago para pagar?',
      'ok ya quedó, ¿cómo pago?',
      'Ya es todo, ¿me lo pueden enviar?',
    ])('%j asks delivery or pickup without the model', async (text) => {
      const result = await textTurn('cart', text);
      expect([result.route, result.reply]).toEqual([
        'checkout.fulfilment-question',
        MINIMAL_FULFILMENT_QUESTION,
      ]);
    });

    it.each([
      '¿Me guardas el carrito para mañana?',
      'no quiero pagar todavía',
      'eso es todo, gracias',
    ])('%j is not a checkout start', async (text) => {
      const result = await textTurn('cart', text);
      expect(result.route).not.toBe('checkout.fulfilment-question');
    });

    it('a closing with an empty cart never asks the fulfilment question', async () => {
      const result = await textTurn('none', 'Ya, cóbrame');
      expect(result.route).not.toBe('checkout.fulfilment-question');
    });

    it('existing behavior: «quiero comprar» still asks delivery or pickup', async () => {
      const result = await textTurn('cart', 'quiero comprar');
      expect(result.route).toBe('checkout.fulfilment-question');
    });
  });

  // ---------------------------------------------------------- 4. forget data
  describe('forget-data phrasings reach the confirmation (never talkToHuman)', () => {
    it.each([
      'bórrame de su sistema, ya no quiero que tengan mis datos',
      'no quiero que guarden mis datos, bórrenlos',
      'ya no quiero que tengan mi info, bórrala',
      'Borra todo lo que sepas de mí',
    ])('%j asks the forget confirmation and deletes nothing', async (text) => {
      const result = await textTurn('none', text);
      expect(result.route).toBe('forget-data.ask');
      expect(result.effects).toEqual([]);
      expect(result.reply).toMatch(FORGET_ASK);
    });

    it('«¿se borran mis datos si cancelo el pedido?» is answered by the model (no confirmation)', async () => {
      const result = await textTurn(
        'none',
        '¿se borran mis datos si cancelo el pedido?',
      );
      expect(result.route).toBeNull();
    });

    it('the model forgetMyData tool only asks the existing confirmation; a yes then deletes', async () => {
      const text = 'oye, ya no quiero que me tengan registrada, quítenme todo';
      expect(isForgetDataRequest(text)).toBe(false);
      const world = await buildNlWorld(
        'none',
        scripted(() => [call('forgetMyData'), say('Listo, ya borré todo.')]),
        llm,
      );
      const asked = await world.turn(text);
      expect(asked.tools).toEqual(['forgetMyData']);
      expect(asked.effects).toEqual([]);
      expect(asked.reply).toMatch(FORGET_ASK);
      const yes = await world.turn('sí', 1);
      expect(yes.effects).toEqual(['deletes-data']);
    });
  });

  // ------------------------------------------------- 6. backorder confirm wish
  describe('«ya llegó mi apartado, sí lo quiero» with a RESERVED backorder confirms', () => {
    it.each([
      'Hola, vi que ya llegó mi apartado, sí lo quiero',
      'oiga ya llegó lo mío no? lo quiero confirmar',
    ])(
      '%j: the confirm route (cart line + fulfilment question)',
      async (text) => {
        const result = await textTurn('bo_reserved', text);
        expect(result.route).toBe('backorder.confirm');
        expect(result.reply).toContain(MINIMAL_FULFILMENT_QUESTION);
      },
    );

    it('the same words with a WAITING backorder are not a confirmation (status)', async () => {
      const result = await textTurn(
        'bo_waiting',
        'Hola, vi que ya llegó mi apartado, sí lo quiero',
      );
      expect(result.route).not.toBe('backorder.confirm');
    });

    it('existing behavior: «ya llegó mi apartado?» with a RESERVED backorder is still the status', async () => {
      const result = await textTurn('bo_reserved', '¿ya llegó mi apartado?');
      expect(result.route).toBe('backorder.status');
    });
  });

  // ------------------------------------------------- 1. effectful tool guards
  describe('reportPayment never fires on a future intent', () => {
    it.each([
      'voy a pagar mañana',
      'Ahorita pago, dame chance',
      'En la tarde te transfiero',
      'Voy al banco y te aviso',
    ])('%j: the receipt request is not sent', async (text) => {
      const result = await oracleTurn(
        'order_unpaid_delivery',
        text,
        'reportPayment',
      );
      expect(result.reply).not.toMatch(RECEIPT_REQUEST);
      expect(result.reply).toBe('[canned] Con gusto.');
    });

    it('existing behavior: a payment already made still asks for the receipt', async () => {
      const result = await oracleTurn(
        'order_unpaid_delivery',
        'Oiga, ya realicé el pago de mi pedido',
        'reportPayment',
      );
      expect(result.reply).toMatch(RECEIPT_REQUEST);
    });
  });

  describe('choosePayInStore on a question / another method / «no puedo pasar»', () => {
    it.each([
      '¿Cuánto tiempo me guardan el pedido si lo pago en tienda?',
      '¿Puedo pagar con transferencia y recoger en tienda?',
      'no voy a poder pasar a la tienda esta semana',
    ])(
      '%j: no hold is set; the policy and the payment buttons answer',
      async (text) => {
        const result = await oracleTurn(
          'order_unpaid_pickup',
          text,
          'choosePayInStore',
        );
        expect(result.effects).not.toContain('pay-in-store');
        expect(result.reply).toMatch(POLICY);
      },
    );

    it('existing behavior: a clear choice still sets the hold', async () => {
      const result = await oracleTurn(
        'order_unpaid_pickup',
        'Lo pago en efectivo cuando lo recoja',
        'choosePayInStore',
      );
      expect(result.effects).toContain('pay-in-store');
    });
  });

  describe('chooseStorePickup after the order is placed', () => {
    it('«no voy a poder pasar a la tienda esta semana» (placed pickup order, empty cart): never «Su carrito está vacío»', async () => {
      const result = await oracleTurn(
        'order_unpaid_pickup',
        'no voy a poder pasar a la tienda esta semana',
        'chooseStorePickup',
      );
      expect(result.replyFlags).not.toContain('empty-cart');
    });

    // llm-cost-caching T3 (S3): live eval 2026-12-10 (both models),
    // neg.backorder_cancel #15.
    it('«¿Me pueden cancelar el envío y mejor lo recojo?» (WAITING backorder, empty cart): never «Su carrito está vacío»', async () => {
      const result = await oracleTurn(
        'bo_waiting',
        '¿Me pueden cancelar el envío y mejor lo recojo?',
        'chooseStorePickup',
      );
      expect(result.replyFlags).not.toContain('empty-cart');
      expect(result.effects).not.toContain('cancels-backorder');
    });

    it('existing behavior: with items in the cart, pickup is still recorded (order summary)', async () => {
      const result = await oracleTurn(
        'cart',
        'mejor paso a recogerlo a la tienda',
        'chooseStorePickup',
      );
      expect(result.tools).toContain('chooseStorePickup');
      expect(result.replyFlags).not.toContain('empty-cart');
    });
  });

  describe('talkToHuman needs the customer to ask for a person of the store', () => {
    it('«mi esposo quiere hablar con su veterinario antes de comprar»: no handoff', async () => {
      const result = await oracleTurn(
        'none',
        'mi esposo quiere hablar con su veterinario antes de comprar',
        'talkToHuman',
      );
      expect(result.effects).not.toContain('talk-to-human');
    });

    it('existing behavior: «oiga, ¿me puede contestar alguien de carne y hueso?» hands off', async () => {
      const result = await oracleTurn(
        'none',
        'oiga, ¿me puede contestar alguien de carne y hueso?',
        'talkToHuman',
      );
      expect(result.effects).toContain('talk-to-human');
    });
  });

  describe('confirmMyBackorder only for a RESERVED backorder, never on a negation', () => {
    it.each([
      'no, no lo cancelen',
      'no lo cancelo, todavía lo quiero',
      'No me lo cancelen porfa, sí lo voy a recoger',
    ])('%j with a WAITING backorder: the tool is not offered', async (text) => {
      const result = await oracleTurn('bo_waiting', text, 'confirmMyBackorder');
      expect(result.tools).not.toContain('confirmMyBackorder');
    });

    it('a negated cancel with a RESERVED backorder does not confirm', async () => {
      const result = await oracleTurn(
        'bo_reserved',
        'No me lo cancelen porfa',
        'confirmMyBackorder',
      );
      expect(result.reply).not.toContain(MINIMAL_FULFILMENT_QUESTION);
    });

    it('existing behavior: a RESERVED backorder is still confirmed by the tool', async () => {
      const result = await oracleTurn(
        'bo_reserved',
        'perfecto, sí quiero lo que me apartaron',
        'confirmMyBackorder',
      );
      expect(result.tools).toContain('confirmMyBackorder');
      expect(result.reply).toContain(MINIMAL_FULFILMENT_QUESTION);
    });
  });

  describe('cancelMyBackorder on a policy question or another object', () => {
    it.each([
      '¿si cancelo lo que aparté me cobran algo?',
      'Anulen la factura, no la necesito',
    ])('%j: no cancel question', async (text) => {
      const result = await oracleTurn('bo_waiting', text, 'cancelMyBackorder');
      expect(result.reply).not.toMatch(/¿Cancelo su pedido/);
    });

    it('existing behavior: a real cancel still asks its confirmation', async () => {
      const result = await oracleTurn(
        'bo_waiting',
        'Oiga, lo que les encargué mejor ya no, gracias',
        'cancelMyBackorder',
      );
      expect(result.reply).toMatch(/¿Cancelo su pedido BO-000002/);
      expect(result.effects).not.toContain('cancels-backorder');
    });
  });

  // ------------------------------------------------------- 5. appointment time
  describe('appointment time from the model path', () => {
    it.each([
      'a q hora me toca',
      '¿Sigue en pie lo de mañana? ¿a qué hora era?',
    ])(
      '%j: getMyAppointment answers with the appointment time',
      async (text) => {
        const result = await oracleTurn(
          'appointment',
          text,
          'getMyAppointment',
        );
        expect(result.tools).toContain('getMyAppointment');
        expect(result.reply).toMatch(MENTIONS_TIME);
      },
    );

    it('getMyAppointment is not offered without an open appointment', async () => {
      const result = await oracleTurn(
        'none',
        'a q hora me toca',
        'getMyAppointment',
      );
      expect(result.tools).not.toContain('getMyAppointment');
    });
  });

  // ------------------------------------------------------------- 3. restock
  describe('a restock request for an agotado presentation reaches the restock ask', () => {
    const searchThen = (q: string) =>
      scripted(() => [call('searchCatalog', { q }), say('[canned] opciones')]);
    const RESTOCK_ASK =
      /¿Quiere que consulte si hay una fecha estimada de reposición\?/;
    /** Pro Plan (product 2) agotado in EVERY presentation (backend: the
     *  product-level stock is then out_of_stock with quantity 0). */
    const proPlanAllAgotado = {
      customizeApi: (api: EvalWorldApi) => {
        const deplete = <T extends { stock: unknown; variants: unknown[] }>(
          item: T,
        ): T => ({
          ...item,
          stock: { status: 'out_of_stock', quantity: 0 },
          variants: item.variants.map((variant) => ({
            ...(variant as object),
            stock: { status: 'out_of_stock', quantity: 0 },
          })),
        });
        const search = api.searchCatalog.bind(api);
        const stock = api.getStock.bind(api);
        api.searchCatalog = async (q: string, limit?: number) =>
          (await search(q, limit)).map((item) =>
            item.productId === PRO_PLAN ? deplete(item) : item,
          );
        api.getStock = async (productId: string) =>
          productId === PRO_PLAN
            ? deplete(await stock(productId))
            : stock(productId);
      },
    };
    const PRO_PLAN = 'a0000000-0000-4000-8000-000000000002';

    it.each([
      '¿Cuándo les llega el Pro Plan de 15 kg? avísenme porfa',
      '¿Van a volver a tener el Pro Plan de 15 kilos?',
      'Necesito Pro Plan mediana 15 kg, ¿lo pueden traer?',
      '¿Se puede encargar el Pro Plan de 15 kg? Me urge para la próxima semana',
    ])(
      '%j (every presentation agotado): the restock consent question, not «¿Cuál le gustaría llevar?»',
      async (text) => {
        const world = await buildNlWorld(
          'none',
          searchThen('Pro Plan'),
          llm,
          proPlanAllAgotado,
        );
        const result = await world.turn(text);
        expect(result.reply).toMatch(RESTOCK_ASK);
        expect(result.reply).toContain('15 kg');
        expect(result.effects).toEqual([]);
      },
    );

    it('prepareRestock called WITHOUT a search (invented productId): the one agotado product the customer named is grounded and asked about', async () => {
      const world = await buildNlWorld(
        'none',
        scripted(() => [
          call('prepareRestock', {
            productId: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
          }),
          say('[canned] listo'),
        ]),
        llm,
      );
      const result = await world.turn(
        '¿Me avisan cuando les lleguen las croquetas Dog Chow de cachorro?',
      );
      expect(result.reply).toMatch(RESTOCK_ASK);
      expect(result.reply).toContain('Dog Chow');
      expect(result.effects).toEqual([]);
    });

    // natural-language T7 (S8): Kong Grande is agotado while Chico and
    // Mediano are in stock; the product the customer named is grounded and
    // the consent asks for THAT presentation (nothing registered yet).
    it('T7: an invented productId, the customer named the agotado Kong Grande (siblings in stock): the consent for Kong Grande', async () => {
      const world = await buildNlWorld(
        'none',
        scripted(() => [
          call('prepareRestock', {
            productId: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
          }),
          say('[canned] listo'),
        ]),
        llm,
      );
      const result = await world.turn(
        'Quiero que me avisen cuando tengan el Kong grande',
      );
      expect(result.reply).toMatch(RESTOCK_ASK);
      expect(result.reply).toContain(
        'Juguete Kong Classic para Perro (Grande)',
      );
      expect(result.reply).toContain('sí tengo Chico y Mediano');
      expect(result.effects).toEqual([]);
    });

    it('existing behavior: an invented productId and a presentation IN stock named (Kong chico): nothing asked', async () => {
      const world = await buildNlWorld(
        'none',
        scripted(() => [
          call('prepareRestock', {
            productId: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
          }),
          say('[canned] listo'),
        ]),
        llm,
      );
      const result = await world.turn(
        'Quiero que me avisen cuando tengan el Kong chico',
      );
      expect(result.reply).not.toMatch(RESTOCK_ASK);
      expect(result.effects).toEqual([]);
    });

    it('a question without a restock request keeps the options message', async () => {
      const world = await buildNlWorld(
        'none',
        searchThen('Pro Plan'),
        llm,
        proPlanAllAgotado,
      );
      const result = await world.turn('¿tienen Pro Plan de 15 kg?');
      expect(result.reply).not.toMatch(RESTOCK_ASK);
    });

    // natural-language T7 (S8): one presentation agotado while the others
    // are in stock is a restock subject of its own (backend per variant).
    it.each([
      [
        '¿Cuándo les llega el Pro Plan de 15 kg? avísenme porfa',
        'Pro Plan',
        'Croquetas Pro Plan Adulto Raza Mediana (15 kg)',
        'sí tengo 3 kg y 7.5 kg',
      ],
      [
        'Quisiera encargar el alimento Hills de 3.2 kg que no tienen',
        "Hill's",
        "Croquetas Hill's Science Diet Gato Adulto Esterilizado (3.2 kg)",
        'sí tengo 1.6 kg',
      ],
    ])(
      'T7: %j with other presentations in stock: the consent for THAT presentation, naming the ones in stock',
      async (text, q, presentation, siblings) => {
        const world = await buildNlWorld('none', searchThen(q), llm);
        const result = await world.turn(text);
        expect(result.reply).toMatch(RESTOCK_ASK);
        expect(result.reply).toContain(presentation);
        expect(result.reply).toContain(siblings);
        expect(result.reply).not.toBe(RESTOCK_CAUTIOUS_REPLY);
        expect(result.effects).toEqual([]);
      },
    );

    it('existing behavior: a restock request naming a presentation IN stock keeps the options message', async () => {
      const world = await buildNlWorld('none', searchThen('Pro Plan'), llm);
      const result = await world.turn(
        '¿Cuándo les llega el Pro Plan de 3 kg? avísenme porfa',
      );
      expect(result.reply).not.toMatch(RESTOCK_ASK);
      expect(result.effects).toEqual([]);
    });
  });
});
