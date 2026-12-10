/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): BO-000010 RESERVED (2 × «Arena
 * Aglomerante Lavanda 10 kg (sim)», $219.00 each; hold until 2026-12-11
 * 02:23 UTC) and BO-000011 WAITING. natural-language T18 (S22c): the
 * status of the arrived one carries the arrival notice's buttons.
 *
 * [Confirmar pedido] is NOT tapped: it would put BO-000010 in the cart and
 * change the seed. The tap path is proven with [Ya no lo quiero] → the
 * existing cancel question → [No] (nothing is cancelled).
 */
import { defineScenario } from '../scenario';

export default defineScenario({
  name: 'reserved-status',
  description:
    'Estado del apartado que ya llegó con [Confirmar pedido] [Ya no lo quiero]; el toque sigue el flujo existente (S22c).',
  requires: ['backend-seed', 'openai'],
  steps: [
    { send: '¿y la arena ya llegó?' },
    {
      expect: {
        contains: [
          'BO-000010',
          'Arena Aglomerante Lavanda',
          '¿Lo confirmamos?',
        ],
        buttons: [
          'Confirmar pedido',
          'Ya no lo quiero',
          // The same reply ids as the arrival notice.
          'backorder_confirm:8a7aced6-a37e-4ca0-9a12-a23bfb5ac72c',
          'backorder_cancel:pick:8a7aced6-a37e-4ca0-9a12-a23bfb5ac72c',
        ],
        not: ['BO-000011', '/\\$(?!219\\.00|438\\.00)\\d/'],
      },
    },
    { tap: 'Ya no lo quiero' },
    // The existing cancel-pick path: one question, nothing cancelled yet.
    {
      expect: {
        contains: ['BO-000010'],
        regex: '/¿Cancelo/i',
        buttons: ['Sí, cancelar', 'No'],
      },
    },
    { tap: 'No' },
    {
      expect: {
        contains: ['BO-000010', 'sigue agendado'],
        not: ['cancelado', 'cancelé'],
      },
    },
  ],
});
