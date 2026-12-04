import { z } from 'zod';
import {
  CreateShippingQuoteInputSchema,
  CUSTOMER_PHONE_AMBIGUOUS,
  NO_SHIPPING_BOX_FITS,
  PACKAGING_DATA_MISSING,
  PRODUCT_NOT_FOUND,
  SHIPPING_ADDRESS_INCOMPLETE,
  SHIPPING_ADDRESS_NOT_FOUND,
  SHIPPING_ORIGIN_NOT_CONFIGURED,
  SHIPPING_QUOTE_UNAVAILABLE,
  ShippingCentsSchema,
  ShippingInstantSchema,
  ShippingQuoteEtaSchema,
  ShippingQuoteOptionSchema,
  ShippingReviewReasonCodeSchema,
  VARIANT_NOT_FOUND,
  normalizeShippingQuoteResponse,
  type ShippingQuoteResponse,
} from './shipping-quote.dto';

/**
 * SHIPPING_CHARGE review cycle (docs/contracts/shipping-charge-review/
 * fields-s7.md §7): pure, fail-closed intake and decision normalizers. The
 * review is created through the human-requests wrapper (§7.0, `detail` = this
 * intake), polled with `GET /chatbot-api/human-decisions/:id` (§7.2) and
 * ACKed exactly like DELIVERY_ZONE (§7.3): `recordRestockApplicationOutcome`
 * with the review id. Field names live only here and in shipping-quote.dto.ts.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCE_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** ACK window: [resolvedAt, resolvedAt + 24h). */
export const SHIPPING_CHARGE_ACK_WINDOW_MS = 86_400_000;

/** Every SHIPPING_CHARGE intake code of §7.0 with its documented status. */
export const SHIPPING_CHARGE_INTAKE_ERRORS = {
  SHIPPING_CHARGE_REVIEW_NOT_REQUIRED: 422,
  EXPECTED_TOTAL_MISMATCH: 422,
  DELIVERY_ZONE_DENIED: 422,
  [PRODUCT_NOT_FOUND]: 404,
  [VARIANT_NOT_FOUND]: 404,
  [SHIPPING_ADDRESS_NOT_FOUND]: 404,
  [CUSTOMER_PHONE_AMBIGUOUS]: 409,
  [SHIPPING_ADDRESS_INCOMPLETE]: 422,
  [SHIPPING_ORIGIN_NOT_CONFIGURED]: 422,
  [PACKAGING_DATA_MISSING]: 422,
  [NO_SHIPPING_BOX_FITS]: 422,
  [SHIPPING_QUOTE_UNAVAILABLE]: 503,
} as const;
export type ShippingChargeIntakeErrorCode =
  keyof typeof SHIPPING_CHARGE_INTAKE_ERRORS;
/** The quote engine's codes ("quote codes, same meaning"). */
export type ShippingChargeQuoteErrorCode = Exclude<
  ShippingChargeIntakeErrorCode,
  | 'SHIPPING_CHARGE_REVIEW_NOT_REQUIRED'
  | 'EXPECTED_TOTAL_MISMATCH'
  | 'DELIVERY_ZONE_DENIED'
>;

