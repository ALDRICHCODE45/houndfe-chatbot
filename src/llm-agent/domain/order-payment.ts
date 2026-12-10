import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import { orderMatchesProductWords } from './customer-state';
import { customerOwnText } from './customer-style';
import { bold, money } from './whatsapp-format';

/**
 * natural-language T14 (S17, S18): paying ONE placed order. Pure, no I/O.
 *
 * - How the order is received (`orderFulfilment`): T16 — the backend's
 *   `fulfillmentMode` (PICKUP / DELIVERY) wins when present; a DELIVERY
 *   order may have no address. When it is null or absent (older backend):
 *   the order history carries the shipping address of a delivery sale (a
 *   pickup sale never has one), and this chat's placed order records its
 *   store pickup. Any other order without an address is `unknown` — the bot
 *   never guesses.
 * - Which order a question refers to (`referencedOrder`): «y el otro», «ese
 *   de 2318», «el de las croquetas», «el segundo», a folio — resolved only
 *   against the orders the bot's last messages named.
 * - The copy (usted base; tú via the customer-style pairs).
 */

export type OrderFulfilment = 'pickup' | 'delivery' | 'unknown';

/** This chat's last placed order, as far as fulfilment goes. */
export interface PlacedOrderRef {
  readonly saleId: string;
  readonly pickup?: unknown;
}

export function orderFulfilment(
  order:
    | Pick<
        OrderHistoryResponse,
        'saleId' | 'shippingAddress' | 'fulfillmentMode'
      >
    | null
    | undefined,
  placed: PlacedOrderRef | null | undefined,
): OrderFulfilment {
  // T16: the backend's own answer wins over any inference.
  if (order?.fulfillmentMode === 'PICKUP') return 'pickup';
  if (order?.fulfillmentMode === 'DELIVERY') return 'delivery';
  if (
    order !== null &&
    order !== undefined &&
    placed !== null &&
    placed !== undefined &&
    placed.saleId === order.saleId &&
    placed.pickup !== undefined
  )
    return 'pickup';
  if (order?.shippingAddress != null) return 'delivery';
  return 'unknown';
}

/** Paid in full (the live payment state; the debt on older backends). */
export function orderPaid(
  order: Pick<OrderHistoryResponse, 'paymentState' | 'debtCents'>,
): boolean {
  return order.paymentState === undefined
    ? order.debtCents === 0
    : order.paymentState === 'PAID';
}

/** What is still owed on an order (the debt; the total when none is set). */
export function owedCents(
  order: Pick<OrderHistoryResponse, 'debtCents' | 'totalCents'>,
): number {
  return order.debtCents > 0 ? order.debtCents : order.totalCents;
}

