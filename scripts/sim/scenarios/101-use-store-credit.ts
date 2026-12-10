/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), the sale-cancel T4 backend (:3013),
 * its staff CLI (confirm-receipt) and CHATBOT_API_CANCEL_V2=true (else
 * SKIPPED). natural-language T19i (S23; owner L41: store credit usable in
 * bot orders, the bot offers it at checkout).
 *
 * A FRESH customer gets $459.00 of store credit (paid order cancelled to
 * [Saldo a favor], as 100) and orders again:
 *  1. 1 bag ($459.00): [Recoger en tienda] → «Tiene $459.00 de saldo a
 *     favor. ¿Lo usamos en este pedido?» [Sí, usar saldo] [No] → the summary
 *     shows «*Saldo a favor:* -$459.00» / «*Resta por pagar: $0.00* (se paga
 *     completo…)» → ✅ → «Su pedido quedó pagado con su saldo a favor.» (no
 *     payment step) → backend: paid with a STORE_CREDIT payment, balance 0.
 *  2. That order is cancelled: paid entirely with credit → no destination
 *     question; «Le abonamos $459.00 como saldo a favor…» → balance 45900.
 *  3. 2 bags ($918.00): the offer → [Sí, usar saldo] → «-$459.00» / «Resta
 *     por pagar: $459.00» → ✅ → the payment step for the rest
 *     ([Transferencia]) → backend: paid $459.00 of $918.00, balance 0.
 *
 * Seed state it changes (each run): one new backend Customer, a cancelled
 * transfer-paid sale, a cancelled credit-paid sale, one unpaid-rest sale
 * (credit applied) left CONFIRMED. Branch settings untouched; Mariana
 * untouched.
 */
import { readableText } from '../lib/events';
import { backendHistory } from '../lib/sale-cancel';
import {
  PAID_QUESTION,
  approvalSkip,
  newApprovalState,
  placePaidPickupOrder,
} from '../lib/sale-cancel-approval';
import {
  balanceIs,
  cancelPaidToStoreCredit,
  credited,
  orderAgainToOffer,
} from '../lib/store-credit';
import { defineScenario, type RunContext, type Step } from '../scenario';

const state = newApprovalState();

/**
 * T19k sim: the folio of the newest «¡Pedido registrado!» message. A late
 * receipt-confirmed notice of the cancelled first order (known, L72) may
 * name an older folio after it, so the last folio sent is not enough.
 */
function registeredFolio(events: RunContext['events'], waId: string): string {
  const folio = events()
    .filter((event) => event.to === waId)
    .map((event) => readableText(event))
    .filter((text) => text.includes('Pedido registrado'))
    .flatMap((text) => text.match(/A-\d{6}-\d{6}/g) ?? [])
    .at(-1);
  if (folio === undefined) throw new Error('no registered order folio');
  return folio;
}

/** The newest order: paid amount and its STORE_CREDIT payment. */
function newestOrderPaid(
  label: string,
  expected: { totalCents: number; paidCents: number },
): Step {
  return {
    run: {
      label,
      fn: async ({ waId, events }: RunContext) => {
        state.folio = registeredFolio(events, waId);
        const row = (await backendHistory(waId)).find(
          (o) => o.folio === state.folio,
        );
        if (row === undefined) throw new Error(`${state.folio} not listed`);
        const credit = (row.payments ?? [])
          .filter((p) => p.method === 'STORE_CREDIT')
          .reduce((sum, p) => sum + p.amountCents, 0);
        if (
          row.totalCents !== expected.totalCents ||
          row.paidCents !== expected.paidCents ||
          credit !== expected.paidCents
        )
          throw new Error(
            `${state.folio} total ${row.totalCents} paid ${row.paidCents} store credit ${credit}`,
          );
        return `${state.folio} total ${row.totalCents}, paid ${row.paidCents} (STORE_CREDIT ${credit})`;
      },
    },
  };
}

/** The last message to the customer carries no buttons (no payment step). */
const noPaymentButtons: Step = {
  run: {
    label: 'no payment buttons after the order paid with credit',
    fn: ({ waId, events }: RunContext) => {
      const last = events()
        .filter((e) => e.to === waId)
        .at(-1);
      if ((last?.buttons ?? []).length > 0)
        throw new Error(
          `buttons: ${(last?.buttons ?? []).map((b) => b.title).join(', ')}`,
        );
      return Promise.resolve('no buttons');
    },
  },
};

export default defineScenario({
  name: 'use-store-credit',
  description:
    'Con saldo a favor el bot lo ofrece al pagar: cubierto completo (sin paso de pago), cancelación que regresa el saldo y cobertura parcial (T19i/S23).',
  requires: ['backend-seed', 'openai'],
  skipIf: approvalSkip(['confirm-receipt']),
  customer: { fresh: true, name: 'Carla Prueba' },
  steps: [
    ...placePaidPickupOrder(state),
    ...cancelPaidToStoreCredit(state),
    // 1. Fully covered.
    ...orderAgainToOffer(1, '459.00'),
    { tap: 'Sí, usar saldo' },
    {
      expect: {
        contains: '*Saldo a favor:* -$459.00',
        buttons: ['✅ Confirmar pedido'],
      },
    },
    {
      expect: {
        regex:
          '/\\*Resta por pagar: \\$0\\.00\\* \\(se paga completo con (su|tu) saldo a favor\\)/',
      },
    },
    { tap: '✅ Confirmar pedido' },
    {
      expect: {
        regex: '/(Su|Tu) pedido quedó pagado con (su|tu) saldo a favor\\./',
        not: '/¿Cómo (desea|deseas) pagar\\?/',
      },
    },
    noPaymentButtons,
    newestOrderPaid('backend: the new order is paid with store credit', {
      totalCents: 45900,
      paidCents: 45900,
    }),
    balanceIs(0),
    // 2. Cancel the credit-paid order: all of it back to the balance.
    { send: 'oye, siempre no, cancela mi pedido por favor' },
    { expect: { regex: PAID_QUESTION, buttons: ['Sí, cancelar', 'No'] } },
    { tap: 'Sí, cancelar' },
    {
      expect: {
        regex: credited('459.00'),
        not: '/¿Cómo (prefiere su|prefieres tu) reembolso/',
      },
    },
    balanceIs(45900, 'backend: the credit came back (45900)'),
    // 3. Partly covered.
    ...orderAgainToOffer(2, '459.00'),
    { tap: 'Sí, usar saldo' },
    {
      expect: {
        contains: '*Saldo a favor:* -$459.00',
        buttons: ['✅ Confirmar pedido'],
      },
    },
    { expect: { contains: '*Resta por pagar: $459.00*' } },
    { tap: '✅ Confirmar pedido' },
    {
      expect: {
        contains: '*Resta por pagar: $459.00*',
        buttons: ['Transferencia'],
      },
    },
    newestOrderPaid('backend: the new order has $459.00 paid with credit', {
      totalCents: 91800,
      paidCents: 45900,
    }),
    balanceIs(0),
  ],
});
