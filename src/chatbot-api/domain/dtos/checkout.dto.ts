import { z } from 'zod';
import { ChatbotApiError } from '../errors';
import { isCheckoutUuid } from './checkout-context.dto';

/** The quote already backs another sale; nothing was written (no saleId). */
export const SHIPPING_QUOTE_ALREADY_USED = 'SHIPPING_QUOTE_ALREADY_USED';
/** Bad or mixed shipping shape; nothing was written. */
export const INVALID_CHECKOUT_REQUEST = 'INVALID_CHECKOUT_REQUEST';

const uuid = z.string().refine(isCheckoutUuid, 'Invalid checkout UUID');
const cents = z.number().int().min(0).max(2147483647);
const identifier = z.string().trim().min(1).max(200);
/** A backend-signed quote, or store pickup; the backend computes the charge. */
const shipping = z.union([
  z.object({ quoteId: identifier }).strict(),
  z.object({ mode: z.literal('pickup') }).strict(),
]);
const instant = z.string().refine((value) => {
  try {
    return new Date(value).toISOString() === value;
  } catch {
    return false;
  }
}, 'Invalid canonical instant');

const address = z
  .object({
    street: z.string().min(1).max(200),
    label: z.string().max(100).optional(),
    exteriorNumber: z.string().max(20).optional(),
    interiorNumber: z.string().max(20).optional(),
    zipCode: z.string().max(10).optional(),
    neighborhood: z.string().max(100).optional(),
    municipality: z.string().max(100).optional(),
    city: z.string().max(100).optional(),
    // The Mexican-state enum is backend-owned, as on the existing customer DTO.
    state: z.string().max(100).optional(),
    visualReferences: z.string().max(500).optional(),
    carrierPhone: z.string().max(20).optional(),
  })
  .strict();

/**
 * Atomic intent: no legacy upsert or sale-only fields are accepted. Store
 * pickup sends no deliveryAddress; every other checkout requires one.
 */
export const CreateCheckoutInputSchema = z
  .object({
    phoneCountryCode: z.string().regex(/^[0-9]{1,10}$/),
    phone: z.string().regex(/^[0-9]{1,20}$/),
    customer: z.discriminatedUnion('mode', [
      z
        .object({
          mode: z.literal('createIfAbsent'),
          firstName: z.string().min(1).max(100),
          lastName: z.string().max(100).optional(),
        })
        .strict(),
      z.object({ mode: z.literal('existing'), customerId: uuid }).strict(),
    ]),
    deliveryAddress: z
      .discriminatedUnion('mode', [
        z.object({ mode: z.literal('newSaved'), address }).strict(),
        z
          .object({
            mode: z.literal('existingUpdated'),
            addressId: uuid,
            expectedVersion: instant,
            address,
          })
          .strict(),
        z
          .object({
            mode: z.literal('existing'),
            addressId: uuid,
            expectedVersion: instant,
          })
          .strict(),
      ])
      .optional(),
    sale: z
      .object({
        cashierUserId: uuid,
        items: z
          .array(
            z
              .object({
                productId: uuid,
                variantId: uuid.nullish(),
                productName: z.string().min(1),
                variantName: z.string().nullish(),
                quantity: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
                unitPriceCents: cents,
                /** Restock backorder T3: the RESERVED backorder this line
                 *  confirms (`unitPriceCents` = its `finalPriceCents`). Sent
                 *  only when present; `null` = omitted. */
                backorderId: uuid.nullish(),
                /** Customer-pets contract §5: an ACTIVE pet of the
                 *  checkout's customer. Sent only when present (it joins the
                 *  idempotency hash only then); `null` = omitted. */
                petId: uuid.nullish(),
              })
              .strict(),
          )
          .min(1),
        expectedTotalCents: cents,
        shipping: shipping.optional(),
        /** natural-language T19i (sale-cancel contract T4 §8.2): store
         *  credit applied to this sale (≤ balance, ≤ total). Sent only when
         *  present (it joins the idempotency hash only then). */
        storeCreditCents: z.number().int().min(1).max(2147483647).optional(),
      })
      .strict(),
  })
  .strict()
  .refine(
    (input) =>
      (input.sale.shipping !== undefined && 'mode' in input.sale.shipping) ===
      (input.deliveryAddress === undefined),
    'Pickup sends no deliveryAddress; delivery requires one',
  );

export type CreateCheckoutInput = z.infer<typeof CreateCheckoutInputSchema>;

/** Header-only key; never put it into URLs, messages or query parameters. */
export const CheckoutIdempotencyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\x20-\x7e]+$/);

