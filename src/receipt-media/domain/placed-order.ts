/** S3 receipt sale lookup: the order a receipt pays for is the one the
 * minimal route persisted in `data.minimalCart.placedSale`. Local parser of
 * that persisted JSON shape (owned by the llm-agent minimal cart) so the
 * receipt context does not import llm-agent internals. Defensive: any
 * malformed slot collapses to `null` (no sale), never throws. */
import type { ConversationState } from '../../conversation/domain/conversation-store';

/** Canonical lowercase UUID, matching the receipt store's sale-id bound. */
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\s\S])/;

export interface PlacedOrder {
  saleId: string;
  /** Order total in cents; `null` when the persisted value is malformed. */
  totalCents: number | null;
  /** Backend order folio shown to the customer; `null` when absent. */
  folio: string | null;
  /** Follow-ups S7: the customer held this pickup order to pay in store
   * (`placedSale.pickup.held`, recorded by the tap). Absent otherwise. */
  payInStoreHold?: true;
  /** natural-language T19k (W-c): only on an order placed with store
   * credit — what is left to pay (`amountDueCents`, else total − credit);
   * `null` when it is unknown or malformed. Absent: no credit (the total
   * is what is paid). */
  amountDueCents?: number | null;
}

const isCents = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

/** T19k (W-c): the amount a transfer receipt should show for `order`. */
export function expectedPaymentCents(order: PlacedOrder | null): number | null {
  if (order === null) return null;
  return order.amountDueCents !== undefined
    ? order.amountDueCents
    : order.totalCents;
}

/** T19k (W-c): the persisted rest of a store-credit order (see above). */
function amountDueOf(
  sale: Record<string, unknown>,
  totalCents: number | null,
): { amountDueCents: number | null } | Record<string, never> {
  const { storeCreditCents, amountDueCents, amountDueUnknown } = sale;
  const credit = isCents(storeCreditCents) && storeCreditCents > 0;
  if (!credit && amountDueCents === undefined && amountDueUnknown !== true)
    return {};
  if (amountDueUnknown === true) return { amountDueCents: null };
  if (isCents(amountDueCents)) return { amountDueCents };
  return {
    amountDueCents:
      credit && totalCents !== null
        ? Math.max(0, totalCents - storeCreditCents)
        : null,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function readPlacedOrder(
  state: ConversationState | null,
): PlacedOrder | null {
  const cart = state?.data?.minimalCart;
  if (!isRecord(cart) || !isRecord(cart.placedSale)) return null;
  const { saleId, totalCents, folio, pickup } = cart.placedSale;
  if (typeof saleId !== 'string' || !UUID.test(saleId)) return null;
  const held = isRecord(pickup) && pickup.held === true;
  const total = isCents(totalCents) ? totalCents : null;
  return {
    ...(held ? { payInStoreHold: true as const } : {}),
    saleId,
    totalCents: total,
    folio:
      typeof folio === 'string' && folio.length > 0 && folio.length <= 40
        ? folio
        : null,
    ...amountDueOf(cart.placedSale, total),
  };
}
