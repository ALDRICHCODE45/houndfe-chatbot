/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): the seed catalog and branch.
 *
 * natural-language T21 (S24b): «guárdamelo para mañana» says how long the
 * cart is kept (no expiry; no stock reserved); «vacíame el carrito» asks
 * with [Sí, vaciar] [No]; «No» keeps it; «borra todo el carrito» + «sí»
 * empties it; a third request with the cart empty says so.
 *
 * FRESH customer: only the chatbot conversation state of a new number
 * changes (no order, no backend write besides customer lookups).
 */
import { defineScenario } from '../scenario';

export default defineScenario({
  name: 'clear-cart',
  description:
    'Vaciar el carrito con confirmación y «guárdamelo para mañana» (S24b).',
  requires: ['backend-seed', 'openai'],
  customer: { fresh: true },
  steps: [
    { send: '¿tienen croquetas adulto pollo de 4 kg?' },
    { expect: { contains: ['Croquetas Adulto Pollo 4 kg (sim)'] } },
    { send: 'sí' },
    { expect: { contains: ['Croquetas Adulto Pollo 4 kg (sim)', '1 ×'] } },
    { send: 'guárdamelo para mañana porfa' },
    {
      expect: {
        contains: ['no se borra solo', 'no aparta existencias'],
      },
    },
    { send: 'mejor vacíame el carrito' },
    {
      expect: {
        regex: '/¿Quiere(s)? que vacíe (su|tu) carrito\\?/',
        buttons: ['cart_clear:yes', 'cart_clear:no', 'Sí, vaciar', 'No'],
      },
    },
    { tap: 'No' },
    { expect: { regex: '/no quité nada\\. (Su|Tu) carrito sigue igual/' } },
    { send: 'borra todo el carrito' },
    { expect: { buttons: ['Sí, vaciar'] } },
    { send: 'sí' },
    { expect: { regex: '/Listo, vacié (su|tu) carrito/' } },
    { send: 'vacíame el carrito' },
    { expect: { regex: '/(Su|Tu) carrito ya está vacío/' } },
  ],
});
