/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1, houndfe-backend `pnpm
 * seed:chatbot-sim`): the seeded customer (SIM_CUSTOMER_WA_ID, Mariana) has
 * BO-000011 WAITING (3 × «Alimento Húmedo Gato Salmón 12 latas (sim)»,
 * $399.00 each) and BO-000010 RESERVED (2 × «Arena Aglomerante Lavanda
 * 10 kg (sim)»). Live steps 6 and 8 (S11, S12, S14) on the seed's data
 * (T17, S20c).
 */
import { defineScenario } from '../scenario';

export default defineScenario({
  name: 'backorder-status',
  description:
    'Estado de un pedido apartado (en espera), su detalle y el apartado que ya llegó (S11, S12, S14, S16).',
  requires: ['backend-seed', 'openai'],
  steps: [
    { send: '¿cómo va lo del alimento húmedo de gato?' },
    // Only the matching backorder, with its detail (S11, S12).
    {
      expect: {
        contains: ['BO-000011', 'Alimento Húmedo Gato Salmón'],
        regex: '/en espera|llega/i',
        not: ['/A-\\d{6}-\\d+/', 'BO-000010', 'Arena'],
      },
    },
    { send: '¿qué productos son de ese pedido?' },
    // Short and focused (S14): «Son 3 × Alimento Húmedo… $1,197.00 en total.»
    {
      expect: {
        regex: ['/3\\s*×/', '/salm[oó]n/i'],
        contains: '$1,197.00',
        not: 'sigue en espera',
      },
    },
    { send: '¿y la arena ya llegó?' },
    // The RESERVED one, not the WAITING one (S11, S16); any amount is the
    // real one (2 × $219.00 = $438.00), never one the model made up (S2).
    {
      expect: {
        contains: ['BO-000010', 'Arena Aglomerante Lavanda'],
        regex: '/lleg/i',
        not: ['BO-000011', '/\\$(?!219\\.00|438\\.00)\\d/'],
      },
    },
  ],
});
