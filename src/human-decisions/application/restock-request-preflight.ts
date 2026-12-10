/**
 * HD-R3b3 inert RESTOCK request preflight — a READ-ONLY recommendation for the
 * tool's future `kind: 'out_of_stock'` route. It writes nothing, reserves
 * nothing, sends nothing, and calls no LLM/POST/DI.
 *
 * ADVISORY ONLY. The final `RestockIntakeService` reserve CAS is still required
 * and still decides; this proves no exclusivity against a pre-R3b3 legacy
 * writer, and the conversation `pending` marker (W2) stays open. The chain is:
 * default-off -> exact legacy; enabled -> bind the CURRENT CUSTOMER TURN event
 * to the trusted sender (never a model/UUID), read the durable markers and the
 * conversation marker where UNKNOWN WINS, run the pure route policy, and only a
 * pure `restock` builds the ten-key intake. Anything else blocks — there is NO
 * legacy fallback once the feature is on and identity/markers are uncertain.
 *
 * An enabled path re-reads the catalog (`getStock`) from the trusted client
 * AFTER marker reads and session identity validation: a `checkStock` signal
 * is not authority for a later POST. The supplied name must match observed
 * identity; intake uses the fresh backend name and ignores supplied source IDs. It
 * sends `requestedQuantity` only from the caller's `requestedQuantity` (the
 * count the CUSTOMER stated, S28), never from the model digest; otherwise null.
 * TIME-OF-CHECK RACE: this fresh GET is NOT
 * atomic with the later reserve/POST, so a shortage can reappear between them;
 * the backend must enforce strict shortage-at-POST if that is required.
 *
 * Reasons are fixed codes only; no PII, digest text, or ids are returned.
 */
import { z } from 'zod';
import { CatalogSession } from '../../conversation/domain/catalog-references';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import {
  bulkUnitOf,
  toBaseQuantity,
  validBulkQuantity,
  type BulkUnit,
} from '../../chatbot-api/domain/dtos/bulk-quantity';
import type { StockCheckResponse } from '../../chatbot-api/domain/dtos/catalog.dto';
import {
  normalizeRestockIntake,
  type RestockIntakeInput,
} from '../../chatbot-api/domain/dtos/human-decisions.dto';
import type {
  ConversationState,
  ConversationStore,
} from '../../conversation/domain/conversation-store';
import { classifyRestockConversationLegacyMarker } from '../domain/restock-conversation-marker';
import {
  selectOutOfStockRoute,
  type OutOfStockRouteDecision,
} from '../domain/restock-route-policy';
import { bindRestockInboundEvent } from '../domain/restock-source-identity';
import { restockVariantLabel } from '../domain/restock-subject-label';
import { reservationTopicKey } from '../domain/shared-reservation';
import type {
  SharedRouteMarkerState,
  SharedRouteMarkersPort,
} from '../domain/shared-route-markers';

export interface RestockPreflightInput {
  readonly senderId: string;
  readonly catalogSession?: CatalogSession;
  /** The triggering customer-turn event; the only legal identity source. */
  readonly inboundEvent: unknown;
  /** The model's `out_of_stock` digest (`productId`, `name`, optionals). */
  readonly digest: unknown;
  readonly restockFeatureEnabled?: unknown;
  /**
   * S28 / S29a (5): the unit count the customer stated for this request
   * (server-parsed, not the model's). An integer 1–999 reaches the intake as
   * `requestedQuantity`; anything else sends null. The backend echoes it in
   * the frozen snapshot, which `bindsIntake` compares exactly.
   */
  readonly requestedQuantity?: unknown;
  /**
   * natural-language T23 (S25c): the amount the customer stated for a
   * product sold in bulk, in its display unit (kilos, ≤ 3 decimals,
   * server-parsed). Read only when the FRESH stock says the product is sold
   * in bulk: the intake then carries it in base units (grams, contract
   * §1.1). Ignored for products sold by unit.
   */
  readonly requestedBulkQuantity?: unknown;
}

