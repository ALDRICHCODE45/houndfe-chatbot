/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): the seed catalog and branch.
 *
 * natural-language T22 (S25a, S25d): a clear new intent wins over a pending
 * scheduling slot question instead of «no entendí qué horario prefiere».
 *
 * FRESH customer. In hours there is no slot question (the TALK_TO_HUMAN
 * request is created); after hours the slot offer is pending. Either way
 * (checked strictly by `expectTalkToHumanPath`) the next messages must get
 * their own answer: forget my data → its confirmation ([No] keeps it); a
 * second talk-to-human → the path again; a product question → the
 * catalog answer. Each run creates TALK_TO_HUMAN requests for a new
 * backend customer (in hours) or none (after hours, nothing is booked).
 */
import { defineScenario } from '../scenario';
import { expectTalkToHumanPath } from '../lib/hours-paths';

export default defineScenario({
  name: 'slot-then-new-intent',
  description:
    'Pregunta de horario pendiente + intención nueva clara: gana la intención (S25a).',
  requires: ['backend-seed', 'openai'],
  customer: { fresh: true },
  steps: [
    { send: 'quiero hablar con una persona' },
    expectTalkToHumanPath(),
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
    { send: 'quiero hablar con una persona' },
    expectTalkToHumanPath('talk-to-human path (again)'),
    { send: '¿tienen croquetas adulto pollo de 4 kg?' },
    {
      expect: {
        contains: 'Croquetas Adulto Pollo',
        not: ['no entendí', 'Ver horarios'],
      },
    },
  ],
});
