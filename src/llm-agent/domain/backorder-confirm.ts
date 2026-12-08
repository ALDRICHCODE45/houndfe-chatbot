import { classifyConfirmationReply } from './confirmation-reply';

/**
 * Restock backorder T5b (S6): the typed words that confirm a RESERVED
 * backorder. Whole message only, from a closed lexicon: the shared bare yes
 * (`classifyConfirmationReply`: «sí», «ok», «dale», «confirmo»…) plus the few
 * phrases that name the wish itself («sí lo quiero», «lo confirmo»). Anything
 * carrying a correction, a condition, a question or other content is not a
 * confirmation and stays with the other flows.
 */
const EXTRA = new Set([
  'lo quiero',
  'si lo quiero',
  'si lo quiero por favor',
  'lo confirmo',
  'si lo confirmo',
  'confirmo mi pedido',
  'si confirmo mi pedido',
  'confirmo mi pedido apartado',
  'quiero confirmar',
  'quiero confirmar mi pedido',
]);

const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/*
 * natural-language T6 (S7): a confirmation inside a longer message that
 * points at the arrived backorder («Hola, vi que ya llegó mi apartado, sí lo
 * quiero», «oiga ya llegó lo mío no? lo quiero confirmar»). Two parts must
 * both be there: the wish («lo quiero», «me lo quedo», «quiero confirmar»,
 * «confirmo») and the backorder («ya llegó», «apartado», «lo que aparté»,
 * «encargo», a folio), or a confirm verb that names it. A negation, a
 * cancel or a status-only question is never a wish.
 */
const WISH =
  /\b(?:(?:si\s+)?(?:lo|la|los|las)\s+quiero(?:\s+confirmar)?|me\s+(?:lo|la|los|las)\s+quedo|quiero\s+confirmar\w*|confirm(?:o|ar|alo|ala|alos|alas|enlo|enla|enlos|enlas|en)\b)/;
const POINTS_AT_BACKORDER =
  /\b(?:ya\s+(?:\w+\s+)?(?:llego|llegaron)|llego\s+lo\s+mio|apartad[oa]s?|apartado|aparte|apartaron|encargo|encargue|reservad[oa]|bo\s*\d{3,})\b/;
const CONFIRM_NAMES_IT =
  /\bconfirm\w*\s+(?:mi|el|lo|la)\s+(?:pedido\s+)?(?:apartad[oa]|apartado|que\s+aparte|encargo|reservad[oa])\b/;
const NOT_A_WISH =
  /\bno\s+(?:(?:lo|la|los|las|me|te|se)\s+){0,2}(?:quiero|quiere|cancel\w*|anul\w*|confirm\w*)|\btodavia\s+no\b|\bya\s+no\b|\bcancel\w*|\banul\w*/;

/**
 * True when a longer message confirms the customer's arrived (RESERVED)
 * backorder. The caller still checks that a RESERVED backorder exists.
 */
export function isBackorderConfirmWish(text: unknown): boolean {
  if (typeof text !== 'string' || text.length > 200) return false;
  // A question tag («ya llegó lo mío, no? lo quiero») is not a negation.
  const words = fold(text.replace(/\bno\s*\?/giu, ' '));
  if (NOT_A_WISH.test(words)) return false;
  if (CONFIRM_NAMES_IT.test(words)) return true;
  return WISH.test(words) && POINTS_AT_BACKORDER.test(words);
}

/** True when the whole message is a confirmation of the reserved backorder. */
export function isBackorderConfirmText(text: unknown): boolean {
  if (typeof text !== 'string' || text.length > 60) return false;
  return classifyConfirmationReply(text) === 'accept' || EXTRA.has(fold(text));
}