export interface RestockPreflightDeps {
  readonly conversation: Pick<ConversationStore, 'get'>;
  readonly markers: SharedRouteMarkersPort;
  /** Fresh trusted catalog read; the ONLY authority for the RESTOCK intake. */
  readonly catalog: Pick<ChatbotApiClient, 'getStock'>;
  /**
   * natural-language T7 (S8): when the fresh stock read was observed (the
   * per-variant intake's `stockObservedAt`). Test seam; default `Date.now`.
   */
  readonly clock?: () => number;
}

export type RestockPreflightBlockReason =
  | 'identity_unbound'
  | 'marker_read_failed'
  | 'invalid_digest'
  | 'catalog_read_failed'
  | 'catalog_unverified'
  | 'existing_legacy'
  | 'existing_restock'
  | 'conflicting_markers'
  | 'indeterminate_marker_state'
  | 'route_not_available';

export type RestockPreflightOutcome =
  | { readonly route: 'legacy' }
  | {
      readonly route: 'restock';
      readonly intake: RestockIntakeInput;
      /** T23 (S25c): present only for a product sold in bulk. */
      readonly bulk?: BulkUnit;
    }
  | { readonly route: 'blocked'; readonly reason: RestockPreflightBlockReason };

const blocked = (
  reason: RestockPreflightBlockReason,
): RestockPreflightOutcome => ({ route: 'blocked', reason });

/** Default-off: only a literal `true` leaves the exact legacy path. */
function featureEnabled(input: RestockPreflightInput): boolean {
  try {
    return input.restockFeatureEnabled === true;
  } catch {
    return false;
  }
}

/** Either source indeterminate => indeterminate; otherwise the union. */
function combineUnknownWins(
  durable: SharedRouteMarkerState,
  conversation: boolean | 'unknown',
): SharedRouteMarkerState {
  if (durable === 'unknown' || conversation === 'unknown') return 'unknown';
  return durable || conversation;
}

function blockReasonFor(
  decision: Exclude<OutOfStockRouteDecision, { route: 'restock' }>,
): RestockPreflightBlockReason {
  switch (decision.route) {
    case 'existing_legacy':
      return 'existing_legacy';
    case 'existing_restock':
      return 'existing_restock';
    case 'blocked_conflict':
      return 'conflicting_markers';
    case 'blocked_indeterminate':
      return 'indeterminate_marker_state';
    default:
      return 'route_not_available';
  }
}

/** Mirrors the tool's `out_of_stock` digest schema; unknown keys are stripped. */
const DIGEST_SCHEMA = z.object({
  productId: z.uuid(),
  name: z.string().min(1),
  variantId: z.uuid().optional(),
  quantity: z.number().int().min(1).optional(),
});

interface RestockCandidate {
  readonly productId: string;
  /** Must match observed identity; the fresh BACKEND name reaches intake. */
  readonly name: string;
  readonly variantId: string | null;
}

/**
 * Parse and COPY the model digest, so the (possibly hostile) digest object is
 * never re-read afterwards. `quantity` is validated for shape only. `null` on a
 * malformed digest or a throwing getter.
 */
function parseCandidate(digest: unknown): RestockCandidate | null {
  const parsed = DIGEST_SCHEMA.safeParse(digest);
  if (!parsed.success) return null;
  return {
    productId: parsed.data.productId,
    name: parsed.data.name,
    variantId: parsed.data.variantId ?? null,
  };
}

/** S28: a customer-stated count, or null (never the available stock). */
function statedQuantity(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 999
    ? value
    : null;
}

/**
 * T23 (S25c): the RESTOCK `requestedQuantity` of a product sold in bulk, in
 * base units: the stated kilos (or, without them, a bare stated count read
 * as kilos) × the fresh `quantityScale`; null when nothing valid was stated.
 */
function bulkRequestedQuantity(
  bulk: BulkUnit,
  statedBulk: unknown,
  statedCount: number | null,
): number | null {
  if (validBulkQuantity(statedBulk))
    return toBaseQuantity(statedBulk, bulk.scale);
  return statedCount === null ? null : toBaseQuantity(statedCount, bulk.scale);
}

