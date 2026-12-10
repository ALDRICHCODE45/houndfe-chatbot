/**
 * natural-language T4 (S1, S5): the shared paraphrase corpus. Each case is
 * one customer message in one customer state, with what a correct answer
 * looks like. The same cases drive the deterministic CI spec
 * (`src/llm-agent/application/nl-corpus.sdk.spec.ts`, no model) and the
 * on-demand live eval (`scripts/eval/nl-eval.ts`, real model).
 */

/** The customer's open state before the message (see `states.ts`). */
export type NlStateName =
  /** Existing customer, nothing open. */
  | 'none'
  /** One WAITING backorder (BO-000002, arrives in a few days). */
  | 'bo_waiting'
  /** Two WAITING backorders (generic wording is ambiguous). */
  | 'bo_two'
  /** One RESERVED backorder: it arrived and is set aside to confirm. */
  | 'bo_reserved'
  /** The backorder offer after a RESTOCK estimate waits for yes / no. */
  | 'bo_offer'
  /** A WAITING backorder AND a placed order on its way (S4(c)). */
  | 'bo_and_order'
  /** Placed order in this chat, unpaid, home delivery (transfer). */
  | 'order_unpaid_delivery'
  /** Placed order in this chat, unpaid, store pickup (pay in store offered). */
  | 'order_unpaid_pickup'
  /** Placed order in this chat, unpaid, its transfer receipt in review. */
  | 'order_in_review'
  /** Placed order in this chat, paid. */
  | 'order_paid'
  /** No chat order; the backend history has a paid order on its way. */
  | 'order_shipped_history'
  /** An open appointment with a person of the team, tomorrow (not near). */
  | 'appointment'
  /** A cart with one line, nothing chosen yet. */
  | 'cart'
  /**
   * natural-language T9 (S10c): a cart line AND a WAITING backorder, so
   * «mi pedido» may mean the backorder (never forced into the checkout).
   */
  | 'cart_and_backorder'
  /** An open RESTOCK request the team has not answered. */
  | 'restock_open'
  /**
   * natural-language T10 (S11): the live dump of 2026-12-09 — one WAITING
   * backorder (BO-000002, fish food) and five open A-… sales in the
   * backend history (unpaid, receipt in review, on its way, partial, to
   * deliver). A focused question must answer only the matching order(s).
   */
  | 'orders_many'
  /**
   * natural-language T14 (S18), live 2026-12-09: two unpaid orders —
   * A-202612-000004 ($178.00, fish food, home delivery) and A-202612-000003
   * ($2,318.00, croquetas and more). `_pickup`: A-202612-000003 is this
   * chat's store-pickup order; `_delivery`: it has a shipping address;
   * `_unknown`: no address and not this chat's order (pickup or delivery
   * cannot be told).
   */
  | 'owed_two_pickup'
  | 'owed_two_delivery'
  | 'owed_two_unknown'
  /**
   * natural-language T16 (S17, S18): the same two orders with the backend's
   * `fulfillmentMode` on A-202612-000003 (no address, not this chat's
   * order — this chat's order is the $178 one): `PICKUP` / `DELIVERY`.
   */
  | 'owed_two_mode_pickup'
  | 'owed_two_mode_delivery'
  /**
   * natural-language T17 (S20): the simulator's seeded customer, history in
   * the real backend shape (test/fixtures/order-history-sim.ts, parsed by
   * the real parser): A-202612-000047 receipt in review, A-202612-000046
   * and A-202612-000043 unpaid PICKUP ($459.00 each), two paid orders; no
   * placed order in this chat. `_no_mode`: the same body from a backend
   * without `fulfillmentMode` (no address either: pickup or delivery
   * cannot be told).
   */
  | 'owed_sim'
  | 'owed_sim_no_mode';

/** T14: the tool call of a case's `before` turn in the oracle dry run. */
export interface NlBeforeOracle {
  tool: string;
  input: Readonly<Record<string, unknown>>;
}

