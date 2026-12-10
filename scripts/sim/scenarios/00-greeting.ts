/**
 * Smoke: a brand-new customer greets and gets an answer. Needs a reachable
 * backend (the local one, or scripts/sim/stub-backend.ts) and OPENAI_API_KEY;
 * no seed data.
 */
import { defineScenario } from '../scenario';

export default defineScenario({
  name: 'greeting',
  description: 'Nuevo cliente saluda; el bot contesta algo (sin seed).',
  requires: ['openai'],
  customer: { fresh: true, name: 'Prueba Saludo' },
  steps: [{ send: 'Hola, buenas tardes' }, { expect: { regex: '/\\S/' } }],
});