/**
 * Verify the FRESH catalog read against the parsed candidate and build the
 * EXACT ten-key intake from BACKEND values only. `requestedQuantity` is the
 * customer-stated count or null (available stock is never a requested
 * quantity).
 *
 * natural-language T7 (S8, backend contract §1.1): each presentation is judged
 * on its own. A product WITH presentations needs the selected variant (never
 * a product-level intake: it could never back a backorder), that variant must
 * be uniquely out of stock with quantity 0 — the stock of its siblings and of
 * the product does not matter — and the intake carries THAT variant's
 * observed figure (`observedStockAtRequest: 0`, `stockObservedAt` = now) and
 * names it in `productName` («Producto (Mediano)»; the backend name when the
 * label cannot be built or is too long). The SKU stays null: the bot catalog
 * read exposes none. A product WITHOUT presentations keeps the unchanged
 * product-level rule (the product out of stock with quantity 0, backend
 * name, no observation). Any mismatch or malformed shape yields `null`.
 *
 * T23 (S25c): for a product the fresh read shows sold in bulk, quantities go
 * in base units (grams): `requestedQuantity` from the stated kilos and, for
 * the product-level subject too, `observedStockAtRequest` = the observed
 * stock figure (already in grams) with its `stockObservedAt`.
 */
function verifiedIntake(
  stock: StockCheckResponse,
  candidate: RestockCandidate,
  sourceRequestId: string,
  statedCount: number | null,
  statedBulk: unknown,
  now: () => number,
): RestockIntakeInput | null {
  try {
    const bulk = bulkUnitOf(stock);
    const requestedQuantity =
      bulk === null
        ? statedCount
        : bulkRequestedQuantity(bulk, statedBulk, statedCount);
    if (stock.productId !== candidate.productId) return null;
    if (
      typeof stock.stock !== 'object' ||
      stock.stock === null ||
      typeof stock.stock.status !== 'string'
    ) {
      return null;
    }
    if (typeof stock.name !== 'string' || stock.name.trim().length === 0) {
      return null;
    }
    if (!Array.isArray(stock.variants)) return null;
    const variantIds = new Set<string>();
    for (const variant of stock.variants) {
      if (
        typeof variant !== 'object' ||
        variant === null ||
        !z.uuid().safeParse(variant.variantId).success ||
        typeof variant.name !== 'string' ||
        (variant.option !== null && typeof variant.option !== 'string') ||
        (variant.value !== null && typeof variant.value !== 'string') ||
        !variant.stock ||
        !['available', 'low_stock', 'out_of_stock', 'not_managed'].includes(
          variant.stock.status,
        ) ||
        (variant.stock.quantity !== null &&
          (!Number.isInteger(variant.stock.quantity) ||
            variant.stock.quantity < 0)) ||
        variantIds.has(variant.variantId)
      ) {
        return null;
      }
      variantIds.add(variant.variantId);
    }
    if (stock.variants.length === 0) {
      // A product without presentations: the product itself is the subject.
      if (candidate.variantId !== null) return null;
      if (stock.stock.status !== 'out_of_stock' || stock.stock.quantity !== 0) {
        return null;
      }
      let observed: { quantity: number; at: string } | null = null;
      if (bulk !== null) {
        const observedAt = new Date(now());
        if (!Number.isFinite(observedAt.getTime())) return null;
        observed = {
          quantity: stock.stock.quantity,
          at: observedAt.toISOString(),
        };
      }
      return normalizeRestockIntake({
        sourceRequestId,
        type: 'RESTOCK',
        productId: candidate.productId,
        productName: stock.name,
        variantId: null,
        sku: null,
        requestedQuantity,
        observedStockAtRequest: observed?.quantity ?? null,
        stockObservedAt: observed?.at ?? null,
        supersedesDecisionId: null,
      });
    }
    // T7 (S8): one presentation at a time; never product-level.
    if (candidate.variantId === null) return null;
    const matches = stock.variants.filter(
      (variant) => variant.variantId === candidate.variantId,
    );
    if (matches.length !== 1) return null;
    if (
      matches[0].stock.status !== 'out_of_stock' ||
      matches[0].stock.quantity !== 0
    ) {
      return null;
    }
    const label = restockVariantLabel(
      stock.name,
      stock.variants,
      candidate.variantId,
    );
    const observedAt = new Date(now());
    if (!Number.isFinite(observedAt.getTime())) return null;
    const named =
      normalizeRestockIntake({
        sourceRequestId,
        type: 'RESTOCK',
        productId: candidate.productId,
        productName: label ?? stock.name,
        variantId: candidate.variantId,
        sku: null,
        requestedQuantity,
        observedStockAtRequest: matches[0].stock.quantity,
        stockObservedAt: observedAt.toISOString(),
        supersedesDecisionId: null,
      }) ?? null;
    if (named !== null || label === null) return named;
    // An over-long or unrepresentable label falls back to the backend name.
    return normalizeRestockIntake({
      sourceRequestId,
      type: 'RESTOCK',
      productId: candidate.productId,
      productName: stock.name,
      variantId: candidate.variantId,
      sku: null,
      requestedQuantity,
      observedStockAtRequest: matches[0].stock.quantity,
      stockObservedAt: observedAt.toISOString(),
      supersedesDecisionId: null,
    });
  } catch {
    return null;
  }
}

