/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), a backend with the sale-cancel T1
 * (houndfe-backend feat/bot-sale-cancel 855ee09d+, :3013) and
 * CHATBOT_API_CANCEL_V2=true in the shell. natural-language T19b (S23).
 *
 * A FRESH customer places its own unpaid pickup order (1 × Croquetas Adulto
 * Pollo 4 kg (sim), $459.00), asks a policy question (never executed), then
 * «ya no quiero el pedido, cancélalo» → «¿Cancelo su pedido *A-…*
 * ($459.00)?» with [Sí, cancelar] [No] → [No] keeps it (checked on the
 * backend: still listed, cancellable) → asks again (a NEW attempt) → [Sí,
 * cancelar] → «Listo, cancelé su pedido *A-…*.» → the backend no longer lists
 * the order (a cancelled sale disappears from the history) → a payment
 * question does not offer that folio any more.
 *
 * Seed state it changes (each run): one new backend Customer (createIfAbsent,
 * no address) and one CANCELED sale of that customer; the stock taken by
 * the order returns with the cancel. Mariana is untouched.
 */
import {
  PLACE_PICKUP_ORDER,
  historyOrder,
  placedFolio,
} from '../lib/sale-cancel';
import { defineScenario, type RunContext } from '../scenario';

let folio = '';

export default defineScenario({
  name: 'cancel-unpaid',
  description:
    'Cliente nuevo hace su pedido, lo cancela con confirmación (No, luego Sí) y desaparece del historial (T19b/S23).',
  requires: ['backend-seed', 'openai'],
  customer: { fresh: true, name: 'Carla Prueba' },
  steps: [
    ...PLACE_PICKUP_ORDER,
    {
      run: {
        label: 'the placed order is listed and cancellable',
        fn: async ({ waId, events }: RunContext) => {
          folio = placedFolio(events(), waId);
          const row = await historyOrder(waId, folio);
          if (row === null) throw new Error(`${folio} not in the history`);
          if (row.cancellable !== true)
            throw new Error(
              `${folio} cancellable=${String(row.cancellable)} (${String(row.cancelBlockReason)})`,
            );
          return `${folio} listed, cancellable, paid ${row.paidCents}`;
        },
      },
    },
    { send: '¿si cancelo mi pedido me cobran algo?' },
    {
      expect: {
        not: ['/¿(Cancelo|Cancelamos)/', 'Listo, cancelé', 'Sí, cancelar'],
      },
    },
    { send: 'ya no quiero el pedido, cancélalo' },
    {
      expect: {
        regex:
          '/¿Cancelo (su|tu) pedido \\*A-\\d{6}-\\d{6}\\* \\(\\$459\\.00\\)\\?/',
        buttons: ['Sí, cancelar', 'No'],
        not: ['reembols', 'Listo, cancelé'],
      },
    },
    { tap: 'No' },
    { expect: { regex: '/no lo cancelo/i', not: ['Listo, cancelé'] } },
    {
      run: {
        label: 'after «No» the order is still listed',
        fn: async ({ waId }: RunContext) => {
          const row = await historyOrder(waId, folio);
          if (row === null) throw new Error(`${folio} disappeared after «No»`);
          return `${folio} still listed`;
        },
      },
    },
    { send: 'mejor sí, cancela mi pedido por favor' },
    { expect: { buttons: ['Sí, cancelar'], not: ['Listo, cancelé'] } },
    { tap: 'Sí, cancelar' },
    {
      expect: {
        regex: '/Listo, cancelé (su|tu) pedido \\*A-\\d{6}-\\d{6}\\*\\./',
        not: ['reembolsa', 'No pude'],
      },
    },
    {
      run: {
        label: 'backend: the cancelled order left the history',
        fn: async ({ waId }: RunContext) => {
          const row = await historyOrder(waId, folio);
          if (row !== null) throw new Error(`${folio} is still listed`);
          return `${folio} no longer listed (CANCELED)`;
        },
      },
    },
    { send: '¿cómo pago mi pedido?' },
    { expect: { not: ['CLABE', '$459.00 por pagar'] } },
  ],
});
