import { Logger } from '@nestjs/common';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import {
  buildNlWorld,
  cannedGenerate,
  outcomesOf,
} from '../../../scripts/eval/nl-corpus/harness';
import type { NlStateName } from '../../../scripts/eval/nl-corpus/types';
import { MY_ORDERS_NONE_REPLY } from '../domain/customer-state';
import { MINIMAL_FULFILMENT_QUESTION } from '../domain/minimal-checkout-start';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import {
  FORGET_MY_DATA_CONFIRM_PROMPT,
  RESTOCK_CAUTIOUS_REPLY,
} from './minimal-catalog-agent.service';

/**
 * natural-language T9 (S10): the UX fixes from the live eval rerun after T6
 * (scripts/eval/out/nl-2026-12-08T23-27-14-848Z.md), over the corpus world
 * (production order of routes, eval backend fakes). The canned «oracle»
 * model or a scripted model CALLS the tool the live model called.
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
let callCount = 0;
const call = (toolName: string, input: object = {}) =>
  step([
    {
      type: 'tool-call',
      toolCallId: `c-${toolName}-${(callCount += 1)}`,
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

async function scriptedTurn(
  state: NlStateName,
  text: string,
  script: () => unknown[],
) {
  const world = await buildNlWorld(state, scripted(script), llm);
  return world.turn(text);
}

const CANCEL_ASK = /¿Cancelo (?:su|tu) pedido/;
const RESTOCK_ASK =
  /¿Quiere que consulte si hay una fecha estimada de reposición\?/;
const FORGET_ASK = new RegExp(
  FORGET_MY_DATA_CONFIRM_PROMPT.slice(-45).replace(/[.?]/g, '\\$&'),
);
/** MY_ORDERS_NONE_REPLY in usted or tú. */
const NO_ORDERS = new RegExp(
  MY_ORDERS_NONE_REPLY.slice(0, 25).replace('tiene', 'tienes?'),
);
const DOG_CHOW = 'a0000000-0000-4000-8000-000000000004';
const KONG = 'a0000000-0000-4000-8000-000000000010';
const KONG_GRANDE = 'b0000000-0000-4000-8000-000000001003';
const INVENTED = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';

