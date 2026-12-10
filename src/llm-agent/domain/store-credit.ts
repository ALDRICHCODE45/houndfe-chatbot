import { bold, money } from './whatsapp-format';

/**
 * natural-language T19i (S23; owner decisions L40-L41; backend sale-cancel
 * contract T4 §8): the customer's store credit («saldo a favor») — a refund
 * kept for the next purchase, usable in the POS and in bot orders, never
 * expiring. The bot tells the balance and offers it at checkout. Usted base
 * copy; the tú forms are curated pairs in `customer-style.ts`. Pure, no I/O.
 */

export const STORE_CREDIT_NONE_REPLY = 'No tiene saldo a favor por ahora.';
export const STORE_CREDIT_BALANCE_FAILED_REPLY =
  'No pude revisar su saldo a favor por ahora. Intente de nuevo en unos minutos.';

/** «Tiene $X de saldo a favor.» / «No tiene saldo a favor por ahora.» */
export function storeCreditBalanceReply(balanceCents: number): string {
  return balanceCents > 0
    ? `Tiene ${money(balanceCents)} de saldo a favor.`
    : STORE_CREDIT_NONE_REPLY;
}

/** The checkout offer, before the order summary. */
export function storeCreditOfferQuestion(balanceCents: number): string {
  return `Tiene ${money(balanceCents)} de saldo a favor. ¿Lo usamos en este pedido?`;
}
/** The part of the offer that identifies it in a styled reply (same in
 *  usted and tú). */
export const STORE_CREDIT_OFFER_MARK = '¿Lo usamos en este pedido?';
/** Short body of the [Sí, usar saldo] [No] buttons. */
export const STORE_CREDIT_OFFER_PROMPT = '¿Usamos su saldo a favor?';

/**
 * The summary / order-created lines of a credit applied to an order of
 * `totalCents` (products + shipping): «*Saldo a favor:* -$X» and «*Resta
 * por pagar: $Y*» (fully covered: «(se paga completo con su saldo a
 * favor)»).
 */
export function storeCreditSummaryLines(
  appliedCents: number,
  totalCents: number,
  /** natural-language T19j (B1): what is left as the backend said
   *  (`debtCents`); absent: total − applied. */
  restCents?: number,
): string[] {
  const rest = restCents ?? Math.max(0, totalCents - appliedCents);
  return [
    `${bold('Saldo a favor:')} -${money(appliedCents)}`,
    rest === 0 && appliedCents >= totalCents
      ? `${bold(`Resta por pagar: ${money(0)}`)} (se paga completo con su saldo a favor)`
      : bold(`Resta por pagar: ${money(rest)}`),
  ];
}

/**
 * natural-language T19j (B1): an order placed with store credit whose
 * remaining amount could not be read (no bank details with a wrong amount).
 * T19k (W-b): nothing is sent proactively; the amount is read (order
 * history) when the customer writes to pay.
 */
export const STORE_CREDIT_REST_PENDING_REPLY =
  'Su pedido quedó registrado con su saldo a favor; cuando quiera pagar lo que resta, escríbame y le confirmo el monto.';

/**
 * natural-language T19k (W-a/W-b): the customer asked to pay (status,
 * details, resume, pay in store) and the rest still could not be read: no
 * amount, no payment buttons.
 */
export const STORE_CREDIT_REST_UNREAD_REPLY =
  'Su pedido ya tiene aplicado su saldo a favor, pero en este momento no pude consultar cuánto resta por pagar. Escríbame de nuevo en unos minutos y se lo confirmo.';

const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** «saldo a favor», «crédito a favor», «monedero». */
const CREDIT_WORDS = /\b(?:saldo|credito)\s+a\s+favor\b|\bmonedero\b/;
/** A bare «saldo» asked about («¿cuánto saldo tengo?», «¿tengo saldo?»,
 *  «¿cuál es mi saldo?», «mi saldo»). */
const BARE_SALDO =
  /\b(?:cuanto\s+saldo|tengo\s+saldo|mi\s+saldo|me\s+queda\w*\s+saldo|quedo\s+saldo|saldo\s+tengo)\b/;
/** Debt or another balance: never the store credit. */
const NOT_CREDIT =
  /\b(?:pendiente\w*|debo|deuda\w*|adeudo\w*|por\s+pagar|falta\w*\s+pagar|tarjeta|celular|recarga\w*|banco|cuenta\s+bancaria)\b/;
/** A request to USE it (checkout), not a question about it. */
const USE_REQUEST = /\b(?:usa|usar|usen|aplica|aplicar|apliquen|paga|pagar)\b/;

/**
 * T19i: the customer asks about their store credit balance. Questions about
 * debt («¿tengo saldo pendiente?», «¿cuánto debo?») or another balance
 * (card, phone) are not; a request to use it is left to the checkout.
 */
export function isStoreCreditBalanceQuestion(text: string): boolean {
  const folded = fold(text);
  if (folded === '' || NOT_CREDIT.test(folded)) return false;
  if (USE_REQUEST.test(folded) && !/\b(?:tengo|cuanto|cual)\b/.test(folded))
    return false;
  return CREDIT_WORDS.test(folded) || BARE_SALDO.test(folded);
}

/** The snapshot fact (model context); `null` when the balance is unknown. */
export function storeCreditFact(
  balanceCents: number | null | undefined,
): string | null {
  if (typeof balanceCents !== 'number') return null;
  return balanceCents > 0
    ? `- Saldo a favor: ${money(balanceCents)} (lo puede usar en sus pedidos).`
    : '- Sin saldo a favor.';
}