const saleBase = {
  saleId: uuid,
  folio: z.string().nullable(),
  paymentStatus: z.enum(['CREDIT', 'PARTIAL', 'PAID']),
  channel: z.string().min(1),
  deliveryStatus: z.string().min(1),
  totalCents: cents,
  discountCents: cents,
  paidCents: cents,
  debtCents: cents,
  confirmedAt: instant.nullable(),
  // natural-language T19i (contract T4-7): only when `storeCreditCents` was
  // sent — what was applied and the balance after.
  storeCreditAppliedCents: cents.optional(),
  storeCreditBalanceCents: cents.optional(),
};
/** Quote-backed delivery: merchandise subtotal plus the shipping charge. */
const deliverySale = z
  .object({
    ...saleBase,
    subtotalCents: cents,
    shippingChargeCents: cents,
    fulfillmentMode: z.literal('DELIVERY'),
  })
  .strict();
const pickupSale = z
  .object({ ...saleBase, fulfillmentMode: z.literal('PICKUP') })
  .strict();

const text = z.string().min(1);
/** Branch shipping origin, or the free-text sucursal address (`formatted` only). */
const pickupAddress = z
  .object({
    addressLine1: text.nullable(),
    addressLine2: text.nullable(),
    neighborhood: text.nullable(),
    municipality: text.nullable(),
    state: text.nullable(),
    postalCode: text.nullable(),
    formatted: text,
  })
  .strict();
const clock = z.string().regex(/^[0-9]{2}:[0-9]{2}$/);
const pickupHours = z
  .object({
    timeZone: text,
    days: z.array(
      z
        .object({
          day: z.enum([
            'MONDAY',
            'TUESDAY',
            'WEDNESDAY',
            'THURSDAY',
            'FRIDAY',
            'SATURDAY',
            'SUNDAY',
          ]),
          label: text,
          closed: z.boolean(),
          ranges: z.array(z.object({ open: clock, close: clock }).strict()),
        })
        .strict(),
    ),
    summary: text,
  })
  .strict();
/** Branch contract: the store pin; null until staff set it. */
const pickupCoordinates = z
  .object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
  })
  .strict();
const pickupLocation = z
  .object({
    name: text,
    address: pickupAddress.nullable(),
    hours: pickupHours.nullable(),
    // Additive (branch contract): absent on replays of sales created before
    // the backend added it, so optional as well as nullable.
    location: pickupCoordinates.nullable().optional(),
  })
  .strict();
export type CheckoutPickupLocation = z.infer<typeof pickupLocation>;
/** The same strict shape, for state that remembers the store (pay in store). */
export const CheckoutPickupLocationSchema = pickupLocation;
/** T2 H1: the branch read (`GET /chatbot-api/branch`) reuses these parts. */
export const PickupAddressSchema = pickupAddress;
export const PickupHoursSchema = pickupHours;
export const PickupCoordinatesSchema = pickupCoordinates;

const customerResponse = z
  .object({
    resolution: z.enum(['created', 'existing']),
    customerId: uuid,
    firstName: z.string(),
    lastName: z.string().nullable(),
  })
  .strict();
const addressResponse = z
  .object({
    resolution: z.enum(['created', 'existing', 'updated']),
    id: uuid,
    version: instant,
  })
  .strict();

/** Exactly the documented keys per fulfillment mode (checkout-shipping.md). */
const checkoutResponse = z.union([
  z
    .object({
      status: z.literal('created'),
      customer: customerResponse,
      address: addressResponse,
      sale: deliverySale,
    })
    .strict(),
  z
    .object({
      status: z.literal('created'),
      customer: customerResponse,
      address: z.null(),
      sale: pickupSale,
      pickupLocation,
    })
    .strict(),
]);
export type CheckoutResponse = z.infer<typeof checkoutResponse>;

/** Pay in store: the sale's CURRENT hold, read live next to the immutable
 * creation receipt (`null` when no intent was declared). `stage`: 0 nothing
 * sent, 1 reminded, 2 expired (cancelled); `version` grows on every change. */
const saleHold = z.object({
  paymentIntent: z.string().min(1),
  expiresAt: instant.nullable(),
  reminderAt: instant.nullable(),
  stage: z.number().int().min(0),
  version: z.number().int().min(0),
});
export type CheckoutSaleHold = z.infer<typeof saleHold>;

/** Audit S25a (backend contract v0.3): the sale's live payment state.
 *  Precedence upstream: CANCELED > PAID > PARTIALLY_PAID > RECEIPT_PENDING
 *  > PENDING. A payment reminder is sent only while PENDING. */
