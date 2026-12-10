/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), the sale-cancel T2 backend (:3013),
 * its staff CLI with set-cancel-mode / reject-cancellation and
 * CHATBOT_API_CANCEL_V2=true (else SKIPPED). natural-language T19e (S23).
 *
 * A FRESH customer's paid order → ALWAYS_APPROVAL → cancel request in review
 * → staff reject-cancellation with a customer reason → sale.cancel_rejected
 * → «El equipo no aprobó la cancelación de su pedido *A-…*: Su pedido ya
 * salió con el repartidor. Su pedido sigue en curso.» (the staff reason
 * verbatim) → the backend still lists the order, cancellable, no open
 * request. Teardown: the previous cancel mode is restored.
 *
 * Seed state it changes (each run): one new backend Customer, one confirmed
 * TRANSFER payment, one resolved (rejected) CANCELLATION request; the sale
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
const REASON = 'Su pedido ya salió con el repartidor.';

export default defineScenario({
  name: 'cancel-approval-reject',
  description:
    'Sucursal con aprobación: el equipo rechaza la cancelación con un motivo para el cliente; el pedido sigue (T19e/S23).',
  requires: ['backend-seed', 'openai'],
  skipIf: approvalSkip(['set-cancel-mode', 'reject-cancellation']),
  customer: { fresh: true, name: 'Carla Prueba' },
  steps: [
    ...placePaidPickupOrder(state),
    ...requestCancelInReview(state),
    staffOnRequest(state, 'staff reject-cancellation', (folio) => [
      'reject-cancellation',
      folio,
      REASON,
    ]),
    {
      wait: {
        pattern: '/no aprobó la cancelación/',
        timeoutMs: 90_000,
      },
    },
    {
      expect: {
        regex:
          '/El equipo no aprobó la cancelación de (su|tu) pedido \\*A-\\d{6}-\\d{6}\\*: Su pedido ya salió con el repartidor\\. (Su|Tu) pedido sigue en curso\\./',
      },
    },
    stillActive(state),
  ],
  teardown: restoreCancelMode(state),
});
