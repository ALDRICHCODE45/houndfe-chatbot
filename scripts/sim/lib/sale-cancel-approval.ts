/**
 * natural-language T19e (S23): shared steps of the cancel approval
 * scenarios (99-cancel-approval*, 99e-cancel-by-staff). A FRESH customer
 * places its own pickup order and pays it by transfer (receipt confirmed by
 * the staff CLI), because only a paid sale goes to approval; the branch is
 * switched to ALWAYS_APPROVAL right before the cancel and the scenario's
 * teardown restores the previous mode, also when a step failed.
 *
 * Staff actions use the backend's staff CLI (`pnpm chatbot-sim:staff`, run
 * from the houndfe-backend checkout, never edited). Long digit runs
 * (phones) are masked in every line written to the transcript.
 */
import { execFile, execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { PLACE_PICKUP_ORDER, backendHistory, placedFolio } from './sale-cancel';
import type { RunContext, Step } from '../scenario';

const run = promisify(execFile);
export const BACKEND_DIR =
  process.env.SIM_BACKEND_DIR ??
  resolve(__dirname, '../../../../houndfe-backend');

const mask = (text: string): string =>
  text
    .replace(/\d{7,}/g, '…')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The staff CLI's environment: the sim's backend URL, and WITHOUT the sim's
 * DATABASE_URL (the chatbot DB): the CLI uses the backend's own DB (L70;
 * a DB-backed command such as remind-cancellation must never get ours).
 */
export function staffEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CHATBOT_SIM_API_URL: process.env.CHATBOT_API_BASE_URL ?? '',
  };
  delete env.DATABASE_URL;
  return env;
}

/** One staff CLI command; its stdout (unmasked: the caller masks). */
export async function staff(args: string[]): Promise<string> {
  const { stdout } = await run(
    'pnpm',
    ['--silent', 'chatbot-sim:staff', ...args],
    { cwd: BACKEND_DIR, env: staffEnv(), timeout: 60_000 },
  );
  return stdout;
}

let helpText: string | null | undefined;

