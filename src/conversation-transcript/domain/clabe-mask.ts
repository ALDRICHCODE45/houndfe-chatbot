/**
 * natural-language T19g (S23, verify of 081f49d6): CLABE detection shared by
 * the transcript (masked once before the store and the MESSAGE_MIRROR), the
 * team requests (`needs`) and the refund-account capture. Pure, no I/O.
 *
 * A CLABE is 18 digits with a check digit (weights 3, 7, 1). Customers type
 * it with any separator: spaces (double, NBSP, thin, narrow NBSP), tabs,
 * newlines, dots, dashes (incl. « - », en/em dash), slashes, underscores.
 * T19h: commas too («012,180,…»); comma lists of phones / folios stay
 * separate numbers and prices («$1,234.00») stay short runs.
 */

export const CLABE_LENGTH = 18;
/** A digit run this long next to an account word is an account number. */
export const ACCOUNT_DIGITS_MIN = 15;

/** Up to 3 separator characters between two digits of one number. */
const SEPARATOR = '[\\s.,\\-–—/_\\u00A0\\u2009\\u202F]';
const DIGIT_RUN_SOURCE = `\\d(?:${SEPARATOR}{0,3}\\d)+`;
/** A separator that ends one number when the parts look like phones /
 *  folios: a newline, a slash, two+ spaces, « - ». */
const STRONG_SEPARATOR = /\n|\/|_|\s{2,}|\s[-–—]\s/;
/** Phones (10 digits) and bare folios (12): two or more in a row stay
 *  separate numbers. 10 / 12 never add up to 18, so a CLABE never splits. */
const SINGLE_LENGTHS = new Set([10, 12]);

export interface DigitRun {
  /** The run as typed (separators included). */
  readonly text: string;
  readonly index: number;
  /** Only the digits. */
  readonly digits: string;
}

const onlyDigits = (text: string): string => text.replace(/\D/g, '');

/** Two+ phones / folios typed in a row, or `null` when it is one number. */
function splitList(run: string, index: number): DigitRun[] | null {
  for (const splitter of [STRONG_SEPARATOR, new RegExp(`${SEPARATOR}+`)]) {
    const parts: DigitRun[] = [];
    let offset = 0;
    for (const piece of run.split(new RegExp(splitter.source, 'g'))) {
      const at = run.indexOf(piece, offset);
      offset = at + piece.length;
      const trimmed = piece.replace(/^\D+|\D+$/g, '');
      if (trimmed === '') continue;
      parts.push({
        text: trimmed,
        index: index + at + piece.indexOf(trimmed),
        digits: onlyDigits(trimmed),
      });
    }
    if (
      parts.length >= 2 &&
      parts.every((part) => SINGLE_LENGTHS.has(part.digits.length))
    )
      return parts;
  }
  return null;
}

/** Every number in the text, a separator-joined run counted as one. */
export function digitRuns(text: string): DigitRun[] {
  const runs: DigitRun[] = [];
  for (const match of text.matchAll(new RegExp(DIGIT_RUN_SOURCE, 'g'))) {
    const index = match.index;
    runs.push(
      ...(splitList(match[0], index) ?? [
        { text: match[0], index, digits: onlyDigits(match[0]) },
      ]),
    );
  }
  return runs;
}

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

const fold = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const CUE_BEFORE_CHARS = 40;
const CUE_AFTER_CHARS = 30;

/**
 * True when `cue` matches the words right before the run (up to 40 chars,
 * after the previous number) or right after it (up to 30 chars, before the
 * next number): «mi clabe es 0121…», «0121… es para el reembolso».
 */
export function cueNextTo(text: string, run: DigitRun, cue: RegExp): boolean {
  const before = text.slice(
    Math.max(0, run.index - CUE_BEFORE_CHARS),
    run.index,
  );
  const lastDigit = before.search(/\d(?!.*\d)/s);
  const after = text.slice(
    run.index + run.text.length,
    run.index + run.text.length + CUE_AFTER_CHARS,
  );
  const nextDigit = after.search(/\d/);
  return (
    cue.test(fold(lastDigit === -1 ? before : before.slice(lastDigit + 1))) ||
    cue.test(fold(nextDigit === -1 ? after : after.slice(0, nextDigit)))
  );
}

/** Account words for the transcript mask (staff never needs the account). */
const MASK_CUE = /\b(?:clabe|cuenta|interbancaria|reembols\w*)\b/;

export const maskedClabe = (digits: string): string =>
  `CLABE •••• ${digits.slice(-4)}`;

/**
 * T19h (W1): the valid CLABEs inside a run longer than 18 digits (a CLABE
 * typed next to a phone or an amount: «0121…1234 5512345678»): any
 * contiguous group of its digit groups with 18 digits in total that passes
 * the check digit. The other groups stay visible.
 */
function clabesInside(run: DigitRun): DigitRun[] {
  const pieces = [...run.text.matchAll(/\d+/g)].map((match) => ({
    index: match.index,
    digits: match[0],
  }));
  const found: DigitRun[] = [];
  let i = 0;
  while (i < pieces.length) {
    let digits = '';
    let end = -1;
    for (let j = i; j < pieces.length && digits.length < CLABE_LENGTH; j += 1) {
      digits += pieces[j].digits;
      if (digits.length === CLABE_LENGTH && isValidClabe(digits)) end = j;
    }
    if (end === -1) {
      i += 1;
      continue;
    }
    const last = pieces[end];
    const from = pieces[i].index;
    found.push({
      text: run.text.slice(from, last.index + last.digits.length),
      index: run.index + from,
      digits,
    });
    i = end + 1;
  }
  return found;
}

/**
 * The text with every valid CLABE (and every 15+ digit number next to
 * «clabe» / «cuenta» / «interbancaria» / «reembolso») replaced by
 * «CLABE •••• 1234». Other long numbers (payment references, tracking
 * numbers, phones) are kept: staff needs them. T19h: a valid CLABE joined
 * to another number by separators is masked alone.
 */
export function maskClabes(text: string): string {
  if (typeof text !== 'string' || text === '') return text;
  const runs: DigitRun[] = [];
  for (const run of digitRuns(text)) {
    if (
      (run.digits.length === CLABE_LENGTH && isValidClabe(run.digits)) ||
      (run.digits.length >= ACCOUNT_DIGITS_MIN &&
        cueNextTo(text, run, MASK_CUE))
    )
      runs.push(run);
    else if (run.digits.length > CLABE_LENGTH) runs.push(...clabesInside(run));
  }
  let masked = text;
  for (const run of [...runs].reverse())
    masked =
      masked.slice(0, run.index) +
      maskedClabe(run.digits) +
      masked.slice(run.index + run.text.length);
  return masked;
}
