/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): the seeded customer has two unpaid
 * orders (one delivery, one pickup) plus paid ones (live steps 10-12,
 * S15-S18). Amounts follow the seed; the expectations do not pin them.
 */
import { defineScenario } from '../scenario';

export default defineScenario({
  name: 'owed-list',
  description:
    'Lista de lo que debe, siguiente paso, y «el otro» se puede pagar en tienda (S15-S18).',
  requires: ['backend-seed', 'openai'],
  steps: [
    { send: '¿tengo algo pendiente de pagar?' },
    // Only unpaid orders, with a lead and the amount owed (S15) + next step (S16).
    {
      expect: {
        regex: ['/pendientes? de pago/i', '/por pagar/i', '/¿quiere pagar/i'],
        not: 'ya está pagado',
      },
    },
    { send: '¿cómo le pago el primero?' },
    { expect: { regex: '/transferencia|tienda/i' } },
    { send: 'y el otro, ¿lo puedo pagar en la tienda?' },
    // About THAT order, never the generic store info (S18).
    { expect: { regex: '/tienda|transferencia/i', not: 'Nos encuentra en' } },
  ],
});