export const SALE_PAYMENT_STATES = [
  'PENDING',
  'RECEIPT_PENDING',
  'PARTIALLY_PAID',
  'PAID',
  'CANCELED',
] as const;
export type SalePaymentState = (typeof SALE_PAYMENT_STATES)[number];
/** Additive and tolerant: an unknown state (a later backend) reads as
 *  absent instead of breaking the whole read. */
export const salePaymentStateField = z
  .enum(SALE_PAYMENT_STATES)
  .optional()
  .catch(undefined);

const checkoutStatus = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('succeeded'),
      checkout: checkoutResponse,
      // Absent before the backend's pay-in-store deploy.
      hold: saleHold.nullable().optional(),
      // Audit S25a (additive, top-level next to `hold`): `Sale.paymentDueAt`
      // (null for sales confirmed before the release or pay in store) and
      // the live payment state. Absent from older backends; a malformed
      // value reads as absent.
      paymentDueAt: instant.nullable().optional().catch(undefined),
      paymentState: salePaymentStateField,
    })
    .strict(),
  z.object({ status: z.literal('not_observed'), checkout: z.null() }).strict(),
]);
/** Our sale under our own key whose body has keys outside the contract: only
 * the identity and total are read (still validated), so an uncertain strict
 * 201 can still be completed instead of stranding the customer. */
const tolerantCents = cents.optional().catch(undefined);
const recoveredCheckoutStatus = z.object({
  status: z.literal('succeeded'),
  checkout: z.object({
    sale: z.object({
      saleId: uuid,
      folio: z.string().nullable(),
      totalCents: cents,
      // natural-language T19j (backend feat/store-credit-reads, additive):
      // the payment facts of the sale; each absent or malformed reads as
      // absent (today's backend, production).
      paymentStatus: z
        .enum(['CREDIT', 'PARTIAL', 'PAID'])
        .optional()
        .catch(undefined),
      paidCents: tolerantCents,
      debtCents: tolerantCents,
      storeCreditAppliedCents: tolerantCents,
    }),
  }),
  paymentState: salePaymentStateField,
});
export interface CheckoutRecoveredSale {
  saleId: string;
  folio: string | null;
  totalCents: number;
  /** T19j: present only when the backend sent a valid value. */
  paymentStatus?: 'CREDIT' | 'PARTIAL' | 'PAID';
  paidCents?: number;
  debtCents?: number;
  storeCreditAppliedCents?: number;
}
/** not_observed is NOT proof of rollback; callers must retain the same key.
 * `succeeded_unverified` carries only the recovered sale identity. */
export type CheckoutStatus =
  | z.infer<typeof checkoutStatus>
  | {
      status: 'succeeded_unverified';
      checkout: { sale: CheckoutRecoveredSale };
      /** T19j: the live payment state, when the backend sent a valid one. */
      paymentState?: SalePaymentState;
    };

export function normalizeCheckoutResponse(
  body: unknown,
): CheckoutResponse | null {
  const parsed = checkoutResponse.safeParse(body);
  return parsed.success ? parsed.data : null;
}
export function normalizeCheckoutStatus(body: unknown): CheckoutStatus | null {
  const parsed = checkoutStatus.safeParse(body);
  if (parsed.success) return withoutUndefined(parsed.data);
  const recovered = recoveredCheckoutStatus.safeParse(body);
  if (!recovered.success) return null;
  const { saleId, folio, totalCents, ...facts } = recovered.data.checkout.sale;
  const { paymentState } = recovered.data;
  return {
    status: 'succeeded_unverified',
    checkout: {
      sale: { saleId, folio, totalCents, ...withoutUndefined(facts) },
    },
    ...(paymentState === undefined ? {} : { paymentState }),
  };
}

/** A tolerant field that read as absent leaves no `undefined` key behind
 *  (absent fields keep today's exact status shape). */
function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, member]) => member !== undefined),
  ) as T;
}

/** `mismatches[]` of a SHIPPING_QUOTE_MISMATCH error body; `[]` when absent. */
export function checkoutErrorMismatches(body: unknown): string[] {
  if (typeof body !== 'object' || body === null || !('mismatches' in body))
    return [];
  const { mismatches } = body;
  return Array.isArray(mismatches)
    ? mismatches.filter((part): part is string => typeof part === 'string')
    : [];
}

// ------------------------------------------------- restock backorder checkout

/**
 * Restock backorder T3 (docs/contracts/restock-backorder-bot-contract.md,
 * "backend T3 built"): the checkout errors a line with `backorderId` can
 * raise, typed so the confirm flow branches on `code` instead of reading raw
 * bodies. `createCheckout` already surfaces them as a `ChatbotApiError`
 * (`statusCode`, `errorCode`, `responseBody`); this reads the detail member.
 */
