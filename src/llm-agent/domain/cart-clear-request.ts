/**
 * natural-language T21 (S24b): whole-cart requests answered without the
 * model. «vacíame el carrito» / «borra todo el carrito» / «quita todo» ask a
 * confirmation before the cart is emptied; «guárdamelo para mañana» asks how
 * long the cart is kept. «quita todo lo demás» / «quita todo menos…» keep
 * some lines (keepOnlyCartItems, model route) and are never a clear request.
 */
const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[¿?¡!.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Keeps some lines («todo lo demás», «todo menos», «excepto», «solo deja»). */
const KEEPS_SOME =
  /\b(?:lo demas|los demas|las demas|todo menos|menos (?:el|la|los|las)|excepto|salvo|solo deja|nada mas deja|deja solo|que solo)\b/;
/** Negated («no vacíes el carrito», «no borres nada»). */
const NEGATED =
  /\b(?:no (?:me )?(?:vacies|borres|quites|elimines|limpies)|no lo vacies)\b/;

const CLEAR_VERB =
  '(?:vacia(?:me|lo)?|vaciar|vacies|borra(?:me|lo)?|borrar|quita(?:me|lo)?|quitar|elimina(?:me|lo)?|eliminar|limpia(?:me|lo)?|limpiar|saca(?:me)?|sacar)';
/** «vacía (mi|el) carrito», «borra todo (lo) del carrito», «limpia mi carrito». */
const CLEAR_CART = new RegExp(
  `\\b${CLEAR_VERB}(?: (?:todo|todos|toda))?(?: (?:lo|los|las))?(?: productos)?(?: (?:de|del|en))?(?: (?:el|mi|tu|su))? carrito\\b`,
);
/** A bare «quita todo» / «borra todo» / «vacíalo todo» (the whole message). */
const BARE_CLEAR = new RegExp(
  `^(?:(?:oye|oiga|porfa|por favor|mejor|ya|hola) )*${CLEAR_VERB} (?:todo|todos)(?: (?:porfa|por favor|mejor|ya))*$`,
);
/** «ya no quiero nada del carrito». */
const NOTHING_FROM_CART = /\bno quiero nada (?:del|de mi|en el) carrito\b/;

/** Yes words a reply to «¿Le agrego las 3?» may start with. */
const YES_START =
  /^(?:si|va|ok|okay|dale|claro|sale|esta bien|perfecto|ándale|andale)\b/;
/** What may follow the yes: add verbs, «esas / las 3», «porfa». */
const ADD_TAIL =
  /^(?:(?:,|y)? ?(?:agregal[oa]s?|agregamel[oa]s?|ponl[oa]s?|ponmel[oa]s?|mandal[oa]s?|esas?|esos?|l[oa]s? \d+|l[oa]s? que (?:hay|tengas|tenga)|porfa|por favor|gracias|entonces))*$/;

/**
 * natural-language T21 (S24c): «sí, agrégalas», «va, ponlas», «sí, las 3»
 * under the available-quantity offer (the generic yes classifier only
 * knows bare yes phrasings).
 */
export function isAddAvailableAccept(text: string): boolean {
  const folded = fold(text);
  const yes = YES_START.exec(folded);
  if (yes === null) return false;
  return ADD_TAIL.test(folded.slice(yes[0].length).trim());
}

export function isClearCartRequest(text: string): boolean {
  const folded = fold(text);
  if (folded === '' || KEEPS_SOME.test(folded) || NEGATED.test(folded))
    return false;
  return (
    CLEAR_CART.test(folded) ||
    BARE_CLEAR.test(folded) ||
    NOTHING_FROM_CART.test(folded)
  );
}

/** «guárdamelo», «¿me lo guardas?», «déjamelo guardado», «guarda el carrito». */
const KEEP_VERB =
  /\b(?:guardamel[oa]s?|guardal[oa]s?|me l[oa]s? guardas?|me l[oa]s? guardan|guardarmel[oa]s?|dejamel[oa]s? guardad[oa]s?|dejal[oa]s? guardad[oa]s?|(?:me )?guardas? (?:el|mi) carrito|se guarda (?:el|mi) carrito)\b/;
/** For later: the cart is meant, not holding a product in store. */
const LATER = /\b(?:manana|luego|despues|al rato|otro dia|mas tarde|carrito)\b/;
/** «¿cuánto tiempo se guarda / dura mi carrito?». */
const HOW_LONG =
  /\bcuanto (?:tiempo )?(?:se )?(?:guarda|dura|queda|guardan) (?:el|mi) carrito\b/;

export function isKeepCartRequest(text: string): boolean {
  const folded = fold(text);
  if (folded === '' || NEGATED.test(folded)) return false;
  return (
    HOW_LONG.test(folded) || (KEEP_VERB.test(folded) && LATER.test(folded))
  );
}
