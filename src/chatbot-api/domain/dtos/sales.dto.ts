import { z } from 'zod';
import { parseTolerantRead, type TolerantRead } from './tolerant-read';
import { salePaymentStateField, type SalePaymentState } from './checkout.dto';

/**
 * Zod schema for `CancelSaleInput` (chatbot-api
 * `POST /chatbot-api/sales/:saleId/cancel`, scope `sales:write`).
 *
 * `reason` is the full 5-value enum (chatbot-api spec §4.4.10); the
 * `cancelSale` tool layer always sends `CUSTOMER_REQUEST` (ADR-21), but
 * the wire contract stays complete so future relaxations don't churn the
 * DTO.
 *
 * `cashierUserId` is server-injected (`CHATBOT_API_CASHIER_USER_ID`); the
 * tool never accepts a model-supplied value.
 */
export const CancelSaleInputSchema = z.object({
  reason: z.enum([
    'CUSTOMER_REQUEST',
    'ORDER_ERROR',
    'OUT_OF_STOCK',
    'DUPLICATE_SALE',
    'OTHER',
  ]),
  /** T19c: optional for v2 only (contract §4.2: absent → the sale's own
   *  cashier; the answer to 422 CASHIER_NOT_FOUND is to omit it). Today's
   *  backend (flag off) requires it: the client refuses to send without. */
  cashierUserId: z.string().min(1).optional(),
  /** T19a: the customer's phone (backend v2 ownership check). Sent only with
   *  `CHATBOT_API_CANCEL_V2`; required then. */
  customer: z
    .object({
      phoneCountryCode: z.string().regex(/^[0-9]{1,10}$/),
      phone: z.string().regex(/^[0-9]{1,20}$/),
    })
    .optional(),
  /** T19f (contract §4.3, T3): the refund account of a paid cancel. Sent
   *  only with the flag. The CLABE is validated (18 digits) before; it is
   *  financial data: never logged, never in an error message. */
  refundDestination: z
    .discriminatedUnion('type', [
      z.object({
        type: z.literal('BANK_TRANSFER'),
        clabe: z.string().regex(/^\d{18}$/),
        holderName: z.string().trim().min(2).max(120),
      }),
      // T19i (contract §4.3, T4): the refund goes to the customer's store
      // credit balance (no other member).
      z.object({ type: z.literal('STORE_CREDIT') }).strict(),
    ])
    .optional(),
  /** T19a: `X-Idempotency-Key` (1-128 printable). Sent only with the flag. */
  idempotencyKey: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[\x21-\x7e]+$/)
    .optional(),
});

export interface CancelSaleInput {
  reason:
    | 'CUSTOMER_REQUEST'
    | 'ORDER_ERROR'
    | 'OUT_OF_STOCK'
    | 'DUPLICATE_SALE'
    | 'OTHER';
  /** UUID of the cashier / bot identity. Injected from
   *  `CHATBOT_API_CASHIER_USER_ID`; never model-supplied. T19c: omitted only
   *  by the v2 retry after 422 CASHIER_NOT_FOUND (required with the flag off). */
  cashierUserId?: string;
  /** T19a: customer phone derived from the sender wa_id
   *  (`parseMexicanWhatsAppPhone`); the client sends it only with
   *  `CHATBOT_API_CANCEL_V2` on. */
  customer?: { phoneCountryCode: string; phone: string };
  /** T19a: deterministic key (`saleCancelIdempotencyKey`); sent as
   *  `X-Idempotency-Key` only with `CHATBOT_API_CANCEL_V2` on. */
  idempotencyKey?: string;
  /** T19f: BANK_TRANSFER refund account; T19i: or STORE_CREDIT (sent only
   *  with the flag on). */
  refundDestination?: RefundDestinationInput;
}