export const BACKORDER_CHECKOUT_ERROR_CODES = [
  'BACKORDER_NOT_FOUND',
  'BACKORDER_NOT_RESERVED',
  'BACKORDER_RESERVATION_EXPIRED',
  'BACKORDER_RESERVATION_LOST',
  'BACKORDER_RESERVATION_UNAVAILABLE',
  'BACKORDER_MISMATCH',
  'PRICE_OUT_OF_DATE',
  'INVALID_CHECKOUT_REQUEST',
  'BACKORDER_CHECKOUT_UNAVAILABLE',
] as const;
export type BackorderCheckoutErrorCode =
  (typeof BACKORDER_CHECKOUT_ERROR_CODES)[number];

export type BackorderCheckoutFailure =
  | {
      code:
        | 'BACKORDER_NOT_FOUND'
        | 'BACKORDER_RESERVATION_EXPIRED'
        | 'BACKORDER_RESERVATION_LOST'
        | 'BACKORDER_RESERVATION_UNAVAILABLE'
        | 'INVALID_CHECKOUT_REQUEST'
        | 'BACKORDER_CHECKOUT_UNAVAILABLE';
      /** HTTP status of the answer. */
      status: number;
    }
  | {
      code: 'BACKORDER_NOT_RESERVED';
      status: number;
      /** The backorder's state (`CONFIRMED`, `EXPIRED`, …); `null` when the
       *  body does not name it. */
      backorderStatus: string | null;
    }
  | {
      code: 'BACKORDER_MISMATCH';
      status: number;
      /** customerId / productId / variantId / quantity; `null` if absent. */
      field: string | null;
    }
  | {
      code: 'PRICE_OUT_OF_DATE';
      status: number;
      /** The backorder's `finalPriceCents` (ordinary line: `null`). */
      currentPriceCents: number | null;
    };

const isBackorderCheckoutCode = (
  code: string | null,
): code is BackorderCheckoutErrorCode =>
  code !== null &&
  (BACKORDER_CHECKOUT_ERROR_CODES as readonly string[]).includes(code);

/**
 * The typed backorder failure of a rejected checkout, or `null` for any
 * other error (a transport failure, another code, a non-API error).
 */
export function backorderCheckoutFailure(
  error: unknown,
): BackorderCheckoutFailure | null {
  if (!(error instanceof ChatbotApiError)) return null;
  const { statusCode: status, errorCode: code, responseBody: body } = error;
  if (status === null || !isBackorderCheckoutCode(code)) return null;
  const member = (key: string): unknown =>
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)[key]
      : undefined;
  const text = (key: string): string | null => {
    const value = member(key);
    return typeof value === 'string' && value !== '' ? value : null;
  };
  switch (code) {
    case 'BACKORDER_NOT_RESERVED':
      return { code, status, backorderStatus: text('status') };
    case 'BACKORDER_MISMATCH':
      return { code, status, field: text('field') };
    case 'PRICE_OUT_OF_DATE': {
      const cents = member('currentPriceCents');
      return {
        code,
        status,
        currentPriceCents:
          typeof cents === 'number' && Number.isInteger(cents) && cents >= 0
            ? cents
            : null,
      };
    }
    default:
      return { code, status };
  }
}

// ------------------------------------------------------- store credit (T19i)

/**
 * natural-language T19i (sale-cancel contract T4 §8.2, T4-7): the store
 * credit refusals of a checkout (nothing was written). The detail is read
 * from the root or `details`; `null` when absent or malformed.
 */
export type StoreCreditCheckoutFailure =
  | { code: 'STORE_CREDIT_INSUFFICIENT'; availableCents: number | null }
  | { code: 'STORE_CREDIT_EXCEEDS_TOTAL'; totalCents: number | null };

export function storeCreditCheckoutFailure(
  error: unknown,
): StoreCreditCheckoutFailure | null {
  if (!(error instanceof ChatbotApiError)) return null;
  const code = error.errorCode;
  if (
    code !== 'STORE_CREDIT_INSUFFICIENT' &&
    code !== 'STORE_CREDIT_EXCEEDS_TOTAL'
  )
    return null;
  const body = error.responseBody;
  const read = (key: string): number | null => {
    const sources = [
      body,
      typeof body === 'object' && body !== null
        ? (body as { details?: unknown }).details
        : undefined,
    ];
    for (const source of sources) {
      if (typeof source !== 'object' || source === null) continue;
      const value = (source as Record<string, unknown>)[key];
      if (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0
      )
        return value;
    }
    return null;
  };
  return code === 'STORE_CREDIT_INSUFFICIENT'
    ? { code, availableCents: read('availableCents') }
    : { code, totalCents: read('totalCents') };
}
