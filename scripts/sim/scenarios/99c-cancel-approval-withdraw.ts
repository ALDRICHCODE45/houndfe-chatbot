/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), the sale-cancel T2 backend (:3013),
 * its staff CLI with set-cancel-mode and CHATBOT_API_CANCEL_V2=true (else
 * SKIPPED). natural-language T19e (S23).
 *
 * A FRESH customer's paid order → ALWAYS_APPROVAL → cancel request in review
 * → «ya no quiero cancelarlo» → «Listo, retiré su solicitud; su pedido
 * *A-…* sigue en curso.» (POST /chatbot-api/requests/:id/cancel
 * CUSTOMER_WITHDREW) → the backend lists the order cancellable with no open
 * request. Teardown: the previous cancel mode is restored.
 *
 * Seed state it changes (each run): one new backend Customer, one confirmed
 * TRANSFER payment, one CANCELLED (withdrawn) CANCELLATION request; the sale
 * stays CONFIRMED and paid. Mariana is untouched.
 */
import {
  approvalSkip,
  newApprovalState,
  placePaidPickupOrder,
  requestCancelInReview,
  restoreCancelMode,
  stillActive,
} from '../lib/sale-cancel-approval';
import { defineScenario } from '../scenario';

const state = newApprovalState();

export default defineScenario({
  name: 'cancel-approval-withdraw',
  description:
    'Sucursal con aprobación: el cliente se arrepiente («ya no quiero cancelarlo») y el bot retira la solicitud (T19e/S23).',
  requires: ['backend-seed', 'openai'],
  skipIf: approvalSkip(['set-cancel-mode']),
  customer: { fresh: true, name: 'Carla Prueba' },
  steps: [
    ...placePaidPickupOrder(state),
    ...requestCancelInReview(state),
    { send: 'ya no quiero cancelarlo, mejor sí lo quiero' },
    {
      expect: {
        regex:
          '/Listo, retiré (su|tu) solicitud; (su|tu) pedido \\*A-\\d{6}-\\d{6}\\* sigue en curso\\./',
      },
    },
    stillActive(state),
  ],
  teardown: restoreCancelMode(state),
});
