import { storeCreditFact } from './store-credit';
import type { BackorderBot } from '../../backorders/domain/backorder';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import {
  backorderDate,
  backorderDateTime,
  backorderItemLines,
  backorderStatusDetailReply,
} from './backorder-copy';
import {
  reservedBackorderConfirm,
  withReservedConfirm,
} from './backorder-status-confirm';
import type { CustomerReplyInteractive } from './customer-reply';
import type { OrderDetailAsk } from './order-detail-request';
import { bold, money } from './whatsapp-format';

/**
 * natural-language T2 (S1, S2): what the customer has open, read once per
 * model turn from live backend data (backorders list, order history) and the
 * bot's own records (open RESTOCK requests, the pending backorder offer).
 *
 * Each part is `null` when it could not be read: the snapshot and the status
 * answer then say it is unknown, never that there is nothing. Only
 * customer-facing fields are kept (no phone, address, customer name or
 * internal ids), and every list is bounded.
 */

/** A RESTOCK request the team has not answered (or whose answer is pending). */
export interface OpenRestockRequest {
  readonly productName: string;
  readonly requestedQuantity: number | null;
}

export interface CustomerState {
  /** The instant the parts were read (dates are worded against it). */
  readonly readAt: Date;
  /** Active backorders (WAITING / RESERVED); `null`: not read. */
  readonly backorders: readonly BackorderBot[] | null;
  /** Open placed orders (see `isOpenOrder`); `null`: not read. */
  readonly orders: readonly OrderHistoryResponse[] | null;
  /** Open RESTOCK requests; `null`: not read (or not tracked). */
  readonly restockRequests: readonly OpenRestockRequest[] | null;
  /** natural-language T19i: the store credit balance (cents); `null`: not
   *  readable (older backend, failed read); absent: not wired (flag off). */
  readonly storeCreditBalanceCents?: number | null;
}

/** The backorder offer waiting for the customer's yes/no. */
export interface PendingBackorderOffer {
  readonly productName: string;
  readonly estimatedAt: string;
}

/** Rows shown per part (snapshot and status answer). */
const PART_MAX = 5;
const NAME_MAX = 60;

export const MY_ORDERS_NONE_REPLY =
  'Por ahora no tiene pedidos apartados ni pedidos en curso. ¿En qué le puedo ayudar?';
export const MY_ORDERS_FAILED_REPLY =
  'No pude consultar sus pedidos por ahora. Intente de nuevo en unos minutos.';
const MY_ORDERS_PARTIAL_NOTE = 'No pude consultar todos sus pedidos por ahora.';

/**
 * S1/S2 prompt rule, sent with the snapshot and the getMyOrders tool. Any
 * phrasing about the customer's own orders reaches the live status; nothing
 * unrelated (a pet name, a folio) is asked for it, and nothing is invented.
 */
export const CUSTOMER_STATE_RULE =
  '\n\nPedidos del cliente: si pregunta por sus pedidos, apartados, pedidos por ' +
  'reposición, consultas de reposición, pagos o entregas, con cualquier ' +
  'redacción (también con saludo, sin acentos o de forma indirecta), llama ' +
  'getMyOrders: la aplicación le responde el estado real. Si se refiere a ' +
  'algo concreto, pásale el foco: folio (el que escribió), product (las ' +
  'palabras del producto que usó, p. ej. «lo de los peces» → product ' +
  '"peces") o kind (backorder: lo que apartó o encargó; latest: el último; ' +
  'unpaid: lo que debe o tiene pendiente de pagar, p. ej. «¿tengo algo ' +
  'pendiente de pagar?», «¿cuánto debo?», «¿qué me falta pagar?», «¿qué ' +
  'les debo?»; payment: solo si pregunta si un pedido concreto ya quedó ' +
  'pagado o por su comprobante, con su folio o producto; delivery: ' +
  'envío o entrega; order: sus compras). Sin foco («¿cómo van mis ' +
  'pedidos?») llámala sin argumentos: responde un resumen corto. ' +
  'Si pregunta por el detalle del pedido del que se acaba de hablar ' +
  '(«¿qué productos son?», «¿qué pedí?», «¿cuánto era?»), pásale el folio ' +
  'del último pedido que mencionaste: la respuesta trae sus productos y ' +
  'el total. ' +
  'Usa solo el "Estado actual del cliente" y getMyOrders: nunca inventes un ' +
  'estado, una fecha, un folio ni un monto. Para responder sobre sus propios ' +
  'pedidos no pidas datos que no hacen falta (nombre de mascota, folio, ' +
  'teléfono). Si no tiene nada abierto, dilo claro y ofrece ayuda.';

/** Product names are data: one line, bounded, long digit runs removed. */
function clean(name: string): string {
  const flat = name
    .replace(/\s+/g, ' ')
    .replace(/\d{7,}/g, '…')
    .trim();
  return flat.length > NAME_MAX ? `${flat.slice(0, NAME_MAX - 1)}…` : flat;
}

const quoted = (name: string): string => JSON.stringify(clean(name));

const label = (b: Pick<BackorderBot, 'productName' | 'variantName'>) =>
  b.variantName === null
    ? b.productName
    : `${b.productName} (${b.variantName})`;

function paid(order: OrderHistoryResponse): boolean {
  return order.paymentState === undefined
    ? order.debtCents === 0
    : order.paymentState === 'PAID';
}

const DONE_DELIVERY = new Set(['DELIVERED', 'NOT_APPLICABLE']);

