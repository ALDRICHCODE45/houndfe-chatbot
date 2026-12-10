/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), the sale-cancel backend (:3013),
 * its staff CLI with cancel-sale and CHATBOT_API_CANCEL_V2=true (else
 * SKIPPED). natural-language T19e (S23; T19b notice, first sim coverage).
 *
 * A FRESH customer places an unpaid pickup order → staff cancel-sale from
 * the POS → sale.canceled_by_staff → «El equipo canceló su pedido *A-…*.»
 * → the order left the history. The branch's cancel mode is not touched.
 *
 * Seed state it changes (each run): one new backend Customer and one
 * CANCELED sale (stock returns). Mariana is untouched.
 */
import { approvalSkip, staff } from '../lib/sale-cancel-approval';
import {
  PLACE_PICKUP_ORDER,
  historyOrder,
  placedFolio,
} from '../lib/sale-cancel';
import { defineScenario, type RunContext } from '../scenario';

let folio = '';

export default defineScenario({
  name: 'cancel-by-staff',
  description:
    'El personal cancela desde el POS un pedido del bot y el cliente recibe el aviso (T19b/T19e, S23).',
  requires: ['backend-seed', 'openai'],
  skipIf: approvalSkip(['cancel-sale']),
  customer: { fresh: true, name: 'Carla Prueba' },
  steps: [
    ...PLACE_PICKUP_ORDER,
    {
      run: {
        label: 'staff cancel-sale (POS)',
        fn: async ({ waId, events }: RunContext) => {
          folio = placedFolio(events(), waId);
          const out = await staff(['cancel-sale', folio]);
          return `staff: ${out
            .replace(/\d{7,}/g, '…')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 240)}`;
        },
      },
    },
    {
      wait: {
        pattern: '/El equipo canceló/',
        timeoutMs: 90_000,
      },
    },
    {
      expect: {
        regex: '/El equipo canceló (su|tu) pedido \\*A-\\d{6}-\\d{6}\\*\\./',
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
