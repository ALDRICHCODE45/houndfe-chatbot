/**
 * odd/tasks/audit-fixes.md T22 (S26, S26a): reading a customer's answer to
 * the restock offer the server itself made in the previous options message
 * («… Y si la que busca es X, con gusto le averiguo cuándo nos vuelve a
 * llegar.»), plus the helpful reply used when a restock consultation still
 * cannot be prepared (never the bare dead end).
 *
 * Pure and deterministic. Conservative: a decline, a question about an order
 * or the cart, or a message that names nothing restock-related is not an
 * acceptance (it stays with the existing flow / the model).
 */
import { classifyConfirmationReply } from './confirmation-reply';

export interface OfferedRestockSubject {
  readonly productId: string;
  readonly variantId?: string;
  readonly name: string;
  /** A bare «sí» accepts it (false when the closing also offered a cart add). */
  readonly acceptsYes?: boolean;
}

const MAX_LENGTH = 300;

/** Lowercase, accents removed, anything not a letter/digit → one space. */
export function foldRestockText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const AFFIRMATIVE_LEAD =
  /^(si|sip|simon|claro|va|sale|vale|ok|okay|okey|dale|perfecto|porfa|andale|orale|bueno|de acuerdo|esta bien|por favor)\b/;
const DECLINE_LEAD =
  /^(no|nel|mejor no|ahorita no|todavia no|por ahora no)\b|\bno (gracias|quiero|lo quiero|la quiero|me interesa|hace falta)\b/;
const ASK_CUE =
  /\b(averigu\w*|consult\w*|avis\w*|reposicion|vuelv[ae]n? a llegar|cuando (le |les |te |nos )?(llega|llegan|llegue|lleguen|vuelve|vuelven|surten|resurten))\b/;
const WANT_CUE = /\b(quiero|quisiera|deseo|me interesa|me gustaria)\b/;
/** Another subject the customer may be asking about (never a restock yes). */
const OTHER_SUBJECT = /\b(pedido|envio|paquete|entrega|carrito|cita|pago)\b/;
const STOPWORDS = new Set([
  'prueba',
  'de',
  'del',
  'para',
  'el',
  'la',
  'los',
  'las',
  'con',
  'sin',
  'en',
  'y',
  'a',
  'al',
  'un',
  'una',
]);

/** Distinctive words of the offered name (units/articles/[PRUEBA] dropped). */
function nameTokens(name: string): string[] {
  return foldRestockText(name)
    .split(' ')
    .filter(
      (word) =>
        !STOPWORDS.has(word) && (word.length >= 3 || /^\d+$/.test(word)),
    );
}

/** The text names the offered product (every distinctive word present). */
function namesOffer(folded: string, name: string): boolean {
  const tokens = nameTokens(name);
  if (tokens.length < 2) return false;
  const words = new Set(folded.split(' '));
  return tokens.every((token) => words.has(token));
}

/** «el que está agotado», «la agotada», «del alimento que está agotado». */
const REFERS_AGOTADO = /\b(el|la|lo|del)( \w+)? (que (esta )?)?agotad[oa]s?\b/;
/** Words that may follow an article and still point at the offered one. */
const OFFER_REFERENCE = new Set([
  'que',
  'agotado',
  'agotada',
  'mismo',
  'misma',
]);
const PRESENTATION =
  /\b(\d+) ?(g|gr|grs|gramos|kg|kilos?|ml|l|lt|litros?|pz|piezas?)\b/g;

/**
 * The text names another product or presentation («el de 200 g», «el atún»,
 * «dame la lata»): an article or a size that is not part of the offered name.
 */
function mentionsOtherSubject(folded: string, name: string): boolean {
  const own = new Set(foldRestockText(name).split(' '));
  for (const match of folded.matchAll(PRESENTATION))
    if (!own.has(match[1])) return true;
  const words = folded.split(' ');
  for (let i = 0; i < words.length - 1; i += 1) {
    if (!/^(el|la|lo|los|las|del)$/.test(words[i])) continue;
    const next = words[i + 1] === 'de' ? words[i + 2] : words[i + 1];
    if (next !== undefined && !own.has(next) && !OFFER_REFERENCE.has(next))
      return true;
  }
  return false;
}

/**
 * True when `text` accepts the restock offer of the previous options message:
 * a bare yes (when that message asked nothing else yes/no), or a message that
 * refers to the offered product itself — «el que está agotado», «la agotada»,
 * or its name, e.g. «Si, quisiera del alimento que esta agotado, quiero 2.» —
 * and names no other product or presentation («dame el de 200 g»).
 */
export function acceptsCatalogRestock(
  text: unknown,
  offer: OfferedRestockSubject,
): boolean {
  if (typeof text !== 'string' || text.length > MAX_LENGTH) return false;
  const bare = classifyConfirmationReply(text);
  if (bare === 'accept') return offer.acceptsYes !== false;
  if (bare === 'decline') return false;
  // T24 (S27): «Sí, por favor, quisiera 2.» is a yes that adds the count.
  if (affirmativeWithQuantity(text) !== null) return offer.acceptsYes !== false;
  const folded = foldRestockText(text);
  if (folded === '' || DECLINE_LEAD.test(folded)) return false;
  if (OTHER_SUBJECT.test(folded)) return false;
  if (mentionsOtherSubject(folded, offer.name)) return false;
  const question = /[?¿]/.test(text);
  const ask = ASK_CUE.test(folded);
  const named = namesOffer(folded, offer.name);
  const affirmative = AFFIRMATIVE_LEAD.test(folded);
  // The closing also asked «¿Se lo agrego al carrito?»: a «sí, …» may answer
  // that question too, so the model reads the whole message.
  if (affirmative && offer.acceptsYes === false) return false;
  if (REFERS_AGOTADO.test(folded) && (!question || ask || named)) return true;
  return named && (affirmative || ask || WANT_CUE.test(folded));
}

