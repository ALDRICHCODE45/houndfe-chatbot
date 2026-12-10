/**
 * WU-A bounded Spanish RESTOCK confirmation gate: the ONLY customer-consent
 * boundary for a RESTOCK query already grounded by a fresh trusted `getStock`.
 * `prepare` offers one natural question after canonical validation and never
 * writes; `consume` turns a strict, sender-bound, armed, unexpired, new-message
 * affirmative into exactly ONE existing `runRestockRoute` attempt whose
 * reservation/ledger/idempotency stays the sole write authority. Exact SÍ/NO
 * stay deterministic; any other genuine reply is resolved by an optional
 * semantic seam (accept|decline|unclear) against the EXACT sent question, while
 * an unclear, missing or failed classification keeps the pending and asks for a
 * natural clarification. Pending state is one per sender with a 5-minute TTL,
 * kept durable through the S4 `restock_pending` gate (process-local when no
 * `ConversationGates` is wired); accepting it spends the durable row
 * atomically, so one question authorizes at most one route attempt.
 */
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import type { StockCheckResponse } from '../../chatbot-api/domain/dtos/catalog.dto';
import {
  bulkUnitOf,
  validBulkQuantity,
  type BulkUnit,
} from '../../chatbot-api/domain/dtos/bulk-quantity';
import { statedBulkQuantity } from '../domain/bulk-quantity-text';
import {
  CatalogSession,
  DISPLAY_BREAKING,
} from '../../conversation/domain/catalog-references';
import type { ConversationStore } from '../../conversation/domain/conversation-store';
import {
  bindRestockInboundEvent,
  type RestockInboundEventIdentity,
} from '../../human-decisions/domain/restock-source-identity';
import {
  presentationName,
  restockVariantLabel,
} from '../../human-decisions/domain/restock-subject-label';
import { classifyConfirmationReply } from '../domain/confirmation-reply';
import { affirmativeWithQuantity } from '../domain/catalog-restock-acceptance';
import { runRestockRoute } from '../../sale-flow/application/tools/request-human-assistance.tool';
import type { RestockToolCapability } from '../../sale-flow/application/tool-deps';
import type { ConversationGates } from '../../conversation-gates/application/conversation-gates';
import { processLocalConversationGates } from '../../conversation-gates/infrastructure/process-local-conversation-gates';
import type { DurableBackorderQuantity } from './gates/backorder-quantity.gate';
import {
  restoreRestockPending,
  serializeRestockPending,
} from './gates/restock-pending.gate';

export const MINIMAL_RESTOCK_PENDING_TTL_MS = 5 * 60 * 1000;
export const MINIMAL_RESTOCK_AMBIGUOUS_REPLY =
  'Por ahora no puedo confirmar que su consulta haya quedado registrada.';
export const MINIMAL_RESTOCK_CLARIFY_REPLY =
  'Perdón, no estoy seguro de haberle entendido. ¿Quiere que consulte si hay ' +
  'una fecha estimada de reposición?';
/** Bounded per-pending memo of already-classified message ids. */
export const MINIMAL_RESTOCK_SEEN_MAX = 16;
export type RestockReplyVerdict = 'accept' | 'decline' | 'unclear';
/** Task-only classification of the current reply against the sent question. */
export type RestockReplyClassifier = (
  question: string,
  reply: string,
) => Promise<RestockReplyVerdict>;
export const MINIMAL_RESTOCK_DECLINE_REPLY =
  'Entendido, no registraré su consulta de reposición. ¡Gracias!';
export const minimalRestockConfirmedReply = (l: string) =>
  `¡Listo! 😊 Ya quedó registrada su consulta sobre la reposición de «${l}». ¡Gracias!`;
export const minimalRestockAlreadyReply = (l: string) =>
  `Su consulta sobre la reposición de «${l}» ya estaba registrada. ¡Gracias!`;
export const minimalRestockProposal = (l: string) =>
  `Por ahora no tenemos «${l}» 😕. ¿Quiere que consulte si hay una fecha ` +
  `estimada de reposición?`;
/**
 * natural-language T7 (S8): the consent for ONE agotado presentation names
 * the presentations of the same product that ARE in stock as the
 * alternative («…«Arnés (Mediano)» 😕; sí tengo Chico y Grande. ¿Quiere…?»).
 */