/** T19f (contract §4.3): what the bot sends as `refundDestination`. */
export type RefundDestinationInput =
  | {
      type: 'BANK_TRANSFER';
      /** 18 digits, check digit validated before the call. Never logged. */
      clabe: string;
      holderName: string;
    }
  /** T19i (contract §4.3, T4): to the customer's store credit balance. */
  | { type: 'STORE_CREDIT' };

/**
 * T19i: the type of a masked destination (`refund.destination`,
 * `refundPreview.destination`, feed payloads); `null` when absent or
 * unknown to this bot.
 */
export function maskedDestinationType(
  destination: unknown,
): 'BANK_TRANSFER' | 'STORE_CREDIT' | null {
  if (typeof destination !== 'object' || destination === null) return null;
  const { type } = destination as Record<string, unknown>;
  return type === 'BANK_TRANSFER' || type === 'STORE_CREDIT' ? type : null;
}

/**
 * T19i (contract §4.6, T4): what a refund block returned to the store credit
 * balance now (`storeCreditedCents`, `0` when absent: before T4) and what
 * the team still owes in money (`refundPendingCents`, `null` when absent).
 */
export function readRefundSplit(refund: unknown): {
  storeCreditedCents: number;
  refundPendingCents: number | null;
} {
  if (!isRecord(refund))
    return { storeCreditedCents: 0, refundPendingCents: null };
  const count = (value: unknown): number | null =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? value
      : null;
  return {
    storeCreditedCents: count(refund.storeCreditedCents) ?? 0,
    refundPendingCents: count(refund.refundPendingCents),
  };
}

/**
 * natural-language T19j (W4; contract «Adiciones T4.1»): the 202
 * `refundPreview` split — what would return to the balance
 * (`expectedStoreCreditedCents`) and what the team would refund in money
 * (`expectedRefundPendingCents`). Optional (an older 202 replayed by
 * idempotency lacks them): `null` unless both are valid counts.
 */
export function readRefundPreviewSplit(preview: unknown): {
  storeCreditedCents: number;
  refundPendingCents: number;
} | null {
  if (!isRecord(preview)) return null;
  const count = (value: unknown): number | null =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? value
      : null;
  const credited = count(preview.expectedStoreCreditedCents);
  const pending = count(preview.expectedRefundPendingCents);
  return credited === null || pending === null
    ? null
    : { storeCreditedCents: credited, refundPendingCents: pending };
}

/**
 * T19f: the last four digits of a masked destination
 * (`{type: 'BANK_TRANSFER', clabeLast4}` in `refund.destination`,
 * `refundPreview.destination` and the feed); `null` otherwise.
 */
export function maskedClabeLast4(destination: unknown): string | null {
  if (typeof destination !== 'object' || destination === null) return null;
  const { type, clabeLast4 } = destination as Record<string, unknown>;
  return type === 'BANK_TRANSFER' &&
    typeof clabeLast4 === 'string' &&
    /^\d{4}$/.test(clabeLast4)
    ? clabeLast4
    : null;
}

/**
 * Cancel endpoint response projection (`CancelSaleResult`).
 *
 * NOT `BotSaleResponse` — the backend `cancelBotSale` → `SalesService.cancelSale`
 * returns a different shape (no `deliveryStatus` / `totalCents` /
 * `subtotalCents`; carries `refundedCents` + `restockedItems` +
 * `canceledAt`). Reusing `BotSaleResponse` would be a deserialization
 * lie (ADR-19).
 *
 * Plain interface (matches the existing response-DTO style — responses
 * are not Zod-validated today); only the INPUT carries a Zod schema.
 */
export interface CancelSaleResult {
  /** UUID of the canceled sale. */
  saleId: string;
  /** Literal `'CANCELED'` — a `CANCELED` sale returns a 200 replay
   *  success (no distinct "already canceled" code, ADR-20). */
  status: 'CANCELED';
  /** Non-negative integer cents. */
  refundedCents: number;
  restockedItems: Array<{
    productId: string;
    variantId: string | null;
    quantity: number;
  }>;
  /** ISO 8601 timestamp of the cancel operation. */
  canceledAt: string;
  /** Backend cancel v2 (additive; absent on today's backend). */
  outcome?: 'CANCELED';
  folio?: string | null;
  canceledVia?: string | null;
  cancelReason?: string | null;
  /** v2 refund block (masked destination only), `null` when nothing paid. */
  refund?: Record<string, unknown> | null;
}

