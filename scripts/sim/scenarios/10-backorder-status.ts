/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): the seeded customer
 * (SIM_CUSTOMER_WA_ID) has a WAITING backorder of «[PRUEBA] Alimento para
 * Peces Tropicales 100 g» (live steps 6 and 8, S12/S14).
 */
import { defineScenario } from '../scenario';

export default defineScenario({
  name: 'backorder-status',
  description:
    'Estado del pedido apartado de los peces y la pregunta de seguimiento por sus productos (S12, S14).',
  requires: ['backend-seed', 'openai'],
  steps: [
    { send: '¿cómo va lo de los peces?' },
    // Only the matching order, with its detail (S11, S12).
    { expect: { regex: ['/BO-\\d+/', '/peces/i'], not: '/A-\\d{6}-\\d+/' } },
    { send: '¿qué productos son de ese pedido?' },
    // Short and focused (S14): «Son 3 × [PRUEBA] Alimento para Peces… $267.00 en total.»
    { expect: { regex: ['/\\d+\\s*×/', '/peces/i'], not: 'sigue en espera' } },
  ],
});