/**
 * Read-only preflight. See the module note: the outcome is a recommendation,
 * never a reservation.
 */
export async function preflightRestockRequest(
  input: RestockPreflightInput,
  deps: RestockPreflightDeps,
): Promise<RestockPreflightOutcome> {
  if (!featureEnabled(input)) return { route: 'legacy' };

  let senderId: string;
  let sourceRequestId: string;
  try {
    senderId = input.senderId;
    const bound = bindRestockInboundEvent(input.inboundEvent, senderId);
    if (bound === null) return blocked('identity_unbound');
    sourceRequestId = bound.sourceRequestId;
  } catch {
    return blocked('identity_unbound');
  }

  let durableLegacy: SharedRouteMarkerState;
  let durableRestock: SharedRouteMarkerState;
  let state: ConversationState | null;
  // A sender may hold several open topics: read the RESTOCK marker for the
  // requested subject only. An unparsable digest keeps the sender-wide read
  // and is still rejected below.
  let topicKey: string | undefined;
  try {
    const subject = parseCandidate(input.digest);
    topicKey =
      subject === null
        ? undefined
        : (reservationTopicKey('RESTOCK', subject) ?? undefined);
  } catch {
    topicKey = undefined;
  }
  try {
    const markers = await deps.markers.readForSender(senderId, topicKey);
    durableLegacy = markers.legacyRequestPending;
    durableRestock = markers.restockIntentPresent;
    state = await deps.conversation.get(senderId);
  } catch {
    return blocked('marker_read_failed');
  }

  const conversation = classifyRestockConversationLegacyMarker(state, senderId);
  const decision = selectOutOfStockRoute({
    restockFeatureEnabled: true,
    legacyRequestPending: combineUnknownWins(durableLegacy, conversation),
    restockIntentPresent: durableRestock,
  });
  if (decision.route !== 'restock') return blocked(blockReasonFor(decision));

  let candidate: RestockCandidate | null;
  try {
    candidate = parseCandidate(input.digest);
  } catch {
    candidate = null;
  }
  if (candidate === null) return blocked('invalid_digest');
  try {
    const session = input.catalogSession;
    if (
      !CatalogSession.is(session) ||
      session.senderId !== senderId ||
      !session.matches(candidate)
    )
      return blocked('catalog_unverified');
  } catch {
    return blocked('catalog_unverified');
  }

  let stock: StockCheckResponse;
  try {
    stock = await deps.catalog.getStock(candidate.productId);
  } catch {
    return blocked('catalog_read_failed');
  }

  let requested: number | null;
  try {
    requested = statedQuantity(input.requestedQuantity);
  } catch {
    requested = null;
  }
  let now: () => number;
  try {
    now = typeof deps.clock === 'function' ? deps.clock : Date.now;
  } catch {
    now = Date.now;
  }
  let statedBulk: unknown;
  try {
    statedBulk = input.requestedBulkQuantity;
  } catch {
    statedBulk = undefined;
  }
  const intake = verifiedIntake(
    stock,
    candidate,
    sourceRequestId,
    requested,
    statedBulk,
    now,
  );
  if (intake === null) return blocked('catalog_unverified');
  const bulk = bulkUnitOf(stock);
  return bulk === null
    ? { route: 'restock', intake }
    : { route: 'restock', intake, bulk };
}
