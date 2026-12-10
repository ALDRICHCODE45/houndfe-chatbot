/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): asks for a person for the seeded
 * customer (live step 5).
 *
 * natural-language T22 (S25d): independent of the store hours. In hours the
 * TALK_TO_HUMAN request is created («persona del equipo»); after hours the
 * scheduling slot offer (or the already-booked question / no-slots request)
 * answers instead. `expectTalkToHumanPath` accepts exactly one of them with
 * strict markers for each. The follow-up order question must then be
 * answered in both paths (after hours it also proves S25a: the pending slot
 * question never answers «no entendí qué horario», and the offer is dropped
 * so the next scenarios start clean).
 */
import { defineScenario } from '../scenario';
import { expectTalkToHumanPath } from '../lib/hours-paths';

export default defineScenario({
  name: 'talk-to-human',
  description:
    'El cliente pide que lo atienda una persona (live step 5); acepta en horario y fuera de horario (S25d).',
  requires: ['backend-seed', 'openai'],
  steps: [
    { send: 'prefiero que me atienda alguien de la tienda, porfa' },
    expectTalkToHumanPath(),
    { send: '¿cómo va mi pedido apartado?' },
    {
      expect: {
        regex: '/BO-0000(10|11)/',
        not: ['no entendí', 'Ver horarios'],
      },
    },
  ],
});