export const minimalRestockProposalWithSiblings = (
  l: string,
  inStock: readonly string[],
) =>
  inStock.length === 0
    ? minimalRestockProposal(l)
    : `Por ahora no tenemos «${l}» 😕; sí tengo ${spanishList(inStock)}. ` +
      `¿Quiere que consulte si hay una fecha estimada de reposición?`;
/**
 * T7 (S8): the backend refused the RESTOCK intake's catalog references (422
 * PRODUCT_NOT_FOUND / VARIANT_NOT_FOUND / VARIANT_NOT_OF_PRODUCT: the
 * catalog changed since the read). Nothing was stored; the customer is told
 * so and asked again instead of the generic cautious reply.
 */
export const minimalRestockRejectedReply = (l: string) =>
  `No pude registrar su consulta sobre «${l}» porque ese producto cambió en ` +
  `nuestro catálogo. ¿Me dice de nuevo qué presentación busca para revisarlo?`;
const MAX_SIBLINGS = 3;
function spanishList(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;
}
const validStatedQuantity = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 2 &&
  value <= 999;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LABEL_BYTES = 2048;
// Deterministic consent comes from the shared closed lexicon; anything else
// (including a polite "NO, por favor") falls through to the task classifier.
const parseRestockDecision = classifyConfirmationReply;

export interface MinimalRestockDeps {
  readonly chatbotApi: ChatbotApiClient;
  readonly store: ConversationStore;
  readonly restock?: RestockToolCapability;
  /** Test seam; production uses `Date.now`. */
  readonly clock?: () => number;
  /** S4 durable gates; absent means a process-local store. */
  readonly gates?: ConversationGates;
  /**
   * Restock backorder S14: where the stated count waits for the estimate.
   * Absent → the count is not kept (the bot will ask when offering).
   */
  readonly backorderQuantities?: DurableBackorderQuantity;
}

export interface MinimalRestockPrepareInput {
  readonly senderId: string;
  readonly inboundEvent: unknown;
  readonly allowedProductIds: ReadonlySet<string>;
  readonly productId: string;
  readonly variantId?: string;
  /**
   * Restock backorder S14: the unit count the customer stated in the turn
   * that led to this question (2–999), when there is one.
   */
  readonly statedQuantity?: number;
  /**
   * natural-language T23 (S25c): the customer texts that may state an amount
   * in kilos (this turn first, then the turn that led to the question). Read
   * only when the fresh stock says the product is sold in bulk.
   */
  readonly statedTexts?: readonly string[];
}

/**
 * Closed categorical cause for a rejected preparation; class-controlled
 * literals only, never derived from an exception, ID, status or raw input.
 */
export type MinimalRestockClosedReason =
  | 'disabled'
  | 'identity_unbound'
  | 'invalid_reference'
  | 'unknown_product'
  | 'stock_read_failed'
  | 'subject_mismatch'
  | 'parent_not_depleted'
  | 'unexpected_variant'
  | 'variant_required'
  | 'variant_unresolved'
  | 'variant_not_depleted'
  | 'catalog_unresolved'
  | 'display_unsafe_or_ambiguous'
  | 'preparation_failed';

export type MinimalRestockPrepareResult =
  | {
      readonly kind: 'offer';
      readonly reply: string;
      /** Arms the pending ONLY after the transport accepted the question. */
      readonly onSent: () => void;
    }
  | { readonly kind: 'closed'; readonly reason: MinimalRestockClosedReason };

export interface MinimalRestockConsumeInput {
  readonly senderId: string;
  readonly text: string;
  readonly inboundEvent?: unknown;
  /** Optional semantic seam; absent means no inference (fail closed). */
  readonly classify?: RestockReplyClassifier;
}

export type MinimalRestockConsumeResult = {
  readonly kind: 'handled';
  readonly reply: string;
  /**
   * Present ONLY for the origin-question replay: arms the SAME pending after
   * the transport accepted the re-sent question, so a failed initial send can
   * still be armed by a successful resend.
   */
  readonly onSent?: () => void;
} | null;

