/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): a known customer with a saved
 * profile asks to forget their data, then taps No (live step 3, S4a).
 */
import { defineScenario } from '../scenario';

export default defineScenario({
  name: 'forget-data-no',
  description: 'Borrar mis datos pide confirmación; «No» no borra nada (S4a).',
  requires: ['backend-seed', 'openai'],
  steps: [
    { send: 'borra mis datos de la tarjeta' },
    { expect: { contains: 'no se podrá deshacer', buttons: ['No'] } },
    { tap: 'No' },
    { expect: { contains: 'no borré nada' } },
  ],
});
