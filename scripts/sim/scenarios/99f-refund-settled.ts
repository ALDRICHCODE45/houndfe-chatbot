/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), the sale-cancel T3/T4 backend
 * (:3013), its staff CLI with confirm-receipt / settle-refund and
 * CHATBOT_API_CANCEL_V2=true (else SKIPPED). natural-language T19f/T19i.
 *
 * A FRESH customer's paid order is cancelled to the bank: [Sí, cancelar] →
 * «¿Cómo prefiere su reembolso de $459.00?» → [Transferencia] → the CLABE
 * (synthetic, masked read-back) → «… El equipo le reembolsa $459.00 a la
 * cuenta terminación 1234; le aviso cuando quede.» → staff `settle-refund
 * <folio>` (the whole refund, bank_transfer) → feed refund.settled → «Listo,
 * el equipo ya le reembolsó $459.00 de su pedido *A-…* a la cuenta
 * terminación 1234.»
 *
 * Seed state it changes (each run): one new backend Customer, one confirmed
 * TRANSFER payment, one CANCELED sale with a SETTLED bank refund. Branch
 * settings untouched; Mariana untouched.
 */
import {
  PAID_QUESTION,
  approvalSkip,
  giveRefundAccount,
  newApprovalState,
  placePaidPickupOrder,
  staff,
} from '../lib/sale-cancel-approval';
import { defineScenario } from '../scenario';

const state = newApprovalState();

export default defineScenario({
  name: 'refund-settled',
  description:
    'Cancelación pagada a transferencia; el personal liquida el reembolso y el bot avisa (refund.settled, T19f/T19i).',
  requires: ['backend-seed', 'openai'],
  skipIf: approvalSkip(['confirm-receipt', 'settle-refund']),
  customer: { fresh: true, name: 'Carla Prueba' },
  steps: [
    ...placePaidPickupOrder(state),
    { send: 'oye, siempre no, cancela mi pedido por favor' },
    { expect: { regex: PAID_QUESTION, buttons: ['Sí, cancelar', 'No'] } },
    { tap: 'Sí, cancelar' },
    ...giveRefundAccount(),
    {
      expect: {
        regex:
          '/Listo, cancelé (su|tu) pedido \\*A-\\d{6}-\\d{6}\\*\\. El equipo (le|te) reembolsa \\$459\\.00 a la cuenta terminación 1234; (le|te) aviso cuando quede\\./',
      },
    },
    {
      run: {
        label: 'staff settle-refund <folio>',
        fn: async () => {
          const out = await staff([
            'settle-refund',
            state.folio,
            '--reference',
            'SPEI SIM 0001',
          ]);
          return `staff: ${out
            .replace(/\d{7,}/g, '…')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 240)}`;
        },
      },
    },
    { wait: { pattern: '/ya (le|te) reembolsó/', timeoutMs: 120_000 } },
    {
      expect: {
        regex:
          '/Listo, el equipo ya (le|te) reembolsó \\$459\\.00 de (su|tu) pedido \\*A-\\d{6}-\\d{6}\\* a la cuenta terminación 1234\\./',
      },
    },
  ],
});
