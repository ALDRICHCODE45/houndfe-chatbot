import { isBackorderCancelAsk } from './action-guards';
import { classifyBackorderRequest } from './backorder-requests';

/**
 * natural-language T19b (S23): deterministic reading of a typed request to
 * cancel a PLACED order (folio A-…). Pure and conservative: anything unclear
 * is `null` and the turn keeps its other routes (the model still has the
 * cancelMyOrder tool).
 *
 * A request needs a cancel verb («cancela», «anula», «ya no quiero…») that
 * is not negated, is not a question about cancelling, and names an order:
 * a sale folio (`folio`), a generic order noun («mi pedido», «la compra»;
 * `generic: true`) or a reference to a listed order («el otro», «el de
 * 459», «el primero»; `generic: false`, resolved by the caller against the
 * bot's last messages). Backorder wording («por reposición», «lo que
 * aparté», a BO- folio) is never ours (cancelMyBackorder's flow).
 */
export interface SaleCancelRequest {
  /** The sale folio the customer wrote (upper case), or `null`. */
  readonly folio: string | null;
  /** Only a generic order noun: no folio and no reference. */
  readonly generic: boolean;
}

const MAX_LENGTH = 200;

/** Lower case, no accents; punctuation becomes `|` so a clause never leaks. */
const normalize = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[,;.:!?¿¡]+/g, ' | ')
    .replace(/[^\p{L}\p{N}|-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const CANCEL_VERB: readonly RegExp[] = [
  /\b(?:cancel\w*|anul\w*)\b/,
  /\bya\s+no\s+(?:lo\s+|la\s+|me\s+)?(?:quiero|necesito|voy\s+a\s+querer|interesa)\b/,
];
const CANCEL_NEGATED = /\bno\s+(?:\w+\s+){0,2}(?:cancel\w*|anul\w*)\b/;
const CANCEL_POLICY =
  /\b(?:si\s+(?:lo\s+|la\s+|los\s+|las\s+)?(?:cancel|anul)\w*|hasta\s+cuando|que\s+pasa\s+si|cuanto\s+(?:tiempo|cuesta|cobran)|me\s+cobra\w*|cobran|puedo|se\s+puede)\b/;
/** A sale folio (never a BO- backorder folio). */
const SALE_FOLIO = /\b(?!bo\b)([a-z]{1,3})\s*-\s*(\d[\d-]*\d)\b/;
const ORDER_NOUN =
  /\b(?:el|mi|su|ese|este|esa|esta|la|nuestro|nuestra)\s+(?:pedido|orden|compra)\b/;
const ORDER_REFERENCE =
  /\b(?:(?:el|la)\s+otr[oa]|(?:el|la|ese|esa)\s+de\s+\S+|(?:el|la)\s+(?:primer[oa]?|segund[oa]|tercer[oa]?))\b/;
/** Something else is cancelled (cart, appointment, invoice…). */
const OTHER_OBJECT =
  /\b(?:cancel|anul)\w*\s+(?:(?:el|la|los|las|mi|su|esa|ese)\s+)?(?:factura|facturas|envio|busqueda|cita|llamada|tarjeta|suscripcion|cuenta|carrito)\b/;

export function classifySaleCancelRequest(
  text: unknown,
): SaleCancelRequest | null {
  if (typeof text !== 'string' || text.length > MAX_LENGTH) return null;
  const rest = normalize(text);
  if (rest === '') return null;
  if (!CANCEL_VERB.some((pattern) => pattern.test(rest))) return null;
  if (CANCEL_NEGATED.test(rest) || OTHER_OBJECT.test(rest)) return null;
  if (/[?¿]/.test(text) && CANCEL_POLICY.test(rest)) return null;
  if (/\bque\s+pasa\s+si\b/.test(rest)) return null;
  // Backorder wording belongs to the backorder flow.
  if (classifyBackorderRequest(text)?.explicit === true) return null;
  if (/\bbo\s*-?\s*\d/.test(rest)) return null;
  const folio = SALE_FOLIO.exec(rest);
  if (folio !== null)
    return {
      folio: `${folio[1]}-${folio[2]}`.toUpperCase(),
      generic: false,
    };
  if (ORDER_REFERENCE.test(rest)) return { folio: null, generic: false };
  if (ORDER_NOUN.test(rest)) return { folio: null, generic: true };
  return null;
}

/**
 * The cancelMyOrder guard: a request to cancel (not a question about
 * cancelling, not «no lo cancelen» / «déjalo así», not another object) and
 * not about a backorder (a BO- folio goes to cancelMyBackorder).
 */
export function isPlacedOrderCancelAsk(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  if (/\bbo\s*-?\s*\d/i.test(text)) return false;
  return isBackorderCancelAsk(text);
}

/** The sale folio a message names (upper case), or `null`. */
export function saleFolioIn(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const match = SALE_FOLIO.exec(normalize(text));
  return match === null ? null : `${match[1]}-${match[2]}`.toUpperCase();
}

/** T19e: what a withdraw of a cancel request names. */
export interface SaleCancelWithdraw {
  /** The sale folio the customer wrote (upper case), or `null`. */
  readonly folio: string | null;
}

/** «ya no quiero cancelarlo», «no lo cancelen», «ya no lo cancelen». */
const WITHDRAW_NEGATED_CANCEL =
  /\b(?:ya\s+)?no\s+(?:\w+\s+){0,2}(?:cancel\w*|anul\w*)\b/;
/** «déjalo así», «mejor déjelo así», «déjenlo así». */
const WITHDRAW_KEEP = /\bdej(?:a|e|en)(?:lo|la)\s+asi\b/;
/** «siempre sí lo quiero», «sí lo quiero siempre». */
const WITHDRAW_WANTS =
  /\b(?:siempre\s+si\s+(?:lo|la)\s+quiero|si\s+(?:lo|la)\s+quiero\s+siempre)\b/;
/** «retira mi solicitud (de cancelación)», «cancela la cancelación». */
const WITHDRAW_REQUEST =
  /\b(?:retir\w*\s+(?:la\s+|mi\s+|su\s+)?(?:solicitud|cancelacion)|cancel\w*\s+(?:la\s+|mi\s+)?(?:solicitud\s+de\s+)?cancelacion)\b/;

/**
 * natural-language T19e (S23): «ya no quiero cancelarlo», «déjalo así»,
 * «mejor no lo cancelen», «retira mi solicitud de cancelación» — the
 * customer takes back a cancel request. Pure and conservative; the caller
 * acts only while a cancellation of the customer is in review, so a «déjalo
 * así» about anything else routes on. A question («¿no que ya estaba
 * cancelado?») or backorder wording is never a withdraw.
 */
export function classifySaleCancelWithdraw(
  text: unknown,
): SaleCancelWithdraw | null {
  if (typeof text !== 'string' || text.length > MAX_LENGTH) return null;
  if (/[?¿]/.test(text)) return null;
  const rest = normalize(text);
  if (rest === '') return null;
  if (/\bbo\s*-?\s*\d/.test(rest)) return null;
  if (classifyBackorderRequest(text)?.explicit === true) return null;
  if (
    !WITHDRAW_NEGATED_CANCEL.test(rest) &&
    !WITHDRAW_KEEP.test(rest) &&
    !WITHDRAW_WANTS.test(rest) &&
    !WITHDRAW_REQUEST.test(rest)
  )
    return null;
  return { folio: saleFolioIn(text) };
}
