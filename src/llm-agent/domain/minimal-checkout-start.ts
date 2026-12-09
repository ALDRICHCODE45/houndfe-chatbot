/**
 * Retest 2026-11-18 S4 (N15): checkout start and the delivery-or-pickup
 * question.
 *
 * `isCheckoutStartRequest` recognizes ONLY a bare request to buy («quiero
 * comprar», «Seguir con la compra», «quiero hacer mi pedido»; S21: «Terminar
 * mi compra», «terminamos»), optionally with a leading «sí/ok» and a trailing
 * «por favor». The whole message must be the request, so «terminamos» inside
 * another sentence («terminamos mañana», «no terminamos») never matches. A message that already
 * says how the customer wants the order («quiero comprar para recoger en
 * tienda», «envíamelo a mi casa») or names a product («quiero comprar
 * croquetas») is not a bare request: it keeps today's route. Pure, no I/O.
 */

/** Usted copy; tú via customer-style. */
export const MINIMAL_FULFILMENT_QUESTION =
  '¿Se lo enviamos a su dirección o prefiere recogerlo en tienda?';

const normalize = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const LEAD = '(?:(?:si|ok|okay|va|bueno|listo|perfecto|claro|ya|entonces) )*';
const TAIL =
  '(?: (?:por favor|porfa|porfis|porfavor|ya|ahora|entonces|gracias))*';
const WANT = '(?:(?:yo )?(?:quiero|quisiera|deseo|me gustaria|voy a) )';
const OBJECT = '(?:(?:lo|la|los|las) )';
const ACTION =
  '(?:comprar(?:lo|la|los|las)?|hacer (?:mi|el) pedido|realizar (?:mi|el) pedido|(?:seguir|continuar|proceder) con (?:la|mi) compra|finalizar (?:la|mi) compra|terminar (?:la|mi) compra)';
const CHECKOUT_START = new RegExp(
  `^${LEAD}(?:${WANT}?${ACTION}|${OBJECT}${WANT}comprar|seguimos con (?:la|mi) compra|terminamos(?: (?:la|mi) compra)?)${TAIL}$`,
);

/*
 * natural-language T6 (S7): natural closings of a cart (live eval
 * 2026-12-08): «Ya, cóbrame», «dale, hagamos el pedido», «Listo, eso es
 * todo, ¿cómo le hago para pagar?», «Ya es todo, ¿me lo pueden enviar?»,
 * «va, me lo llevo». A pay / ship question counts only after a closer
 * («eso es todo», «ya quedó»), so a bare «¿cómo pago?» or «quiero pagar»
 * (a placed order's payment) keeps today's route. Still whole-message.
 */
const CLOSING_LEAD =
  '(?:(?:si|ok|okay|va|bueno|listo|perfecto|claro|ya|entonces|dale|sale|simon|andale|orale|ya me decidi|me decidi) )*';
const CLOSER =
  '(?:(?:eso )?(?:es|seria|sera) todo|ya es todo|ya quedo|ya esta|nada mas|eso seria)(?: (?:gracias|por ahora))?';
const PAY_QUESTION =
  '(?:como (?:le |lo )?(?:hago|hacemos) (?:para|pa) pagar(?:le|lo)?|como (?:te |le |les )?pago|como (?:se )?paga|como pagamos|donde (?:te |le )?pago|me lo (?:pueden|puedes|podrian|podrias) (?:enviar|mandar)|me lo (?:envian|mandan))';
const CHARGE =
  '(?:cobra(?:me|nos)|cobrenme|cobremelo|cobramelo|me cobras|me cobran|me cobra)';
const ORDER_NOW =
  '(?:(?:hagamos|hacemos|haz|haga|hagan|levanta|levantame|levantenme) (?:el|mi) pedido|(?:va|vamos) con (?:el|mi) pedido)';
/** «me lo llevo», «lo compro»: the add of a product just offered, or the cart. */
const TAKE = '(?:me (?:lo|la|los|las) llevo|(?:lo|la|los|las) compro)';
const CLOSING_CHECKOUT = new RegExp(
  `^${CLOSING_LEAD}(?:(?:${CLOSER} )?(?:${CHARGE}|${ORDER_NOW})|${CLOSER} ${PAY_QUESTION})${TAIL}$`,
);
const CLOSING_TAKE = new RegExp(`^${CLOSING_LEAD}${TAKE}${TAIL}$`);

/**
 * True for a bare request to start buying the current cart. `productOffered`:
 * the bot's latest message offered a product («¿Se lo agrego al carrito?»),
 * so «me lo llevo» / «lo compro» is that add, not the checkout.
 */
export function isCheckoutStartRequest(
  text: string,
  context: { productOffered?: boolean } = {},
): boolean {
  const normalized = normalize(text);
  if (CHECKOUT_START.test(normalized) || CLOSING_CHECKOUT.test(normalized))
    return true;
  return context.productOffered !== true && CLOSING_TAKE.test(normalized);
}

/*
 * natural-language T9 (S10c): «mi pedido» said about the cart (live eval
 * rerun 2026-12-08: «Quiero finalizar mi pedido» / «¿Cómo hago para que me
 * lo manden?» got getMyOrders «no tiene pedidos»). Whole-message only; the
 * agent uses it ONLY with cart lines and nothing placed or set aside, where
 * «mi pedido» can only be the cart.
 */
const ORDER_WORD = '(?:mi|el) pedido';
const CART_ORDER_ACTION = `(?:(?:finalizar|terminar|completar|cerrar|concluir) (?:${ORDER_WORD}|(?:la|mi) compra)|hacer ${ORDER_WORD})`;
const CART_ORDER_WANT = `(?:${WANT}|ya )`;
const SEND_IT =
  '(?:(?:como|que) (?:le |lo )?(?:hago|hacemos|tengo que hacer) (?:para|pa) que me (?:lo|la|los|las) (?:manden|envien|mandes|envies|traigan|lleven))';
const CART_ORDER_WISH = new RegExp(
  `^${LEAD}(?:${CART_ORDER_WANT}?${CART_ORDER_ACTION}|(?:ya )?(?:quiero|quisiera) ${ORDER_WORD}|${SEND_IT})${TAIL}$`,
);

/** True for «finalizar mi pedido», «ya quiero mi pedido», «¿cómo hago para que me lo manden?». */
export function isCartOrderWish(text: string): boolean {
  return CART_ORDER_WISH.test(normalize(text));
}
