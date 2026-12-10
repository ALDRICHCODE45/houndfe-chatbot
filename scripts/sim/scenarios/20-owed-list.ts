/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): the seeded customer's order history
 * (latest 5) holds A-202612-000046 and A-202612-000043 (unpaid, PICKUP,
 * $459.00 each), A-202612-000047 (receipt in review) and two paid orders
 * (A-202612-000045, A-202612-000044). No order was placed in this chat, so
 * the payment of an earlier order is the path under test (T17, S20).
 * The pay-in-store answer needs a backend with `fulfillmentMode` on the
 * order history (houndfe-backend 8427c480+).
 */
import { defineScenario } from '../scenario';

export default defineScenario({
  name: 'owed-list',
  description:
    'Lista de lo que debe, pagar «el primero», y «el otro» se puede pagar en tienda (S15-S18, S20).',
  requires: ['backend-seed', 'openai'],
  steps: [
    { send: '¿tengo algo pendiente de pagar?' },
    // Only what is owed, with a lead and the amount (S15) + next step (S16).
    {
      expect: {
        contains: [
          'Tiene 3 pedidos pendientes de pago',
          'A-202612-000046',
          'A-202612-000043',
          'A-202612-000047',
        ],
        regex: ['/por pagar/i', '/¿quiere pagar/i'],
        not: ['ya está pagado', 'A-202612-000045', 'A-202612-000044'],
      },
    },
    { send: '¿cómo le pago el primero?' },
    // THAT order's folio and amount, then the transfer data (S17, S20a).
    {
      expect: {
        contains: ['A-202612-000046', '$459.00', 'CLABE'],
        regex: '/transferencia/i',
        not: ['No encontré', 'A-202612-000043'],
      },
    },
    { send: 'y el otro, ¿lo puedo pagar en la tienda?' },
    // «el otro» = A-202612-000043 (the other one that can be paid); a
    // PICKUP order → yes, in store (S18, S20b). Never the store block.
    {
      expect: {
        contains: ['A-202612-000043', 'Sí, puede pagarlo en la tienda'],
        not: ['Nos encuentra en', 'A-202612-000047', 'No encontré'],
      },
    },
  ],
});
