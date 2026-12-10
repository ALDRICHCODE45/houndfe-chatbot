/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): the seeded customer's owed orders
 * are A-202612-000046 and A-202612-000043 (unpaid PICKUP, $459.00 each) and
 * A-202612-000047 (receipt in review, not payable now). natural-language
 * T18 (S22b): a «sí» to «¿Quiere pagar alguno? Le paso los datos para
 * transferencia.» Nothing here changes backend state (payment details are
 * read-only; no hold, no receipt).
 */
import { defineScenario } from '../scenario';

const OWED_LIST = {
  contains: [
    'Tiene 3 pedidos pendientes de pago',
    'A-202612-000046',
    'A-202612-000043',
    'A-202612-000047',
    '¿Quiere pagar alguno? Le paso los datos para transferencia.',
  ],
};

export default defineScenario({
  name: 'owed-yes',
  description:
    '«sí» tras «¿Quiere pagar alguno?» → cuál (botones por folio); tocar uno o «sí, el primero» → sus datos; «el de 459» (dos iguales) → cuál (S22b).',
  requires: ['backend-seed', 'openai'],
  steps: [
    { send: '¿tengo algo pendiente de pagar?' },
    { expect: OWED_LIST },
    { send: 'sí' },
    // Two payable orders → which one, a button per payable folio; no bank
    // data and never the one in review.
    {
      expect: {
        contains: [
          '¿Cuál quiere pagar?',
          'A-202612-000046 · $459.00',
          'A-202612-000043 · $459.00',
        ],
        buttons: ['A-202612-000046', 'A-202612-000043'],
        not: ['CLABE', 'A-202612-000047'],
      },
    },
    { tap: 'A-202612-000043' },
    // That order's payment: folio, amount, transfer data.
    {
      expect: {
        contains: ['A-202612-000043', '$459.00', 'CLABE'],
        regex: '/transferencia/i',
        not: ['A-202612-000046', 'No encontré'],
      },
    },
    { send: '¿tengo algo pendiente de pagar?' },
    { expect: OWED_LIST },
    { send: 'sí, el primero' },
    {
      expect: {
        contains: ['A-202612-000046', '$459.00', 'CLABE'],
        not: ['A-202612-000043', '¿Cuál quiere pagar?'],
      },
    },
    { send: '¿tengo algo pendiente de pagar?' },
    { expect: OWED_LIST },
    { send: 'el de 459' },
    // Both owe $459.00 → which one (never a guess).
    {
      expect: {
        contains: ['¿Cuál quiere pagar?'],
        buttons: ['A-202612-000046', 'A-202612-000043'],
        not: ['CLABE'],
      },
    },
  ],
});
