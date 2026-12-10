/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), the sale-cancel T2 backend (:3013),
 * its staff CLI with set-cancel-mode / remind-cancellation and
 * CHATBOT_API_CANCEL_V2=true (else SKIPPED). natural-language T19e (S23).
 *
 * A FRESH customer's paid order → ALWAYS_APPROVAL → cancel request in review
 * → staff remind-cancellation (the backend sweep emits
 * sale.cancel_still_pending within ~30 s) → «Su solicitud de cancelación del
 * pedido *A-…* sigue en revisión; le aviso en cuanto el equipo responda.» →
 * cleanup: «ya no quiero cancelarlo» withdraws it. Teardown: the previous
 * cancel mode is restored.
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
  staffOnRequest,
  stillActive,
} from '../lib/sale-cancel-approval';
import { defineScenario } from '../scenario';

const state = newApprovalState();

export default defineScenario({
  name: 'cancel-approval-remind',
  description:
    'Sucursal con aprobación: tras el recordatorio el bot avisa que la solicitud sigue en revisión (T19e/S23).',
  requires: ['backend-seed', 'openai'],
  skipIf: approvalSkip(['set-cancel-mode', 'remind-cancellation']),
  customer: { fresh: true, name: 'Carla Prueba' },
  steps: [
    ...placePaidPickupOrder(state),
    ...requestCancelInReview(state),
    staffOnRequest(state, 'staff remind-cancellation', (folio) => [
      'remind-cancellation',
      folio,
    ]),
    {
      wait: {
        pattern: '/sigue en revisión/',
        timeoutMs: 120_000,
      },
    },
    {
      expect: {
        regex:
          '/(Su|Tu) solicitud de cancelación del pedido \\*A-\\d{6}-\\d{6}\\* sigue en revisión; (le|te) aviso en cuanto el equipo responda\\./',
      },
    },
    { send: 'ya no quiero cancelarlo' },
    { expect: { regex: '/Listo, retiré (su|tu) solicitud/' } },
    stillActive(state),
  ],
  teardown: restoreCancelMode(state),
});
