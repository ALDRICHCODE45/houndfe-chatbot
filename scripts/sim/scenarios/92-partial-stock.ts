/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): the seed catalog and branch.
 *
 * natural-language T21 (S24c): «quiero 7» (after the product was shown) of the seed «Arnés Reflejante
 * Ajustable (sim)» Grande (5 in stock) → «Solo tengo 5 de «…». ¿Le agrego
 * las 5?» with [Sí, agregar 5] [No, gracias] → tap → 5 in the cart.
 *
 * No backorder of the missing 2: a backorder needs a RESTOCK decision for
 * an out-of-stock presentation (the backend answers STOCK_AVAILABLE_NOW
 * while there is stock), so only the available offer is made.
 *
 * FRESH customer: only the chatbot conversation state of a new number
 * changes (the cart reserves no stock).
 */
import { defineScenario } from '../scenario';

export default defineScenario({
  name: 'partial-stock',
  description:
    'Pide más de lo que hay: ofrece lo disponible con botones (S24c).',
  requires: ['backend-seed', 'openai'],
  customer: { fresh: true },
  steps: [
    { send: '¿tienen el arnés reflejante ajustable?' },
    { expect: { contains: 'Arnés Reflejante Ajustable (sim)' } },
    { send: 'quiero 7 del reflejante en talla grande' },
    {
      expect: {
        regex:
          '/Solo tengo 5 de «Arnés Reflejante Ajustable \\(sim\\) — Grande»\\. ¿(Le|Te) agrego las 5\\?/',
        buttons: ['stock_partial:yes', 'Sí, agregar 5', 'No, gracias'],
        not: ['No hay existencias suficientes'],
      },
    },
    { tap: 'Sí, agregar 5' },
    {
      expect: {
        contains: ['Arnés Reflejante Ajustable (sim)', 'Grande', '5 ×'],
        not: ['No hay existencias suficientes'],
      },
    },
  ],
});
