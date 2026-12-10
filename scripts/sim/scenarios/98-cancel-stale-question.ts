/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), a backend with the sale-cancel T1
 * (houndfe-backend feat/bot-sale-cancel 855ee09d+, :3013) and
 * CHATBOT_API_CANCEL_V2=true in the shell. natural-language T19c (S23,
 * verify B1).
 *
 * The «¿Cancelo su pedido *A-…*?» question never outlives the turn that
 * asked it. A FRESH customer places its own unpaid pickup order, then:
 *  1. «cancela mi pedido» → the question → a tap of an OLDER button of
 *     another flow ([Terminar mi compra]) → «sí» → nothing cancelled; the
 *     backend still lists the order (cancellable);
 *  2. the question again → «vacía mi carrito» (the cart route answers:
 *     «Su carrito ya está vacío.») → «sí» → nothing cancelled; still listed;
 *  3. cleanup + «still works»: the question again → typed «sí» → «Listo,
 *     cancelé…» → the order left the backend history (stock returns).
 *
 * Seed state it changes (each run): one new backend Customer (createIfAbsent,
 * no address) and one CANCELED sale of that customer. Mariana is untouched.
 */
import {
  PLACE_PICKUP_ORDER,
  historyOrder,
  placedFolio,
} from '../lib/sale-cancel';
import { defineScenario, type RunContext, type Step } from '../scenario';

let folio = '';

const QUESTION =
  '/¿Cancelo (su|tu) pedido \\*A-\\d{6}-\\d{6}\\* \\(\\$459\\.00\\)\\?/';
const NOT_CANCELLED = ['Listo, cancelé', 'ya está cancelado'];

const stillListed = (label: string): Step => ({
  run: {
    label,
    fn: async ({ waId }: RunContext) => {
      const row = await historyOrder(waId, folio);
      if (row === null) throw new Error(`${folio} disappeared (cancelled)`);
      if (row.cancellable !== true)
        throw new Error(
          `${folio} cancellable=${String(row.cancellable)} (${String(row.cancelBlockReason)})`,
        );
      return `${folio} still listed, cancellable`;
    },
  },
});

export default defineScenario({
  name: 'cancel-stale-question',
  description:
    'La pregunta «¿Cancelo su pedido?» no sobrevive a otro botón ni a otra ruta: un «sí» después no cancela (T19c/S23).',
  requires: ['backend-seed', 'openai'],
  customer: { fresh: true, name: 'Carla Prueba' },
  steps: [
    ...PLACE_PICKUP_ORDER,
    {
      run: {
        label: 'the placed order is listed',
        fn: ({ waId, events }: RunContext) => {
          folio = placedFolio(events(), waId);
          return Promise.resolve(folio);
        },
      },
    },
    // 1. Another (older) button spends the question.
    { send: 'cancela mi pedido' },
    { expect: { regex: QUESTION, buttons: ['Sí, cancelar', 'No'] } },
    { tap: 'Terminar mi compra' },
    { expect: { not: NOT_CANCELLED } },
    { send: 'sí' },
    { expect: { not: NOT_CANCELLED } },
    stillListed('backend: after another tap + «sí» the order is still open'),
    // 2. An earlier route (cart) answering spends the question.
    { send: 'cancela mi pedido' },
    { expect: { regex: QUESTION, buttons: ['Sí, cancelar', 'No'] } },
    { send: 'vacía mi carrito' },
    { expect: { contains: 'carrito ya está vacío', not: NOT_CANCELLED } },
    { send: 'sí' },
    { expect: { not: NOT_CANCELLED } },
    stillListed('backend: after the cart route + «sí» the order is still open'),
    // 3. The question answered right away still cancels (and cleans up).
    { send: 'cancela mi pedido' },
    { expect: { regex: QUESTION, buttons: ['Sí, cancelar', 'No'] } },
    { send: 'sí' },
    {
      expect: {
        regex: '/Listo, cancelé (su|tu) pedido \\*A-\\d{6}-\\d{6}\\*\\./',
        not: ['No pude'],
      },
    },
    {
      run: {
        label: 'backend: the cancelled order left the history',
        fn: async ({ waId }: RunContext) => {
          const row = await historyOrder(waId, folio);
          if (row !== null) throw new Error(`${folio} is still listed`);
          return `${folio} no longer listed (CANCELED)`;
        },
      },
    },
  ],
});
