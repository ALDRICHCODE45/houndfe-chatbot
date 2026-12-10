/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), a houndfe-backend with per-variant
 * RESTOCK (main 8a86cf98+, contract §1.1) and its staff CLI
 * (`pnpm chatbot-sim:staff`, run from the houndfe-backend checkout, never
 * edited). natural-language T7 (S8).
 *
 * Seed product «Arnés Reflejante Ajustable (sim)»: Chico 8, Mediano 0,
 * Grande 5. The customer asks to be told when the Mediano arrives → the
 * consent names THAT presentation (and Chico / Grande in stock) → «sí» →
 * registered (the chatbot DB intake carries productId + variantId + the
 * Mediano's observed stock) → staff resolve the RESTOCK decision with a
 * 5-day estimate → the estimate notice names «(Mediano)» with
 * [Sí, apártamelo] → tap → BO-… WAITING for the Mediano (checked on the
 * backend too).
 *
 * Seed state it changes (each run): a FRESH customer (new random wa_id), so
 * the seeded customer Mariana and the other scenarios are untouched; the
 * backend gets one new Customer (createIfAbsent, no address), one RESTOCK
 * human decision (resolved, 5 days) with its /requests wrapper for the
 * Mediano, and one WAITING backorder of 2 × Mediano for that customer. No
 * stock moves (a WAITING backorder reserves nothing until stock arrives).
 * Re-runnable: every run uses a new customer, so no open request or active
 * backorder from an earlier run is in the way (the staff CLI has no cleanup
 * command).
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { defineScenario, type RunContext } from '../scenario';

const run = promisify(execFile);
/** Seed ids (houndfe-backend/.tmp/chatbot-sim.json, read-only). */
const ARNES = 'a6f358ed-cc70-4377-94e5-cb83c8b0b602';
const MEDIANO = '8700fe28-eba7-4b9b-ad49-09f7adaad63a';
const BACKEND_DIR =
  process.env.SIM_BACKEND_DIR ??
  resolve(__dirname, '../../../../houndfe-backend');
const ESTIMATE_DAYS = '5';

interface Recorded {
  decisionId: string;
  intake: Record<string, unknown>;
}

/** The RESTOCK intake this customer's «sí» recorded (chatbot DB, read-only). */
async function recordedIntake(waId: string): Promise<Recorded> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const { rows } = await db.query<{
      backend_decision_id: string | null;
      intake: Record<string, unknown> | null;
    }>(
      `SELECT backend_decision_id, intake FROM human_decision_reservations
        WHERE sender_id = $1 AND route = 'RESTOCK'
        ORDER BY created_at DESC LIMIT 1`,
      [waId],
    );
    const row = rows[0];
    if (!row?.backend_decision_id || !row.intake)
      throw new Error('no recorded RESTOCK intake for this customer');
    return { decisionId: row.backend_decision_id, intake: row.intake };
  } finally {
    await db.end();
  }
}

function assertPerVariant(intake: Record<string, unknown>): void {
  const want: Array<[string, (v: unknown) => boolean]> = [
    ['productId', (v) => v === ARNES],
    ['variantId', (v) => v === MEDIANO],
    ['productName', (v) => typeof v === 'string' && v.endsWith('(Mediano)')],
    ['observedStockAtRequest', (v) => v === 0],
    ['stockObservedAt', (v) => typeof v === 'string' && !isNaN(Date.parse(v))],
    ['requestedQuantity', (v) => v === 2],
  ];
  const bad = want.filter(([key, ok]) => !ok(intake[key])).map(([k]) => k);
  if (bad.length > 0)
    throw new Error(
      `intake not per-variant: ${bad.map((k) => `${k}=${JSON.stringify(intake[k])}`).join(', ')}`,
    );
}

async function staffResolve(decisionId: string): Promise<string> {
  const base = process.env.CHATBOT_API_BASE_URL ?? '';
  const { stdout } = await run(
    'pnpm',
    [
      '--silent',
      'chatbot-sim:staff',
      'resolve-restock',
      decisionId,
      ESTIMATE_DAYS,
    ],
    {
      cwd: BACKEND_DIR,
      env: { ...process.env, CHATBOT_SIM_API_URL: base },
      timeout: 60_000,
    },
  );
  const resolved = /RESOLVED|PROVIDE_RESTOCK_ESTIMATE/.test(stdout);
  if (!resolved) throw new Error('the staff CLI did not report a resolution');
  return `decision …${decisionId.slice(-6)} resolved: ${ESTIMATE_DAYS} días`;
}

