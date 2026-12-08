/**
 * natural-language T1 S4(b): the reply to the backorder offer that follows a
 * RESTOCK estimate («¿Quiere que se lo apartemos en cuanto llegue?»).
 *
 * Only a CLEAR answer counts: a whole-message yes / no (the shared
 * confirmation lexicon), the set-aside button title typed out, or a yes with
 * a single count («sí pero solo 2», «apártame 3», «quiero 4»). Anything else
 * — a question («sí, ¿y cuándo llega?»), a hesitation («déjame pensarlo»),
 * two counts, a measure («el de 2 kg») — is `null`: the offer stays armed and
 * the model answers the message.
 */
import { isSetAsideRequest } from './backorder-set-aside';
import { classifyConfirmationReply } from './confirmation-reply';
import { statedUnitCount } from './minimal-cart-request';

export type BackorderOfferReply =
  | { readonly kind: 'accept'; readonly quantity: number | null }
  | { readonly kind: 'decline' };

const MAX_LENGTH = 80;
/** Mirrors `BACKORDER_QUANTITY_MAX` (the gate's payload cap). */
const QUANTITY_MAX = 999;

const GREETING =
  '(?:hola|buenas|buenos dias|buen dia|buenas tardes|buenas noches|oye|oiga)';
const YES =
  '(?:si|sip|simon|claro|ok|okay|okey|va|vale|sale|dale|orale|perfecto|bueno|de acuerdo|esta bien|por favor|porfa)';
const LIMIT =
  '(?:pero|solo|solamente|nomas|namas|nada mas|unicamente|que sean|mejor)';
const ASK =
  '(?:quiero|quisiera|dame|deme|denme|ponme|pongame|apartame|apartenme|aparteme|apartame nada mas|me apartas|me aparta|me aparte|me apartan|me puedes apartar|me puede apartar)';
const COUNT =
  '(?:\\d{1,4}|un par|una|uno|un|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)';
const UNIT =
  '(?:piezas?|pzas?|pz|unidades?|bolsas?|costales?|bultos?|latas?|cajas?|sacos?|paquetes?|botes?|frascos?)';
const COURTESY = '(?:por favor|porfa|porfavor|plis|gracias)';

/**
 * natural-language T4 (corpus finding): two short affirmatives together
 * («ok va», «sí va», «va, sí», «sale pues», «dale, sí porfa»). Offer-only: the shared
 * confirmation lexicon (orders) stays as it is.
 */
const AFFIRM =
  '(?:si|sip|simon|claro|ok|okay|okey|va|vale|sale|dale|orale|perfecto|listo)';
const DOUBLE_YES = new RegExp(
  `^(?:${GREETING} )*${AFFIRM}(?: (?:${AFFIRM}|pues))+(?: ${COURTESY})*$`,
);
/** «sí lo quiero», «va, sí lo quiero», «sí me lo quedo». */
const YES_WANT = new RegExp(
  `^(?:${GREETING} )*(?:${AFFIRM} )*(?:si )?(?:(?:lo|la|los|las) quiero|me (?:lo|la|los|las) quedo)(?: ${COURTESY})*$`,
);
/** «no, mejor no», «no, así déjalo», «no, así está bien, gracias». */
const DOUBLE_NO = new RegExp(
  `^no(?: (?:mejor no|asi dejalo|asi dejelo|asi esta bien|por ahora no|ahorita no|ya no))+(?: ${COURTESY})*$`,
);

const WITH_COUNT = new RegExp(
  `^(?:${GREETING} )*(?:${YES} )*(?:${LIMIT} )*(?:${ASK} )?(?:${LIMIT} )*${COUNT}(?: ${UNIT})?(?: ${COURTESY})*$`,
);

const normalize = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/([a-z])\1+/g, '$1')
    .trim();

/** The clear answer to the offer, or `null` (the offer stays armed). */
export function parseBackorderOfferReply(
  raw: unknown,
): BackorderOfferReply | null {
  if (typeof raw !== 'string' || raw.length > MAX_LENGTH) return null;
  if (isSetAsideRequest(raw)) return { kind: 'accept', quantity: null };
  const verdict = classifyConfirmationReply(raw);
  if (verdict === 'decline') return { kind: 'decline' };
  if (verdict === 'accept') return { kind: 'accept', quantity: null };
  // A question is never an answer («sí, ¿2 o 3?»).
  if (/[?¿]/.test(raw)) return null;
  const folded = normalize(raw);
  if (DOUBLE_NO.test(folded)) return { kind: 'decline' };
  if (DOUBLE_YES.test(folded) || YES_WANT.test(folded))
    return { kind: 'accept', quantity: null };
  if (!WITH_COUNT.test(folded)) return null;
  const count = statedUnitCount(raw);
  if (count.status !== 'ok' || count.value < 1 || count.value > QUANTITY_MAX)
    return null;
  return { kind: 'accept', quantity: count.value };
}