interface PendingRestock {
  readonly originPhoneNumberId: string;
  readonly originMessageId: string;
  readonly expiresAt: number;
  readonly session: CatalogSession;
  readonly digest: {
    readonly productId: string;
    readonly name: string;
    readonly variantId?: string;
  };
  readonly presentation: string;
  readonly proposal: string;
  /** Bounded memo of message ids already sent to the classifier. */
  readonly seen: Set<string>;
  armed: boolean;
  readonly statedQuantity?: number;
  /** T23 (S25c): the product is sold in bulk (fresh stock at `prepare`). */
  readonly bulkUnit?: BulkUnit;
  /** T23 (S25c): the stated amount in the bulk display unit (kilos). */
  readonly statedBulkQuantity?: number;
}

/**
 * T23 (S25c): the amount stated for a product sold in bulk: the first text
 * stating one in its unit («2.5 kilos», «medio kilo»), else a bare stated
 * count read as kilos; undefined when none.
 */
function statedBulkAmount(
  bulk: BulkUnit,
  texts: readonly string[] | undefined,
  statedCount: number | undefined,
): number | undefined {
  for (const text of Array.isArray(texts) ? texts : []) {
    const amount = statedBulkQuantity(text, bulk.unit);
    if (amount !== null) return amount;
  }
  return validStatedQuantity(statedCount) ? statedCount : undefined;
}

/**
 * The trusted GET must read the EXACT requested subject as fully depleted;
 * otherwise it returns the closed reason (`null` means a valid shortage).
 *
 * natural-language T7 (S8, backend contract §1.1): a presentation is judged
 * on its own — the stock of its siblings (and so the product-level figure)
 * does not matter. `parent_not_depleted` now applies only to a product
 * WITHOUT presentations; a product with presentations always needs the
 * depleted `variantId` (`variant_required`, never product-level).
 */
function shortageReason(
  stock: StockCheckResponse,
  productId: string,
  variantId: string | null,
): MinimalRestockClosedReason | null {
  if (stock.productId !== productId) return 'subject_mismatch';
  if (stock.variants.length === 0) {
    if (variantId !== null) return 'unexpected_variant';
    return stock.stock.status === 'out_of_stock' && stock.stock.quantity === 0
      ? null
      : 'parent_not_depleted';
  }
  if (variantId === null) return 'variant_required';
  const hit = stock.variants.filter((v) => v.variantId === variantId);
  if (hit.length !== 1) return 'variant_unresolved';
  if (hit[0].stock.status !== 'out_of_stock' || hit[0].stock.quantity !== 0) {
    return 'variant_not_depleted';
  }
  return null;
}

/**
 * Final rendered label for ONE trusted variant, before display gating: a
 * repeated name adds option/value; an empty detail cannot disambiguate.
 * Uniqueness is NOT decided here — `presentationLabel` compares every
 * rendered label globally, so identically rendered variants alias there.
 */
function renderVariant(
  productName: string,
  stock: StockCheckResponse,
  variantId: string,
): string | null {
  // T7 (S8): the same label the RESTOCK intake sends as `productName`.
  return restockVariantLabel(productName, stock.variants, variantId);
}

/**
 * T7 (S8): the names of the OTHER presentations the trusted read shows in
 * stock (available, low_stock or not_managed), display-safe and deduped, at
 * most three; empty when none (or for a product without presentations).
 */
function siblingsInStock(
  stock: StockCheckResponse,
  variantId: string | null,
): string[] {
  if (variantId === null) return [];
  const names: string[] = [];
  for (const v of stock.variants) {
    if (v.variantId === variantId || v.stock.status === 'out_of_stock')
      continue;
    const name = presentationName(stock.name, v.name);
    if (name.length === 0 || DISPLAY_BREAKING.test(name)) continue;
    if (Buffer.byteLength(name, 'utf8') > 120 || names.includes(name)) continue;
    names.push(name);
  }
  return names.length > MAX_SIBLINGS ? [] : names;
}

/**
 * Display label from TRUSTED names only: the selected variant is unofferable
 * when its FULL rendered label aliases the rendered label of ANY other variant
 * — a unique raw name that renders like a repeated name plus detail, or two
 * option/value tuples that join identically, still fails closed within the
 * existing UTF-8 byte bound. Unselected variants aliasing each other do not by
 * themselves disqualify a distinct selection.
 */