/**
 * T19a: backend cancel v2 `202 PENDING_APPROVAL` — the branch needs a team
 * approval; the sale stays active and the result arrives on the feed.
 */
export interface CancelSalePendingApproval {
  outcome: 'PENDING_APPROVAL';
  saleId: string;
  folio: string | null;
  requestId: string;
  requestFolio: string | null;
  requestedAt: string | null;
  /** Informational preview (masked destination); `null` when absent. */
  refundPreview: Record<string, unknown> | null;
}

export type CancelSaleResponse = CancelSaleResult | CancelSalePendingApproval;

export const isCancelPendingApproval = (
  value: CancelSaleResponse,
): value is CancelSalePendingApproval =>
  // Null-safe: a legacy 200 body passes through unvalidated.
  typeof value === 'object' &&
  value !== null &&
  value.outcome === 'PENDING_APPROVAL';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * natural-language T19e (backend sale-cancel contract v2 §4.6, T2): one
 * refund deduction — `SHIPPING` (paid shipping), `PERCENT` (`percent`
 * 0.01–100) or `MANUAL` (staff); another kind is kept as received.
 */
export interface RefundDeduction {
  kind: string;
  amountCents: number;
  percent: number | null;
}

/**
 * Tolerant read of `refund.deductions` / `refundPreview.expectedDeductions`:
 * only well-formed entries with a positive integer amount; anything else
 * (absent, not an array, malformed entries) → `[]`.
 */
export function readRefundDeductions(value: unknown): RefundDeduction[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!isRecord(entry)) return [];
    const { kind, amountCents, percent } = entry;
    if (
      typeof kind !== 'string' ||
      kind === '' ||
      typeof amountCents !== 'number' ||
      !Number.isInteger(amountCents) ||
      amountCents <= 0
    )
      return [];
    return [
      {
        kind,
        amountCents,
        percent:
          typeof percent === 'number' &&
          Number.isFinite(percent) &&
          percent > 0 &&
          percent <= 100
            ? percent
            : null,
      },
    ];
  });
}
const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

/**
 * T19a: tolerant cancel response read, whatever `CHATBOT_API_CANCEL_V2` says.
 * `202` or `outcome: PENDING_APPROVAL` → the pending shape (needs a text
 * `saleId` + `requestId`, else `null` = invalid). Any other 2xx body is
 * today's cancel projection, returned as received (legacy behavior; v2
 * `outcome: CANCELED` + `refund` pass through).
 */
export function parseCancelSaleResponse(
  status: number,
  body: unknown,
): CancelSaleResponse | null {
  const pending =
    status === 202 || (isRecord(body) && body.outcome === 'PENDING_APPROVAL');
  if (!pending) return body as CancelSaleResult;
  if (!isRecord(body)) return null;
  const saleId = textOrNull(body.saleId);
  const requestId = textOrNull(body.requestId);
  if (saleId === null || requestId === null) return null;
  return {
    outcome: 'PENDING_APPROVAL',
    saleId,
    folio: textOrNull(body.folio),
    requestId,
    requestFolio: textOrNull(body.requestFolio),
    requestedAt: textOrNull(body.requestedAt),
    refundPreview: isRecord(body.refundPreview) ? body.refundPreview : null,
  };
}

/**
 * Zod schema for `CreateSaleInput` (chatbot-api `POST /chatbot-api/sales`).
 *
 * `expectedTotalCents` is OPTIONAL on the wire — the bot MUST omit the key
 * entirely (never `0`, never `null`) when no `evaluateCart` quote is in scope
 * (legacy carts, fresh first attempt). The schema accepts `null` /
 * `undefined` for ergonomics; the HTTP client strips them before sending so
 * the JSON body never carries the key in that case.
 *
 * This legacy path never carries a shipping charge: shipping orders go
 * through the atomic checkout with a backend-signed `quoteId`.
 */
