import type { ModelMessage } from 'ai';
import type { MinimalCartSelectionSnapshot } from './minimal-cart-selections';
import type { MinimalCartPendingRequest } from './minimal-cart-quantity';
import type {
  InteractiveChoiceContext,
  ProductImageContext,
} from './customer-reply';

/** DI injection token for the MinimalCatalogSessionStore port. */
export const MINIMAL_CATALOG_SESSION_STORE = Symbol(
  'MINIMAL_CATALOG_SESSION_STORE',
);

/**
 * Server-owned cart state for one sender, retained across turns even when the
 * cart-reply branch discards the SDK response messages.
 *
 * `selections` is the bounded, detached registry snapshot the service rebuilds
 * its opaque selection references from; `pending` is a single grounded
 * quantity intent (product + operation + optional count) that may be carried
 * into the same request. It is never model-authored: the service derives both
 * from verified tool output.
 */
export type MinimalCartConversationContext = {
  selections: MinimalCartSelectionSnapshot;
  pending: MinimalCartPendingRequest | null;
};

/**
 * S2: the reorder offer a turn presented. Lines come from the customer's own
 * last order (productId/variantId/quantity only, never historical prices);
 * they are the evidence a later yes adds to the cart.
 */
export type ReorderOfferContext = {
  reference: string;
  items: Array<{ productId: string; variantId?: string; quantity: number }>;
  /** T5b (S15): a per-pet offer; a yes tags every line for this pet. */
  pet?: { id: string; name: string };
};

/**
 * One whole turn per sender: the user message, the model/tool response
 * messages, and only the productIds a successful fresh search produced.
 *
 * `messages` and `verifiedProductIds` are kept together so a later turn can
 * flatten the retained messages and union the verified identity. `cartContext`
 * carries the owned selection snapshot and pending intent for the cart route;
 * `productImages` the known product photos and the ones already sent (S3).
 * S4: `interactiveChoice` is the list THIS turn sent (never inherited, so a
 * pick only counts while it answers the latest message); `catalogPrices`
 * the catalog prices read so far (`productId|variantId` → cents) for row
 * titles. `reorderOffer` is the reorder offer THIS turn sent (never
 * inherited, so only the reply right after it can accept it).
 */
/** T3-fix-2 G2: one suggestion-only catalog price and when it was read. */
export type ComplementPrice = { priceCents: number | null; readAt: number };

export type MinimalCatalogTurn = {
  messages: ModelMessage[];
  verifiedProductIds: string[];
  cartContext?: MinimalCartConversationContext;
  productImages?: ProductImageContext;
  interactiveChoice?: InteractiveChoiceContext;
  catalogPrices?: Record<string, number>;
  /**
   * T3-fix-2 G2: suggestion-only prices (`productId|variantId` → cents, or
   * `null` when the read had none, and the read instant in epoch ms) from
   * every catalog read of the last 24 h, whatever the turn; carried forward.
   * Only suggestComplement reads it (list row titles keep `catalogPrices`).
   * Optional: a turn stored without it has no suggestable prices.
   */
  complementPrices?: Record<string, ComplementPrice>;
  reorderOffer?: ReorderOfferContext;
  /**
   * The payment offer THIS turn made (never inherited, like `reorderOffer`).
   * natural-language T14 (S18): `yes` = the method a bare «sí» picks (the
   * «¿Quiere que se lo deje así?» question about paying in store).
   */
  paymentOffer?: { saleId: string; yes?: 'in_store' };
  /**
   * natural-language T18 (S22b): THIS turn ended with «¿Quiere pagar
   * alguno? / ¿Quiere pagarlo? Le paso los datos para transferencia.» (or
   * the which-one question that follows it): the orders that could be paid
   * then, in list order. Never inherited, so only the next message answers.
   */
  ordersPayOffer?: { saleIds: string[] };
  /**
   * natural-language T18 (S22a): THIS turn's hours answer ended with «¿Le
   * comparto la ubicación?» (never inherited).
   */
  storeLocationOffer?: true;
  /**
   * S13d: the ONE agotado product THIS turn's options message offered to ask
   * the team about (never inherited, so only the reply right after it can
   * accept it). Absent in turns stored before S13.
   */
  catalogRestockOffer?: {
    productId: string;
    variantId?: string;
    name: string;
    /** A bare "sí" accepts it (the closing asked nothing else yes/no). */
    acceptsYes?: boolean;
  };
};

/**
 * Per-sender session history for the experimental read-only catalog route.
 *
 * The port is a deliberately minimal read/write map of retained turns; the
 * service owns the `historyTurns` retention policy (the `slice(-historyTurns)`
 * read and the `prior + current` write) at its call sites. The adapter is
 * in-memory only: a fresh process — or a fresh store instance — forgets every
 * sender (restart loss).
 */
export interface MinimalCatalogSessionStore {
  /** Retained turns for a sender in insertion order; [] when unknown. */
  read(senderId: string): MinimalCatalogTurn[];

  /** Replaces the sender's retained turns. */
  write(senderId: string, turns: MinimalCatalogTurn[]): void;
}