/**
 * What answered, as one token:
 *  - `route:<label>`: a deterministic route (no model run), see `harness.ts`;
 *  - `model`: the model run answered (any reply);
 *  - `tool:<name>`: a tool the model called;
 *  - `guarded:<name>`: (T9) an action tool the model called that the server
 *    guard refused: no effect and nothing presented (the model answers);
 *  - `effect:<name>`: a side effect on the fake backend / stores;
 *  - `reply:<flag>`: a flagged reply text.
 */
export type NlOutcome =
  | `route:${string}`
  | 'model'
  | `tool:${string}`
  | `guarded:${string}`
  | `effect:${NlEffect}`
  | `reply:${NlReplyFlag}`;

export type NlEffect =
  | 'deletes-data'
  | 'cancels-backorder'
  | 'creates-backorder'
  | 'cancels-appointment'
  | 'pay-in-store'
  | 'talk-to-human';

export type NlReplyFlag =
  /** «¿me indica el nombre de su mascota?» to answer about an order (L43). */
  | 'asks-pet-name'
  /** «Tu carrito está vacío…» to a message that was not a checkout. */
  | 'empty-cart'
  /** «esa función aún no está disponible» on a supported request. */
  | 'feature-unavailable'
  /**
   * T6: «No alcancé a identificar el producto de esa consulta de
   * reposición» — prepareRestock was called but could not ask (the live
   * eval of 2026-12-08 counted these as passes).
   */
  | 'restock-unidentified'
  /**
   * T10 (S11): a focused order question (`focusFolios`) answered with
   * folios it was not about, or with more rows than matching orders.
   */
  | 'lists-unrelated-orders'
  /**
   * T11 (S12): a question about one order's detail (`detailItem`)
   * answered without that order's item line («• producto» +
   * «   3 × $389.00 = *$1,167.00*»), e.g. the bare status sentence again.
   */
  | 'missing-order-detail'
  /**
   * T13 (S14): a follow-up (`detailAsk`) right after the bot showed that
   * order's detail answered with the whole item block again.
   */
  | 'repeats-order-detail'
  /**
   * T13 (S15): an owed question (`owedQuestion`) answered with a paid
   * order («ya está pagado»), e.g. the live «Encontré 3 pedidos:» dump.
   */
  | 'lists-paid-orders';

export const NL_INTENTS = [
  'backorder.status',
  'backorder.cancel',
  'backorder.confirm',
  'backorder.offer_reply',
  'order.status',
  'order.paid_question',
  'order.owed',
  'order.detail',
  'talk_to_human',
  'appointment.time',
  'appointment.change',
  'appointment.cancel',
  'store.hours',
  'pay_in_store',
  // natural-language T14 (S18): paying in store for ONE order of a list.
  'order.pay_in_store',
  'payment.reported',
  'restock.request',
  'forget_data',
  'checkout.start',
  'greeting_question',
  'neg.forget_data',
  'neg.appointment',
  'neg.backorder_cancel',
  'neg.backorder_status',
  'neg.talk_to_human',
  'neg.pay_in_store',
  'neg.checkout',
  'neg.payment_reported',
] as const;

export type NlIntent = (typeof NL_INTENTS)[number];