export const CreateSaleInputSchema = z.object({
  cashierUserId: z.string().min(1),
  customerId: z.string().min(1),
  shippingAddressId: z.string().nullish(),
  expectedTotalCents: z.number().int().min(0).nullish(),
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        variantId: z.string().nullish(),
        productName: z.string().min(1),
        variantName: z.string().nullish(),
        quantity: z.number().int().min(1),
        unitPriceCents: z.number().int().min(0),
      }),
    )
    .min(1),
});

export interface CreateSaleInput {
  cashierUserId: string;
  customerId: string;
  shippingAddressId?: string | null;
  /** Optional top-level promo-re-quote guard (Q2 / R13).
   *  Forwarded to the wire as a non-null integer cents value when present;
   *  the HTTP client strips `null`/`undefined` so the JSON body omits the key
   *  entirely when absent. */
  expectedTotalCents?: number | null;
  items: Array<{
    productId: string;
    variantId?: string | null;
    productName: string;
    variantName?: string | null;
    quantity: number;
    unitPriceCents: number;
  }>;
}

export interface BotSaleResponse {
  saleId: string;
  folio: string | null;
  paymentStatus: 'CREDIT' | 'PARTIAL' | 'PAID';
  channel: string;
  deliveryStatus: string;
  totalCents: number;
  paidCents: number;
  debtCents: number;
  confirmedAt: string | null;
  /** Non-negative integer cents; `0` when no promo applies. The HTTP client
   *  defaults to `0` when the body omits the field (legacy backend). */
  discountCents: number;
}

export interface UpdateDeliveryInput {
  carrierName?: string | null;
  trackingRef?: string | null;
  estimatedDeliveryAt?: string | null;
}

export interface OrderHistoryQuery {
  /** Customer-pets contract §6 `?petId=`; omitted when unset. */
  petId?: string;
}

export interface OrderHistoryResponse {
  saleId: string;
  folio: string | null;
  confirmedAt: string | null;
  channel: string;
  deliveryStatus: string;
  paymentStatus: string | null;
  totalCents: number;
  paidCents: number;
  debtCents: number;
  items: Array<{
    productId: string;
    variantId: string | null;
    productName: string;
    variantName: string | null;
    quantity: number;
    unitPriceCents: number;
    /** Customer-pets contract §6: the line's pet snapshot. Absent before the
     *  backend's pets deploy; `null` for no pet, old lines and really deleted
     *  pets; `id`/`status` `null` when only the snapshot remains (its
     *  customer was deleted). */
    pet?: OrderHistoryLinePet | null;
  }>;
  payments: Array<{
    method: string;
    amountCents: number;
    reference: string | null;
  }>;
  shippingAddress: {
    street: string | null;
    zipCode: string | null;
  } | null;
  /** Audit S25a (backend contract v0.3, additive): `Sale.paymentDueAt`
   *  (ISO; null for sales confirmed before the release or pay in store).
   *  Absent from older backends (and when malformed). */
  paymentDueAt?: string | null;
  /** Audit S25a (additive): the live payment state; absent from older
   *  backends and when the value is unknown to this bot. */
  paymentState?: SalePaymentState;
  /** natural-language T16 (additive, customer-pets contract §6.1): how the
   *  order is received — the sale's own mode, else the POS delivery method
   *  (STORE_PICKUP → PICKUP, CARRIER / OWN_ROUTE → DELIVERY), else `null`.
   *  A DELIVERY order may have `shippingAddress: null`. Absent from older
   *  backends and when the value is unknown to this bot (logged by name). */
  fulfillmentMode?: OrderFulfillmentMode | null;
  /** natural-language T19b (backend sale-cancel contract v2 §2, T1,
   *  additive): `POST …/cancel` would pass the state and delivery rules now.
   *  Absent from older backends (and when malformed). */
  cancellable?: boolean;
  /** T19b: why not (`null` when `cancellable`); first that applies. Absent
   *  from older backends and when the value is unknown to this bot. */
  cancelBlockReason?: CancelBlockReason | null;
  /** T19b (contract T2): the open CANCELLATION request of the order;
   *  `null` before T2 and with none open. Tolerant: absent when malformed. */
  pendingCancellation?: PendingCancellation | null;
}

