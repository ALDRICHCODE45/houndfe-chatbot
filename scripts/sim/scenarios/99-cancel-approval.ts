/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), a backend with the sale-cancel T2
 * (:3013), its staff CLI with set-cancel-mode / approve-cancellation
 * (`pnpm chatbot-sim:staff`, run from the houndfe-backend checkout, never
 * edited) and CHATBOT_API_CANCEL_V2=true in the shell (else SKIPPED).
 * natural-language T19e (S23).
 *
 * A FRESH customer places a pickup order and pays it (receipt confirmed by
 * the staff) → the branch goes to ALWAYS_APPROVAL → «cancela mi pedido» →
 * «¿Cancelo…? Le reembolsamos hasta $459.00.» → [Sí, cancelar] → T19f the
 * refund account (synthetic CLABE, masked read-back, [Sí, es correcta]) → «Su
 * solicitud de cancelación del pedido *A-…* quedó en revisión con el equipo
 * (folio S-…); le aviso por aquí. Si la aprueban, le reembolsamos $…» → the
 * status says it is in review → a second «cancela mi pedido» says «ya está
 * en revisión» (no second request) → staff approve-cancellation →
 * sale.cancel_approved → «El equipo aprobó la cancelación de su pedido
 * *A-…*. El equipo le reembolsa $…; le aviso cuando quede.» → the order
 * left the history. Teardown: the previous cancel mode is restored.
 *
 * Seed state it changes (each run): one new backend Customer, one confirmed
 * TRANSFER payment, one resolved CANCELLATION request, one CANCELED sale
 * with a PENDING refund. Mariana is untouched.
 */
import {
  approvalSkip,
  newApprovalState,
  placePaidPickupOrder,
  requestCancelInReview,
  restoreCancelMode,
  staffOnRequest,
} from '../lib/sale-cancel-approval';
import { historyOrder } from '../lib/sale-cancel';
import { defineScenario, type RunContext } from '../scenario';

const state = newApprovalState();

export default defineScenario({
  name: 'cancel-approval',
  description:
    'Sucursal con aprobación: el cliente pide cancelar un pedido pagado, queda en revisión y el equipo lo aprueba (T19e/S23).',
  requires: ['backend-seed', 'openai'],
  skipIf: approvalSkip(['set-cancel-mode', 'approve-cancellation']),
  customer: { fresh: true, name: 'Carla Prueba' },
  steps: [
    ...placePaidPickupOrder(state),
    ...requestCancelInReview(state),
    { send: '¿cómo va mi pedido?' },
    { expect: { regex: '/en revisión/' } },
    { send: 'cancela mi pedido' },
    {
      expect: {
        regex:
          '/(Su|Tu) solicitud de cancelación del pedido \\*A-\\d{6}-\\d{6}\\* ya está en revisión con el equipo; (le|te) aviso por aquí\\./',
        not: '/¿Cancelo/',
      },
    },
    staffOnRequest(state, 'staff approve-cancellation', (folio) => [
      'approve-cancellation',
      folio,
    ]),
    {
      wait: {
        pattern: '/aprobó la cancelación/',
        timeoutMs: 90_000,
      },
    },
    {
      expect: {
        regex:
          '/El equipo aprobó la cancelación de (su|tu) pedido \\*A-\\d{6}-\\d{6}\\*\\. El equipo (le|te) reembolsa \\$[\\d,]+\\.\\d{2}(?: \\(se descontó[^)]*\\))? a la cuenta terminación 1234; (le|te) aviso cuando quede\\./',
      },
    },
    {
      run: {
        label: 'backend: the cancelled order left the history',
        fn: async ({ waId }: RunContext) => {
          const row = await historyOrder(waId, state.folio);
          if (row !== null) throw new Error(`${state.folio} is still listed`);
          return `${state.folio} no longer listed (CANCELED)`;
        },
      },
    },
  ],
  teardown: restoreCancelMode(state),
});