function serviceKey(): string {
  const direct = process.env.SERVICE_KEY;
  if (direct) return direct;
  const file = process.env.SIM_SERVICE_KEY_FILE;
  if (!file) throw new Error('no SERVICE_KEY / SIM_SERVICE_KEY_FILE');
  return readFileSync(file, 'utf8').trim();
}

/** The customer's active backorder of the Mediano, from the backend. */
async function backendBackorder(waId: string): Promise<string> {
  const base = process.env.CHATBOT_API_BASE_URL ?? '';
  const phone = waId.replace(/^521/, '');
  const url = `${base}/chatbot-api/backorders?phoneCountryCode=52&phone=${phone}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${serviceKey()}`,
  };
  if (process.env.CHATBOT_API_BRANCH_ID)
    headers['X-Branch-Id'] = process.env.CHATBOT_API_BRANCH_ID;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`GET backorders answered ${res.status}`);
  const body = (await res.json()) as unknown;
  const list = Array.isArray(body)
    ? body
    : ((body as { items?: unknown[] }).items ?? []);
  const hit = (list as Array<Record<string, unknown>>).find(
    (b) => b.productId === ARNES && b.variantId === MEDIANO,
  );
  if (!hit) throw new Error('no backorder of the Mediano on the backend');
  if (hit.status !== 'WAITING' || hit.variantName !== 'Mediano')
    throw new Error(
      `backorder ${String(hit.folio)} is ${String(hit.status)} / ${String(hit.variantName)}`,
    );
  return `${String(hit.folio)} ${String(hit.status)} ${String(hit.quantity)} × ${String(hit.productName)} (${String(hit.variantName)})`;
}

let recorded: Recorded | null = null;

export default defineScenario({
  name: 'variant-restock',
  description:
    'Reposición y apartado de UNA presentación agotada con hermanas en existencia (Arnés Mediano; T7/S8).',
  requires: ['backend-seed', 'openai'],
  customer: { fresh: true, name: 'Lucía Prueba' },
  steps: [
    {
      send: '¿Me avisan cuando llegue el arnés reflejante mediano? Necesito 2',
    },
    {
      expect: {
        contains: [
          'Arnés Reflejante Ajustable (sim) (Mediano)',
          'fecha estimada de reposición',
        ],
        regex: '/sí tengo (Chico y Grande|Grande y Chico)/i',
        not: ['No alcancé a identificar', '/¿Cuál le gustaría llevar\\?/'],
      },
    },
    { send: 'sí' },
    {
      expect: {
        regex: '/quedó registrada|ya estaba registrada/i',
        contains: ['(Mediano)'],
      },
    },
    {
      run: {
        label: 'the recorded intake is per-variant',
        fn: async ({ waId }: RunContext) => {
          recorded = await recordedIntake(waId);
          assertPerVariant(recorded.intake);
          return `intake ok: ${String(recorded.intake.productName)}, variant Mediano, observed 0, quantity 2`;
        },
      },
    },
    {
      run: {
        label: `staff resolve-restock (${ESTIMATE_DAYS} días)`,
        fn: async () => {
          if (recorded === null) throw new Error('no decision recorded');
          return await staffResolve(recorded.decisionId);
        },
      },
    },
    { wait: { pattern: 'estimado de 5 días', timeoutMs: 120_000 } },
    {
      expect: {
        contains: ['(Mediano)', 'apartemos'],
        buttons: ['Sí, apártamelo', 'No, gracias'],
        not: ['SKU'],
      },
    },
    { tap: 'Sí, apártamelo' },
    {
      expect: {
        regex: '/BO-\\d{6}/',
        contains: ['Mediano'],
        not: ['No pude registrar'],
      },
    },
    {
      run: {
        label: 'backend: BO WAITING for the Mediano',
        fn: ({ waId }: RunContext) => backendBackorder(waId),
      },
    },
  ],
});