/** Backend sale-cancel contract v2 §2 (`CANCEL_PENDING_APPROVAL` from T2). */
export const CANCEL_BLOCK_REASONS = [
  'CANCELED',
  'NOT_CONFIRMED',
  'DELIVERED',
  'SHIPPED',
  'SHIPMENT_ACTIVE',
  'CANCEL_PENDING_APPROVAL',
] as const;
export type CancelBlockReason = (typeof CANCEL_BLOCK_REASONS)[number];

export interface PendingCancellation {
  requestId: string;
  folio: string | null;
  requestedAt: string | null;
}

export const ORDER_FULFILLMENT_MODES = ['DELIVERY', 'PICKUP'] as const;
export type OrderFulfillmentMode = (typeof ORDER_FULFILLMENT_MODES)[number];

/** `status` is the pet's CURRENT status; the rest is the frozen snapshot. */
export type OrderHistoryLinePet =
  | {
      id: string;
      name: string;
      species: 'DOG' | 'CAT' | 'OTHER';
      status: 'ACTIVE' | 'ARCHIVED';
    }
  | {
      id: null;
      name: string;
      species: 'DOG' | 'CAT' | 'OTHER';
      status: null;
    };

/* ---- Runtime parser (tolerant read: unknown keys stripped, see tolerant-read.ts) ---- */

const historyCents = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const historyPetSpecies = z.enum(['DOG', 'CAT', 'OTHER']);
/** Never an object of nulls: a pet-less line is `null`. */
const historyLinePet = z.union([
  z.object({
    id: z.string().min(1),
    name: z.string(),
    species: historyPetSpecies,
    status: z.enum(['ACTIVE', 'ARCHIVED']),
  }),
  z.object({
    id: z.null(),
    name: z.string(),
    species: historyPetSpecies,
    status: z.null(),
  }),
]);

const historyFulfillmentMode = z.enum(ORDER_FULFILLMENT_MODES).nullable();

const orderHistorySchema = z.array(
  z.object({
    saleId: z.string().min(1),
    folio: z.string().nullable(),
    confirmedAt: z.string().nullable(),
    channel: z.string(),
    deliveryStatus: z.string(),
    paymentStatus: z.string().nullable(),
    totalCents: historyCents,
    paidCents: historyCents,
    debtCents: historyCents,
    items: z.array(
      z.object({
        productId: z.string().min(1),
        variantId: z.string().min(1).nullable(),
        productName: z.string(),
        variantName: z.string().nullable(),
        quantity: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        unitPriceCents: historyCents,
        pet: historyLinePet.nullable().optional(),
      }),
    ),
    payments: z.array(
      z.object({
        method: z.string(),
        amountCents: historyCents,
        reference: z.string().nullable(),
      }),
    ),
    shippingAddress: z
      .object({
        street: z.string().nullable(),
        zipCode: z.string().nullable(),
      })
      .nullable(),
    // Audit S25a (additive, tolerant): a malformed value reads as absent.
    paymentDueAt: z.string().nullable().optional().catch(undefined),
    paymentState: salePaymentStateField,
    // T16 (additive, tolerant): an unknown value reads as absent (unknown).
    fulfillmentMode: historyFulfillmentMode.optional().catch(undefined),
    // T19b (additive, tolerant): a malformed value reads as absent.
    cancellable: z.boolean().optional().catch(undefined),
    cancelBlockReason: z
      .enum(CANCEL_BLOCK_REASONS)
      .nullable()
      .optional()
      .catch(undefined),
    pendingCancellation: z
      .object({
        requestId: z.string().min(1),
        folio: z.string().nullable().optional().catch(null),
        requestedAt: z.string().nullable().optional().catch(null),
      })
      .nullable()
      .optional()
      .catch(undefined),
  }),
);

