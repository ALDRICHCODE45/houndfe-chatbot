/**
 * natural-language T19f (S23; backend sale-cancel contract §4.3): the refund
 * account of a paid cancel — a CLABE (18 digits, check digit with weights
 * 3, 7, 1) and the holder's name — read deterministically from the
 * customer's message(s). Pure, no I/O. The CLABE is financial data: the
 * caller keeps it in memory only for the pending step, never logs it and
 * never lets it reach the model (the turn's text becomes
 * `CLABE_PLACEHOLDER`).
 */

/** What the model session records instead of a message with a CLABE. */
export const CLABE_PLACEHOLDER = '[CLABE capturada]';

export const CLABE_LENGTH = 18;
/** A digit run this long is treated as an account / card number: it never
 *  reaches the model (a phone is 10 digits, a folio 12). */
export const ACCOUNT_DIGITS_MIN = 15;
/** Shorter runs in a reply to the account question are a wrong number
 *  (account, card, phone): the customer is told the CLABE has 18 digits. */
const ACCOUNT_CANDIDATE_MIN = 10;
const MAX_TEXT = 500;
const HOLDER_MIN = 2;
const HOLDER_MAX = 120;
const HOLDER_MAX_WORDS = 8;

/** Digits with single spaces, dots or dashes between them. */
const DIGIT_RUN = /\d(?:[ \t.-]?\d)+/g;

const digitsOf = (run: string): string => run.replace(/\D/g, '');

/** The 18th digit for the first 17 (`null` when they are not 17 digits). */
export function clabeCheckDigit(first17: string): number | null {
  if (!/^\d{17}$/.test(first17)) return null;
  const weights = [3, 7, 1];
  let sum = 0;
  for (let i = 0; i < 17; i += 1)
    sum += (Number(first17[i]) * weights[i % 3]) % 10;
  return (10 - (sum % 10)) % 10;
}

export function isValidClabe(value: string): boolean {
  if (!/^\d{18}$/.test(value)) return false;
  return clabeCheckDigit(value.slice(0, 17)) === Number(value[17]);
}

export const clabeLast4 = (clabe: string): string => clabe.slice(-4);

/** True when the text carries an account-like number (≥ 15 digits). */
export function containsAccountNumber(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  return (text.match(DIGIT_RUN) ?? []).some(
    (run) => digitsOf(run).length >= ACCOUNT_DIGITS_MIN,
  );
}

/** What the model sees instead of an account-like number in a message
 *  that is not about a refund account (a payment reference, a tracking
 *  number): the rest of the message routes on. */
export const ACCOUNT_NUMBER_PLACEHOLDER = '[número omitido]';

/** Every account-like run (≥ 15 digits) replaced by the placeholder. */
export function redactAccountNumbers(text: string): string {
  return text.replace(DIGIT_RUN, (run) =>
    digitsOf(run).length >= ACCOUNT_DIGITS_MIN
      ? ACCOUNT_NUMBER_PLACEHOLDER
      : run,
  );
}

/**
 * An account number meant as a refund account: an 18-digit run (a CLABE)
 * or an account-like number next to «clabe», «cuenta», «reembolso».
 */
export function looksLikeRefundAccount(text: unknown): boolean {
  if (!containsAccountNumber(text)) return false;
  const value = text as string;
  if (
    (value.match(DIGIT_RUN) ?? []).some(
      (run) => digitsOf(run).length === CLABE_LENGTH,
    )
  )
    return true;
  return /\b(?:clabe|cuenta|interbancaria|reembols\w*|deposit\w*)\b/.test(
    fold(value),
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
  const runs = (text.match(DIGIT_RUN) ?? []).filter(
    (run) => digitsOf(run).length >= ACCOUNT_CANDIDATE_MIN,
  );
  let clabe: ClabeRead | null = null;
  if (runs.length > 0) {
    const digits = runs
      .map(digitsOf)
      .reduce((a, b) => (b.length > a.length ? b : a));
    clabe =
      digits.length !== CLABE_LENGTH
        ? { kind: 'bad_length' }
        : isValidClabe(digits)
          ? { kind: 'valid', digits }
          : { kind: 'bad_check' };
  }
  let rest = text;
  for (const run of runs) rest = rest.split(run).join('\n');
  return { clabe, holderName: readHolder(rest) };
}
