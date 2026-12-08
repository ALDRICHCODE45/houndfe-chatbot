/**
 * natural-language T1 S4(a): the customer asks the bot to forget their data.
 * The request never deletes by itself: the bot asks a confirmation first
 * (see `MinimalCatalogAgentService`), so recognising a few more phrasings
 * («bórrame mis datos», «borren toda mi información») is safe.
 */
import { isForgetMyDataRequest } from '../../customer-profile/domain/customer-profile-signals';
import { classifyConfirmationReply } from './confirmation-reply';
import { customerOwnText } from './customer-style';

const fold = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** «bórrame / borren / elimina / olvida … mis datos / mi información». */
const FORGET_MORE =
  /\b(?:borr|elimin|olvid)\w*\b[^.?!]{0,30}?\b(?:mis datos|(?:toda )?mi informacion)\b/;
/** Checkout data is not the profile («borra mis datos de entrega»). */
const CHECKOUT_DATA = /\b(?:mis datos|mi informacion) de (?:entrega|envio)\b/;
/** «no borres mis datos». */
const NEGATED = /\bno\s+(?:\w+\s+)?(?:borr|elimin|olvid)\w*/;

/** A request to forget the customer's stored data (profile and pets). */
export function isForgetDataRequest(text: string): boolean {
  if (typeof text !== 'string') return false;
  const own = fold(customerOwnText(text));
  // natural-language T4 (corpus finding): «no borres mis datos» is never
  // a request, whichever phrasing matched.
  if (NEGATED.test(own)) return false;
  if (isForgetMyDataRequest(text)) return true;
  return FORGET_MORE.test(own) && !CHECKOUT_DATA.test(own);
}

/** «sí, bórralos», «bórralos por favor», «adelante, bórralos». */
const ERASE_YES =
  /^(?:(?:si|claro|ok|va|dale|adelante) )*(?:bor+|elimin)(?:a|alo|ala|alos|alas|en|enlos|elos|elo|ar)(?: (?:todo|por favor|porfa|gracias))*$/;

/**
 * The answer to the forget-data confirmation: `accept` only for a clear,
 * whole-message yes; `decline` for a clear no; `null` for anything else
 * (a question, a condition, another request).
 */
export function classifyForgetDataConfirmation(
  text: string,
): 'accept' | 'decline' | null {
  const verdict = classifyConfirmationReply(text);
  if (verdict !== null) return verdict;
  if (typeof text !== 'string' || text.length > 80 || /[?¿]/.test(text))
    return null;
  const words = fold(text)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/([a-z])\1+/g, '$1')
    .trim();
  return ERASE_YES.test(words) ? 'accept' : null;
}