/** Lower case, no accents, punctuation kept (amounts need «2,318»). */
const fold = (text: string): string =>
  customerOwnText(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const PAY = /\b(?:pag\w*|liquid\w*|abon\w*|cubr\w*)\b/;
const IN_STORE =
  /\b(?:tienda|sucursal|alla|caja|recog\w*|cuando (?:lo |la )?(?:pase|vaya)|al ir por)\b/;
/** Wording that asks («¿puedo…?», «¿se puede…?») rather than chooses. */
const ASKS =
  /\b(?:puedo|puede|puedes|pueden|podria|podre|podemos|se puede|es posible|seria posible|aceptan|acepta)\b/;

/** S18: paying in store is named («lo pago allá», «¿se puede pagar en tienda?»). */
export function isOrderPayInStoreQuestion(text: string): boolean {
  const own = fold(text);
  return PAY.test(own) && IN_STORE.test(own);
}

/** S18: a statement that chooses («el otro lo pago en tienda»), not a question. */
export function isPayInStoreStatement(text: string): boolean {
  return !/[?¿]/.test(text) && !ASKS.test(fold(text));
}

const ORDER_REF =
  /\b(?:pedidos?|orden|compra|folio|el otro|la otra|ese|esa|este|esta|el de|la de|el primero|el segundo|pagarlo|pagarla|lo pag\w*|la pag\w*|lo liquid\w*)\b/;
const FOLIO_IN_TEXT = /\b[a-z]{1,3}-\d[\d-]*\d\b/;
const STORE_INFO_ASK =
  /\b(?:hora|horas|horario|horarios|abren|abre|cierran|cierra|abiert\w*|donde|direccion|ubicacion|ubican|ubicados|mapa)\b/;

/**
 * T14 guard (S18): the message is about paying an order and does not ask
 * where the store is or its hours, so getStoreInfo's generic store block
 * must not answer it («y el otro, ¿lo puedo pagar en la tienda?»).
 * «¿A qué hora puedo pasar a pagar mi pedido?» still gets the store info.
 */
export function refersToOrderPayment(text: string): boolean {
  const own = fold(text);
  return (
    PAY.test(own) &&
    (ORDER_REF.test(own) || FOLIO_IN_TEXT.test(own)) &&
    !STORE_INFO_ASK.test(own)
  );
}

const TRANSFER_ASK =
  /\b(?:transfer\w*|clabe|cuenta|banco|bancari\w*|deposit\w*|spei|datos)\b/;

const PAY_NOW =
  /\b(?:pag(?:o|ar|arlo|arla|arle|arles|amos|a|ue|ues)|liquid(?:o|ar|arlo|arla)|transferir(?:le|les)?|deposit(?:o|ar|arle|arles))\b/;
const PAY_HOW =
  /\b(?:como|donde|datos|cuenta|clabe|transfer\w*|deposit\w*|quiero|quisiera|voy a|puedo|podria|me pasa\w*|pasame|pase|paso|mand\w*)\b/;
/** Already paid / asking whether it is paid: the report or status paths. */
const PAID_ALREADY =
  /\b(?:ya (?:lo |la |le )?(?:pague|transferi|deposite)|pagado|pagada|pague ya)\b/;
const OTHER_METHOD = /\b(?:tarjeta|efectivo|credito|debito|meses)\b/;

/**
 * T17 (S20): how to pay ONE order («¿cómo le pago el primero?», «quiero
 * pagar el A-202612-000043, ¿me pasa los datos?»). Not a pay-in-store
 * question (that route answers it), not «ya lo pagué» or «¿ya quedó
 * pagado?», not another method (card, cash) the model answers.
 */
export function isOrderPaymentQuestion(text: string): boolean {
  const own = fold(text);
  return (
    PAY_NOW.test(own) &&
    PAY_HOW.test(own) &&
    !IN_STORE.test(own) &&
    !PAID_ALREADY.test(own) &&
    !OTHER_METHOD.test(own)
  );
}

/** S17: the customer asks for the transfer itself (CLABE, cuenta, datos…). */
export function asksTransferDetails(text: string): boolean {
  return TRANSFER_ASK.test(fold(text));
}

// ------------------------------------------------------------ references

type OrderReference =
  | { kind: 'folio'; folio: string }
  | { kind: 'other' }
  | { kind: 'amount'; cents: number }
  | { kind: 'product'; words: string }
  | { kind: 'position'; index: number }
  | { kind: 'this' };

const LEADING_ARTICLE = /^(?:(?:l[ao]s?|mis?|tus?|sus?|unos?|unas?)\s+)+/;
/** Where the product words of «el de las croquetas ¿se puede…» end. */
const PRODUCT_END =
  /[¿?¡!,.;:]|\s(?:se|lo|la|le|les|me|te|puedo|puede|puedes|pueden|podria|pago|pagar|pagarlo|pagarla|como|si|ya|tambien|en|o|y|que|cuando|al)\b/;
const AMOUNT = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\b/;
const POSITIONS: Record<string, number> = {
  primer: 0,
  primero: 0,
  primera: 0,
  segundo: 1,
  segunda: 1,
  tercer: 2,
  tercero: 2,
  tercera: 2,
};

function parseReference(text: string): OrderReference | null {
  const own = fold(text);
  const folio = FOLIO_IN_TEXT.exec(own);
  if (folio !== null) return { kind: 'folio', folio: folio[0] };
  if (/\b(?:el|la) otr[oa]\b/.test(own)) return { kind: 'other' };
  const de = /\b(?:el|la|ese|esa|este|esta|aquel|aquella)\s+de\s+(.+)$/.exec(
    own,
  );
  if (de !== null) {
    const rest = de[1].trim();
    const amount = AMOUNT.exec(rest);
    if (amount !== null) {
      const pesos = Number(amount[1].replace(/,/g, ''));
      const cents = Number((amount[2] ?? '').padEnd(2, '0'));
      return { kind: 'amount', cents: pesos * 100 + cents };
    }
    const words = rest.replace(LEADING_ARTICLE, '');
    const end = PRODUCT_END.exec(words);
    const product = (end === null ? words : words.slice(0, end.index)).trim();
    if (product !== '') return { kind: 'product', words: product };
  }
  const position = /\b(?:el|la)\s+(primer[oa]?|segund[oa]|tercer[oa]?)\b/.exec(
    own,
  );
  if (position !== null)
    return { kind: 'position', index: POSITIONS[position[1]] };
  if (/\b(?:ese|esa|este|esta|eso|esto)\b/.test(own)) return { kind: 'this' };
  return null;
}

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The orders a bot message names, in the order it names them. */
function namedIn(
  text: string,
  orders: readonly OrderHistoryResponse[],
): OrderHistoryResponse[] {
  return orders
    .flatMap((order) => {
      if (order.folio === null) return [];
      const at = text.search(
        new RegExp(`(?<![\\w-])${escapeRegExp(order.folio)}(?![\\w-])`, 'i'),
      );
      return at < 0 ? [] : [{ order, at }];
    })
    .sort((a, b) => a.at - b.at)
    .map(({ order }) => order);
}

/** Bot messages looked at (newest first): the list and what followed it. */
const RECENT_BOT_MESSAGES = 3;

const single = <T>(items: readonly T[]): T | null =>
  items.length === 1 ? items[0] : null;

/** Can be paid now: not paid and no receipt waiting for review. */
const payable = (order: OrderHistoryResponse): boolean =>
  !orderPaid(order) && order.paymentState !== 'RECEIPT_PENDING';

/**
 * S18: the ONE open order the customer's words refer to, resolved against
 * the orders the bot's last messages (`botTexts`, newest first) named:
 * «el otro» = the other order of the list once one of it was discussed;
 * «ese/este» = the one order of the last message; «el de 2318» = total or
 * debt; «el de las croquetas» = item names; «el segundo» = position in the
 * list; a folio = that open order. Ambiguous or nothing named → `null`.
 */
export function referencedOrder(
  text: string,
  orders: readonly OrderHistoryResponse[],
  botTexts: readonly string[],
): OrderHistoryResponse | null {
  const ref = parseReference(text);
  if (ref === null) return null;
  if (ref.kind === 'folio')
    return single(
      orders.filter(
        (order) =>
          order.folio !== null && order.folio.toLowerCase() === ref.folio,
      ),
    );
  const recent = botTexts.slice(0, RECENT_BOT_MESSAGES);
  const newest = recent.length === 0 ? [] : namedIn(recent[0], orders);
  const list = recent
    .map((message) => namedIn(message, orders))
    .find((named) => named.length >= 2);
  const shown = [
    ...new Set(recent.flatMap((message) => namedIn(message, orders))),
  ];
  switch (ref.kind) {
    case 'other': {
      const discussed = single(newest);
      if (discussed === null || list === undefined) return null;
      const others = list.filter((order) => order !== discussed);
      // T17 (S20): a list of three owed orders (one with a receipt in
      // review): «el otro» is the other one that can still be paid.
      return single(others) ?? single(others.filter(payable));
    }
    case 'this':
      return single(newest);
    case 'position':
      return list?.[ref.index] ?? null;
    case 'amount':
      return single(
        shown.filter(
          (order) =>
            order.totalCents === ref.cents || order.debtCents === ref.cents,
        ),
      );
    case 'product':
      return single(
        shown.filter((order) => orderMatchesProductWords(order, ref.words)),
      );
  }
}

// ------------------------------------------------------------------ copy

const folioPart = (folio: string | null): string =>
  folio === null ? '' : ` ${bold(folio)}`;

/** S17: the only method of a delivery order, said before the details. */
export function deliveryPaymentLead(
  folio: string | null,
  cents: number,
): string {
  return `Su pedido${folioPart(folio)} es con envío a domicilio, así que el pago es por transferencia (${money(cents)}):`;
}

/**
 * T17 (S20): the payment of an earlier order whose pickup or delivery cannot
 * be told (no fulfillmentMode, no address): folio and amount only, never a
 * claim about how it is received (the placed-order lead wording).
 */
export function orderPaymentLead(folio: string | null, cents: number): string {
  return `Pedido ${folio === null ? 'sin folio' : `con folio ${folio}`}. Total a pagar: ${money(cents)}.`;
}

/**
 * T17 (S20): the payment of an earlier PICKUP order (backend
 * fulfillmentMode; not this chat's order, so no method buttons): both
 * ways, then the transfer data.
 */
export function earlierPickupPaymentLead(
  folio: string | null,
  cents: number,
): string {
  return `Su pedido${folioPart(folio)} (${money(cents)}) es para recoger en tienda: puede pagarlo por transferencia o en la tienda al recogerlo. Estos son los datos para transferencia:`;
}

/** S17: an unpaid pickup order asks how to pay (with the method buttons). */
export function pickupPaymentChoiceReply(
  folio: string | null,
  cents: number,
): string {
  return `Su pedido${folioPart(folio)} (${money(cents)}) es para recoger en tienda: puede pagarlo por transferencia o en la tienda al recogerlo. ¿Cómo desea pagar?`;
}

/** S18: pickup + unpaid → yes, and ask before setting the hold. */
export const PAY_IN_STORE_CONFIRM_ASK =
  'Sí, puede pagarlo en la tienda al recogerlo. ¿Quiere que se lo deje así?';
/** S18: the body of the buttons when the reply is too long for them. */
export const PAY_IN_STORE_CONFIRM_PROMPT = '¿Quiere que se lo deje así?';

/**
 * T16 (S18): an earlier pickup order (the backend says PICKUP; not this
 * chat's placed order) can be paid in store, but the hold path ([Sí, pagar
 * en tienda], PATCH payment-intent) supports only this chat's order: the
 * answer is informational — no question, no buttons, nothing set.
 */
export function payInStoreInfoReply(
  folio: string | null,
  cents: number,
): string {
  return `Sí, puede pagarlo en la tienda al recogerlo. Su pedido${folioPart(folio)} (${money(cents)}) es para recoger en tienda; lo paga en caja cuando pase por él.`;
}

/** S18: a delivery order cannot be paid in store; the transfer follows. */
export function deliveryPayInStoreLead(
  folio: string | null,
  cents: number,
): string {
  const named = folio === null ? 'Ese pedido' : `Ese pedido (${bold(folio)})`;
  return `${named} es con envío a domicilio, así que se paga por transferencia (${money(cents)}):`;
}

/** S18: pickup or delivery cannot be told: say so and ask, never guess. */
export function unknownFulfilmentPayInStoreReply(
  folio: string | null,
  cents: number,
): string {
  return (
    `No alcanzo a ver si su pedido${folioPart(folio)} (${money(cents)}) es para recoger en tienda o con envío a domicilio. ` +
    'Si es para recoger, puede pagarlo en la tienda al recogerlo; si es con envío, se paga por transferencia. ¿Cuál es su caso?'
  );
}

/** S18: the order asked about is already paid. */
export function orderAlreadyPaidReply(folio: string | null): string {
  return `Su pedido${folioPart(folio)} ya está pagado.`;
}

// ------------------------------------------------- T18 (S22b): pay offer

/** A reply that names the order and nothing else starts like this. */
const REFERENCE_START =
  /^(?:(?:el|la|ese|esa|este|esta|aquel|aquella)\b|[a-z]{1,3}-\d)/;
/** Already paid, or about to be: never a yes to the transfer details. */
const PAID_WORDS =
  /\b(?:pague|pagado|pagada|transferi|deposite|ya lo|ya la|manana|luego|despues)\b/;

/**
 * T18 (S22b): the whole reply only points at one order («el primero», «el
 * de 459», «la de las croquetas», a folio): no question, nothing about a
 * payment already made or deferred, short. `false` for anything else.
 */
export function mentionsOrderReference(text: string): boolean {
  if (/[¿?]/.test(text) || text.length > 60) return false;
  const own = fold(text).trim();
  return (
    REFERENCE_START.test(own) &&
    !PAID_WORDS.test(own) &&
    !IN_STORE.test(own) &&
    parseReference(text) !== null
  );
}

/** A leading yes («sí,», «va», «ok») and the punctuation after it. */
const LEADING_YES =
  /^\s*(?:s[ií]+p?|va|ok|okay|okey|claro|dale|sale|perfecto|listo)(?![\p{L}\p{N}])[\s,.;:!¡]*/iu;

/** «sí, el primero» → «el primero»; the whole text when it starts otherwise. */
export function withoutLeadingYes(text: string): string {
  return text.replace(LEADING_YES, '').trim();
}

export const ORDER_PAY_WHICH_PROMPT = '¿Cuál quiere pagar?';

/** S22b: which of the payable orders («• A-1 · $459.00» per order). */
export function orderPayWhichReply(
  orders: ReadonlyArray<
    Pick<OrderHistoryResponse, 'folio' | 'debtCents' | 'totalCents'>
  >,
): string {
  return [
    ORDER_PAY_WHICH_PROMPT,
    '',
    ...orders.map(
      (order) =>
        `• ${order.folio ?? 'Pedido sin folio'} · ${money(owedCents(order))}`,
    ),
  ].join('\n');
}

/** S22b: can be paid now (not paid, no receipt waiting for review). */
export function orderPayableNow(order: OrderHistoryResponse): boolean {
  return payable(order);
}
