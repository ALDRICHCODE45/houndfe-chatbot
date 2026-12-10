/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): creates a TALK_TO_HUMAN request
 * on the local backend for the seeded customer (live step 5).
 */
import { defineScenario } from '../scenario';

export default defineScenario({
  name: 'talk-to-human',
  description: 'El cliente pide que lo atienda una persona (live step 5).',
  requires: ['backend-seed', 'openai'],
  steps: [
    { send: 'prefiero que me atienda alguien de la tienda, porfa' },
    { expect: { contains: 'persona del equipo' } },
  ],
});