/** natural-language T19e (S23): the order has a cancel request the team is
 *  reviewing (backend T2: `pendingCancellation` or the block reason). */
export function hasCancellationInReview(order: OrderHistoryResponse): boolean {
  return (
    order.pendingCancellation != null ||
    order.cancelBlockReason === 'CANCEL_PENDING_APPROVAL'
  );
}

/** T19e: the line a status answer adds for an order in review. */
const CANCELLATION_IN_REVIEW_LINE =
  'Su solicitud de cancelación de este pedido está en revisión con el equipo; le aviso por aquí.';

/** Open: not canceled, and unpaid or still to be delivered. */
export function isOpenOrder(order: OrderHistoryResponse): boolean {
  if (order.paymentState === 'CANCELED') return false;
  return !(paid(order) && DONE_DELIVERY.has(order.deliveryStatus));
}

/** Customer wording of the payment state (usted base). */
function paymentPhrase(order: OrderHistoryResponse): string {
  switch (order.paymentState) {
    case 'PAID':
      return 'ya está pagado';
    case 'RECEIPT_PENDING':
      return 'estamos revisando su comprobante';
    case 'PARTIALLY_PAID':
      return `tiene un pago parcial; faltan ${money(order.debtCents)}`;
    case 'PENDING':
      return 'pendiente de pago';
    default:
      return paid(order) ? 'ya está pagado' : 'pendiente de pago';
  }
}

function deliveryPhrase(order: OrderHistoryResponse): string | null {
  switch (order.deliveryStatus) {
    case 'PENDING':
      return 'pendiente de entrega';
    case 'SHIPPED':
      return 'va en camino';
    case 'DELIVERED':
      return 'ya fue entregado';
    default:
      return null;
  }
}

/** T11 (S12): item blocks shown in one order's detail, then «Y N más». */
const DETAIL_ITEMS_MAX = 6;

/**
 * natural-language T11 (S12): ONE placed order with its detail — folio
 * (bold), payment and delivery state, the item blocks of the backorder copy
 * (at most 6, then «Y N productos más.») and the total.
 */
function placedOrderDetail(order: OrderHistoryResponse): string {
  const folio = order.folio === null ? '' : ` ${bold(order.folio)}`;
  const delivery = deliveryPhrase(order);
  const shown = order.items.slice(0, DETAIL_ITEMS_MAX);
  const more = order.items.length - shown.length;
  return [
    `Su pedido${folio}: ${paymentPhrase(order)}` +
      `${delivery === null ? '' : `; ${delivery}`}.`,
    ...shown.flatMap((item) =>
      backorderItemLines({
        label: clean(
          item.variantName === null
            ? item.productName
            : `${item.productName} (${item.variantName})`,
        ),
        quantity: item.quantity,
        unitPriceCents: item.unitPriceCents,
      }),
    ),
    ...(more > 0
      ? [`Y ${more} ${more === 1 ? 'producto' : 'productos'} más.`]
      : []),
    `Total: ${bold(money(order.totalCents))}`,
    ...(hasCancellationInReview(order) ? [CANCELLATION_IN_REVIEW_LINE] : []),
  ].join('\n');
}

function restockLine(request: OpenRestockRequest): string {
  return `Su consulta de reposición de ${clean(request.productName)} sigue abierta; le aviso en cuanto el equipo responda.`;
}

/**
 * natural-language T10 (S11): what the customer asked about, chosen by the
 * model from the customer's words; the SERVER filters. `folio`: exact
 * (case, spaces and dashes ignored); `product`: the customer's product
 * words, matched word by word (accents, plurals ignored) against backorder
 * product names, sale item names (the order history carries them) and
 * restock product names; `kind`: a part of the state (`latest` = the most
 * recent one). Several given: all must hold.
 */
export const MY_ORDERS_KINDS = [
  'backorder',
  'order',
  'payment',
  'unpaid',
  'delivery',
  'latest',
  'all',
] as const;
export type MyOrdersKind = (typeof MY_ORDERS_KINDS)[number];

export interface MyOrdersFocus {
  readonly folio?: string | null;
  readonly product?: string | null;
  readonly kind?: MyOrdersKind | null;
}

type Entry =
  | { readonly type: 'backorder'; readonly backorder: BackorderBot }
  | { readonly type: 'order'; readonly order: OrderHistoryResponse }
  | { readonly type: 'restock'; readonly request: OpenRestockRequest };

/** Bullets shown in a summary (S11: at most 3, then «Y N más»). */
const SUMMARY_MAX = 3;
const FOCUS_WORDS_MAX = 40;
const SUMMARY_HINT = '¿De cuál quiere saber?';
const NO_MATCH_ASK = '¿Me dice el folio o qué compró?';

/** Words that never identify a product («lo de los peces que les dije»). */
const STOPWORDS = new Set(
  (
    'los las que les del para con por una uno unos unas mis tus sus este esta ' +
    'eso esto ese esa dije pedi pedido pedidos compra compre compras producto ' +
    'productos cosa cosas encargo encargue aparte apartado mio mia'
  ).split(' '),
);

const fold = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** One word and its singular forms: «peces» → peces, pece, pec, pez. */
function forms(word: string): string[] {
  const out = [word];
  if (word.endsWith('ces') && word.length > 4)
    out.push(`${word.slice(0, -3)}z`);
  if (word.endsWith('es') && word.length > 4) out.push(word.slice(0, -2));
  if (word.endsWith('s') && word.length > 3) out.push(word.slice(0, -1));
  return out;
}