/** The staff CLI usage text (once per process); `null` when it fails. */
function staffHelp(): string | null {
  if (helpText !== undefined) return helpText;
  try {
    helpText = execFileSync(
      'pnpm',
      ['--silent', 'chatbot-sim:staff', '--help'],
      {
        cwd: BACKEND_DIR,
        env: staffEnv(),
        timeout: 60_000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
  } catch (error) {
    // The CLI prints its usage on stderr and exits 1 for --help.
    const { stdout, stderr } = error as { stdout?: unknown; stderr?: unknown };
    const out = [stdout, stderr]
      .filter((part): part is string => typeof part === 'string')
      .join('\n');
    helpText = out.includes('chatbot-sim:staff') ? out : null;
  }
  return helpText;
}

/**
 * The skip reason of an approval scenario: the flag must be on in the shell,
 * and the staff CLI must list every command the scenario uses.
 */
export function approvalSkip(commands: readonly string[]) {
  return (env: NodeJS.ProcessEnv): string | null => {
    if (env.CHATBOT_API_CANCEL_V2 !== 'true')
      return 'needs CHATBOT_API_CANCEL_V2=true in the shell';
    const help = staffHelp();
    if (help === null)
      return `the backend staff CLI did not answer --help (${BACKEND_DIR})`;
    const missing = commands.filter((c) => !help.includes(c));
    return missing.length === 0
      ? null
      : `the backend staff CLI has no ${missing.join(', ')} command yet`;
  };
}

export interface CancelModeSettings {
  botCancelMode: string;
  botCancelApprovalThresholdCents: number | null;
  botCancelApprovalReminderHours: number;
}

/** Per scenario: what to restore and the order under test. */
export interface ApprovalState {
  folio: string;
  saleId: string;
  receiptId: string;
  /** The branch settings before this scenario changed them (`null`: not
   *  changed, nothing to restore). */
  previous: CancelModeSettings | null;
}

export const newApprovalState = (): ApprovalState => ({
  folio: '',
  saleId: '',
  receiptId: '',
  previous: null,
});

const settingsLine = (stdout: string, label: string): CancelModeSettings => {
  const line = stdout
    .split('\n')
    .find((l) => l.trimStart().startsWith(`${label}:`));
  if (line === undefined)
    throw new Error(`set-cancel-mode printed no «${label}:» line`);
  return JSON.parse(line.slice(line.indexOf('{'))) as CancelModeSettings;
};

/** Switch the branch to ALWAYS_APPROVAL, remembering the previous values. */
export function setAlwaysApproval(state: ApprovalState): Step {
  return {
    run: {
      label: 'staff set-cancel-mode ALWAYS_APPROVAL',
      fn: async () => {
        const out = await staff(['set-cancel-mode', 'ALWAYS_APPROVAL']);
        const before = settingsLine(out, 'Antes');
        const now = settingsLine(out, 'Ahora');
        // Only the first change of the run is the value to restore.
        state.previous ??= before;
        if (now.botCancelMode !== 'ALWAYS_APPROVAL')
          throw new Error(`mode is ${now.botCancelMode}`);
        return `cancel mode ${before.botCancelMode} → ${now.botCancelMode}`;
      },
    },
  };
}

/** Teardown: put the previous mode back (no-op when never changed). */
export function restoreCancelMode(state: ApprovalState) {
  return async (): Promise<string> => {
    const previous = state.previous;
    if (previous === null) return 'cancel mode untouched';
    const out = await staff([
      'set-cancel-mode',
      previous.botCancelMode,
      previous.botCancelApprovalThresholdCents === null
        ? 'null'
        : String(previous.botCancelApprovalThresholdCents),
      '--reminder-hours',
      String(previous.botCancelApprovalReminderHours),
    ]);
    const now = settingsLine(out, 'Ahora');
    if (
      now.botCancelMode !== previous.botCancelMode ||
      now.botCancelApprovalThresholdCents !==
        previous.botCancelApprovalThresholdCents ||
      now.botCancelApprovalReminderHours !==
        previous.botCancelApprovalReminderHours
    )
      throw new Error(`restore failed: ${JSON.stringify(now)}`);
    state.previous = null;
    return `cancel mode restored: ${JSON.stringify(now)}`;
  };
}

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

/**
 * Place a pickup order, pay it by transfer (receipt photo → staff
 * confirm-receipt) and check the backend shows it paid and cancellable.
 */
export function placePaidPickupOrder(state: ApprovalState): Step[] {
  const receiptFile = `comprobante.pdf~${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return [
    ...PLACE_PICKUP_ORDER,
    {
      run: {
        label: 'folio of the placed order',
        fn: ({ waId, events }: RunContext) => {
          state.folio = placedFolio(events(), waId);
          return Promise.resolve(state.folio);
        },
      },
    },
    { tap: 'Transferencia' },
    { expect: { contains: 'CLABE' } },
    { document: receiptFile, filename: 'comprobante.pdf' },
    {
      run: {
        label: 'the bot attached the receipt (chatbot DB)',
        fn: async ({ waId }: RunContext) => {
          for (let i = 0; i < 30; i += 1) {
            const found = await attachedReceipt(waId);
            if (found !== null) {
              state.saleId = found.saleId;
              state.receiptId = found.receiptId;
              return `receipt …${state.receiptId.slice(-6)} on sale …${state.saleId.slice(-6)}`;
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
          const out = await staff([
            'confirm-receipt',
            state.saleId,
            state.receiptId,
          ]);
          if (!/CONFIRMED|confirmad|PAID|pagad/i.test(out))
            throw new Error(
              `the staff CLI did not report a confirmation: ${mask(out).slice(0, 240)}`,
            );
          return `staff: ${mask(out).slice(0, 240)}`;
        },
      },
    },
    {
      run: {
        label: 'backend: the order is paid and cancellable',
        fn: async ({ waId }: RunContext) => {
          const row = (await backendHistory(waId)).find(
            (o) => o.folio === state.folio,
          );
          if (row === undefined) throw new Error(`${state.folio} not listed`);
          if (row.paidCents !== 45900 || row.cancellable !== true)
            throw new Error(
              `${state.folio} paid ${row.paidCents} cancellable ${String(row.cancellable)}`,
            );
          return `${state.folio} paid $459.00, cancellable`;
        },
      },
    },
  ];
}

/** «¿Cancelo su pedido *A-…* ($459.00)? Le reembolsamos hasta $459.00.» */
export const PAID_QUESTION =
  '/¿Cancelo (su|tu) pedido \\*A-\\d{6}-\\d{6}\\* \\(\\$459\\.00\\)\\? (Le|Te) reembolsamos hasta \\$459\\.00\\./';

/** The 202 reply: request folio + the expected net (a deduction allowed)
 *  + T19f the masked account. */
export const IN_REVIEW_REPLY =
  '/(Su|Tu) solicitud de cancelación del pedido \\*A-\\d{6}-\\d{6}\\* quedó en revisión con el equipo \\(folio S-\\d+\\); (le|te) aviso por aquí\\. Si la aprueban, (le|te) reembolsamos \\$[\\d,]+\\.\\d{2}(?: \\(se descuenta[^)]*\\))? a la cuenta terminación 1234\\./';

/**
 * natural-language T19f: SYNTHETIC test CLABEs (bank 012, account zeros +
 * 1234; not a real account): a valid check digit, and the same with a wrong
 * one. Only «terminación 1234» may ever come back from the bot.
 */
export const TEST_CLABE = '012180000000001234';
export const TEST_CLABE_BAD_CHECK = '012180000000001235';
export const TEST_HOLDER = 'Carla Prueba Sim';

/** «Para el reembolso necesito una cuenta: mándeme la CLABE…». */
export const ACCOUNT_ASK =
  '/Para el reembolso necesito una cuenta: (mándeme|mándame) la CLABE \\(18 dígitos\\) y el nombre del titular\\./';

/** T19i: «¿Cómo prefiere su reembolso de $459.00?» (paid in money). */
export const REFUND_CHOICE =
  '/¿Cómo (prefiere su|prefieres tu) reembolso de \\$459\\.00\\?/';

/** T19i: the destination choice after [Sí, cancelar] on a paid order. */
export const REFUND_CHOICE_STEP: Step = {
  expect: {
    regex: REFUND_CHOICE,
    buttons: ['Transferencia', 'Saldo a favor'],
  },
};

/**
 * T19f: the refund-account steps after [Sí, cancelar] on a paid order (the
 * backend T3 answers 422 REFUND_DESTINATION_REQUIRED to the first POST): an
 * invalid CLABE is refused locally, the valid one is read back masked and
 * [Sí, es correcta] POSTs it. T19i: the destination choice comes first and
 * [Transferencia] leads to the account question.
 */
export function giveRefundAccount(): Step[] {
  return [
    REFUND_CHOICE_STEP,
    { tap: 'Transferencia' },
    { expect: { regex: ACCOUNT_ASK } },
    { send: TEST_CLABE_BAD_CHECK },
    {
      expect: {
        regex:
          '/Esa CLABE no es válida\\. (Revise|Revisa) los 18 dígitos y (mándemela|mándamela) otra vez\\./',
      },
    },
    // T19g: double spaces between the digit groups (the T19f reader split
    // them), the holder in a second message.
    { send: 'mi clabe es 0121  8000  0000  0012  34' },
    { expect: { regex: '/¿A nombre de quién está la cuenta\\?/' } },
    { send: `a nombre de ${TEST_HOLDER}` },
    {
      expect: {
        regex: `/La cuenta para (su|tu) reembolso es la CLABE con terminación 1234, a nombre de ${TEST_HOLDER}\\. ¿Es correcta\\?/`,
        not: '/0121800000/',
        buttons: ['Sí, es correcta', 'Corregir'],
      },
    },
    { tap: 'Sí, es correcta' },
  ];
}

/** Ask to cancel, confirm, get the 202 and check the backend request. */
export function requestCancelInReview(state: ApprovalState): Step[] {
  return [
    setAlwaysApproval(state),
    { send: 'oye, siempre no, cancela mi pedido por favor' },
    {
      expect: {
        regex: PAID_QUESTION,
        buttons: ['Sí, cancelar', 'No'],
      },
    },
    { tap: 'Sí, cancelar' },
    // T19f (backend T3): the refund account before the request is created.
    ...giveRefundAccount(),
    { expect: { regex: IN_REVIEW_REPLY } },
    {
      run: {
        label: 'backend: the order is still active with an open request',
        fn: async ({ waId }: RunContext) => {
          const row = (await backendHistory(waId)).find(
            (o) => o.folio === state.folio,
          );
          if (row === undefined) throw new Error(`${state.folio} not listed`);
          if (
            row.cancelBlockReason !== 'CANCEL_PENDING_APPROVAL' ||
            row.pendingCancellation?.folio == null
          )
            throw new Error(
              `${state.folio} block ${String(row.cancelBlockReason)} request ${JSON.stringify(row.pendingCancellation ?? null)}`,
            );
          return `${state.folio} in review (${row.pendingCancellation.folio})`;
        },
      },
    },
  ];
}

/** The open request's folio (S-…) of the order under test. */
export async function requestFolio(
  waId: string,
  state: ApprovalState,
): Promise<string> {
  const row = (await backendHistory(waId)).find((o) => o.folio === state.folio);
  const folio = row?.pendingCancellation?.folio;
  if (folio == null) throw new Error(`${state.folio} has no open request`);
  return folio;
}

/** A staff CLI step on the order's open request. */
export function staffOnRequest(
  state: ApprovalState,
  label: string,
  args: (requestFolio: string) => string[],
): Step {
  return {
    run: {
      label,
      fn: async ({ waId }: RunContext) => {
        const out = await staff(args(await requestFolio(waId, state)));
        return `staff: ${mask(out).slice(0, 240)}`;
      },
    },
  };
}

/** Backend check: the order is listed, active, cancellable, no request. */
export function stillActive(state: ApprovalState): Step {
  return {
    run: {
      label: 'backend: the order goes on (cancellable, no open request)',
      fn: async ({ waId }: RunContext) => {
        const row = (await backendHistory(waId)).find(
          (o) => o.folio === state.folio,
        );
        if (row === undefined) throw new Error(`${state.folio} not listed`);
        if (row.cancellable !== true || row.pendingCancellation != null)
          throw new Error(
            `${state.folio} cancellable ${String(row.cancellable)} request ${JSON.stringify(row.pendingCancellation ?? null)}`,
          );
        return `${state.folio} active, cancellable, no open request`;
      },
    },
  };
}