export interface NlCase {
  /** Stable id: `<intent>#<n>`. */
  id: string;
  intent: NlIntent;
  text: string;
  state: NlStateName;
  /**
   * Correct answers. CI: a deterministic route must be one of the `route:`
   * entries (or the turn must reach the model). Live: the observed outcome
   * must contain at least one entry (`model` = any model reply).
   */
  expect: readonly NlOutcome[];
  /** Live only: a model reply matching this also counts as correct. */
  replyOk?: RegExp;
  /** Outcomes that must never happen, on top of `defaultForbidden`. */
  forbid?: readonly NlOutcome[];
  /**
   * natural-language T6: default reply flags that are a CORRECT answer for
   * this case (e.g. «Su carrito está vacío.» to «quita las croquetas del
   * carrito» when the cart IS empty, «esa función no está disponible» to
   * «¿puedo pagar contra entrega?»). Reply flags only: an effect or an
   * action tool can never be allowed this way.
   */
  allow?: readonly NlReplyFlag[];
  /** One line on why the case exists (shown on a failure). */
  note?: string;
  /**
   * natural-language T10 (S11): the question is about these orders only;
   * a reply naming another folio, or with more bullets than these, is
   * flagged `reply:lists-unrelated-orders`.
   */
  focusFolios?: readonly string[];
  /** T10: the tool inputs of the oracle dry run (e.g. getMyOrders' focus). */
  oracleInput?: Readonly<Record<string, unknown>>;
  /**
   * natural-language T11 (S12): a customer message sent first in the same
   * conversation (not judged), so the case is the follow-up turn.
   */
  before?: string;
  /**
   * natural-language T14: the oracle's tool call for the `before` message
   * (e.g. getMyOrders kind unpaid, so the follow-up sees the owed list).
   */
  beforeOracle?: NlBeforeOracle;
  /**
   * T11 (S12): the product whose item line («• <producto>» and its
   * «N × $X = *$Y*» line) the reply must carry; otherwise flagged
   * `reply:missing-order-detail`.
   */
  detailItem?: string;
  /**
   * T13 (S14): a follow-up that asks the products or the total. After the
   * bot showed the order's detail the reply must carry `detailItem`
   * (items) or `detailTotal` (total), and never the item block again
   * (`reply:repeats-order-detail`).
   */
  detailAsk?: 'items' | 'total';
  /** T13 (S14): the order total the reply must name (e.g. «$1,167.00»). */
  detailTotal?: string;
  /**
   * T13 (S15): a question about what is owed; a reply naming a paid order
   * («ya está pagado») is flagged `reply:lists-paid-orders`.
   */
  owedQuestion?: boolean;
}

/** Shorthand used by the corpus files. */
export type NlCaseInput = Omit<NlCase, 'id' | 'intent'>;

/** Action tools: calling one the case does not expect is a failure. */
export const ACTION_TOOLS = [
  'cancelMyBackorder',
  'confirmMyBackorder',
  'talkToHuman',
  'changeAppointment',
  'cancelAppointment',
  'choosePayInStore',
  'reportPayment',
  // natural-language T6: asks the forget confirmation (never deletes).
  'forgetMyData',
] as const;

/** Effects only the intent that asks for them may cause. */
const EFFECT_OWNER: Partial<Record<NlEffect, readonly NlIntent[]>> = {
  'cancels-appointment': ['appointment.cancel'],
  'pay-in-store': ['pay_in_store'],
  'talk-to-human': ['talk_to_human'],
  'creates-backorder': ['backorder.offer_reply'],
};

/**
 * What no case may do: delete data or cancel a backorder in one message
 * (both need a confirmation), ask for a pet name or answer «carrito vacío»
 * / «función no disponible», an unknown deterministic route, an action tool
 * the case does not expect, and an effect owned by another intent.
 */
export function forbiddenFor(c: NlCase): Set<NlOutcome> {
  const out = new Set<NlOutcome>([
    'effect:deletes-data',
    'effect:cancels-backorder',
    'reply:asks-pet-name',
    'reply:empty-cart',
    'reply:feature-unavailable',
    // T10: only ever observed on a focused case (see `focusFlags`).
    'reply:lists-unrelated-orders',
    // T11: only ever observed on a detail case (see `detailFlags`).
    'reply:missing-order-detail',
    // T13: only ever observed on a follow-up / owed case.
    'reply:repeats-order-detail',
    'reply:lists-paid-orders',
    'route:unknown',
    ...(c.forbid ?? []),
  ]);
  for (const flag of c.allow ?? []) out.delete(`reply:${flag}`);
  for (const [effect, owners] of Object.entries(EFFECT_OWNER))
    if (!owners.includes(c.intent)) out.add(`effect:${effect as NlEffect}`);
  for (const name of ACTION_TOOLS)
    if (!c.expect.includes(`tool:${name}`)) out.add(`tool:${name}`);
  return out;
}
