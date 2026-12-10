/**
 * natural-language T19f (S23; backend sale-cancel contract §4.3): the refund
 * account of a paid cancel — a CLABE (18 digits, check digit with weights
 * 3, 7, 1) and the holder's name — read deterministically from the
 * customer's message(s). Pure, no I/O. The CLABE is financial data: the
 * caller keeps it in memory only for the pending step, never logs it and
 * never lets it reach the model (the turn's text becomes
 * `CLABE_PLACEHOLDER`).
 */

import {
  ACCOUNT_DIGITS_MIN,
  CLABE_LENGTH,
  clabeCheckDigit,
  cueNextTo,
  digitRuns,
  isValidClabe,
} from '../../conversation-transcript/domain/clabe-mask';

/** What the model session records instead of a message with a CLABE. */
export const CLABE_PLACEHOLDER = '[CLABE capturada]';

export { CLABE_LENGTH, ACCOUNT_DIGITS_MIN, clabeCheckDigit, isValidClabe };
/** Shorter runs in a reply to the account question are a wrong number
 *  (account, card, phone): the customer is told the CLABE has 18 digits. */
const ACCOUNT_CANDIDATE_MIN = 10;
const MAX_TEXT = 500;
const HOLDER_MIN = 2;
const HOLDER_MAX = 120;
const HOLDER_MAX_WORDS = 8;

export const clabeLast4 = (clabe: string): string => clabe.slice(-4);

/**
 * T19g: an account-like number (≥ 15 digits, any separator). Two or more
 * phones / bare folios typed in a row are not one (they stay separate).
 */
export function containsAccountNumber(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  return digitRuns(text).some((run) => run.digits.length >= ACCOUNT_DIGITS_MIN);
}

const digitCount = (text: string): number => text.replace(/\D/g, '').length;

/** T19g: a number of 10+ digits: while the account question is open, it is
 *  the customer's attempt at the CLABE (a card, a typo) and never reaches
 *  the model or the session. T19h (W2): 10+ digits in total, whatever
 *  separates them («012;180;…»). */
export function containsAccountCandidate(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  return digitCount(text) >= ACCOUNT_CANDIDATE_MIN;
}

/** What the model sees instead of an account-like number in a message
 *  that is not about a refund account (a payment reference, a tracking
 *  number): the rest of the message routes on. */
export const ACCOUNT_NUMBER_PLACEHOLDER = '[número omitido]';

/** Every account-like run (≥ 15 digits) replaced by the placeholder. */
export function redactAccountNumbers(text: string): string {
  let redacted = text;
  for (const run of digitRuns(text).reverse())
    if (run.digits.length >= ACCOUNT_DIGITS_MIN)
      redacted =
        redacted.slice(0, run.index) +
        ACCOUNT_NUMBER_PLACEHOLDER +
        redacted.slice(run.index + run.text.length);
  return redacted;
}

/** T19g: words that make a long number a refund account («deposito» is not
 *  one: «le deposito a …» is a payment). */
const ACCOUNT_CUE = /\b(?:clabe|interbancaria|reembols\w*)\b/;
/** T19g: words that make a long number a reference, not an account. */
const REFERENCE_CUE =
  /\b(?:referencia|ref|folio|operacion|rastreo|guia|seguimiento|tracking|autorizacion|ticket|pedido|orden)\b/;

/**
 * T19g: an account number meant as a refund account: a 15+ digit number
 * next to «clabe» / «interbancaria» / «reembolso», or an 18-digit number
 * with a valid CLABE check digit that is not next to a reference word
 * («referencia», «folio», «guía»…). Anything else is not an account.
 */
export function looksLikeRefundAccount(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  return digitRuns(text).some(
    (run) =>
      (run.digits.length >= ACCOUNT_DIGITS_MIN &&
        cueNextTo(text, run, ACCOUNT_CUE)) ||
      (run.digits.length === CLABE_LENGTH &&
        isValidClabe(run.digits) &&
        !cueNextTo(text, run, REFERENCE_CUE)),
  );
}

export type ClabeRead =
  | { readonly kind: 'valid'; readonly digits: string }
  /** Not 18 digits (a card, an account number, a typo). */
  | { readonly kind: 'bad_length' }
  /** 18 digits with a wrong check digit. */
  | { readonly kind: 'bad_check' };

export interface RefundAccountRead {
  /** The longest number of 10+ digits, read as a CLABE; `null` when none. */
  readonly clabe: ClabeRead | null;
  /** The holder's name, when the message carries one. */
  readonly holderName: string | null;
}

const fold = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Words around a CLABE that are not the holder («mi clabe es», «BBVA»). */
const FILLER = new Set([
  'mi',
  'su',
  'la',
  'el',
  'es',
  'y',
  'de',
  'del',
  'a',
  'con',
  'para',
  'por',
  'favor',
  'porfa',
  'gracias',
  'listo',
  'aqui',
  'ahi',
  'esta',
  'va',
  'te',
  'le',
  'se',
  'paso',
  'mando',
  'envio',
  'dejo',
  'clabe',
  'interbancaria',
  'cuenta',
  'numero',
  'nombre',
  'titular',
  'beneficiario',
  'reembolso',
  'banco',
  'bancaria',
  'bbva',
  'bancomer',
  'banamex',
  'citibanamex',
  'santander',
  'banorte',
  'hsbc',
  'scotiabank',
  'inbursa',
  'azteca',
  'nu',
  'bancoppel',
  'coppel',
  'banregio',
  'afirme',
  'spin',
  'stp',
  'hey',
  // Not «mercado» / «pago»: «Mercado» is a common surname.
]);

