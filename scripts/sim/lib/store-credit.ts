/**
 * natural-language T19i (S23; owner L40-L41; backend sale-cancel T4): shared
 * steps of the store credit scenarios (100-cancel-to-store-credit,
 * 101-use-store-credit). A FRESH customer pays its own pickup order, cancels
 * it and chooses [Saldo a favor]; the balance is read back from the backend
 * (by-phone, the sim's service key, read-only GET). Mariana is untouched.
 */
import { backendHistory, headers } from './sale-cancel';
import {
  PAID_QUESTION,
  REFUND_CHOICE_STEP,
  type ApprovalState,
} from './sale-cancel-approval';
import type { RunContext, Step } from '../scenario';

/** The customer's store credit balance from the backend (by phone). */
export async function backendBalance(waId: string): Promise<number | null> {
  const base = process.env.CHATBOT_API_BASE_URL ?? '';
  const phone = waId.replace(/^521/, '');
  const res = await fetch(
    `${base}/chatbot-api/customers/by-phone?phoneCountryCode=52&phone=${phone}`,
    { headers: headers() },
  );
  if (!res.ok) throw new Error(`GET by-phone answered ${res.status}`);
  const body = (await res.json()) as {
    customer?: { storeCreditBalanceCents?: unknown } | null;
  };
  const value = body.customer?.storeCreditBalanceCents;
  return typeof value === 'number' ? value : null;
}

/** Backend check: the balance is exactly `cents`. */
export function balanceIs(cents: number, label?: string): Step {
  return {
    run: {
      label: label ?? `backend: store credit balance ${cents}`,
      fn: async ({ waId }: RunContext) => {
        const balance = await backendBalance(waId);
        if (balance !== cents)
          throw new Error(`balance ${String(balance)}, expected ${cents}`);
        return `storeCreditBalanceCents = ${balance}`;
      },
    },
  };
}

/** «Listo, cancelé su pedido *A-…*. Le abonamos $X como saldo a favor; …». */
export const credited = (amount: string): string =>
  `/Listo, cancelé (su|tu) pedido \\*A-\\d{6}-\\d{6}\\*\\. (Le|Te) abonamos \\$${amount.replace('.', '\\.')} como saldo a favor; lo (puede|puedes) usar en (su|tu) próxima compra\\./`;

/**
 * The paid order (state.folio) is cancelled with [Saldo a favor]: the bot
 * asks the destination (backend 422 REFUND_DESTINATION_REQUIRED), the tap
 * POSTs STORE_CREDIT, the order leaves the history and the balance is $459.
 */
export function cancelPaidToStoreCredit(state: ApprovalState): Step[] {
  return [
    { send: 'oye, siempre no, cancela mi pedido por favor' },
    { expect: { regex: PAID_QUESTION, buttons: ['Sí, cancelar', 'No'] } },
    { tap: 'Sí, cancelar' },
    REFUND_CHOICE_STEP,
    { tap: 'Saldo a favor' },
    { expect: { regex: credited('459.00') } },
    {
      run: {
        label: 'backend: the cancelled order left the history',
        fn: async ({ waId }: RunContext) => {
          const row = (await backendHistory(waId)).find(
            (o) => o.folio === state.folio,
          );
          if (row !== undefined) throw new Error(`${state.folio} still listed`);
          return `${state.folio} no longer listed (CANCELED, store credit)`;
        },
      },
    },
    balanceIs(45900),
  ];
}

/** A pickup order of `count` bags by a RETURNING customer (no name asked):
 *  cart → [Recoger en tienda] → the store credit offer. */
export function orderAgainToOffer(count: 1 | 2, balance: string): Step[] {
  // Simulator finding (pre-existing, model): asking AGAIN for a product
  // already bought in this chat, the model sometimes calls adjustCartItem
  // without searching (unknown_product → «No pude completar esa operación
  // del carrito…»). The second order asks first, then adds.
  const cart: Step[] =
    count === 1
      ? [
          { send: 'Hola, quiero 1 bolsa de croquetas adulto pollo 4 kg' },
          { expect: { contains: 'Croquetas Adulto Pollo 4 kg (sim)' } },
          { send: 'sí, agrégalo' },
        ]
      : [
          { send: '¿tienen croquetas adulto pollo 4 kg?' },
          { expect: { contains: 'Croquetas Adulto Pollo 4 kg (sim)' } },
          { send: 'sí, agrégame 2 bolsas' },
        ];
  return [
    ...cart,
    { expect: { buttons: ['Terminar mi compra'] } },
    { send: 'quiero comprar' },
    { expect: { buttons: ['Recoger en tienda'] } },
    { tap: 'Recoger en tienda' },
    {
      expect: {
        regex: `/(Tiene|Tienes) \\$${balance.replace('.', '\\.')} de saldo a favor\\. ¿Lo usamos en este pedido\\?/`,
        buttons: ['Sí, usar saldo', 'No'],
      },
    },
  ];
}