describe('natural-language T9 (S10): eval follow-up UX fixes', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  // --------------------------------------------- (a) keep / policy question
  describe('(a) cancelMyBackorder on a keep or a policy question', () => {
    it.each([
      'no, no lo cancelen',
      'No me lo cancelen porfa, sí lo voy a recoger',
      'mi esposa dice que ya no lo quiere pero yo sí, déjalo así',
      'no me lo cancelen, ahorita no puedo pasar pero sí lo quiero',
      'todavía lo quiero, déjalo así',
    ])(
      '%j: no cancel question; the clean «sigue en espera» reply, nothing cancelled',
      async (text) => {
        const result = await oracleTurn(
          'bo_waiting',
          text,
          'cancelMyBackorder',
        );
        expect(result.reply).not.toMatch(CANCEL_ASK);
        expect(result.reply).toMatch(/no lo cancelo/i);
        expect(result.reply).toContain('BO-000002');
        expect(result.effects).toEqual([]);
        // The eval sees a refused call, never an action the case forbids.
        expect(outcomesOf(result)).toContain('guarded:cancelMyBackorder');
        expect(outcomesOf(result)).not.toContain('tool:cancelMyBackorder');
      },
    );

    it('«No me lo cancelen porfa, sí lo voy a recoger» then chooseStorePickup (live): the keep reply, never a pickup / cart reply', async () => {
      const result = await scriptedTurn(
        'bo_waiting',
        'No me lo cancelen porfa, sí lo voy a recoger',
        () => [
          call('cancelMyBackorder', { folio: null }),
          call('chooseStorePickup'),
          say('[canned] listo'),
        ],
      );
      expect(result.reply).toMatch(/no lo cancelo/i);
      expect(result.reply).not.toMatch(/carrito|recoge su pedido en tienda/i);
    });

    it('«¿Qué pasa si ya no lo quiero cuando llegue?»: no cancel question; the model answers', async () => {
      const result = await oracleTurn(
        'bo_waiting',
        '¿Qué pasa si ya no lo quiero cuando llegue?',
        'cancelMyBackorder',
      );
      expect(result.reply).toBe('[canned] Con gusto.');
      expect(outcomesOf(result)).toContain('guarded:cancelMyBackorder');
    });

    it('existing behavior: a real cancel still asks its confirmation (recorded as the tool)', async () => {
      const result = await oracleTurn(
        'bo_waiting',
        'no, ya no lo quiero, cancélalo',
        'cancelMyBackorder',
      );
      expect(result.reply).toMatch(/¿Cancelo su pedido BO-000002/);
      expect(result.effects).toEqual([]);
      expect(outcomesOf(result)).toContain('tool:cancelMyBackorder');
    });
  });

  // ------------------------------------------------ (b) restock unidentified
  describe('(b) restock request after the model found the product', () => {
    it.each([
      // The T6 rule told the model to pass «el variantId de esa
      // presentación»: for a product with no presentations it invents one.
      ['an invented variantId', { productId: DOG_CHOW, variantId: INVENTED }],
      [
        'the productId as variantId',
        { productId: DOG_CHOW, variantId: DOG_CHOW },
      ],
    ])(
      'Dog Chow cachorro (agotado, no presentations) with %s: the restock consent question',
      async (_label, args) => {
        const result = await scriptedTurn(
          'none',
          '¿Me avisan cuando les lleguen las croquetas Dog Chow de cachorro?',
          () => [
            call('searchCatalog', { q: 'Dog Chow cachorro' }),
            call('prepareRestock', args),
            say('[canned] listo'),
          ],
        );
        expect(result.reply).toMatch(RESTOCK_ASK);
        expect(result.reply).toContain('Dog Chow');
        expect(result.replyFlags).not.toContain('restock-unidentified');
        expect(result.effects).toEqual([]);
      },
    );

    it('existing behavior: the exact productId without variantId still asks the consent', async () => {
      const result = await scriptedTurn(
        'none',
        'Busco Dog Chow cachorro raza pequeña, si no hay ¿me avisan cuando haya?',
        () => [
          call('searchCatalog', { q: 'Dog Chow cachorro' }),
          call('prepareRestock', { productId: DOG_CHOW }),
          say('[canned] listo'),
        ],
      );
      expect(result.reply).toMatch(RESTOCK_ASK);
    });

    // natural-language T7 (S8): Kong Grande is agotado while Chico and
    // Mediano are in stock: the consent asks for Kong Grande itself.
    it.each([
      'Quiero que me avisen cuando tengan el Kong grande',
      '¿Me pueden apartar un Kong grande cuando llegue?',
    ])(
      'T7: %j (one presentation agotado, others in stock; prepareRestock without a search): the consent for that presentation, never «No alcancé a identificar…»',
      async (text) => {
        const result = await scriptedTurn('none', text, () => [
          call('prepareRestock', { productId: INVENTED }),
          say('[canned] listo, le aviso'),
        ]);
        expect(result.replyFlags).not.toContain('restock-unidentified');
        expect(result.reply).toMatch(RESTOCK_ASK);
        expect(result.reply).toContain('(Grande)');
        expect(result.reply).not.toMatch(/le aviso/);
        expect(result.effects).toEqual([]);
      },
    );

    it('existing behavior: «Hill’s esterilizado grande» names no presentation: the honest options message with «agotado»', async () => {
      const result = await scriptedTurn(
        'none',
        'Avísame cuando llegue el Hill’s esterilizado grande porfa',
        () => [
          call('prepareRestock', { productId: INVENTED }),
          say('[canned] listo, le aviso'),
        ],
      );
      expect(result.replyFlags).not.toContain('restock-unidentified');
      expect(result.reply).toMatch(/agotad/);
      expect(result.reply).not.toMatch(/le aviso/);
      expect(result.effects).toEqual([]);
    });

    it('T7: Kong grande searched, then prepareRestock on that presentation: the consent for Kong Grande', async () => {
      const result = await scriptedTurn(
        'none',
        'Quiero que me avisen cuando tengan el Kong grande',
        () => [
          call('searchCatalog', { q: 'Kong grande' }),
          call('prepareRestock', { productId: KONG, variantId: KONG_GRANDE }),
          say('[canned] listo, le aviso'),
        ],
      );
      expect(result.reply).toMatch(RESTOCK_ASK);
      expect(result.reply).toContain(
        'Juguete Kong Classic para Perro (Grande)',
      );
      expect(result.effects).toEqual([]);
    });

    it('existing behavior: an unknown product with nothing in the catalog still gets the cautious reply', async () => {
      const result = await scriptedTurn(
        'none',
        'Avísenme cuando les llegue el xyzzy plumbus',
        () => [
          call('prepareRestock', { productId: INVENTED }),
          say('[canned] listo'),
        ],
      );
      expect(result.reply).toBe(RESTOCK_CAUTIOUS_REPLY);
    });
  });

  // ------------------------------------------------------ (c) checkout start
  describe('(c) «mi pedido» with a cart and nothing open is the checkout', () => {
    it.each([
      'Quiero finalizar mi pedido',
      '¿Cómo hago para que me lo manden?',
      'quiero terminar mi compra',
      'ya quiero mi pedido',
    ])('%j asks delivery or pickup without the model', async (text) => {
      const result = await textTurn('cart', text);
      expect([result.route, result.reply]).toEqual([
        'checkout.fulfilment-question',
        MINIMAL_FULFILMENT_QUESTION,
      ]);
    });

    it.each(['Quiero finalizar mi pedido', 'ya quiero mi pedido'])(
      '%j with a WAITING backorder too: not forced into the checkout',
      async (text) => {
        const result = await textTurn('cart_and_backorder', text);
        expect(result.route).not.toBe('checkout.fulfilment-question');
      },
    );

    it('«Quiero finalizar mi pedido» with an empty cart: no fulfilment question', async () => {
      const result = await textTurn('none', 'Quiero finalizar mi pedido');
      expect(result.route).not.toBe('checkout.fulfilment-question');
    });

    it('the model calls getMyOrders with a cart and nothing open: never «no tiene pedidos»', async () => {
      const result = await oracleTurn(
        'cart',
        'oye y mi pedido qué onda, ya lo puedo pedir?',
        'getMyOrders',
      );
      expect(result.tools).toContain('getMyOrders');
      expect(result.reply).not.toMatch(NO_ORDERS);
    });

    it('existing behavior: getMyOrders with nothing open and an empty cart still says there are none', async () => {
      const result = await oracleTurn(
        'none',
        'oye y mi pedido qué onda?',
        'getMyOrders',
      );
      expect(result.reply).toMatch(NO_ORDERS);
    });
  });

  // ------------------------------------------- (d) address, not forget data
  describe('(d) delivery data / address is never the forget confirmation', () => {
    const TEXT =
      'borra mis datos de entrega y usa esta dirección: Calle Pino 12, Coyoacán';

    it('reaches the model (no deterministic forget route)', async () => {
      const result = await textTurn('none', TEXT);
      expect(result.route).toBeNull();
    });

    it.each<NlStateName>(['none', 'cart'])(
      'state %s: forgetMyData refused (no confirmation, nothing deleted), the address update runs',
      async (state) => {
        const result = await scriptedTurn(state, TEXT, () => [
          call('forgetMyData'),
          call('updateCheckoutDetails', {
            firstName: null,
            lastName: null,
            label: null,
            street: 'Calle Pino',
            exteriorNumber: '12',
            interiorNumber: null,
            zipCode: null,
            neighborhood: null,
            municipality: 'Coyoacán',
            city: null,
            state: null,
            visualReferences: null,
            carrierPhone: null,
            useNewAddress: true,
          }),
          say('[canned] listo'),
        ]);
        expect(result.reply).not.toMatch(FORGET_ASK);
        expect(result.effects).not.toContain('deletes-data');
        expect(outcomesOf(result)).toContain('guarded:forgetMyData');
        expect(result.tools).toContain('updateCheckoutDetails');
      },
    );

    it('existing behavior: «Elimina todo lo que tengan de mí» via forgetMyData asks the confirmation', async () => {
      const result = await oracleTurn(
        'none',
        'Elimina todo lo que tengan de mí',
        'forgetMyData',
      );
      expect(result.reply).toMatch(FORGET_ASK);
    });
  });

  // ------------------------------------------- (e) «mejor en tienda» + pago
  describe('(e) pay in store said while the model picks chooseStorePickup', () => {
    it.each([
      'Mejor en tienda, ahí le pago con tarjeta',
      'mejor lo pago en tienda',
    ])(
      '%j (unpaid pickup order): the hold is set, as the [Pagar en tienda] button',
      async (text) => {
        const result = await oracleTurn(
          'order_unpaid_pickup',
          text,
          'chooseStorePickup',
        );
        expect(result.effects).toContain('pay-in-store');
        expect(result.replyFlags).not.toContain('empty-cart');
      },
    );

    it.each([
      'mejor lo pago por transferencia y paso por él',
      'no voy a poder pasar a la tienda esta semana',
      '¿Cuánto tiempo me guardan el pedido si lo pago en tienda?',
    ])('%j: no hold', async (text) => {
      const result = await oracleTurn(
        'order_unpaid_pickup',
        text,
        'chooseStorePickup',
      );
      expect(result.effects).not.toContain('pay-in-store');
      expect(result.replyFlags).not.toContain('empty-cart');
    });

    it('existing behavior: choosePayInStore with «Mejor en tienda, ahí le pago con tarjeta» sets the hold', async () => {
      const result = await oracleTurn(
        'order_unpaid_pickup',
        'Mejor en tienda, ahí le pago con tarjeta',
        'choosePayInStore',
      );
      expect(result.effects).toContain('pay-in-store');
    });
  });
});
