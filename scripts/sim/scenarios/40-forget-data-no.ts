/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): a known customer with a saved
 * profile asks to forget their data, then taps No (live step 3, S4a).
 *
 * natural-language T22 (S25d): independent of the store hours. It used to
 * fail after hours when the talk-to-human scenario left a slot question
 * pending («no entendí qué horario»); a forget-data request now wins over
 * that question (S25a), so the expectations are the same in both paths.
 */
import { defineScenario } from '../scenario';

export default defineScenario({
  name: 'forget-data-no',
  description: 'Borrar mis datos pide confirmación; «No» no borra nada (S4a).',
  requires: ['backend-seed', 'openai'],
  steps: [
    { send: 'borra mis datos de la tarjeta' },
    {
      expect: {
        contains: 'no se podrá deshacer',
        buttons: ['No'],
        not: ['no entendí', 'Ver horarios'],
      },
    },
    { tap: 'No' },
    { expect: { contains: 'no borré nada' } },
  ],
});