function presentationLabel(
  resolved: { productName: string; variantId: string | null },
  stock: StockCheckResponse,
): string | null {
  let label = resolved.productName;
  if (resolved.variantId !== null) {
    const rendered = renderVariant(
      resolved.productName,
      stock,
      resolved.variantId,
    );
    if (rendered === null) return null;
    label = rendered;
    const aliases = stock.variants.some(
      (x) =>
        x.variantId !== resolved.variantId &&
        renderVariant(resolved.productName, stock, x.variantId) === label,
    );
    if (aliases) return null;
  }
  if (DISPLAY_BREAKING.test(label)) return null;
  return Buffer.byteLength(label, 'utf8') <= MAX_LABEL_BYTES ? label : null;
}

export class MinimalRestockRequestService {
  private readonly clock: () => number;
  private readonly pending = new Map<string, PendingRestock>();
  private readonly gates: ConversationGates;

  constructor(private readonly deps: MinimalRestockDeps) {
    this.clock = deps.clock ?? (() => Date.now());
    this.gates = deps.gates ?? processLocalConversationGates(this.clock);
    this.gates.register({
      kind: 'restock_pending',
      read: (senderId) => {
        const pending = this.pending.get(senderId);
        if (pending === undefined || this.clock() >= pending.expiresAt)
          return null;
        return serializeRestockPending(pending);
      },
      write: (senderId, state) => {
        this.pending.delete(senderId);
        if (state === null) return true;
        const restored = restoreRestockPending(senderId, state, {
          ttlMs: MINIMAL_RESTOCK_PENDING_TTL_MS,
          clock: this.clock,
          proposal: minimalRestockProposal,
        });
        if (restored === null) return false;
        this.pending.set(senderId, {
          ...restored,
          seen: new Set(restored.seen),
        });
        return true;
      },
    });
  }

  async prepare(
    input: MinimalRestockPrepareInput,
  ): Promise<MinimalRestockPrepareResult> {
    const closed = (
      reason: MinimalRestockClosedReason,
    ): MinimalRestockPrepareResult => ({ kind: 'closed', reason });
    try {
      const restock = this.deps.restock;
      const senderId = input.senderId;
      const variantId = input.variantId ?? null;
      const bound = bindRestockInboundEvent(input.inboundEvent, senderId);
      if (restock === undefined) {
        return closed('disabled');
      }
      if (bound === null) return closed('identity_unbound');
      if (!UUID.test(input.productId)) return closed('invalid_reference');
      if (variantId !== null && !UUID.test(variantId)) {
        return closed('invalid_reference');
      }
      if (!input.allowedProductIds.has(input.productId)) {
        return closed('unknown_product');
      }
      let stock: StockCheckResponse;
      try {
        stock = await this.deps.chatbotApi.getStock(input.productId);
      } catch {
        return closed('stock_read_failed');
      }
      const depletion = shortageReason(stock, input.productId, variantId);
      if (depletion !== null) return closed(depletion);
      // T23 (S25c): a product sold in bulk states amounts in kilos.
      const bulkUnit = bulkUnitOf(stock);
      const statedBulk =
        bulkUnit === null
          ? undefined
          : statedBulkAmount(bulkUnit, input.statedTexts, input.statedQuantity);
      const session = new CatalogSession(
        senderId,
        MINIMAL_RESTOCK_PENDING_TTL_MS,
        0,
        undefined,
        [],
        this.clock,
      );
      session.installSearch(session.beginSearch(), [stock]);
      const resolved = session.resolve({
        productId: input.productId,
        variantId,
      });
      if (resolved === null) return closed('catalog_unresolved');
      const presentation = presentationLabel(resolved, stock);
      if (presentation === null) {
        return closed('display_unsafe_or_ambiguous');
      }
      const base = {
        productId: resolved.productId,
        name: resolved.productName,
      };
      const digest =
        resolved.variantId === null
          ? base
          : { ...base, variantId: resolved.variantId };
      const question = minimalRestockProposal(presentation);
      // T7 (S8): the sent question also names the presentations in stock;
      // the pending keeps the canonical question (replay / classifier).
      const reply = minimalRestockProposalWithSiblings(
        presentation,
        siblingsInStock(stock, resolved.variantId),
      );
      const pending: PendingRestock = {
        originPhoneNumberId: bound.event.receivingPhoneNumberId,
        originMessageId: bound.event.messageId,
        expiresAt: this.clock() + MINIMAL_RESTOCK_PENDING_TTL_MS,
        session,
        digest,
        presentation,
        proposal: question,
        seen: new Set<string>(),
        armed: false,
        ...(bulkUnit === null
          ? validStatedQuantity(input.statedQuantity)
            ? { statedQuantity: input.statedQuantity }
            : {}
          : {
              bulkUnit,
              ...(statedBulk === undefined
                ? {}
                : { statedBulkQuantity: statedBulk }),
            }),
      };
      this.pending.set(senderId, pending);
      this.gates.touch(senderId);
      return {
        kind: 'offer',
        reply,
        onSent: this.armFor(senderId, pending),
      };
    } catch {
      return closed('preparation_failed');
    }
  }

