/**
 * NEEDS THE BACKEND SEED (SIM_SEEDED=1), a backend with the sale-cancel T1
 * (:3013), its staff CLI (`pnpm chatbot-sim:staff`, run from the
 * houndfe-backend checkout, never edited) and CHATBOT_API_CANCEL_V2=true in
 * the shell. natural-language T19b (S23).
 *
 * A FRESH customer places its own pickup order, picks [Transferencia], sends
 * the receipt photo (fixture comprobante.pdf) → the bot attaches it (chatbot
 * DB `receipt_media.backend_receipt_id`, read-only) → staff
 * `confirm-receipt <saleId> <receiptId>` → the backend shows it paid →
 * «cancela mi pedido» → «¿Cancelo su pedido *A-…* ($459.00)? Le
 * reembolsamos hasta $459.00.» (T19e: «hasta», the branch may deduct) → [Sí, cancelar] → T19f (backend T3:
 * 422 REFUND_DESTINATION_REQUIRED) «Para el reembolso necesito una cuenta…»
 * → a SYNTHETIC CLABE with a wrong check digit is refused locally → the
 * valid one (spaced) + the holder in a second message → masked read-back
 * «terminación 1234, a nombre de …» [Sí, es correcta] → «Listo, cancelé su
 * pedido *A-…*. El equipo le reembolsa $459.00 a la cuenta terminación 1234;
 * le aviso cuando quede.» → the order left the history → read-only evidence
 * (chatbot DB, T19g): the customer's CLABE message is stored and mirrored
 * only as «CLABE •••• 1234» (no IN / OUT row and no MESSAGE_MIRROR carries
 * the full CLABE; MESSAGE_MIRROR rows already purged after delivery are not
 * counted).
 *
 * Seed state it changes (each run): one new backend Customer, one confirmed
 * TRANSFER payment and its receipt, one CANCELED sale with a PENDING refund
 * of $459.00 (SaleRefund, team side). Mariana is untouched.
 */
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import {
  PLACE_PICKUP_ORDER,
  historyOrder,
  placedFolio,
} from '../lib/sale-cancel';
import { TEST_CLABE, giveRefundAccount } from '../lib/sale-cancel-approval';
import { defineScenario, type RunContext } from '../scenario';

const run = promisify(execFile);
const BACKEND_DIR =
  process.env.SIM_BACKEND_DIR ??
  resolve(__dirname, '../../../../houndfe-backend');

/** A unique media id per run (the receipt intake de-duplicates by it). */
const RECEIPT_FILE = `comprobante.pdf~${Date.now().toString(36)}`;
let folio = '';
let saleId = '';
let receiptId = '';

