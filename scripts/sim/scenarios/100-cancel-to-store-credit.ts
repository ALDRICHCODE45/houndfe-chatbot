/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), the sale-cancel T4 backend (:3013),
 * its staff CLI (confirm-receipt) and CHATBOT_API_CANCEL_V2=true (else
 * SKIPPED). natural-language T19i (S23; owner L40-L41).
 *
 * A FRESH customer pays its own pickup order (receipt confirmed by staff) →
 * «cancela mi pedido» → [Sí, cancelar] → backend 422
 * REFUND_DESTINATION_REQUIRED → «¿Cómo prefiere su reembolso de $459.00?»
 * [Transferencia] [Saldo a favor] → [Saldo a favor] → «Listo, cancelé su
 * pedido *A-…*. Le abonamos $459.00 como saldo a favor; lo puede usar en su
 * próxima compra.» → backend balance 45900 → «¿tengo saldo a favor?» /
 * «¿cuánto saldo tengo?» → «Tiene $459.00 de saldo a favor.»
 *
 * Seed state it changes (each run): one new backend Customer with $459.00
 * of store credit, one confirmed TRANSFER payment, one CANCELED sale
 * (refund SETTLED to store credit). Branch settings untouched; Mariana
 * untouched.
 */
import {
  approvalSkip,
  newApprovalState,
  placePaidPickupOrder,
} from '../lib/sale-cancel-approval';
import { cancelPaidToStoreCredit } from '../lib/store-credit';
import { defineScenario } from '../scenario';

const state = newApprovalState();
const BALANCE = '/(Tiene|Tienes) \\$459\\.00 de saldo a favor\\./';

export default defineScenario({
  name: 'cancel-to-store-credit',
  description:
    'Cliente nuevo paga, cancela y elige «Saldo a favor»: abono inmediato y el bot dice el saldo (T19i/S23).',
  requires: ['backend-seed', 'openai'],
  skipIf: approvalSkip(['confirm-receipt']),
  customer: { fresh: true, name: 'Carla Prueba' },
  steps: [
    ...placePaidPickupOrder(state),
    ...cancelPaidToStoreCredit(state),
    { send: '¿tengo saldo a favor?' },
    { expect: { regex: BALANCE } },
    { send: '¿cuánto saldo tengo?' },
    { expect: { regex: BALANCE } },
  ],
});
