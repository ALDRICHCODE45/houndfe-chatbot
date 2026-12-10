import { Logger } from '@nestjs/common';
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
 * natural-language T16 (S17, S18): the backend order history now says how
 * each order is received (`fulfillmentMode`: DELIVERY | PICKUP | null). An
 * earlier order — not this chat's placed order, without a shipping address
 * — used to be «unknown» and the bot asked; with the field it answers for
 * THAT order. A DELIVERY order may have no address and is still delivery.
 *
 * Limitation (reported): the pay-in-store hold path (PATCH payment-intent,
 * [Sí, pagar en tienda]) supports only this chat's placed order, so an
 * earlier PICKUP order gets the informational yes, never a hold or buttons.
 */
const llm = { model: 'gpt-4.1-mini', maxSteps: 4, historyTurns: 12 };

const OWED: NlBeforeOracle = { tool: 'getMyOrders', input: { kind: 'unpaid' } };
const STORE: NlBeforeOracle = { tool: 'getStoreInfo', input: {} };
const BANK = '*Banco:* BBVA';
const STORE_BLOCK = /Sucursal Centro|Insurgentes|09:00/;
const INFO_USTED =
  'Sí, puede pagarlo en la tienda al recogerlo. Su pedido *A-202612-000003* ($2,318.00) es para recoger en tienda; lo paga en caja cuando pase por él.';
const INFO_TU =
  'Sí, puedes pagarlo en la tienda al recogerlo. Tu pedido *A-202612-000003* ($2,318.00) es para recoger en tienda; lo pagas en caja cuando pases por él.';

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

describe('natural-language T16 (S18): fulfillmentMode answers for an earlier order', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it.each([
    ['ese de 2318 lo pago allá?', INFO_USTED],
    ['el de las croquetas ¿se puede pagar en tienda?', INFO_USTED],
    ['oye, y el de las croquetas ¿lo puedo pagar en la tienda?', INFO_TU],
    // A statement cannot set the hold for an earlier order: same answer.
    ['el de las croquetas lo pago en tienda', INFO_USTED],
  ])(
    'PICKUP (earlier order): «%s» → the informational yes, no buttons, no hold',
    async (text, expected) => {
      const { results } = await conversation('owed_two_mode_pickup', [
        ['¿tengo algo pendiente de pagar?', OWED],
        [text, STORE],
      ]);
      expect(results[1].route).toBe('order.pay-in-store');
      expect(results[1].reply).toBe(expected);
      expect(results[1].buttons ?? []).toEqual([]);
      expect(results[1].effects).toEqual([]);
      expect(results[1].reply).not.toMatch(STORE_BLOCK);
    },
  );

  it.each([
    'ese de 2318 lo pago allá?',
    'el de las croquetas ¿se puede pagar en tienda?',
  ])(
    'DELIVERY with shippingAddress null: «%s» → transfer for A-202612-000003 (never pickup / unknown)',
    async (text) => {
      const { results } = await conversation('owed_two_mode_delivery', [
        ['¿tengo algo pendiente de pagar?', OWED],
        [text, STORE],
      ]);
      const answer = results[1];
      expect(answer.route).toBe('order.pay-in-store');
      expect(
        answer.reply.startsWith(
          'Ese pedido (*A-202612-000003*) es con envío a domicilio, así que se paga por transferencia ($2,318.00):\n\n',
        ),
      ).toBe(true);
      expect(answer.reply).toContain(BANK);
      expect(answer.effects).toEqual([]);
    },
  );

  it('existing behavior: without the field the same order is unknown and the bot asks', async () => {
    const { results } = await conversation('owed_two_unknown', [
      ['¿tengo algo pendiente de pagar?', OWED],
      ['el de las croquetas ¿se puede pagar en tienda?', STORE],
    ]);
    expect(results[1].reply).toMatch(/^No alcanzo a ver si su pedido/);
  });
});