/** The receipt the bot attached for this customer (chatbot DB, read-only). */
async function attachedReceipt(
  waId: string,
): Promise<{ saleId: string; receiptId: string } | null> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const { rows } = await db.query<{
      captured_sale_id: string;
      backend_receipt_id: string | null;
    }>(
      `SELECT captured_sale_id, backend_receipt_id FROM receipt_media
        WHERE sender_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [waId],
    );
    const row = rows[0];
    return row?.backend_receipt_id
      ? { saleId: row.captured_sale_id, receiptId: row.backend_receipt_id }
      : null;
  } finally {
    await db.end();
  }
}

export default defineScenario({
  name: 'cancel-paid',
  description:
    'Cliente nuevo paga por transferencia (comprobante confirmado por el personal) y cancela: reembolso pendiente (T19b/S23).',
  requires: ['backend-seed', 'openai'],
  customer: { fresh: true, name: 'Carla Prueba' },
  steps: [
    ...PLACE_PICKUP_ORDER,
    {
      run: {
        label: 'folio of the placed order',
        fn: ({ waId, events }: RunContext) => {
          folio = placedFolio(events(), waId);
          return Promise.resolve(folio);
        },
      },
    },
    { tap: 'Transferencia' },
    { expect: { contains: 'CLABE' } },
    { document: RECEIPT_FILE, filename: 'comprobante.pdf' },
    {
      run: {
        label: 'the bot attached the receipt (chatbot DB)',
        fn: async ({ waId }: RunContext) => {
          for (let i = 0; i < 30; i += 1) {
            const found = await attachedReceipt(waId);
            if (found !== null) {
              saleId = found.saleId;
              receiptId = found.receiptId;
              return `receipt …${receiptId.slice(-6)} on sale …${saleId.slice(-6)}`;
            }
            await new Promise((done) => setTimeout(done, 2000));
          }
          throw new Error('no backend receipt id after 60 s');
        },
      },
    },
    {
      run: {
        label: 'staff confirm-receipt',
        fn: async () => {
          const { stdout } = await run(
            'pnpm',
            [
              '--silent',
              'chatbot-sim:staff',
              'confirm-receipt',
              saleId,
              receiptId,
            ],
            {
              cwd: BACKEND_DIR,
              env: {
                ...process.env,
                CHATBOT_SIM_API_URL: process.env.CHATBOT_API_BASE_URL ?? '',
              },
              timeout: 60_000,
            },
          );
          // Long digit runs (phones) are masked in the transcript.
          const said = stdout
            .replace(/\d{7,}/g, '…')
            .trim()
            .slice(0, 240);
          if (!/CONFIRMED|confirmad|PAID|pagad/i.test(stdout))
            throw new Error(
              `the staff CLI did not report a confirmation: ${said}`,
            );
          return `staff: ${said}`;
        },
      },
    },
    {
      run: {
        label: 'backend: the order is paid and still cancellable',
        fn: async ({ waId }: RunContext) => {
          const row = await historyOrder(waId, folio);
          if (row === null) throw new Error(`${folio} not listed`);
          if (row.paidCents !== 45900 || row.cancellable !== true)
            throw new Error(
              `${folio} paid ${row.paidCents} cancellable ${String(row.cancellable)}`,
            );
          return `${folio} paid $459.00, cancellable`;
        },
      },
    },
    { send: 'oye, siempre no, cancela mi pedido por favor' },
    {
      expect: {
        regex:
          '/¿Cancelo (su|tu) pedido \\*A-\\d{6}-\\d{6}\\* \\(\\$459\\.00\\)\\? (Le|Te) reembolsamos hasta \\$459\\.00\\./',
        buttons: ['Sí, cancelar', 'No'],
      },
    },
    { tap: 'Sí, cancelar' },
    // T19f (backend T3): the refund account (synthetic CLABE), masked.
    ...giveRefundAccount(),
    {
      expect: {
        regex:
          '/Listo, cancelé (su|tu) pedido \\*A-\\d{6}-\\d{6}\\*\\. El equipo (le|te) reembolsa \\$459\\.00 a la cuenta terminación 1234; (le|te) aviso cuando quede\\./',
        not: '/0121800000/',
      },
    },
    {
      run: {
        label: 'backend: the cancelled order left the history',
        fn: async ({ waId }: RunContext) => {
          const row = await historyOrder(waId, folio);
          if (row !== null) throw new Error(`${folio} is still listed`);
          return `${folio} no longer listed (CANCELED, refund pending)`;
        },
      },
    },
    {
      run: {
        label:
          'T19g evidence (chatbot DB, read-only): IN rows and MESSAGE_MIRROR hold «CLABE •••• 1234», never the CLABE',
        fn: async ({ waId }: RunContext) => {
          const url = process.env.DATABASE_URL;
          if (!url) throw new Error('DATABASE_URL is not set');
          const db = new Client({ connectionString: url });
          await db.connect();
          try {
            // Digits only, so spaced / dashed / newline forms count too.
            const raw = (column: string) =>
              `regexp_replace(coalesce(${column}, ''), '\\D', '', 'g') LIKE $2`;
            const count = async (sql: string, params: unknown[]) =>
              Number(
                (await db.query<{ n: string }>(sql, params)).rows[0]?.n ?? '0',
              );
            const full = `%${TEST_CLABE}%`;
            const masked = '%CLABE •••• 1234%';
            const inRaw = await count(
              `SELECT count(*)::text AS n FROM conversation_messages
                WHERE sender_id = $1 AND direction = 'IN' AND ${raw('text')}`,
              [waId, full],
            );
            const outRaw = await count(
              `SELECT count(*)::text AS n FROM conversation_messages
                WHERE sender_id = $1 AND direction = 'OUT' AND ${raw('text')}`,
              [waId, full],
            );
            const inMasked = await count(
              `SELECT count(*)::text AS n FROM conversation_messages
                WHERE sender_id = $1 AND direction = 'IN' AND text LIKE $2`,
              [waId, masked],
            );
            const mirrorRaw = await count(
              `SELECT count(*)::text AS n FROM backend_outbox
                WHERE conversation_ref = 'wa:' || $1 AND kind = 'MESSAGE_MIRROR'
                  AND ${raw("payload->>'text'")}`,
              [waId, full],
            );
            const mirrorMasked = await count(
              `SELECT count(*)::text AS n FROM backend_outbox
                WHERE conversation_ref = 'wa:' || $1 AND kind = 'MESSAGE_MIRROR'
                  AND payload->>'text' LIKE $2`,
              [waId, masked],
            );
            const summary = `IN raw ${inRaw}, IN masked ${inMasked}; MESSAGE_MIRROR raw ${mirrorRaw}, masked ${mirrorMasked}; OUT raw ${outRaw}`;
            if (inRaw !== 0 || outRaw !== 0 || mirrorRaw !== 0)
              throw new Error(`the CLABE was stored: ${summary}`);
            if (inMasked < 1) throw new Error(`no masked IN row: ${summary}`);
            return summary;
          } finally {
            await db.end();
          }
        },
      },
    },
  ],
});
