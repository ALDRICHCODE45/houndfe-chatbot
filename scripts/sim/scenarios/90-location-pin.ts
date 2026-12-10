/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1): the seed catalog and branch.
 *
 * natural-language T21 (S24a): a 📍 location pin gets a reply (it used to
 * be mirrored only, in silence) and is still mirrored for the inbox.
 *
 * FRESH customer (new random wa_id): no seed data is read or changed except
 * the backend customer lookups of a new number. Steps: a pin with nothing
 * in progress → the generic thanks + written-address question; a cart (one
 * «Croquetas Adulto Pollo 4 kg (sim)», model turn) → a second pin → «me
 * sirve como referencia para la entrega» + the written-address question.
 * A run step checks the chatbot DB mirror outbox still has both pins as
 * LOCATION markers (read-only).
 */
import { Client } from 'pg';
import { defineScenario, type RunContext } from '../scenario';

async function mirroredPins(waId: string): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const { rows } = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM backend_outbox
        WHERE conversation_ref = $1 AND kind = 'MESSAGE_MIRROR'
          AND payload->>'unsupportedKind' = 'LOCATION'`,
      [`wa:${waId}`],
    );
    return Number(rows[0]?.n ?? 0);
  } finally {
    await db.end();
  }
}

export default defineScenario({
  name: 'location-pin',
  description:
    'Un pin de ubicación recibe respuesta (antes silencio) y sigue en el espejo (S24a).',
  requires: ['backend-seed', 'openai'],
  customer: { fresh: true },
  steps: [
    { location: { latitude: 19.432608, longitude: -99.133209 } },
    {
      expect: {
        contains:
          'Gracias por su ubicación. ¿Es para un envío? Me ayuda con la dirección escrita (calle, número, colonia y CP).',
        location: false,
      },
    },
    { send: '¿tienen croquetas adulto pollo de 4 kg?' },
    { expect: { contains: ['Croquetas Adulto Pollo 4 kg (sim)'] } },
    { send: 'sí' },
    { expect: { contains: ['Croquetas Adulto Pollo 4 kg (sim)', '1 ×'] } },
    { location: { latitude: 19.4401, longitude: -99.1402 } },
    {
      expect: {
        contains: [
          'me sirve como referencia para la entrega',
          'calle, número, colonia y CP',
        ],
        not: ['no entendí'],
      },
    },
    {
      run: {
        label: 'both pins still mirrored as LOCATION (chatbot DB)',
        fn: async ({ waId }: RunContext) => {
          const n = await mirroredPins(waId);
          if (n < 2) throw new Error(`expected 2 mirrored pins, found ${n}`);
          return `mirrored LOCATION markers: ${n}`;
        },
      },
    },
  ],
});