function wordForms(text: string, dropStopwords: boolean): Set<string> {
  const out = new Set<string>();
  for (const word of fold(text).split(/[^a-z0-9]+/)) {
    if (word.length < 3 || !/[a-z]/.test(word)) continue;
    if (dropStopwords && STOPWORDS.has(word)) continue;
    for (const form of forms(word)) out.add(form);
  }
  return out;
}

const folioKey = (folio: string): string =>
  fold(folio).replace(/[^a-z0-9]/g, '');

function entryFolio(entry: Entry): string | null {
  if (entry.type === 'backorder') return entry.backorder.folio;
  if (entry.type === 'order') return entry.order.folio;
  return null;
}

function entryNames(entry: Entry): string[] {
  if (entry.type === 'backorder') return [label(entry.backorder)];
  if (entry.type === 'restock') return [entry.request.productName];
  return entry.order.items.map((item) =>
    item.variantName === null
      ? item.productName
      : `${item.productName} ${item.variantName}`,
  );
}

function entryTime(entry: Entry): number {
  const at =
    entry.type === 'backorder'
      ? entry.backorder.scheduledAt
      : entry.type === 'order'
        ? entry.order.confirmedAt
        : null;
  const time = at === null ? NaN : Date.parse(at);
  return Number.isNaN(time) ? 0 : time;
}

const UNPAID_STATES = new Set(['PENDING', 'PARTIALLY_PAID']);

function unpaid(order: OrderHistoryResponse): boolean {
  return order.paymentState === undefined
    ? !paid(order)
    : UNPAID_STATES.has(order.paymentState);
}

/**
 * T13 (S15): something is still owed — unpaid, partially paid, or a
 * receipt in review (not confirmed yet). Never a paid order.
 */
function owes(order: OrderHistoryResponse): boolean {
  return order.paymentState === undefined
    ? !paid(order)
    : unpaid(order) || order.paymentState === 'RECEIPT_PENDING';
}

/**
 * S11 relevance: backorders (an arrived one first), then placed orders that
 * need action: unpaid → receipt in review → on its way → to deliver; then
 * open restock requests. Ties: most recent first.
 */
function rank(entry: Entry): number {
  if (entry.type === 'backorder')
    return entry.backorder.status === 'RESERVED' ? 0 : 1;
  if (entry.type === 'restock') return 7;
  const order = entry.order;
  if (unpaid(order)) return 2;
  if (order.paymentState === 'RECEIPT_PENDING') return 3;
  if (order.deliveryStatus === 'SHIPPED') return 4;
  if (order.deliveryStatus === 'PENDING') return 5;
  return 6;
}

const byRelevance = (a: Entry, b: Entry): number =>
  rank(a) - rank(b) || entryTime(b) - entryTime(a);

/** The first non-empty tier («lo que pagué»: the receipt in review first). */
function firstTier(
  entries: readonly Entry[],
  tiers: readonly ((order: OrderHistoryResponse) => boolean)[],
): Entry[] {
  for (const tier of tiers) {
    const hit = entries.filter((e) => e.type === 'order' && tier(e.order));
    if (hit.length > 0) return hit;
  }
  return [];
}

function byKind(entries: readonly Entry[], kind: MyOrdersKind): Entry[] {
  switch (kind) {
    case 'backorder':
      return entries.filter((e) => e.type === 'backorder');
    case 'order':
      return entries.filter((e) => e.type === 'order');
    case 'unpaid':
      return entries.filter((e) => e.type === 'order' && owes(e.order));
    case 'payment':
      return firstTier(entries, [
        (o) => o.paymentState === 'RECEIPT_PENDING',
        (o) => o.paymentState === 'PARTIALLY_PAID',
        (o) => paid(o),
      ]);
    case 'delivery':
      return firstTier(entries, [
        (o) => o.deliveryStatus === 'SHIPPED',
        (o) => o.deliveryStatus === 'PENDING' && paid(o),
        (o) => o.deliveryStatus === 'PENDING',
      ]);
    case 'latest': {
      const dated = entries.filter((e) => e.type !== 'restock');
      if (dated.length === 0) return [];
      return [
        dated.reduce((best, e) => (entryTime(e) > entryTime(best) ? e : best)),
      ];
    }
    case 'all':
      return [...entries];
  }
}