  /**
   * T22 (S26a): the customer accepted the restock consultation the server
   * itself offered in its previous options message, so that acceptance IS
   * the consent: the same canonical preparation runs for exactly the offered
   * subject and, when it validates, is spent at once (one durable claim, one
   * route attempt) instead of asking a second consent question.
   */
  async registerAccepted(
    input: MinimalRestockPrepareInput,
  ): Promise<
    | { readonly kind: 'handled'; readonly reply: string }
    | { readonly kind: 'closed'; readonly reason: MinimalRestockClosedReason }
  > {
    const prepared = await this.prepare(input);
    if (prepared.kind === 'closed') return prepared;
    return await this.spendPrepared(input);
  }

  /**
   * T24 (S27): the model asked for a restock preparation in a turn whose
   * customer message accepts, and `offered` says the bot's previous message
   * (model or server text) already offered to check THIS product (it gets the
   * trusted product name and the rendered label). Then that acceptance is the
   * consent and the preparation is spent at once, like `registerAccepted`;
   * otherwise the usual consent question is returned.
   */
  async prepareOrRegister(
    input: MinimalRestockPrepareInput,
    offered: (name: string, presentation: string) => boolean,
  ): Promise<
    | MinimalRestockPrepareResult
    | { readonly kind: 'handled'; readonly reply: string }
  > {
    const prepared = await this.prepare(input);
    if (prepared.kind === 'closed') return prepared;
    const pending = this.pending.get(input.senderId);
    let accepted = false;
    try {
      accepted =
        pending !== undefined &&
        offered(pending.digest.name, pending.presentation);
    } catch {
      accepted = false;
    }
    return accepted ? await this.spendPrepared(input) : prepared;
  }

  /** Spends the pending `prepare` just created (one claim, one route attempt). */
  private async spendPrepared(
    input: MinimalRestockPrepareInput,
  ): Promise<
    | { readonly kind: 'handled'; readonly reply: string }
    | { readonly kind: 'closed'; readonly reason: MinimalRestockClosedReason }
  > {
    try {
      const senderId = input.senderId;
      const pending = this.pending.get(senderId);
      const bound = bindRestockInboundEvent(input.inboundEvent, senderId);
      if (pending === undefined || bound === null)
        return { kind: 'closed', reason: 'preparation_failed' };
      // Consume the slot BEFORE awaiting so a concurrent turn cannot re-enter.
      this.pending.delete(senderId);
      const result = await this.spend(senderId, pending, bound.event);
      return {
        kind: 'handled',
        reply: result?.reply ?? MINIMAL_RESTOCK_AMBIGUOUS_REPLY,
      };
    } catch {
      return { kind: 'handled', reply: MINIMAL_RESTOCK_AMBIGUOUS_REPLY };
    } finally {
      this.gates.touch(input.senderId);
    }
  }

  async consume(
    input: MinimalRestockConsumeInput,
  ): Promise<MinimalRestockConsumeResult> {
    if (this.deps.restock === undefined) return null;
    try {
      return await this.consumePending(input);
    } finally {
      this.gates.touch(input.senderId);
    }
  }