/**
 * T4b (L13 c): a per-line `pet` that fails its contract is removed (the line
 * reads as pet-less) instead of failing the whole history — the same policy
 * as `customer.pets` on by-phone. Returns a copy and how many were dropped;
 * anything that is not the documented array shape is returned untouched (the
 * parser then rejects it as before).
 */
export function dropInvalidHistoryLinePets(body: unknown): {
  body: unknown;
  dropped: number;
} {
  if (!Array.isArray(body)) return { body, dropped: 0 };
  let dropped = 0;
  const next = body.map((order: unknown) => {
    if (typeof order !== 'object' || order === null) return order;
    const items = (order as { items?: unknown }).items;
    if (!Array.isArray(items)) return order;
    return {
      ...order,
      items: items.map((item: unknown) => {
        if (typeof item !== 'object' || item === null || !('pet' in item))
          return item;
        const { pet, ...rest } = item;
        if (historyLinePet.nullable().optional().safeParse(pet).success)
          return item;
        dropped += 1;
        return rest;
      }),
    };
  });
  return { body: dropped === 0 ? body : next, dropped };
}

/**
 * natural-language T16: an order whose `fulfillmentMode` is not DELIVERY,
 * PICKUP or null loses the key (the order reads as «mode unknown» and the
 * bot falls back to its inference) instead of failing the history. Returns
 * a copy and how many were removed, so the caller can warn by name only;
 * anything that is not the documented array shape is returned untouched.
 */
export function dropInvalidHistoryFulfillmentModes(body: unknown): {
  body: unknown;
  dropped: number;
} {
  if (!Array.isArray(body)) return { body, dropped: 0 };
  let dropped = 0;
  const next = body.map((order: unknown) => {
    if (
      typeof order !== 'object' ||
      order === null ||
      !('fulfillmentMode' in order)
    )
      return order;
    const { fulfillmentMode, ...rest } = order;
    if (historyFulfillmentMode.safeParse(fulfillmentMode).success) return order;
    dropped += 1;
    return rest;
  });
  return { body: dropped === 0 ? body : next, dropped };
}

/** `GET /chatbot-api/customers/by-phone/:phone/orders`; null on contract breaks.
 *  Names and unit prices are historical: never a price for a new sale. */
export function parseOrderHistoryResponse(
  body: unknown,
): TolerantRead<OrderHistoryResponse[]> | null {
  const read = parseTolerantRead(orderHistorySchema, body);
  if (read === null) return null;
  // Absent (or tolerated-away) payment fields leave no `undefined` key.
  return {
    ...read,
    value: read.value.map((order) => {
      const {
        paymentDueAt,
        paymentState,
        fulfillmentMode,
        cancellable,
        cancelBlockReason,
        pendingCancellation,
        ...rest
      } = order;
      return {
        ...rest,
        ...(paymentDueAt === undefined ? {} : { paymentDueAt }),
        ...(paymentState === undefined ? {} : { paymentState }),
        ...(fulfillmentMode === undefined ? {} : { fulfillmentMode }),
        ...(cancellable === undefined ? {} : { cancellable }),
        ...(cancelBlockReason === undefined ? {} : { cancelBlockReason }),
        ...(pendingCancellation === undefined
          ? {}
          : {
              pendingCancellation:
                pendingCancellation === null
                  ? null
                  : {
                      requestId: pendingCancellation.requestId,
                      folio: pendingCancellation.folio ?? null,
                      requestedAt: pendingCancellation.requestedAt ?? null,
                    },
            }),
      };
    }),
  };
}