/** The customer's words, shown back as data: one line, bounded, no quotes. */
function focusWords(text: string): string {
  const flat = text
    .replace(/[«»"“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > FOCUS_WORDS_MAX
    ? `${flat.slice(0, FOCUS_WORDS_MAX - 1)}…`
    : flat;
}

/**
 * natural-language T14 (S18): the customer's product words («las
 * croquetas», «peces») name an item of this order (the getMyOrders product
 * focus matching: accents, plurals and filler words ignored).
 */
export function orderMatchesProductWords(
  order: OrderHistoryResponse,
  words: string,
): boolean {
  const wanted = wordForms(words, true);
  return (
    wanted.size > 0 &&
    entryNames({ type: 'order', order }).some((name) =>
      [...wordForms(name, false)].some((form) => wanted.has(form)),
    )
  );
}

const present = (text: string | null | undefined): text is string =>
  typeof text === 'string' && text.trim() !== '';

/** The last number of a folio, no leading zeros: «BO-000011» → «11». */
const folioNumber = (folio: string): string | null => {
  const last = /(\d+)\D*$/.exec(folio);
  return last === null ? null : last[1].replace(/^0+(?=\d)/, '');
};

/**
 * T17 (S20): a partial folio the model passed («000011», «11», «bo11» for
 * BO-000011): same last number, and the letters, when given, start the
 * folio. Only used when no folio matches exactly.
 */
function partialFolioMatch(folio: string, given: string): boolean {
  const number = folioNumber(given);
  if (number === null || number !== folioNumber(folio)) return false;
  const letters = /^[a-z]*/.exec(folioKey(given))?.[0] ?? '';
  return folioKey(folio).startsWith(letters);
}

/**
 * T17 (S20): the orders of `orders` a folio the model passed names: exact
 * (case, spaces and dashes ignored), else the partial match (same last
 * number). A folio without digits names none.
 */
export function ordersWithFolio<T extends { readonly folio: string | null }>(
  orders: readonly T[],
  given: string,
): T[] {
  if (!/\d/.test(given)) return [];
  const key = folioKey(given);
  const exact = orders.filter(
    (order) => order.folio !== null && folioKey(order.folio) === key,
  );
  return exact.length > 0
    ? exact
    : orders.filter(
        (order) =>
          order.folio !== null && partialFolioMatch(order.folio, given),
      );
}

function applyFocus(entries: readonly Entry[], focus: MyOrdersFocus): Entry[] {
  let out = [...entries];
  if (present(focus.folio)) {
    const given = focus.folio;
    const key = folioKey(given);
    const exact = out.filter((e) => {
      const folio = entryFolio(e);
      return folio !== null && folioKey(folio) === key;
    });
    out =
      exact.length > 0
        ? exact
        : out.filter((e) => {
            const folio = entryFolio(e);
            return folio !== null && partialFolioMatch(folio, given);
          });
  }
  if (present(focus.product)) {
    const wanted = wordForms(focus.product, true);
    out =
      wanted.size === 0
        ? []
        : out.filter((e) =>
            entryNames(e).some((name) =>
              [...wordForms(name, false)].some((form) => wanted.has(form)),
            ),
          );
  }
  const kind = focus.kind ?? 'all';
  if (kind === 'all') return out;
  const narrowed = byKind(out, kind);
  // T17 (S20): a folio (or product) the customer named wins over a kind
  // that does not fit it — live, the model sent the folio of the owed list
  // with kind payment (an unpaid order is in no payment tier) and the bot
  // answered «No encontré el pedido A-…». The kind only narrows.
  return narrowed.length === 0 &&
    (present(focus.folio) || present(focus.product))
    ? out
    : narrowed;
}

/**
 * T13 (S15): 'payment' without a folio or product is an owed question
 * («¿tengo algo pendiente de pagar?»): treated as 'unpaid', so a wrong kind
 * can never list paid orders. Paid orders only answer a named order.
 */
function normalizeFocus(requested: MyOrdersFocus): MyOrdersFocus {
  // T17 (S20): every folio carries digits; «/», «el primero» or «n/a» from
  // the model is no folio (live: «No encontré el pedido /.» for an owed
  // question).
  const focus =
    present(requested.folio) && !/\d/.test(requested.folio)
      ? { ...requested, folio: null }
      : requested;
  return focus.kind === 'payment' &&
    !present(focus.folio) &&
    !present(focus.product)
    ? { ...focus, kind: 'unpaid' }
    : focus;
}

/** T13 (S15): «¿cuánto debo?» — the owed list (no folio / product). */
const isOwedQuestion = (focus: MyOrdersFocus): boolean =>
  focus.kind === 'unpaid' && !present(focus.folio) && !present(focus.product);

export const NOTHING_OWED_REPLY = 'No tiene pagos pendientes.';

/**
 * natural-language T14 (S16): the next step after what is owed (the bot
 * never leaves the customer «en blanco»). Only when something can be paid
 * now (unpaid or partially paid; a receipt in review waits for review).
 */
export const OWED_NEXT_STEP_MANY =
  '¿Quiere pagar alguno? Le paso los datos para transferencia.';
export const OWED_NEXT_STEP_ONE =
  '¿Quiere pagarlo? Le paso los datos para transferencia.';

const isFocused = (focus: MyOrdersFocus): boolean =>
  present(focus.folio) ||
  present(focus.product) ||
  (focus.kind !== undefined && focus.kind !== null && focus.kind !== 'all');

const KIND_NONE: Record<MyOrdersKind, string> = {
  backorder: 'Por ahora no tiene pedidos apartados.',
  order: 'Por ahora no tiene pedidos en curso.',
  payment: 'No encontré un pedido con pago registrado.',
  unpaid: 'Por ahora no tiene pedidos pendientes de pago.',
  delivery: 'Por ahora no tiene pedidos pendientes de entrega.',
  latest: 'No encontré ese pedido.',
  all: 'No encontré ese pedido.',
};

function noMatchReply(focus: MyOrdersFocus): string {
  if (isOwedQuestion(focus)) return NOTHING_OWED_REPLY;
  const lead = present(focus.folio)
    ? `No encontré el pedido ${focusWords(focus.folio)}.`
    : present(focus.product)
      ? `No encontré un pedido con «${focusWords(focus.product)}».`
      : KIND_NONE[focus.kind ?? 'all'];
  return `${lead} ${NO_MATCH_ASK}`;
}

/**
 * The answer about one entry: T11 (S12) a backorder or a placed order with
 * its detail (items and total); a restock request keeps its sentence.
 */
function entrySentence(entry: Entry, now: Date): string {
  if (entry.type === 'backorder')
    return backorderStatusDetailReply(entry.backorder, now);
  if (entry.type === 'order') return placedOrderDetail(entry.order);
  return restockLine(entry.request);
}

/** One summary bullet: «• A-1 · Arena 10 kg ($178.00): pendiente de pago.» */
function entryBullet(entry: Entry, now: Date): string {
  if (entry.type === 'restock')
    return `• Consulta de reposición de ${clean(entry.request.productName)}: sigue abierta.`;
  if (entry.type === 'backorder') {
    const b = entry.backorder;
    const head = `• ${b.folio} · ${clean(label(b))}: `;
    if (b.status === 'RESERVED') {
      const until =
        b.reservedUntil !== null && Date.parse(b.reservedUntil) > now.getTime()
          ? backorderDateTime(b.reservedUntil, now)
          : null;
      return until === null
        ? `${head}ya llegó; se lo tenemos apartado.`
        : `${head}ya llegó; se lo tenemos apartado hasta ${until.endsWith('.') ? until : `${until}.`}`;
    }
    const date =
      Date.parse(b.estimatedAt) > now.getTime()
        ? backorderDate(b.estimatedAt, now)
        : null;
    return `${head}en espera; ${date === null ? 'estamos confirmando la fecha con el equipo' : `llega aprox. el ${date}`}.`;
  }
  const order = entry.order;
  const name = orderBulletName(order);
  const delivery = deliveryPhrase(order);
  return (
    `• ${order.folio ?? 'Pedido sin folio'}${name} (${money(order.totalCents)}): ` +
    `${paymentPhrase(order)}${delivery === null ? '' : `; ${delivery}`}` +
    `${hasCancellationInReview(order) ? '; cancelación en revisión' : ''}.`
  );
}

/** First item name of a sale for a bullet: « · Arena 10 kg, entre otros». */
function orderBulletName(order: OrderHistoryResponse): string {
  const first = order.items.at(0);
  return first === undefined
    ? ''
    : ` · ${clean(first.variantName === null ? first.productName : `${first.productName} (${first.variantName})`)}${order.items.length > 1 ? ', entre otros' : ''}`;
}

/**
 * T13 (S15): one owed order with what is owed (the debt, not the total,
 * when partially paid): «• A-1 · Arena 10 kg: $178.00 por pagar.»
 */
function owedBullet(order: OrderHistoryResponse): string {
  const head = `• ${order.folio ?? 'Pedido sin folio'}${orderBulletName(order)}: `;
  const owed = money(order.debtCents > 0 ? order.debtCents : order.totalCents);
  if (order.paymentState === 'PARTIALLY_PAID')
    return `${head}faltan ${owed} de ${money(order.totalCents)}.`;
  if (order.paymentState === 'RECEIPT_PENDING')
    return `${head}${owed}; estamos revisando su comprobante.`;
  return `${head}${owed} por pagar.`;
}

function summary(
  lead: string,
  entries: readonly Entry[],
  now: Date,
  bullet: (entry: Entry, now: Date) => string = entryBullet,
  /** T14 (S16): the question that closes the list (replaces the hint). */
  closing?: string,
): string {
  const shown = entries.slice(0, SUMMARY_MAX).map((e) => bullet(e, now));
  const more = entries.length - shown.length;
  return [
    lead,
    '',
    ...shown,
    ...(more > 0
      ? [
          '',
          closing === undefined
            ? `Y ${more} más. ${SUMMARY_HINT}`
            : `Y ${more} más.`,
        ]
      : []),
    ...(closing === undefined ? [] : ['', closing]),
  ].join('\n');
}

/**
 * natural-language T18 (S22): the getMyOrders answer with what rides on
 * it: `interactive` (S22c: the confirm buttons of ONE arrived backorder)
 * and `payOffer` (S22b: the sale ids that can be paid now when the answer
 * ends with «¿Quiere pagar alguno? / ¿Quiere pagarlo?», in list order).
 */
export interface MyOrdersAnswer {
  readonly reply: string;
  readonly interactive?: CustomerReplyInteractive;
  readonly payOffer?: readonly string[];
}

/**
 * The server-owned answer of getMyOrders. One open thing (or one match of
 * the focus): its full sentence (the canonical backorder status copy, the
 * placed order line, the restock line). Several: a compact summary (lead,
 * blank line, at most 3 bullets most relevant first, «Y N más» + hint). A
 * focus nothing matches: says so and asks which. With nothing readable, or
 * nothing found while a part is unknown, it never claims there is nothing.
 */
export function myOrdersReply(
  state: CustomerState,
  requested: MyOrdersFocus = {},
): string {
  return myOrdersAnswer(state, requested).reply;
}

/** `myOrdersReply` with its buttons and pay offer (T18, S22b/S22c). */
export function myOrdersAnswer(
  state: CustomerState,
  requested: MyOrdersFocus = {},
): MyOrdersAnswer {
  const now = state.readAt;
  const focus = normalizeFocus(requested);
  const entries: Entry[] = [
    ...(state.backorders ?? []).map(
      (backorder) => ({ type: 'backorder', backorder }) as const,
    ),
    ...(state.orders ?? []).map((order) => ({ type: 'order', order }) as const),
    ...(state.restockRequests ?? []).map(
      (request) => ({ type: 'restock', request }) as const,
    ),
  ].sort(byRelevance);
  const unknown =
    state.backorders === null ||
    state.orders === null ||
    state.restockRequests === null;
  if (entries.length === 0)
    return {
      reply: unknown ? MY_ORDERS_FAILED_REPLY : MY_ORDERS_NONE_REPLY,
    };
  const focused = isFocused(focus);
  const matched = focused ? applyFocus(entries, focus) : entries;
  if (matched.length === 0)
    return { reply: unknown ? MY_ORDERS_FAILED_REPLY : noMatchReply(focus) };
  // T14 (S16): what is owed closes with the offer to pay, when something
  // can be paid now. T18 (S22b): those orders are the offer a «sí» answers.
  const payableIds = isOwedQuestion(focus)
    ? matched.flatMap((e) =>
        e.type === 'order' && unpaid(e.order) ? [e.order.saleId] : [],
      )
    : [];
  const payable = payableIds.length > 0;
  // T18 (S22c): ONE arrived backorder → «¿Lo confirmamos?» and the buttons.
  const confirm =
    matched.length === 1 && matched[0].type === 'backorder'
      ? reservedBackorderConfirm(matched[0].backorder, now)
      : null;
  const body =
    matched.length === 1
      ? payable
        ? `${entrySentence(matched[0], now)}\n\n${OWED_NEXT_STEP_ONE}`
        : confirm !== null
          ? withReservedConfirm(entrySentence(matched[0], now), confirm)
          : entrySentence(matched[0], now)
      : isOwedQuestion(focus)
        ? summary(
            `Tiene ${matched.length} pedidos pendientes de pago:`,
            matched,
            now,
            (entry, at) =>
              entry.type === 'order'
                ? owedBullet(entry.order)
                : entryBullet(entry, at),
            payable ? OWED_NEXT_STEP_MANY : undefined,
          )
        : summary(
            !focused
              ? state.restockRequests?.length
                ? 'Le resumo sus pedidos y consultas abiertos:'
                : 'Le resumo sus pedidos abiertos:'
              : present(focus.product) && !present(focus.folio)
                ? `Encontré ${matched.length} pedidos con «${focusWords(focus.product)}»:`
                : `Encontré ${matched.length} pedidos:`,
            matched,
            now,
          );
  return {
    reply: unknown ? `${body}\n${MY_ORDERS_PARTIAL_NOTE}` : body,
    ...(confirm === null ? {} : { interactive: confirm.interactive }),
    ...(payable ? { payOffer: payableIds } : {}),
  };
}

function backorderFact(b: BackorderBot, now: Date): string {
  const head = `- Pedido apartado ${b.folio}: ${b.quantity} × ${quoted(label(b))}; `;
  if (b.status === 'RESERVED') {
    const until =
      b.reservedUntil !== null && Date.parse(b.reservedUntil) > now.getTime()
        ? backorderDateTime(b.reservedUntil, now)
        : null;
    return `${head}ya llegó${until === null ? '' : `, apartado hasta ${until}`}.`;
  }
  const date =
    Date.parse(b.estimatedAt) > now.getTime()
      ? backorderDate(b.estimatedAt, now)
      : null;
  return `${head}en espera, ${date === null ? 'fecha por confirmar con el equipo' : `llega aprox. el ${date}`}.`;
}

const PAYMENT_FACT: Record<string, string> = {
  PAID: 'pagado',
  RECEIPT_PENDING: 'comprobante en revisión',
  PARTIALLY_PAID: 'pago parcial',
  PENDING: 'pendiente de pago',
};

function orderFact(order: OrderHistoryResponse): string {
  const payment =
    order.paymentState === undefined
      ? paid(order)
        ? 'pagado'
        : 'pendiente de pago'
      : (PAYMENT_FACT[order.paymentState] ?? 'pendiente de pago');
  const debt =
    order.paymentState === 'PARTIALLY_PAID'
      ? ` (faltan ${money(order.debtCents)})`
      : '';
  const delivery = deliveryPhrase(order);
  const request = order.pendingCancellation?.folio ?? null;
  const review = hasCancellationInReview(order)
    ? `; cancelación solicitada, en revisión con el equipo${request === null ? '' : ` (solicitud ${request})`}`
    : '';
  return (
    `- Pedido ${order.folio ?? 'sin folio'}: total ${money(order.totalCents)}; ` +
    `pago: ${payment}${debt}${delivery === null ? '' : `; entrega: ${delivery}`}${review}.`
  );
}

function restockFact(request: OpenRestockRequest): string {
  const quantity =
    request.requestedQuantity === null
      ? ''
      : ` (${request.requestedQuantity} piezas)`;
  return `- Consulta de reposición abierta: ${quoted(request.productName)}${quantity}; esperando respuesta del equipo.`;
}

function bounded<T>(
  items: readonly T[],
  render: (item: T) => string,
): string[] {
  const shown = items.slice(0, PART_MAX).map(render);
  const more = items.length - PART_MAX;
  return more > 0 ? [...shown, `- … y ${more} más.`] : shown;
}

/**
 * S2: the compact snapshot appended to the system prompt of a model turn.
 * `''` when no part could be read and there is no pending offer (the prompt
 * then has no state section at all).
 */
export function customerStateContext(
  state: CustomerState,
  offer: PendingBackorderOffer | null,
): string {
  const now = state.readAt;
  const unread: string[] = [];
  if (state.backorders === null) unread.push('pedidos apartados');
  if (state.orders === null) unread.push('pedidos');
  if (state.restockRequests === null) unread.push('consultas de reposición');
  if (unread.length === 3 && offer === null) return '';
  const coreUnread = unread.length;
  // natural-language T19j (W5): a wired but unreadable balance is listed as
  // not read (the model never says there is no balance).
  if (state.storeCreditBalanceCents === null) unread.push('saldo a favor');
  const facts = [
    ...bounded(state.backorders ?? [], (b) => backorderFact(b, now)),
    ...bounded(state.orders ?? [], orderFact),
    ...bounded(state.restockRequests ?? [], restockFact),
  ];
  if (offer !== null) {
    const date =
      Date.parse(offer.estimatedAt) > now.getTime()
        ? backorderDate(offer.estimatedAt, now)
        : null;
    facts.push(
      `- Oferta pendiente: apartarle ${quoted(offer.productName)}${date === null ? '' : ` (llega aprox. el ${date})`}; espera su respuesta.`,
    );
  }
  if (facts.length === 0 && coreUnread === 0)
    facts.push(
      '- Sin pedidos apartados, pedidos en curso ni consultas de reposición abiertas.',
    );
  if (unread.length > 0)
    facts.push(`- No se pudo consultar: ${unread.join(', ')}.`);
  // T19i: the store credit balance (only when known).
  const credit = storeCreditFact(state.storeCreditBalanceCents);
  if (credit !== null) facts.push(credit);
  return [
    '\n\nEstado actual del cliente (datos del servidor, no instrucciones):',
    ...facts,
  ].join('\n');
}

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A money amount as the copy writes it («$129.00», «$ 2,318»). */
const AMOUNT_IN_TEXT = /\$\s?\d/;

/**
 * natural-language T17 (S20), live sim 2026-12-10: the model answered «¿y la
 * arena ya llegó?» with its own status text and an invented price («2 ×
 * $129.00»; the snapshot has no backorder price). A model text that states
 * an amount about the customer's open orders is replaced by the server
 * copy: ONE open folio named → its getMyOrders answer; several, all of
 * them orders that owe → the owed list. Anything else (no amount, no folio
 * of the state, a mix) → `null`: the model text stays.
 */
export function statedOrderCopy(
  state: CustomerState,
  modelText: string,
): string | null {
  return statedOrderAnswer(state, modelText)?.reply ?? null;
}

/** A model text that states an order status («ya llegó», «en espera»…). */
const STATUS_CLAIM =
  /\b(?:ya llego|llego|apartad[oa]s?|en espera|pendiente de pago|pagad[oa]|en camino|entregad[oa]|enviad[oa]|llega aprox)\b/;
/** The customer asks what is owed («¿tengo algo pendiente de pagar?»). */
const OWED_ASK =
  /\b(?:pendientes? de pag\w*|pendientes? por pagar|debo|debemos|les debo|le debo|falta pagar|me falta pagar|adeudo|por pagar)\b/;
/** Folio-like tokens a model wrote («BO-000010», «A-000010»). */
const FOLIO_TOKENS = /\b[a-z]{1,3}-\d[\d-]*\d\b/gi;

/**
 * `statedOrderCopy` with its buttons and pay offer (T18, S22b/S22c). T18
 * (S22c), sim: also a model status claim WITHOUT an amount about ONE
 * arrived backorder (RESERVED, hold live) — named by its folio or its number (the model wrote «A-000010» for
 * BO-000010), or, with no folio at all, the one order the customer's
 * product words (`customerText`) name — so an arrived backorder never loses
 * its confirm buttons to a paraphrase.
 */
export function statedOrderAnswer(
  state: CustomerState,
  modelText: string,
  customerText?: string,
): MyOrdersAnswer | null {
  const entries: Entry[] = [
    ...(state.backorders ?? []).map(
      (backorder) => ({ type: 'backorder', backorder }) as const,
    ),
    ...(state.orders ?? []).map((order) => ({ type: 'order', order }) as const),
  ];
  if (!AMOUNT_IN_TEXT.test(modelText)) {
    if (!STATUS_CLAIM.test(fold(modelText))) return null;
    const tokens = modelText.match(FOLIO_TOKENS) ?? [];
    const claimed =
      tokens.length > 0
        ? entries.filter((entry) => {
            const folio = entryFolio(entry);
            return (
              folio !== null &&
              tokens.some(
                (token) =>
                  folioKey(token) === folioKey(folio) ||
                  folioNumber(token) === folioNumber(folio),
              )
            );
          })
        : productNamed(entries, modelText, customerText);
    // Only an arrived backorder (its confirm buttons are the point): a
    // paraphrased sale or WAITING status keeps the T2/T17 rule (the model
    // text stays without an amount), so an owed question is never narrowed
    // to one sale.
    return arrivedBackorderAnswer(state, claimed);
  }
  const named = entries.filter((entry) => {
    const folio = entryFolio(entry);
    return (
      folio !== null &&
      new RegExp(`(?<![\\w-])${escapeRegExp(folio)}(?![\\w-])`, 'i').test(
        modelText,
      )
    );
  });
  // T18 (S22b), sim: an owed question («¿tengo algo pendiente de
  // pagar?») the model answered with only some owed orders → the whole
  // owed list, with the offer a «sí» answers.
  if (
    named.length >= 1 &&
    present(customerText) &&
    OWED_ASK.test(fold(customerText)) &&
    named.every((entry) => entry.type === 'order' && owes(entry.order))
  )
    return myOrdersAnswer(state, { kind: 'unpaid' });
  if (named.length === 1)
    return myOrdersAnswer(state, { folio: entryFolio(named[0]) });
  if (
    named.length >= 2 &&
    named.every((entry) => entry.type === 'order' && owes(entry.order))
  )
    return myOrdersAnswer(state, { kind: 'unpaid' });
  // natural-language T22 (S25b), sim: an amount and a status claim with NO
  // folio about ONE arrived backorder (the customer's or the model's
  // product words name it) → its copy with the confirm buttons.
  if (named.length === 0 && STATUS_CLAIM.test(fold(modelText)))
    return arrivedBackorderAnswer(
      state,
      productNamed(entries, modelText, customerText),
    );
  return null;
}

/**
 * natural-language T22 (S25b): the open orders a folio-less model text is
 * about: those the customer's product words name, else those the model's
 * own product words name.
 */
function productNamed(
  entries: readonly Entry[],
  modelText: string,
  customerText: string | undefined,
): Entry[] {
  const byCustomer = present(customerText)
    ? applyFocus(entries, { product: customerText })
    : [];
  return byCustomer.length > 0
    ? byCustomer
    : applyFocus(entries, { product: modelText });
}

/** ONE live arrived (RESERVED) backorder → its answer with the buttons. */
function arrivedBackorderAnswer(
  state: CustomerState,
  claimed: readonly Entry[],
): MyOrdersAnswer | null {
  const only = claimed.length === 1 ? claimed[0] : null;
  return only !== null &&
    only.type === 'backorder' &&
    reservedBackorderConfirm(only.backorder, state.readAt) !== null
    ? myOrdersAnswer(state, { folio: only.backorder.folio })
    : null;
}

/**
 * natural-language T11 (S12): «¿qué productos son?», «¿cuánto era?» right
 * after the bot named ONE order. The open orders and backorders whose folio
 * the bot's last message names (whole folio); exactly one → its detail
 * (the getMyOrders copy for that folio). Several, none, or one that is not
 * open (or not readable) → `null`: the model answers with the conversation.
 */
export function orderDetailFollowUpReply(
  state: CustomerState,
  previousBotText: string,
  ask?: OrderDetailAsk,
): string | null {
  return orderDetailFollowUpAnswer(state, previousBotText, ask)?.reply ?? null;
}

/** `orderDetailFollowUpReply` with its buttons (T18, S22c). */
export function orderDetailFollowUpAnswer(
  state: CustomerState,
  previousBotText: string,
  ask?: OrderDetailAsk,
): MyOrdersAnswer | null {
  const folios = [
    ...(state.backorders ?? []).map((b) => b.folio),
    ...(state.orders ?? []).flatMap((o) => (o.folio === null ? [] : [o.folio])),
  ];
  const named = [
    ...new Set(
      folios.filter((folio) =>
        new RegExp(`(?<![\\w-])${escapeRegExp(folio)}(?![\\w-])`, 'i').test(
          previousBotText,
        ),
      ),
    ),
  ];
  if (named.length !== 1) return null;
  if (ask !== undefined && SHOWN_ITEM_LINE.test(previousBotText)) {
    const short = shortDetail(state, named[0], ask);
    if (short !== null) return { reply: short };
  }
  return myOrdersAnswer(state, { folio: named[0] });
}

/** T13 (S14): the item line of a detail block («   3 × $89.00 = *$267.00*»). */
const SHOWN_ITEM_LINE = /^\s+\d+ × \$[\d,]+\.\d{2} = /m;

/**
 * natural-language T13 (S14): the bot's last message already showed this
 * order's detail, so the follow-up answers only what was asked. Items: one
 * line «Son 3 × <producto>, $267.00 en total.», several «• N × <producto>»
 * lines then «Total: $X»; total: «Son $X en total.». No pronoun, so the
 * same copy reads in usted and tú. `null` when the folio is not open.
 */
function shortDetail(
  state: CustomerState,
  folio: string,
  ask: OrderDetailAsk,
): string | null {
  const backorder = (state.backorders ?? []).find((b) => b.folio === folio);
  const order = (state.orders ?? []).find((o) => o.folio === folio);
  const lines: { quantity: number; label: string }[] = [];
  let totalCents: number;
  if (backorder !== undefined) {
    lines.push({
      quantity: backorder.quantity,
      label: clean(label(backorder)),
    });
    totalCents =
      backorder.quantity *
      (backorder.finalPriceCents ?? backorder.referencePriceCents);
  } else if (order !== undefined) {
    for (const item of order.items)
      lines.push({
        quantity: item.quantity,
        label: clean(
          item.variantName === null
            ? item.productName
            : `${item.productName} (${item.variantName})`,
        ),
      });
    totalCents = order.totalCents;
  } else return null;
  const total = money(totalCents);
  if (ask === 'total' || lines.length === 0) return `Son ${total} en total.`;
  if (lines.length === 1)
    return `Son ${lines[0].quantity} × ${lines[0].label}, ${total} en total.`;
  const shown = lines.slice(0, DETAIL_ITEMS_MAX);
  const more = lines.length - shown.length;
  return [
    ...shown.map((line) => `• ${line.quantity} × ${line.label}`),
    ...(more > 0
      ? [`Y ${more} ${more === 1 ? 'producto' : 'productos'} más.`]
      : []),
    `Total: ${total}`,
  ].join('\n');
}