/** Closed lead of an affirmative («sí», «claro», «ok», …), repeats folded. */
const YES_LEAD =
  '(?:si|sip|simon|claro(?: que si)?|por supuesto|va|sale|vale|ok|okay|okey|dale|perfecto|de acuerdo|esta bien|andale|orale)';
const POLITE_WORD = '(?:por favor|porfavor|porfa|gracias|muchas gracias)';
const COUNT_VERB =
  '(?:quiero|quisiera|queria|deseo|necesito|ocupo|me gustaria|seria|serian|son|dame|deme|me das|me da)';
const COUNT_UNIT =
  '(?:piezas?|pzas?|pz|unidades|unidad|bolsas?|paquetes?|latas?|cajas?|costales?|bultos?)';
const COUNT_WORDS: Record<string, number> = {
  un: 1,
  uno: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  doce: 12,
  quince: 15,
  veinte: 20,
};
const COUNT = `(\\d{1,3}|${Object.keys(COUNT_WORDS).join('|')})`;
const YES_WITH_COUNT = new RegExp(
  `^${YES_LEAD}(?: ${POLITE_WORD})*(?: ${COUNT_VERB})? ${COUNT}(?: ${COUNT_UNIT})?(?: ${POLITE_WORD})*$`,
);

/**
 * T24 (S30): the count of a whole-message affirmative that only adds a
 * purchase quantity — «Sí, por favor, quisiera 2.», «sí, serían 3», «sí, 2»
 * — 1..999, else `null`. Closed form: a question, a decline, another
 * product or presentation («sí, pero el de 200 g», «sí, 2 kg») or any extra
 * content is `null` and stays with the existing handling.
 */
export function affirmativeWithQuantity(text: unknown): number | null {
  if (typeof text !== 'string' || text.length > 80 || /[?¿]/.test(text))
    return null;
  const folded = foldRestockText(text).replace(/([a-z])\1+/g, '$1');
  const match = YES_WITH_COUNT.exec(folded);
  if (match === null) return null;
  const count = /^\d+$/.test(match[1])
    ? Number(match[1])
    : (COUNT_WORDS[match[1]] ?? 0);
  return count >= 1 && count <= 999 ? count : null;
}

const SHORTAGE_CUE =
  /\b(agotad[oa]s?|no tenemos|no hay|no nos queda|sin existencias)\b/;
const OFFER_CUE = /\b(pregunt\w*|consult\w*|averigu\w*|avis\w*)\b/;

/**
 * T24 (S27): the bot message `text` (model or server) offered to check the
 * restock of the product named `name`: it names that product (every
 * distinctive word), says it is out of stock and offers to ask / consult.
 */
export function offersRestockOf(text: unknown, name: string): boolean {
  if (typeof text !== 'string' || text.length === 0) return false;
  const folded = foldRestockText(text);
  return (
    namesOffer(folded, name) &&
    SHORTAGE_CUE.test(folded) &&
    OFFER_CUE.test(folded)
  );
}

/**
 * The agotado product names an options message presented («Además, tengo X,
 * pero está agotado.» / «X está agotado.»), in order, deduped.
 */
export function agotadoNamesShown(text: string): string[] {
  const names: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const also = /^Además, tengo (.+), pero está agotado\.$/.exec(line);
    const plain = /^(?:• )?(.+?) está agotado\./.exec(line);
    const name = (also?.[1] ?? plain?.[1])?.trim();
    if (name !== undefined && name.length > 0 && !names.includes(name))
      names.push(name);
  }
  return names;
}

/**
 * Restock phrasing removed from the customer's message so the rest can be
 * searched as a product name («¿Me avisas cuándo vuelve a llegar el X?» → X).
 */
export function restockSearchQuery(text: string): string {
  return text
    .replace(/[¿?¡!.,;:]+/g, ' ')
    .replace(
      /\b(me |nos )?(avisas|avisa|avísame|avisame|avíseme|aviseme|averiguas|averigua|averígüeme|averigueme|puedes avisarme|puede avisarme|podrías avisarme|podría avisarme)\b/gi,
      ' ',
    )
    .replace(
      /\b(cu[aá]ndo|si) (le |les |te |nos )?(vuelve|vuelven|llega|llegan|llegue|lleguen) (a llegar )?/gi,
      ' ',
    )
    .replace(/\b(hola|por favor|porfa|gracias)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(el|la|los|las|del|de)\s+/i, '');
}

/** «A», «A» y «B», «A», «B» y «C». */
function quotedList(names: readonly string[]): string {
  const quoted = names.map((name) => `«${name}»`);
  if (quoted.length <= 1) return quoted.join('');
  return `${quoted.slice(0, -1).join(', ')} y ${quoted.at(-1)}`;
}

/**
 * S26a: the restock consultation could not be prepared; ask which product,
 * naming the agotado ones shown (usted base; tú via the existing
 * customer-style pairs «¿Me confirma» and «, con gusto le averiguo cuándo»).
 * `null` without names (the caller sends its generic product question).
 */
export function restockWhichProductReply(
  names: readonly string[],
): string | null {
  const shown = names.slice(0, 3);
  if (shown.length === 0) return null;
  const agotado = shown.length === 1 ? 'Tengo agotado' : 'Tengo agotados';
  return `¿Me confirma cuál producto es? ${agotado} ${quotedList(shown)}, con gusto le averiguo cuándo nos vuelve a llegar.`;
}
