/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): the seeded branch «Sucursal Centro»
 * (Av. Insurgentes Sur 1458, Local 3, …; Lunes a viernes 09:00–14:00 y
 * 16:00–19:30, Sábado 09:00–14:00, Domingo cerrado; with a pin). A fresh
 * customer (no history), so nothing else competes with the store answer.
 * natural-language T18 (S22a): answer first what was asked.
 */
import { defineScenario } from '../scenario';

const ADDRESS = 'Av. Insurgentes Sur 1458';
const WEEK = 'Lunes a viernes: 09:00–14:00 y 16:00–19:30';
// Today's status depends on the clock of the run (Mexico City time).
const TODAY = '/Hoy (abrimos de \\d{2}:\\d{2}|ya cerramos|no abrimos)/';

export default defineScenario({
  name: 'store-hours',
  description:
    'Horario primero y ofrecer la ubicación; «sí» manda dirección + pin; «¿dónde están?» la dirección; ambas → bloque completo (S22a).',
  requires: ['backend-seed', 'openai'],
  customer: { fresh: true, name: 'Prueba Horario' },
  steps: [
    { send: '¿a qué hora me atienden?' },
    // Hours first (today, then the week), then the offer; no address, no pin.
    {
      expect: {
        contains: ['Horario:', WEEK, 'Estamos en', 'Sucursal Centro'],
        regex: [TODAY, '/¿Le comparto la ubicación\\?$/'],
        not: [ADDRESS, 'Nos encuentra en'],
        location: false,
      },
    },
    { send: 'sí, porfa' },
    // The address and the pin, no hours again.
    {
      expect: {
        contains: ['Nos encuentra en', 'Sucursal Centro', ADDRESS],
        not: ['Horario:'],
        location: true,
      },
    },
    { send: '¿dónde están?' },
    // Location asked → the address and the pin (no hours line).
    {
      expect: {
        contains: ['Nos encuentra en', ADDRESS],
        not: ['Horario:', 'comparto la ubicación'],
        location: true,
      },
    },
    { send: '¿hasta qué hora están?' },
    {
      expect: {
        contains: ['Horario:', WEEK],
        regex: [TODAY, '/¿Le comparto la ubicación\\?$/'],
        not: [ADDRESS],
        location: false,
      },
    },
    { send: '¿dónde están y a qué hora abren?' },
    // Both asked → the full block and the pin.
    {
      expect: {
        contains: ['Nos encuentra en', ADDRESS, 'Horario:', WEEK],
        not: ['comparto la ubicación'],
        location: true,
      },
    },
  ],
});