  private async consumePending(
    input: MinimalRestockConsumeInput,
  ): Promise<MinimalRestockConsumeResult> {
    try {
      const restock = this.deps.restock;
      if (restock === undefined) return null;
      const senderId = input.senderId;
      const pending = this.pending.get(senderId);
      if (pending === undefined) return null;
      // T24 (S30): «Sí, por favor, quisiera 2.» is a yes carrying the count
      // to request (2–999); a count of one is a plain yes.
      const exact = parseRestockDecision(input.text);
      const counted =
        exact === null ? affirmativeWithQuantity(input.text) : null;
      // T23 (S25c): for a product sold in bulk, «sí, medio kilo» / «2.5 kg»
      // is a yes carrying the amount (a question never is).
      const bulkAmount =
        pending.bulkUnit === undefined || /[?¿]/.test(input.text)
          ? null
          : statedBulkQuantity(input.text, pending.bulkUnit.unit);
      const decision =
        exact ?? (counted === null && bulkAmount === null ? null : 'accept');
      const bound = bindRestockInboundEvent(input.inboundEvent, senderId);
      const event = bound?.event;
      const trusted =
        event?.receivingPhoneNumberId === pending.originPhoneNumberId;
      const replay = event?.messageId === pending.originMessageId;
      const expired = this.clock() >= pending.expiresAt;
      // Expiry always clears the slot; it never authorizes a write.
      if (expired) this.pending.delete(senderId);
      const ambiguous: MinimalRestockConsumeResult = {
        kind: 'handled',
        reply: MINIMAL_RESTOCK_AMBIGUOUS_REPLY,
      };
      const clarification: MinimalRestockConsumeResult = {
        kind: 'handled',
        reply: MINIMAL_RESTOCK_CLARIFY_REPLY,
      };
      if (decision !== null) {
        // A verdict counts only on the trusted, fresh turn.
        if (expired || !trusted || event === undefined) return ambiguous;
        // An already-classified message can never be re-read as a verdict.
        if (pending.seen.has(event.messageId)) return clarification;
        if (replay) {
          return {
            kind: 'handled',
            reply: pending.proposal,
            onSent: this.armFor(senderId, pending),
          };
        }
        if (!pending.armed) return ambiguous;
        if (decision === 'decline') {
          this.pending.delete(senderId);
          return { kind: 'handled', reply: MINIMAL_RESTOCK_DECLINE_REPLY };
        }
        // Consume the slot BEFORE awaiting so a concurrent turn cannot re-enter.
        this.pending.delete(senderId);
        const spent =
          pending.bulkUnit !== undefined
            ? bulkAmount !== null
              ? { ...pending, statedBulkQuantity: bulkAmount }
              : counted !== null && validBulkQuantity(counted)
                ? { ...pending, statedBulkQuantity: counted }
                : pending
            : counted !== null && validStatedQuantity(counted)
              ? { ...pending, statedQuantity: counted }
              : pending;
        return await this.spend(senderId, spent, event);
      }
      // Non-exact text: only a trusted, fresh, armed, non-replay turn is
      // interpretable; every other turn stays unhandled with no stale consent.
      if (expired || !trusted || event === undefined || replay) return null;
      if (!pending.armed) return null;
      return await this.classifyReply(input, senderId, pending, event);
    } catch {
      return { kind: 'handled', reply: MINIMAL_RESTOCK_AMBIGUOUS_REPLY };
    }
  }

  /**
   * Semantic fallback for ONE genuine reply to the sent question. Fail closed:
   * a missing seam, exhausted per-pending budget, classifier failure or
   * malformed output keeps the pending and returns a natural clarification.
   * The message id is memoized BEFORE the await, so a concurrent or replayed
   * turn can never change an already-issued verdict; after the await the SAME
   * pending must still be armed and unexpired or the turn fails closed.
   */
  private async classifyReply(
    input: MinimalRestockConsumeInput,
    senderId: string,
    pending: PendingRestock,
    event: RestockInboundEventIdentity,
  ): Promise<MinimalRestockConsumeResult> {
    const clarification: MinimalRestockConsumeResult = {
      kind: 'handled',
      reply: MINIMAL_RESTOCK_CLARIFY_REPLY,
    };
    if (pending.seen.has(event.messageId)) return clarification;
    if (pending.seen.size >= MINIMAL_RESTOCK_SEEN_MAX) return clarification;
    // Memoize BEFORE the seam check: a no-seam clarification must also block a
    // redelivery of the same event from gaining permission with a new seam.
    pending.seen.add(event.messageId);
    const classify = input.classify;
    if (classify === undefined) return clarification;
    let verdict: RestockReplyVerdict;
    try {
      verdict = await classify(pending.proposal, input.text);
    } catch {
      return clarification;
    }
    // Revalidate the SAME pending: replacement, expiry or disarm since the
    // await fails closed and never writes.
    if (
      this.pending.get(senderId) !== pending ||
      !pending.armed ||
      this.clock() >= pending.expiresAt
    ) {
      return clarification;
    }
    if (verdict === 'decline') {
      this.pending.delete(senderId);
      return { kind: 'handled', reply: MINIMAL_RESTOCK_DECLINE_REPLY };
    }
    if (verdict !== 'accept') return clarification;
    // Consume BEFORE awaiting so a concurrent accept cannot double-write.
    this.pending.delete(senderId);
    return await this.spend(senderId, pending, event);
  }

