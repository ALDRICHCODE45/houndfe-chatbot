/**
 * T26 (S32): «sí, apártamelo» / «apártalo por favor» — a message that only
 * asks to set something aside (an optional yes or courtesy around one
 * «apartar» form with a clitic). It answers an armed backorder offer like a
 * yes; with no offer it must never reach the model as a checkout command.
 * A bare «sí», «aparte de…» or a request naming a product is not one.
 */

const MAX_LENGTH = 60;

const COURTESY =
  '(?:si|sip|simon|claro|ok|okay|va|dale|orale|perfecto|de acuerdo|por favor|porfa|porfavor|plis|gracias)';
const SET_ASIDE =
  '(?:apart[ae](?:me|nos)?(?:lo|la|los|las)|apart[ae](?:me|nos)|(?:me|nos) (?:lo|la|los|las) (?:apartas|aparta|aparte|apartan|puedes apartar|puede apartar))';
const PATTERN = new RegExp(`^(?:${COURTESY} )*${SET_ASIDE}(?: ${COURTESY})*$`);

export function isSetAsideRequest(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length > MAX_LENGTH) return false;
  const text = raw
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return PATTERN.test(text);
}
