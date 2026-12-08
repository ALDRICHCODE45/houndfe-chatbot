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