  /** Arms only the SAME live pending, then persists the arming. */
  private armFor(senderId: string, pending: PendingRestock): () => void {
    return () => {
      if (this.pending.get(senderId) !== pending) return;
      pending.armed = true;
      this.gates.touch(senderId);
    };
  }

  /**
   * Spends the durable question atomically before the route runs: a question
   * another process already accepted gets the cautious reply, never a write.
   */
  private async spend(
    senderId: string,
    pending: PendingRestock,
    event: RestockInboundEventIdentity,
  ): Promise<MinimalRestockConsumeResult> {
    const won = await this.gates.claim(senderId, 'restock_pending', {
      originMessageId: pending.originMessageId,
    });
    if (!won)
      return { kind: 'handled', reply: MINIMAL_RESTOCK_AMBIGUOUS_REPLY };
    return await this.write(senderId, pending, event);
  }

  /**
   * S14: the request is recorded, so the count the customer stated now waits
   * for the estimate (the request also carries it since S28). Never erases an earlier
   * note; persisted by the turn's gate touch.
   */
  private noteStatedQuantity(senderId: string, pending: PendingRestock): void {
    // T23 (S25c): a bulk request notes its unit (and the kilos, if stated),
    // so the backorder offer asks and schedules in kilos.
    if (pending.bulkUnit !== undefined) {
      this.deps.backorderQuantities?.note(
        senderId,
        pending.digest.productId,
        pending.digest.variantId ?? null,
        pending.statedBulkQuantity ?? null,
        pending.bulkUnit.unit,
      );
      this.gates.touch(senderId);
      return;
    }
    if (pending.statedQuantity === undefined) return;
    this.deps.backorderQuantities?.note(
      senderId,
      pending.digest.productId,
      pending.digest.variantId ?? null,
      pending.statedQuantity,
    );
    this.gates.touch(senderId);
  }

  /** Runs the ONE existing deterministic RESTOCK route for the consumed turn. */
  private async write(
    senderId: string,
    pending: PendingRestock,
    event: RestockInboundEventIdentity,
  ): Promise<MinimalRestockConsumeResult> {
    const restock = this.deps.restock;
    if (restock === undefined) {
      return { kind: 'handled', reply: MINIMAL_RESTOCK_AMBIGUOUS_REPLY };
    }
    const result = await runRestockRoute(
      { chatbotApi: this.deps.chatbotApi, store: this.deps.store },
      restock,
      pending.digest,
      {
        senderId,
        inboundEvent: event,
        catalogSession: pending.session,
        // T7 (S8): the per-variant intake's `stockObservedAt`.
        clock: this.clock,
        // S28 / S29a (5): the count the customer stated («quisiera 2»), so
        // the POS request shows it; absent → the intake sends null.
        ...(pending.statedQuantity === undefined
          ? {}
          : { requestedQuantity: pending.statedQuantity }),
        // T23 (S25c): the kilos for a product sold in bulk (→ grams).
        ...(pending.statedBulkQuantity === undefined
          ? {}
          : { requestedBulkQuantity: pending.statedBulkQuantity }),
      },
    );
    if (result.ok && result.outcome === 'historical_intake_recorded') {
      this.noteStatedQuantity(senderId, pending);
      return {
        kind: 'handled',
        reply: minimalRestockConfirmedReply(pending.presentation),
      };
    }
    if (result.ok && result.outcome === 'existing_restock_recorded') {
      this.noteStatedQuantity(senderId, pending);
      return {
        kind: 'handled',
        reply: minimalRestockAlreadyReply(pending.presentation),
      };
    }
    // T7 (S8): a 422 catalog-reference refusal stored nothing; say so.
    if (!result.ok && result.error.reason === 'catalog_reference_rejected') {
      return {
        kind: 'handled',
        reply: minimalRestockRejectedReply(pending.presentation),
      };
    }
    return { kind: 'handled', reply: MINIMAL_RESTOCK_AMBIGUOUS_REPLY };
  }
}