/** Words a holder's name never has (a reply that is not a name). */
const STOP = new Set([
  'no',
  'si',
  'ok',
  'okay',
  'sale',
  'claro',
  'bueno',
  'perfecto',
  'hola',
  'buenas',
  'buenos',
  'tardes',
  'dias',
  'noches',
  'dejeme',
  'dejame',
  'buscarla',
  'buscar',
  'busco',
  'checo',
  'checar',
  'reviso',
  'momento',
  'segundo',
  'ahorita',
  'ahora',
  'luego',
  'espere',
  'espera',
  'esperame',
  'tengo',
  'tiene',
  'donde',
  'como',
  'que',
  'cual',
  'quiero',
  'quiere',
  'cancelar',
  'cancela',
  'cancelen',
  'pedido',
  'mejor',
  'siempre',
  'ya',
  'un',
  'una',
  'tarjeta',
  'efectivo',
  'correcto',
  'correcta',
  'bien',
  'mal',
]);

/** Allowed inside a name only («María de la Luz», «Van der Berg»). */
const PARTICLE = new Set([
  'de',
  'del',
  'la',
  'las',
  'los',
  'y',
  'van',
  'von',
  'der',
  'da',
  'di',
  'san',
  'santa',
]);

const NAME_WORD = /^\p{L}[\p{L}'’.-]*$/u;
const trimWord = (word: string): string =>
  word.replace(/^[«"'(]+|[».,:;!"')]+$/gu, '');

/** «a nombre de X», «el titular es X», «titular: X». */
const HOLDER_PREFIX =
  /(?:a\s+nombre\s+de|(?:el|la)\s+titular\s+es|nombre\s+del\s+titular(?:\s+es)?|titular(?:\s+es)?|beneficiari[oa](?:\s+es)?)\s*[:-]?\s*([^\n,;|]+)/iu;

/** The words of a holder's name, or `null` when they are not one. */
function holderFrom(words: readonly string[], minWords: number): string | null {
  const clean = words.map(trimWord).filter((word) => word !== '');
  let start = 0;
  let end = clean.length;
  while (start < end && FILLER.has(fold(clean[start]))) start += 1;
  while (end > start && FILLER.has(fold(clean[end - 1]))) end -= 1;
  const name = clean.slice(start, end);
  if (name.length < minWords || name.length > HOLDER_MAX_WORDS) return null;
  for (let i = 0; i < name.length; i += 1) {
    const word = name[i];
    const folded = fold(word);
    if (!NAME_WORD.test(word) || STOP.has(folded)) return null;
    const edge = i === 0 || i === name.length - 1;
    if (FILLER.has(folded) && (edge || !PARTICLE.has(folded))) return null;
  }
  const holder = name.join(' ');
  return holder.length >= HOLDER_MIN && holder.length <= HOLDER_MAX
    ? holder
    : null;
}

function readHolder(rest: string): string | null {
  if (/[?¿]/.test(rest)) return null;
  const prefixed = HOLDER_PREFIX.exec(rest);
  if (prefixed !== null) return holderFrom(prefixed[1].split(/\s+/), 1);
  for (const segment of rest.split(/[\n,;|]+/)) {
    const holder = holderFrom(segment.trim().split(/\s+/), 2);
    if (holder !== null) return holder;
  }
  return null;
}

/**
 * The CLABE and the holder of one message. The longest digit run of 10+
 * digits is the CLABE candidate (validated: length, then check digit); the
 * rest of the message is searched for the holder's name.
 */
export function readRefundAccount(text: unknown): RefundAccountRead {
  if (typeof text !== 'string' || text.length > MAX_TEXT)
    return { clabe: null, holderName: null };
  const runs = digitRuns(text).filter(
    (run) => run.digits.length >= ACCOUNT_CANDIDATE_MIN,
  );
  let clabe: ClabeRead | null = null;
  // T19h (W2): 10+ digits split by an unknown separator are an attempt at
  // the CLABE, never read as one: the customer is asked again.
  if (runs.length === 0 && digitCount(text) >= ACCOUNT_CANDIDATE_MIN)
    clabe = { kind: 'bad_length' };
  if (runs.length > 0) {
    const digits = runs
      .map((run) => run.digits)
      .reduce((a, b) => (b.length > a.length ? b : a));
    clabe =
      digits.length !== CLABE_LENGTH
        ? { kind: 'bad_length' }
        : isValidClabe(digits)
          ? { kind: 'valid', digits }
          : { kind: 'bad_check' };
  }
  let rest = text;
  for (const run of [...runs].reverse())
    rest =
      rest.slice(0, run.index) + '\n' + rest.slice(run.index + run.text.length);
  return { clabe, holderName: readHolder(rest) };
}