function hasControl(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** Plain object only (no class instances); zod handles the keys. */
function isPlainObject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false;
  const proto = Reflect.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const quoteShape = CreateShippingQuoteInputSchema.shape;

/** One line per product/variant (a repeated line is a backend 400). */
const items = quoteShape.items.refine((lines) => {
  const seen = new Set<string>();
  for (const line of lines) {
    const key = `${line.productId.toLowerCase()}:${(line.variantId ?? '').toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
});

/** §7.1 body, exactly these keys (§7.0 sends it as `detail`). */
const intakeSchema = z
  .object({
    sourceRequestId: z.string().regex(SOURCE_UUID),
    type: z.literal('SHIPPING_CHARGE'),
    phoneCountryCode: quoteShape.phoneCountryCode,
    phone: quoteShape.phone,
    conversationRef: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => !hasControl(value)),
    lastCustomerMessageAt: ShippingInstantSchema,
    items,
    destination: quoteShape.destination,
    /** The merchandise total the bot saw (not the shipping). */
    expectedTotalCents: ShippingCentsSchema,
  })
  .strict();
export type ShippingChargeIntakeInput = z.infer<typeof intakeSchema>;

/** Normalize the exact §7.1 intake body; null when any rule fails. */
export function normalizeShippingChargeIntake(
  input: unknown,
): ShippingChargeIntakeInput | null {
  try {
    if (!isPlainObject(input)) return null;
    const parsed = intakeSchema.safeParse(input);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** `Z` instant (as DELIVERY_ZONE), returned in canonical `toISOString` form. */
const utcInstant = z.iso
  .datetime()
  .refine((value) => Number.isFinite(Date.parse(value)))
  .transform((value) => new Date(value).toISOString());
const uuid = z.string().regex(UUID);

const snapshot = z
  .object({
    branchName: z.string().nullable(),
    reasonCode: ShippingReviewReasonCodeSchema,
    expectedTotalCents: ShippingCentsSchema,
    items: z
      .array(
        z
          .object({
            productId: uuid,
            variantId: uuid.nullable(),
            quantity: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
          })
          .strict(),
      )
      .min(1),
    destination: quoteShape.destination,
  })
  .strict();

const approvedCommon = {
  source: z.literal('REVIEW'),
  outcome: z.literal('APPROVED'),
  resolvedAt: utcInstant,
  /** A real bot quote bound to the phone and pins. */
  quoteId: z.string().min(1),
  expiresAt: ShippingInstantSchema,
  costCents: ShippingCentsSchema,
  creditCents: ShippingCentsSchema,
  customerChargeCents: ShippingCentsSchema,
  currency: z.literal('MXN'),
  eta: ShippingQuoteEtaSchema,
  /** A person decided the amount: no policy label applies. */
  support: z.null(),
};
/** `option` is null in FREE / SURCHARGE and present in CARRIER_ONLY. */
const approved = z.discriminatedUnion('zoneStatus', [
  z
    .object({
      ...approvedCommon,
      zoneStatus: z.enum(['FREE', 'SURCHARGE']),
      option: z.null(),
    })
    .strict(),
  z
    .object({
      ...approvedCommon,
      zoneStatus: z.literal('CARRIER_ONLY'),
      option: ShippingQuoteOptionSchema,
    })
    .strict(),
]);
/** Money and quote keys are omitted. */
const rejected = z
  .object({
    source: z.literal('REVIEW'),
    outcome: z.literal('REJECTED'),
    resolvedAt: utcInstant,
  })
  .strict();

const decisionBase = {
  id: uuid,
  sourceRequestId: uuid,
  type: z.literal('SHIPPING_CHARGE'),
  createdAt: utcInstant,
  /** `= id`. */
  decisionId: uuid,
  snapshot,
};
const decisionSchema = z
  .discriminatedUnion('status', [
    z
      .object({
        ...decisionBase,
        status: z.literal('PENDING'),
        version: z.literal(1),
        resolution: z.null(),
        applyBefore: z.null(),
      })
      .strict(),
    z
      .object({
        ...decisionBase,
        status: z.literal('RESOLVED'),
        version: z.literal(2),
        resolution: z.union([approved, rejected]),
        applyBefore: utcInstant,
      })
      .strict(),
  ])
  .refine((body) => body.decisionId.toLowerCase() === body.id.toLowerCase())
  .refine(
    (body) =>
      body.status !== 'RESOLVED' ||
      Date.parse(body.applyBefore) ===
        Date.parse(body.resolution.resolvedAt) + SHIPPING_CHARGE_ACK_WINDOW_MS,
  );

export type ShippingChargeDecision = z.infer<typeof decisionSchema>;
export type ShippingChargeDecisionPending = Extract<
  ShippingChargeDecision,
  { status: 'PENDING' }
>;
export type ShippingChargeDecisionResolved = Extract<
  ShippingChargeDecision,
  { status: 'RESOLVED' }
>;
export type ShippingChargeResolution =
  ShippingChargeDecisionResolved['resolution'];
export type ShippingChargeApprovedResolution = z.infer<typeof approved>;
export type ShippingChargeRejectedResolution = z.infer<typeof rejected>;

/** The APPROVED resolution as the phase-1 quote parser's deliverable quote. */
function quoteOf(resolution: ShippingChargeApprovedResolution): unknown {
  return {
    quoteId: resolution.quoteId,
    expiresAt: resolution.expiresAt,
    zoneStatus: resolution.zoneStatus,
    option: resolution.option,
    costCents: resolution.costCents,
    creditCents: resolution.creditCents,
    customerChargeCents: resolution.customerChargeCents,
    currency: resolution.currency,
    eta: resolution.eta,
    review: null,
    support: null,
  };
}

/**
 * The approved quote in the exact shape `normalizeShippingQuoteResponse`
 * accepts (deliverable, `review: null`), so it can be stored like any quote.
 * Never null for a resolution parsed by `normalizeShippingChargeDecision`.
 */
export function toApprovedShippingQuote(
  resolution: ShippingChargeApprovedResolution,
): ShippingQuoteResponse | null {
  return normalizeShippingQuoteResponse(quoteOf(resolution));
}

/**
 * Normalize the §7.2 body (also the create's `legacy`): exact keys, PENDING/v1
 * with null resolution and applyBefore, or RESOLVED/v2 with APPROVED (a
 * deliverable quote) or REJECTED (no money keys) and
 * `applyBefore = resolvedAt + 24h`. Never throws.
 */
export function normalizeShippingChargeDecision(
  value: unknown,
): ShippingChargeDecision | null {
  try {
    if (!isPlainObject(value)) return null;
    const parsed = decisionSchema.safeParse(value);
    if (!parsed.success) return null;
    const decision = parsed.data;
    if (
      decision.status === 'RESOLVED' &&
      decision.resolution.outcome === 'APPROVED' &&
      toApprovedShippingQuote(decision.resolution) === null
    )
      return null;
    return decision;
  } catch {
    return null;
  }
}
