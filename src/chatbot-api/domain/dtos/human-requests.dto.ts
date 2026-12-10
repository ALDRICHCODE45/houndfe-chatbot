import type { DeliveryZoneIntakeInput } from './human-decisions-delivery-zone.dto';
import type { ExpirationIntakeInput } from './human-decisions-expiration.dto';
import type { RestockIntakeInput } from './human-decisions.dto';
import {
  maskedClabeLast4,
  maskedDestinationType,
  readRefundDeductions,
  type RefundDeduction,
} from './sales.dto';
import {
  normalizeShippingChargeDecision,
  normalizeShippingChargeIntake,
  type ShippingChargeDecision,
  type ShippingChargeIntakeInput,
  type ShippingChargeQuoteErrorCode,
} from './human-decisions-shipping-charge.dto';
import {
  parseAlreadyScheduled,
  parseScheduledBookingFields,
  parseSlotUnavailable,
  type AlreadyScheduled,
  type ScheduledBookingFields,
  type SlotUnavailable,
} from './scheduling.dto';

export type { AlreadyScheduled, SlotUnavailable };
export { parseAlreadyScheduled, parseSlotUnavailable };

/**
 * Human requests (docs/contracts/human-intervention-requests-5a.md) and the
 * feed, delivery outcome and pending deliveries
 * (docs/contracts/human-intervention-bot-contract-5b.md).
 *
 * Error style: every documented business answer (409/410/422/429/404/400 with
 * a known code) is a typed result discriminated by `kind`, so callers must
 * decide on each one. Anything else — 401/403, 5xx, network/timeouts, an
 * undocumented code, or a success body that breaks the contract — still
 * throws the existing `ChatbotApiError` subclasses.
 *
 * Parsing is fail-closed on missing keys, wrong types and enums; unknown
 * extra keys are dropped (the backend adds fields over time). Never throws.
 */

// ---------------------------------------------------------------- create

export type DirectHumanRequestSubtype =
  | 'UNKNOWN_QUESTION'
  | 'TALK_TO_HUMAN'
  | 'COMPLAINT';

export interface HumanRequestCustomer {
  phoneCountryCode: string;
  phone: string;
  displayName?: string | null;
}

/** Only these keys are accepted by the backend; never prices. */
export interface HumanRequestContext {
  cartRef?: string;
  saleId?: string;
  orderId?: string;
  productIds?: string[];
  variantIds?: string[];
  quantity?: number;
}

interface CreateHumanRequestCommon {
  /** Also sent as `X-Idempotency-Key`. */
  sourceRequestId: string;
  needs?: string;
  context?: HumanRequestContext;
  dedupKey?: string;
  triggerWaMessageId?: string;
  /** Transport hint, never sent on the wire: this call's timeout in ms (the
   *  caller's remaining deadline); absent = the client's default. */
  timeoutMs?: number;
}

/** Direct subtypes require the conversation envelope. */
export type CreateDirectHumanRequestInput = CreateHumanRequestCommon & {
  subtype: DirectHumanRequestSubtype;
  customer: HumanRequestCustomer;
  conversationRef: string;
  lastCustomerMessageAt: string;
  /** 1..140 chars. */
  summary: string;
  detail?: Record<string, never>;
  /** Unit 14: exactly the `startsAt` of a bookable slot (TALK_TO_HUMAN /
   *  COMPLAINT only; the backend rejects it on other subtypes). `null` or
   *  absent is the unscheduled create. */
  scheduledFor?: string | null;
};

/** Wrapped subtypes send today's human-decisions body as `detail`. */
type WrappedEnvelope = Partial<
  Pick<
    CreateDirectHumanRequestInput,
    'customer' | 'conversationRef' | 'lastCustomerMessageAt' | 'summary'
  >
>;
export type CreateWrappedHumanRequestInput = CreateHumanRequestCommon &
  WrappedEnvelope &
  (
    | { subtype: 'RESTOCK'; detail: RestockIntakeInput }
    | { subtype: 'EXPIRATION'; detail: ExpirationIntakeInput }
    | { subtype: 'DELIVERY_ZONE'; detail: DeliveryZoneIntakeInput }
    /** fields-s7.md §7.0: `detail` = the full §7.1 body, its
     *  `sourceRequestId` equal to the envelope's. */
    | { subtype: 'SHIPPING_CHARGE'; detail: ShippingChargeIntakeInput }
  );

export type CreateHumanRequestInput =
  | CreateDirectHumanRequestInput
  | CreateWrappedHumanRequestInput;

export const HUMAN_REQUEST_SUMMARY_MAX_LENGTH = 140;
export const HUMAN_REQUEST_NEEDS_MAX_LENGTH = 1000;
export const HUMAN_REQUEST_CONVERSATION_REF_MAX_LENGTH = 200;

/**
 * NL T5 (audit S24a/S28): the optional envelope a wrapped RESTOCK/EXPIRATION
 * create carries next to its `detail`, so the POS links the request to the
 * customer and the conversation and shows what the customer needs. Every key
 * is optional for wrapped subtypes (contract-requests.md field rules).
 */
export interface WrappedIntakeEnvelope {
  customer?: HumanRequestCustomer;
  conversationRef?: string;
  lastCustomerMessageAt?: string;
  /** 1..140 chars; absent → the backend's default label. */
  summary?: string;
  /** ≤ 1000 chars, plain text. */
  needs?: string;
  context?: HumanRequestContext;
  triggerWaMessageId?: string;
}

const WRAPPED_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  'customer',
  'conversationRef',
  'lastCustomerMessageAt',
  'summary',
  'needs',
  'context',
  'triggerWaMessageId',
]);

const boundedText = (value: unknown, max: number): boolean =>
  typeof value === 'string' && value.trim() !== '' && value.length <= max;

/** Local envelope check (unknown keys, types, documented bounds); the
 *  backend owns the full validation. */
export function isWrappedIntakeEnvelope(
  value: unknown,
): value is WrappedIntakeEnvelope {
  if (!isRecord(value)) return false;
  for (const [key, field] of Object.entries(value)) {
    if (!WRAPPED_ENVELOPE_KEYS.has(key)) return false;
    if (field === undefined) continue;
    if (key === 'customer') {
      if (
        !isRecord(field) ||
        !isText(field.phoneCountryCode) ||
        !isText(field.phone)
      )
        return false;
    } else if (key === 'context') {
      if (!isRecord(field)) return false;
    } else if (key === 'summary') {
      if (!boundedText(field, HUMAN_REQUEST_SUMMARY_MAX_LENGTH)) return false;
    } else if (key === 'needs') {
      if (!boundedText(field, HUMAN_REQUEST_NEEDS_MAX_LENGTH)) return false;
    } else if (key === 'conversationRef') {
      if (!boundedText(field, HUMAN_REQUEST_CONVERSATION_REF_MAX_LENGTH))
        return false;
    } else if (!isText(field)) return false;
  }
  return true;
}

export interface HumanRequestBusinessHours {
  openNow: boolean;
  nextOpenAt: string | null;
  /** Unit 14: the branch's IANA zone, present when the backend sends it. */
  timeZone?: string;
}

export interface HumanRequestCreated {
  /** `null` for a DELIVERY_ZONE already approved (answer in `legacy`). */
  id: string | null;
  folio: string | null;
  status: string;
  outcome: 'CREATED' | 'REPLAYED' | 'MERGED';
  mergedIntoId: string | null;
  /** `null` until backend unit 7: never treat null as "closed". */
  businessHours: HumanRequestBusinessHours | null;
  /** Wrapped subtypes only: the legacy human-decision answer, kept raw. */
  legacy?: Record<string, unknown>;
  /** Unit 14: set (with the three fields below) only when the answer is for
   *  a scheduled booking. */
  scheduledFor?: ScheduledBookingFields['scheduledFor'];
  scheduleVersion?: ScheduledBookingFields['scheduleVersion'];
  requiresTemplateAtStart?: ScheduledBookingFields['requiresTemplateAtStart'];
  whatsappWindowClosesAt?: ScheduledBookingFields['whatsappWindowClosesAt'];
}

export type RateLimitedResult = {
  kind: 'RATE_LIMITED';
  retryAfterSeconds: number | null;
};
export type ValidationErrorResult = {
  kind: 'VALIDATION_ERROR';
  message: string | null;
};

export type CreateHumanRequestResult =
  | {
      kind: 'ok';
      status: 201 | 200;
      response: HumanRequestCreated;
      /** SHIPPING_CHARGE only: `legacy` parsed (§7.2); poll its `id`. On a
       *  MERGED (or request-less) answer it is the existing review. */
      shippingChargeDecision?: ShippingChargeDecision;
    }
  /** SHIPPING_CHARGE (§7.0): quote normally instead. */
  | { kind: 'SHIPPING_CHARGE_REVIEW_NOT_REQUIRED' }
  /** SHIPPING_CHARGE: the cart total changed. */
  | { kind: 'EXPECTED_TOTAL_MISMATCH'; currentTotalCents: number | null }
  /** SHIPPING_CHARGE: the zone is DENIED. */
  | { kind: 'DELIVERY_ZONE_DENIED' }
  /** SHIPPING_CHARGE: a quote engine code, same meaning as on the quote. */
  | { kind: 'SHIPPING_QUOTE_ERROR'; code: ShippingChargeQuoteErrorCode }
  | { kind: 'CUSTOMER_OPEN_LIMIT'; limit: number | null; open: number | null }
  | {
      kind: 'CUSTOMER_RATE_LIMITED';
      limit: number | null;
      retryAfterSeconds: number | null;
    }
  | RateLimitedResult
  | { kind: 'IDEMPOTENCY_CONFLICT' }
  | { kind: 'SUBTYPE_DISABLED' }
  | { kind: 'SCHEDULING_DISABLED' }
  | { kind: 'VERSION_CONFLICT' }
  /** Unit 14, 409: re-offer the fresh `slots`; never retry the same slot. */
  | SlotUnavailable
  /** Unit 14, 409: the customer already holds a time; offer to reschedule. */
  | AlreadyScheduled
  | ValidationErrorResult
  | { kind: 'NOT_FOUND' };

// ---------------------------------------------------------------- cancel

export interface CancelHumanRequestInput {
  reason: 'CUSTOMER_WITHDREW' | 'AUTO_RESOLVED';
  triggerWaMessageId: string;
}

export interface HumanRequestCancelled {
  id: string;
  status: 'CANCELLED';
  reason: string;
  cancelledAt: string;
}

export type CancelHumanRequestResult =
  | { kind: 'ok'; response: HumanRequestCancelled }
  /** Deliver `resolution` instead of "cancelled". Kept raw. */
  | { kind: 'ALREADY_RESOLVED'; resolution: unknown }
  | { kind: 'REQUEST_CLOSED' }
  | { kind: 'CANCEL_NOT_ALLOWED' }
  | { kind: 'NOT_FOUND' }
  | { kind: 'IDEMPOTENCY_CONFLICT' }
  | RateLimitedResult;

// ---------------------------------------------------------------- feed

export const FEED_MAX_LIMIT = 50;
export const FEED_MAX_WAIT_SECONDS = 25;

export interface ReadFeedOptions {
  after?: string;
  /** 1..50, default 50. */
  limit?: number;
  /** 0..25, default 25. */
  waitSeconds?: number;
}

export type DeferredReason = 'HUMAN_SESSION' | 'WINDOW_CLOSED';
export type DeliveryZoneType = 'FREE' | 'SURCHARGE' | 'CARRIER_ONLY' | 'DENIED';

interface DecisionCommon {
  kind: 'DECISION';
  legacyId: string | null;
  /** usted fallback; compose from the structured fields first. */
  text: string;
  /** Team prefix only when `text` is staff wording, else null. */
  prefix: string | null;
}

export type RestockAnswer = DecisionCommon & { subtype: 'RESTOCK' } & (
    | {
        action: 'PROVIDE_RESTOCK_ESTIMATE';
        productName: string;
        restockDays: number;
      }
    | { action: 'REPORT_RESTOCK_ESTIMATE_UNAVAILABLE'; productName: string }
  );

export type ExpirationAnswer = DecisionCommon & { subtype: 'EXPIRATION' } & (
    | {
        action: 'PROVIDE_EXPIRATION_TEXT';
        productName: string;
        expirationText: string;
        staffText: string;
      }
    | { action: 'REPORT_EXPIRATION_UNAVAILABLE'; productName: string }
  );

export type DeliveryZoneAnswer = DecisionCommon & {
  subtype: 'DELIVERY_ZONE';
  action: 'APPROVE_DELIVERY_ZONE' | 'REJECT_DELIVERY_ZONE';
  zipCode: string;
  zoneType: DeliveryZoneType;
  /** Present only when it applies. */
  surchargeCents?: number;
  etaDays?: number;
};

/**
 * SHIPPING_CHARGE (fields-s7.md §7.4): informational only. The bot reads the
 * approved quote from §7.2 (its own poller notifies the customer), so the
 * delivery closes this item STALE as LEGACY_PATH_DELIVERS.
 */
export type ShippingChargeAnswer = DecisionCommon & {
  subtype: 'SHIPPING_CHARGE';
} & (
    | {
        action: 'APPROVE_SHIPPING_CHARGE';
        /** Integer ≥ 0; `0` = free shipping. */
        customerChargeCents: number;
      }
    | { action: 'REJECT_SHIPPING_CHARGE' }
  );

export type TransferReceiptAnswer = DecisionCommon & {
  subtype: 'TRANSFER_RECEIPT';
} & (
    | { action: 'CONFIRM_RECEIPT' }
    | {
        action: 'REJECT_RECEIPT';
        customerReason: string;
        reasonSource: 'STAFF';
        /** Relay as written, with the team prefix. */
        staffText: string;
      }
    | {
        action: 'REJECT_RECEIPT';
        customerReason: string;
        /** No staff wording: compose your own in the customer's register. */
        reasonSource: 'DEFAULT';
      }
  );

export interface ClarificationAnswer {
  kind: 'CLARIFICATION';
  /** The staff text (`staffText`, else `text`), delivered verbatim with the
   *  team prefix. */
  text: string;
  prefix: string | null;
  /** Unit 10: the id to mirror the sent message with (`staffReplyId`).
   *  Absent on items that predate it: delivered with no attribution. */
  replyId?: string;
}

/** Unknown kind/subtype/action: the raw payload plus the fallback text. */
export interface UnrecognizedAnswer {
  kind: 'unrecognized';
  text: string | null;
  prefix: string | null;
  raw: Record<string, unknown>;
}

export type RequestAnsweredPayload =
  | RestockAnswer
  | ExpirationAnswer
  | DeliveryZoneAnswer
  | ShippingChargeAnswer
  | TransferReceiptAnswer
  | ClarificationAnswer
  | UnrecognizedAnswer;

export type StaffCancelReason =
  | 'DUPLICATE'
  | 'NOT_ACTIONABLE'
  | 'CUSTOMER_UNREACHABLE'
  | 'OTHER';

export type RequestCancelledPayload =
  | {
      requestId: string;
      reason: StaffCancelReason;
      cancelledBy: 'STAFF';
      /** Sent verbatim with the team prefix when present. */
      customerNote?: string;
    }
  /** natural-language T19b (backend sale-cancel contract v2 §5.5): the
   *  system closed the request (`SALE_CANCELED`: the pending receipt of a
   *  cancelled sale). Nothing is said to the customer. Any reason text is
   *  accepted so a new system reason never rejects the page. */
  | {
      requestId: string;
      reason: string;
      cancelledBy: 'SYSTEM';
    };

interface FeedItemEnvelope {
  cursor: string;
  deliveryId: string;
  requestId: string;
  conversationRef: string | null;
  notBefore: string | null;
  expiresAt: string | null;
  /** Pending deliveries and recovery items only; absent when no deferral
   *  was reported (`null` on the wire). */
  deferredReason?: DeferredReason;
}

export type RequestAnsweredItem = FeedItemEnvelope & {
  type: 'request.answered';
  payload: RequestAnsweredPayload;
};
export type RequestCancelledItem = FeedItemEnvelope & {
  type: 'request.cancelled';
  payload: RequestCancelledPayload;
};
export interface RequestMergedPayload {
  /** The open request that absorbed this one (B in "merge A into B"). */
  intoRequestId: string;
}
/** Staff merged this request (A) into another one (B); informational only:
 *  the bot sends nothing and ACKs STALE. */
export type RequestMergedItem = FeedItemEnvelope & {
  type: 'request.merged';
  payload: RequestMergedPayload;
};
export interface RequestOverdueNoticePayload {
  requestId: string;
  folio: string | null;
  kind: string | null;
  subtype: string | null;
  /** Which SLA clock ran out (claim or resolve). */
  clock: 'CLAIM' | 'RESOLVE';
  overdueAt: string | null;
  assigned: boolean;
}
/** Backend unit 7c: the SLA sweep first marked the request overdue (once per
 *  request ever). The bot tells the customer once; the request stays open and
 *  the item is never deferred (422 OUTCOME_NOT_ALLOWED). */
export type RequestOverdueNoticeItem = FeedItemEnvelope & {
  type: 'request.overdue_notice';
  payload: RequestOverdueNoticePayload;
};
// ---------------------------------------------------- live conversation

/** Backend unit 11 (contract "Live conversation"). `handoffEpoch` is the
 *  conversation's integer epoch (>= 1); `seq` its message counter. */
export interface ConversationStartedPayload {
  requestId: string;
  handoffEpoch: number;
  /** First word of the attendee's name; `null` when the account has none. */
  staffFirstName: string | null;
  /** Backend estimate (ISO UTC) or `null`; informational, Meta decides. */
  whatsappWindowClosesAt: string | null;
}
/** The claim of a live request committed: mute, session-ack STARTED, then
 *  (after the 200) the greeting. */
export type ConversationStartedItem = FeedItemEnvelope & {
  type: 'conversation.started';
  payload: ConversationStartedPayload;
};

interface StaffMessageCommon {
  requestId: string;
  handoffEpoch: number;
  seq: number;
  /** The backend's message row id: a dedupe key next to `deliveryId`. */
  messageId: string;
}
export type StaffMessagePayload =
  | (StaffMessageCommon & { type: 'TEXT'; text: string })
  | (StaffMessageCommon & {
      type: 'IMAGE' | 'DOCUMENT';
      mediaId: string;
      mimeType: string;
      filename: string;
      /** `null`: send no caption. */
      caption: string | null;
    });
/** One staff message to relay verbatim (never mirrored by the bot). */
export type ConversationStaffMessageItem = FeedItemEnvelope & {
  type: 'conversation.staff_message';
  payload: StaffMessagePayload;
};

export interface TemplateRequestedPayload {
  requestId: string;
  handoffEpoch: number;
  seq: number;
  messageId: string;
  templateName: string;
  /** `xx` or `xx_YY`; `es_MX` when the backend omits it. */
  languageCode: string;
}
/** The attendee pressed "Enviar plantilla"; no variables in v1. */
export type TemplateRequestedItem = FeedItemEnvelope & {
  type: 'template.requested';
  payload: TemplateRequestedPayload;
};

export interface ConversationReassignedPayload {
  requestId: string;
  handoffEpoch: number;
  staffFirstName: string | null;
}
export type ConversationReassignedItem = FeedItemEnvelope & {
  type: 'conversation.reassigned';
  payload: ConversationReassignedPayload;
};

export type ConversationEndReason =
  | 'FINISHED'
  | 'FORCED'
  | 'IDLE_TIMEOUT'
  | 'START_TIMEOUT';
export interface ConversationEndedPayload {
  requestId: string;
  handoffEpoch: number;
  reason: ConversationEndReason;
  farewell: boolean;
  resumeNotice: boolean;
}
export type ConversationEndedItem = FeedItemEnvelope & {
  type: 'conversation.ended';
  payload: ConversationEndedPayload;
};

export type LiveConversationItem =
  | ConversationStartedItem
  | ConversationStaffMessageItem
  | TemplateRequestedItem
  | ConversationReassignedItem
  | ConversationEndedItem;

// ------------------------------------------------ scheduled conversations

/** Backend unit 14 (contract "Scheduled conversations"): about 10 minutes
 *  before `scheduledFor`, only for an open request still waiting. Sent to
 *  the customer only while the 24 h window is open and the chat is not
 *  HUMAN; otherwise ACK STALE (never deferred). `timeZone` (the branch's
 *  IANA zone) and `whatsappWindowClosesAt` (the backend's estimate, Meta
 *  decides) are informational: a missing or malformed one is `null`. */
export interface ScheduledReminderPayload {
  requestId: string;
  scheduledFor: string;
  /** Monotonic per request (>= 1): the reminder is for this version. */
  scheduleVersion: number;
  timeZone: string | null;
  whatsappWindowClosesAt: string | null;
}
export type ScheduledReminderItem = FeedItemEnvelope & {
  type: 'conversation.scheduled_reminder';
  payload: ScheduledReminderPayload;
};

/** Staff changed the time. Same send rules and ACK outcomes as the
 *  reminder. */
export interface ConversationRescheduledPayload {
  requestId: string;
  scheduledFor: string;
  previousScheduledFor: string;
  scheduleVersion: number;
  timeZone: string | null;
  whatsappWindowClosesAt: string | null;
}
export type ConversationRescheduledItem = FeedItemEnvelope & {
  type: 'conversation.rescheduled';
  payload: ConversationRescheduledPayload;
};

export type ScheduledConversationItem =
  | ScheduledReminderItem
  | ConversationRescheduledItem;

// ------------------------------------------------------ sale items (pay in store)

/** Pay in store (backend `feat/pay-in-store-hold`, contract
 *  docs/chatbot-handoff/pay-in-store-hold-bot-contract.md): feed items that
 *  belong to a sale, not to a request. */
export const SALE_PICKUP_TYPES = [
  'sale.pickup_reminder',
  'sale.pickup_expired',
  'sale.pickup_extended',
  'sale.pickup_expired_review',
] as const;
export type SalePickupType = (typeof SALE_PICKUP_TYPES)[number];

/** Sale items carry `requestId: null` and a `saleId`: they belong to a
 *  sale, not to a request. A well-formed `sale.pickup_*` item parses as a
 *  typed `SalePickupItem` (T2); a malformed one or an unknown `sale.*` type
 *  is `unknown` (ACKed STALE), never a rejected page. */
export const isSalePickupType = (type: string): type is SalePickupType =>
  (SALE_PICKUP_TYPES as readonly string[]).includes(type);

interface SaleFeedItemEnvelope {
  cursor: string;
  deliveryId: string;
  /** Always `null`: a sale item belongs to no request. */
  requestId: null;
  saleId: string;
  /** The top-level ref, else the payload one; `null` when neither names a
   *  chat. Carries the customer's phone: never log it unmasked. */
  conversationRef: string | null;
  notBefore: string | null;
  expiresAt: string | null;
  /** Never deferred (not in pending-deliveries). */
  deferredReason?: never;
}

export interface SalePickupHoldPayload {
  saleId: string;
  folio: string | null;
  /** ISO UTC deadline of the hold this item belongs to. */
  holdUntil: string;
  /** The hold version (>= 1); a later change bumps it. */
  holdVersion: number;
  /** odd/tasks/pay-in-store-templates.md S2 (additive): the sale's branch
   *  name, the store text fallback. Absent from older backends (and when
   *  out of contract); `null` when the backend has none. */
  branchName?: string | null;
}

export type SalePickupReminderItem = SaleFeedItemEnvelope & {
  type: 'sale.pickup_reminder';
  payload: SalePickupHoldPayload;
};
export type SalePickupExpiredItem = SaleFeedItemEnvelope & {
  type: 'sale.pickup_expired';
  payload: Omit<SalePickupHoldPayload, 'holdUntil'>;
};
export type SalePickupExtendedItem = SaleFeedItemEnvelope & {
  type: 'sale.pickup_extended';
  payload: SalePickupHoldPayload & {
    /** Templates S2 (additive): the deadline before this change (ISO). */
    previousHoldUntil?: string;
    /** Templates S2 (additive): EXTENDED (later or equal) / SHORTENED. */
    direction?: 'EXTENDED' | 'SHORTENED';
  };
};
/** Templates S2: the hold expired with a partial payment or a pending
 *  receipt and the sale was NOT cancelled (staff closes it). */
export type SalePickupExpiredReviewItem = SaleFeedItemEnvelope & {
  type: 'sale.pickup_expired_review';
  payload: Omit<SalePickupHoldPayload, 'holdUntil'>;
};
/** Pay in store notices (backend T3): reminder, expiry, staff extension,
 *  expiry kept for review. */
export type SalePickupItem =
  | SalePickupReminderItem
  | SalePickupExpiredItem
  | SalePickupExtendedItem
  | SalePickupExpiredReviewItem;

/** True for the typed pay-in-store sale items. */
export const isSalePickupItem = (item: FeedItem): item is SalePickupItem =>
  item.type !== 'unknown' && isSalePickupType(item.type);

/** Audit S25a (odd/tasks/audit-fixes.md; backend contract v0.3, L30): an
 *  unpaid bot order's payment reminder. Same envelope as `sale.pickup_*`
 *  (requestId null, top-level saleId); at most one item per kind per sale;
 *  never deferred (PROVIDER_ACCEPTED, DELIVERY_UNKNOWN or STALE). */
export const SALE_PAYMENT_REMINDER_TYPE = 'sale.payment_reminder';
/** AFTER_ORDER: 3 h after the order (free text, 24 h window only);
 *  BEFORE_DUE: 24 h before `dueAt` (template outside the window). */
export type SalePaymentReminderKind = 'AFTER_ORDER' | 'BEFORE_DUE';

export interface SalePaymentReminderPayload {
  saleId: string;
  /** `null` only when the sale has no folio. */
  folio: string | null;
  totalCents: number;
  /** ISO UTC `Sale.paymentDueAt`; never null. */
  dueAt: string;
  kind: SalePaymentReminderKind;
}

export type SalePaymentReminderItem = SaleFeedItemEnvelope & {
  type: 'sale.payment_reminder';
  payload: SalePaymentReminderPayload;
};

/** True for the typed payment reminder items. */
export const isSalePaymentReminderItem = (
  item: FeedItem,
): item is SalePaymentReminderItem => item.type === SALE_PAYMENT_REMINDER_TYPE;

/** natural-language T19b (backend sale-cancel contract v2 §7.4): staff
 *  cancelled a bot sale from the POS. Same envelope as `sale.pickup_*`
 *  (requestId null, top-level saleId); once per sale; never deferred
 *  (PROVIDER_ACCEPTED, DELIVERY_UNKNOWN or STALE). The other cancel-contract
 *  types (`sale.cancel_*`, `refund.settled`) stay unknown (STALE) until T2/T3. */
export const SALE_CANCELED_BY_STAFF_TYPE = 'sale.canceled_by_staff';

export interface SaleCanceledByStaffPayload {
  saleId: string;
  folio: string | null;
  canceledAt: string | null;
  /** `refund.refundPendingCents` (what the team owes); `null` when the
   *  refund is `null` (nothing paid) or the member is missing. */
  refundPendingCents: number | null;
  /** T19i (contract T4): `refund.storeCreditedCents`, present only when
   *  something went back to the store credit balance (> 0). */
  storeCreditedCents?: number;
}

export type SaleCanceledByStaffItem = SaleFeedItemEnvelope & {
  type: 'sale.canceled_by_staff';
  payload: SaleCanceledByStaffPayload;
};

/** True for the typed staff-cancel sale items. */
export const isSaleCanceledByStaffItem = (
  item: FeedItem,
): item is SaleCanceledByStaffItem => item.type === SALE_CANCELED_BY_STAFF_TYPE;

/**
 * natural-language T19e (backend sale-cancel contract v2 §7.1–§7.3, T2):
 * the team decided a CANCELLATION request (approved → the sale is
 * cancelled; rejected → it goes on with the team's `customerReason`), or it
 * is still waiting after the branch's reminder hours (once per request).
 * Same envelope as `sale.canceled_by_staff`; never deferred.
 */
export const SALE_CANCEL_DECISION_TYPES = [
  'sale.cancel_approved',
  'sale.cancel_rejected',
  'sale.cancel_still_pending',
] as const;
export type SaleCancelDecisionType =
  (typeof SALE_CANCEL_DECISION_TYPES)[number];

export interface SaleCancelDecisionPayload {
  saleId: string;
  folio: string | null;
  /** The CANCELLATION request (`null` when missing). */
  requestId: string | null;
  requestFolio: string | null;
  /** approved: `refund.refundPendingCents`; `null` otherwise / nothing paid. */
  refundPendingCents: number | null;
  /** approved: `refund.deductions` (applied); `[]` otherwise. */
  deductions: RefundDeduction[];
  /** rejected: the team's text for the customer (staff wording, shown
   *  verbatim); `null` otherwise. */
  customerReason: string | null;
  /** T19f approved: `refund.destination.clabeLast4` (BANK_TRANSFER only);
   *  `null` otherwise. The holder and the bank are not kept. */
  clabeLast4: string | null;
  /** T19i (contract T4) approved: `refund.storeCreditedCents`, present only
   *  when something went back to the store credit balance (> 0). */
  storeCreditedCents?: number;
}

export type SaleCancelDecisionItem = SaleFeedItemEnvelope & {
  type: SaleCancelDecisionType;
  payload: SaleCancelDecisionPayload;
};

const isSaleCancelDecisionType = (
  type: string,
): type is SaleCancelDecisionType =>
  (SALE_CANCEL_DECISION_TYPES as readonly string[]).includes(type);

/** True for the typed cancel decision items (T19e). */
export const isSaleCancelDecisionItem = (
  item: FeedItem,
): item is SaleCancelDecisionItem => isSaleCancelDecisionType(item.type);

/**
 * natural-language T19f (backend sale-cancel contract v2 §7.5, T3): the team
 * paid a bot sale's refund in full (once per refund). Same envelope as the
 * other sale items; never deferred. Only what the notice needs is kept: the
 * amount and the masked account's last four digits (no holder, no bank, no
 * reference, no phone).
 */
export const REFUND_SETTLED_TYPE = 'refund.settled';

export interface RefundSettledPayload {
  saleId: string;
  folio: string | null;
  refundId: string | null;
  /** Total refunded (`netCents` final). */
  amountCents: number;
  /** `destination.clabeLast4` when the final destination is a bank
   *  account; `null` otherwise (none, store credit). */
  clabeLast4: string | null;
  /** T19i (contract T4-5): the team moved the refund to the store credit
   *  balance (`method` or final `destination` STORE_CREDIT); present only
   *  when true. */
  toStoreCredit?: true;
  /**
   * natural-language T19j (W3; contract «Adiciones T4.1»): `amountCents` is
   * the whole net, including what returned to the balance; `settlements[]`
   * tell the parts apart. Present only when `settlements` is a non-empty
   * list of valid entries: `bankCents` (BANK_TRANSFER, paid to the account
   * the customer gave), `transferCents` (T19l, L80: generic TRANSFER — money
   * refunded, but not guaranteed to that account), `creditCents`
   * (STORE_CREDIT), `otherCents` (cash, card, …). Absent: the parts are
   * unknown (neutral wording).
   */
  parts?: RefundSettledParts;
}

export interface RefundSettledParts {
  bankCents: number;
  transferCents: number;
  creditCents: number;
  otherCents: number;
}

export type RefundSettledItem = SaleFeedItemEnvelope & {
  type: 'refund.settled';
  payload: RefundSettledPayload;
};

/** True for the typed refund.settled items (T19f). */
export const isRefundSettledItem = (
  item: FeedItem,
): item is RefundSettledItem => item.type === REFUND_SETTLED_TYPE;

/** Restock backorder (backend T2, docs/contracts/restock-backorder-bot-contract.md,
 *  "Feed envelope"): every feed type of the `backorder.` family. Items carry
 *  `requestId: null` and NO `saleId`; the backorder id is inside the payload.
 *  Types the bot does not handle yet (`backorder.future` included) still
 *  parse, so a strict parser never rejects a page and stalls the feed. */
export const BACKORDER_TYPE_PREFIX = 'backorder.';
export const isBackorderType = (type: string): boolean =>
  type.startsWith(BACKORDER_TYPE_PREFIX) &&
  type.length > BACKORDER_TYPE_PREFIX.length;

/** The payload members every backorder item carries, read loosely (a
 *  missing or mistyped one is `null`); every member, those too and the
 *  per-type ones, stays in `raw` so new optional members never break. */
export interface BackorderFeedPayload {
  backorderId: string;
  folio: string | null;
  productName: string | null;
  variantName: string | null;
  quantity: number | null;
  branchName: string | null;
  customerFirstName: string | null;
  version: number | null;
  /** The whole payload as received (type-specific members live here). */
  raw: Record<string, unknown>;
}

export interface BackorderFeedItem {
  type: `backorder.${string}`;
  cursor: string;
  deliveryId: string;
  /** Always `null`: a backorder item belongs to no request. */
  requestId: null;
  /** The customer's mirrored chat, `null` when none or several (then the
   *  customer is resolved through `GET /chatbot-api/backorders/:id`).
   *  Carries the customer's phone: never log it unmasked. */
  conversationRef: string | null;
  notBefore: string | null;
  expiresAt: string | null;
  /** Never deferred: the backend answers 422 to a DEFERRED_* outcome. */
  deferredReason?: never;
  payload: BackorderFeedPayload;
}

/** True for the typed backorder items. */
export const isBackorderItem = (item: FeedItem): item is BackorderFeedItem =>
  item.type !== 'unknown' && isBackorderType(item.type);

/** A type this bot does not know (or a malformed known one): ACK or skip
 *  it by `deliveryId`, never crash. */
export interface UnknownFeedItem {
  type: 'unknown';
  rawType: string;
  cursor: string;
  deliveryId: string;
  raw: Record<string, unknown>;
}

export type FeedItem =
  | RequestAnsweredItem
  | RequestMergedItem
  | RequestCancelledItem
  | RequestOverdueNoticeItem
  | LiveConversationItem
  | ScheduledConversationItem
  | SalePickupItem
  | SalePaymentReminderItem
  | SaleCanceledByStaffItem
  | SaleCancelDecisionItem
  | RefundSettledItem
  | BackorderFeedItem
  | UnknownFeedItem;

export type ReadFeedResult =
  | { kind: 'ok'; items: FeedItem[]; nextCursor: string }
  | { kind: 'CURSOR_EXPIRED' }
  | RateLimitedResult;

// ---------------------------------------------------------------- outcome

export type DeliveryOutcomeInput =
  | {
      outcome: 'PROVIDER_ACCEPTED';
      attemptId: string;
      providerMessageId: string;
      attemptedAt: string;
    }
  | {
      outcome: 'DELIVERY_UNKNOWN';
      attemptId: string;
      attemptedAt: string;
      providerMessageId?: string;
    }
  | {
      outcome: 'DEFERRED_WINDOW_CLOSED';
      attemptId: string;
      attemptedAt: string;
    }
  /** Slice 5c; `422 OUTCOME_NOT_ALLOWED` on `request.cancelled`. */
  | {
      outcome: 'DEFERRED_HUMAN_SESSION';
      attemptId: string;
      attemptedAt: string;
    }
  | { outcome: 'STALE'; attemptId: string; attemptedAt?: string }
  /** Restock backorder S15: terminal, `backorder.*` items only (`422
   *  OUTCOME_NOT_ALLOWED` on any other). `reason` 1-280 characters (e.g.
   *  TEMPLATE_NOT_APPROVED, UNREACHABLE), never a providerMessageId. On
   *  backorder.reserved / reservation_reminder the backend alerts staff. */
  | {
      outcome: 'PROVIDER_REJECTED';
      attemptId: string;
      attemptedAt: string;
      reason: string;
    };

export type DeliveryOutcome = DeliveryOutcomeInput['outcome'];

export interface DeliveryOutcomeAck {
  deliveryId: string;
  outcome: DeliveryOutcome;
  attemptId: string;
  /** `null` for a deferral. */
  ackReceivedAt: string | null;
}

export type RecordDeliveryOutcomeResult =
  | { kind: 'ok'; response: DeliveryOutcomeAck }
  | { kind: 'IDEMPOTENCY_CONFLICT' }
  | { kind: 'OUTCOME_ALREADY_RECORDED' }
  | { kind: 'OUTCOME_NOT_ALLOWED' }
  | { kind: 'NOT_FOUND' }
  | RateLimitedResult
  | ValidationErrorResult;

// ---------------------------------------------------------------- pending

export type PendingDeliveriesFilter =
  | { conversationRef: string; requestId?: never }
  | { requestId: string; conversationRef?: never };

export type PendingDeliveriesResult =
  | { kind: 'ok'; items: FeedItem[] }
  | RateLimitedResult;

// ---------------------------------------------------------------- recovery

export const OPEN_REQUESTS_MAX_LIMIT = 50;

export interface ListOpenRequestsOptions {
  /** Canonical UTC ms; adds requests closed at or after it. */
  updatedSince?: string;
  /** The previous page's `nextPage`. */
  cursor?: string;
  /** 1..50, default 50. */
  limit?: number;
}

export type HumanRequestLifecycleStatus =
  | 'NEW'
  | 'IN_PROGRESS'
  | 'RESOLVED'
  | 'CANCELLED';

/** One request of the 5c recovery route. `conversationRef` carries the
 *  customer's phone: never log it unmasked. */
export interface OpenHumanRequest {
  id: string;
  folio: string | null;
  kind: string;
  subtype: string;
  status: HumanRequestLifecycleStatus;
  conversationRef: string | null;
  legacyId: string | null;
  whatsappWindowClosesAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  /** Latest undelivered feed items of the request (at most 5), oldest first. */
  pendingDeliveries: FeedItem[];
  undeliveredTruncated: boolean;
  /** Feed `after` re-serving the oldest undelivered item when truncated. */
  undeliveredResumeAfter: string | null;
}

export type ListOpenRequestsResult =
  | {
      kind: 'ok';
      items: OpenHumanRequest[];
      /** Tenant feed position when the walk's first page was served. */
      nextCursor: string;
      /** `null` on the last page. */
      nextPage: string | null;
      /** Pay in store: the feed `after` re-serving the branch's oldest sale
       *  item with no terminal outcome (read live on every page, so a later
       *  page may carry a larger one); `null` when every sale item is ACKed
       *  (absent when the backend predates pay in store). */
      saleUndeliveredResumeAfter?: string | null;
    }
  | RateLimitedResult
  | ValidationErrorResult;

// ---------------------------------------------------------------- parsing

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;
const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

/** Lowercase RFC UUID (the outcome contract requires lowercase). */
export const LOWERCASE_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CANONICAL_UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** `YYYY-MM-DDTHH:mm:ss.sssZ` naming a real instant. */
export const isCanonicalUtcMs = (value: unknown): value is string =>
  typeof value === 'string' &&
  CANONICAL_UTC_MS.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString() === value;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const isProviderMessageId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length >= 1 &&
  value.length <= 512 &&
  value.trim() === value &&
  !CONTROL_CHARS.test(value);

const OUTCOME_KEYS: Record<
  DeliveryOutcome,
  { required: string[]; optional: string[] }
> = {
  PROVIDER_ACCEPTED: {
    required: ['attemptId', 'outcome', 'providerMessageId', 'attemptedAt'],
    optional: [],
  },
  DELIVERY_UNKNOWN: {
    required: ['attemptId', 'outcome', 'attemptedAt'],
    optional: ['providerMessageId'],
  },
  DEFERRED_WINDOW_CLOSED: {
    required: ['attemptId', 'outcome', 'attemptedAt'],
    optional: [],
  },
  DEFERRED_HUMAN_SESSION: {
    required: ['attemptId', 'outcome', 'attemptedAt'],
    optional: [],
  },
  STALE: { required: ['attemptId', 'outcome'], optional: ['attemptedAt'] },
  PROVIDER_REJECTED: {
    required: ['attemptId', 'outcome', 'attemptedAt', 'reason'],
    optional: [],
  },
};

export const PROVIDER_REJECTED_REASON_MAX_LENGTH = 280;

/** Exact outcome body for the wire, or null when it breaks the contract. */
export function normalizeDeliveryOutcome(
  input: unknown,
): DeliveryOutcomeInput | null {
  if (!isRecord(input) || typeof input.outcome !== 'string') return null;
  const keys = OUTCOME_KEYS[input.outcome as DeliveryOutcome] as
    | (typeof OUTCOME_KEYS)[DeliveryOutcome]
    | undefined;
  if (keys === undefined) return null;
  const present = Object.keys(input).filter((key) => input[key] !== undefined);
  if (
    !keys.required.every((key) => present.includes(key)) ||
    !present.every(
      (key) => keys.required.includes(key) || keys.optional.includes(key),
    )
  )
    return null;
  if (
    typeof input.attemptId !== 'string' ||
    !LOWERCASE_UUID.test(input.attemptId)
  )
    return null;
  if ('attemptedAt' in input && input.attemptedAt !== undefined)
    if (!isCanonicalUtcMs(input.attemptedAt)) return null;
  if ('providerMessageId' in input && input.providerMessageId !== undefined)
    if (!isProviderMessageId(input.providerMessageId)) return null;
  if (input.outcome === 'PROVIDER_REJECTED') {
    const { reason } = input;
    if (
      typeof reason !== 'string' ||
      reason.length < 1 ||
      reason.length > PROVIDER_REJECTED_REASON_MAX_LENGTH ||
      reason.trim() === ''
    )
      return null;
  }
  const body: Record<string, unknown> = {};
  for (const key of present) body[key] = input[key];
  return body as DeliveryOutcomeInput;
}

export function parseDeliveryOutcomeAck(
  body: unknown,
): DeliveryOutcomeAck | null {
  if (!isRecord(body)) return null;
  const { deliveryId, outcome, attemptId, ackReceivedAt } = body;
  if (
    !isText(deliveryId) ||
    typeof outcome !== 'string' ||
    !(outcome in OUTCOME_KEYS) ||
    !isText(attemptId) ||
    !isNullableString(ackReceivedAt)
  )
    return null;
  return {
    deliveryId,
    outcome: outcome as DeliveryOutcome,
    attemptId,
    ackReceivedAt,
  };
}

const CREATE_OUTCOMES: ReadonlySet<unknown> = new Set([
  'CREATED',
  'REPLAYED',
  'MERGED',
]);

export function parseHumanRequestCreated(
  body: unknown,
): HumanRequestCreated | null {
  if (!isRecord(body)) return null;
  const { id, status, outcome, mergedIntoId, businessHours, legacy } = body;
  // `folio` is tolerated when absent (the 5a summary omits it).
  const folio = body.folio ?? null;
  if (
    !isNullableString(id) ||
    id === '' ||
    !isNullableString(folio) ||
    !isText(status) ||
    !CREATE_OUTCOMES.has(outcome) ||
    !isNullableString(mergedIntoId)
  )
    return null;
  let hours: HumanRequestBusinessHours | null = null;
  if (businessHours !== null) {
    if (
      !isRecord(businessHours) ||
      typeof businessHours.openNow !== 'boolean' ||
      !isNullableString(businessHours.nextOpenAt ?? null)
    )
      return null;
    if (businessHours.timeZone !== undefined && !isText(businessHours.timeZone))
      return null;
    hours = {
      openNow: businessHours.openNow,
      nextOpenAt:
        (businessHours.nextOpenAt as string | null | undefined) ?? null,
      ...(businessHours.timeZone === undefined
        ? {}
        : { timeZone: businessHours.timeZone }),
    };
  }
  if (legacy !== undefined && legacy !== null && !isRecord(legacy)) return null;
  const scheduled = parseScheduledBookingFields(body);
  if (scheduled === null) return null;
  return {
    id,
    folio,
    status,
    outcome: outcome as HumanRequestCreated['outcome'],
    mergedIntoId,
    businessHours: hours,
    ...(isRecord(legacy) ? { legacy } : {}),
    ...(scheduled === undefined ? {} : scheduled),
  };
}

/**
 * SHIPPING_CHARGE create answer (fields-s7.md §7.0): `legacy` must parse as a
 * §7.2 decision. CREATED/REPLAYED with a request carry our own review
 * (bound to `sourceRequestId`, no `mergedIntoId`); MERGED is the existing
 * review's request (`mergedIntoId = id`); a request-less answer (`id: null`)
 * is RESOLVED with the existing review to poll. Null otherwise.
 */
export function parseShippingChargeCreated(
  created: HumanRequestCreated,
  sourceRequestId: string,
): ShippingChargeDecision | null {
  const decision = normalizeShippingChargeDecision(created.legacy);
  if (decision === null) return null;
  if (created.id === null)
    return created.status === 'RESOLVED' &&
      created.folio === null &&
      created.mergedIntoId === null &&
      created.outcome !== 'MERGED'
      ? decision
      : null;
  if (created.outcome === 'MERGED')
    return created.mergedIntoId === created.id ? decision : null;
  return created.mergedIntoId === null &&
    decision.sourceRequestId.toLowerCase() === sourceRequestId.toLowerCase()
    ? decision
    : null;
}

export function parseHumanRequestCancelled(
  body: unknown,
): HumanRequestCancelled | null {
  if (!isRecord(body)) return null;
  const { id, status, reason, cancelledAt } = body;
  if (
    !isText(id) ||
    status !== 'CANCELLED' ||
    !isText(reason) ||
    !isText(cancelledAt)
  )
    return null;
  return { id, status, reason, cancelledAt };
}

const ZONE_TYPES: ReadonlySet<unknown> = new Set([
  'FREE',
  'SURCHARGE',
  'CARRIER_ONLY',
  'DENIED',
]);
const KNOWN_ACTIONS: Record<string, readonly string[]> = {
  RESTOCK: ['PROVIDE_RESTOCK_ESTIMATE', 'REPORT_RESTOCK_ESTIMATE_UNAVAILABLE'],
  EXPIRATION: ['PROVIDE_EXPIRATION_TEXT', 'REPORT_EXPIRATION_UNAVAILABLE'],
  DELIVERY_ZONE: ['APPROVE_DELIVERY_ZONE', 'REJECT_DELIVERY_ZONE'],
  SHIPPING_CHARGE: ['APPROVE_SHIPPING_CHARGE', 'REJECT_SHIPPING_CHARGE'],
  TRANSFER_RECEIPT: ['CONFIRM_RECEIPT', 'REJECT_RECEIPT'],
};

const REPLY_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isReplyId = (value: unknown): value is string =>
  typeof value === 'string' && REPLY_ID.test(value);

/** `undefined` = malformed (rejects the page). */
function parseShippingChargeAnswer(
  p: Record<string, unknown>,
  prefix: string | null,
): RequestAnsweredPayload | undefined {
  const legacyId = p.legacyId ?? null;
  if (!isNullableString(legacyId) || !isText(p.text)) return undefined;
  const common = { kind: 'DECISION' as const, legacyId, text: p.text, prefix };
  if (p.action === 'REJECT_SHIPPING_CHARGE')
    return { ...common, subtype: 'SHIPPING_CHARGE', action: p.action };
  if (p.action === 'APPROVE_SHIPPING_CHARGE' && isCount(p.customerChargeCents))
    return {
      ...common,
      subtype: 'SHIPPING_CHARGE',
      action: p.action,
      customerChargeCents: p.customerChargeCents,
    };
  return undefined;
}

function parseAnswered(
  p: Record<string, unknown>,
): RequestAnsweredPayload | undefined {
  const prefix = p.prefix ?? null;
  if (!isNullableString(prefix)) return undefined;
  const unrecognized = (): RequestAnsweredPayload | undefined =>
    p.text === undefined || isNullableString(p.text)
      ? {
          kind: 'unrecognized',
          text: p.text ?? null,
          prefix,
          raw: p,
        }
      : undefined;

  if (p.kind === 'CLARIFICATION') {
    // Contract: relay `staffText` as written; `text` (same string) is the
    // fallback. A malformed `replyId` only loses the attribution: it must
    // never reject the page and block the feed.
    const staff = isText(p.staffText) ? p.staffText : p.text;
    if (!isText(staff)) return undefined;
    const replyId = isReplyId(p.replyId) ? p.replyId : undefined;
    return {
      kind: 'CLARIFICATION',
      text: staff,
      prefix,
      ...(replyId === undefined ? {} : { replyId }),
    };
  }
  if (
    p.kind !== 'DECISION' ||
    typeof p.subtype !== 'string' ||
    typeof p.action !== 'string' ||
    !KNOWN_ACTIONS[p.subtype]?.includes(p.action)
  )
    return unrecognized();

  // SHIPPING_CHARGE items are informational: the bot reads the decision by
  // GET /chatbot-api/human-decisions/:id. A malformed one is tolerated as
  // unrecognized so it can never reject the page and block the feed.
  if (p.subtype === 'SHIPPING_CHARGE') {
    const answer = parseShippingChargeAnswer(p, prefix);
    return (
      answer ?? {
        kind: 'unrecognized',
        text: isText(p.text) ? p.text : null,
        prefix,
        raw: p,
      }
    );
  }

  const legacyId = p.legacyId ?? null;
  if (!isNullableString(legacyId) || !isText(p.text)) return undefined;
  const common = { kind: 'DECISION' as const, legacyId, text: p.text, prefix };

  switch (p.action) {
    case 'PROVIDE_RESTOCK_ESTIMATE':
      if (
        !isText(p.productName) ||
        !isCount(p.restockDays) ||
        p.restockDays < 1
      )
        return undefined;
      return {
        ...common,
        subtype: 'RESTOCK',
        action: p.action,
        productName: p.productName,
        restockDays: p.restockDays,
      };
    case 'REPORT_RESTOCK_ESTIMATE_UNAVAILABLE':
      if (!isText(p.productName)) return undefined;
      return {
        ...common,
        subtype: 'RESTOCK',
        action: p.action,
        productName: p.productName,
      };
    case 'PROVIDE_EXPIRATION_TEXT':
      if (
        !isText(p.productName) ||
        !isText(p.expirationText) ||
        !isText(p.staffText)
      )
        return undefined;
      return {
        ...common,
        subtype: 'EXPIRATION',
        action: p.action,
        productName: p.productName,
        expirationText: p.expirationText,
        staffText: p.staffText,
      };
    case 'REPORT_EXPIRATION_UNAVAILABLE':
      if (!isText(p.productName)) return undefined;
      return {
        ...common,
        subtype: 'EXPIRATION',
        action: p.action,
        productName: p.productName,
      };
    case 'APPROVE_DELIVERY_ZONE':
    case 'REJECT_DELIVERY_ZONE': {
      const surcharge = p.surchargeCents ?? undefined;
      const eta = p.etaDays ?? undefined;
      if (
        !isText(p.zipCode) ||
        !ZONE_TYPES.has(p.zoneType) ||
        (surcharge !== undefined && !isCount(surcharge)) ||
        (eta !== undefined && !isCount(eta))
      )
        return undefined;
      return {
        ...common,
        subtype: 'DELIVERY_ZONE',
        action: p.action,
        zipCode: p.zipCode,
        zoneType: p.zoneType as DeliveryZoneType,
        ...(surcharge === undefined ? {} : { surchargeCents: surcharge }),
        ...(eta === undefined ? {} : { etaDays: eta }),
      };
    }
    case 'CONFIRM_RECEIPT':
      return { ...common, subtype: 'TRANSFER_RECEIPT', action: p.action };
    case 'REJECT_RECEIPT': {
      if (!isText(p.customerReason)) return undefined;
      const base = {
        ...common,
        subtype: 'TRANSFER_RECEIPT' as const,
        action: 'REJECT_RECEIPT' as const,
        customerReason: p.customerReason,
      };
      if (p.reasonSource === 'STAFF')
        return isText(p.staffText)
          ? { ...base, reasonSource: 'STAFF', staffText: p.staffText }
          : undefined;
      if (p.reasonSource === 'DEFAULT')
        return p.staffText === undefined || p.staffText === null
          ? { ...base, reasonSource: 'DEFAULT' }
          : undefined;
      return undefined;
    }
    default:
      return unrecognized();
  }
}

const CANCEL_REASONS: ReadonlySet<unknown> = new Set([
  'DUPLICATE',
  'NOT_ACTIONABLE',
  'CUSTOMER_UNREACHABLE',
  'OTHER',
]);

function parseCancelled(
  p: Record<string, unknown>,
): RequestCancelledPayload | undefined {
  // T19b: a system close (e.g. SALE_CANCELED) used to fail this parser and
  // reject the whole feed page.
  if (p.cancelledBy === 'SYSTEM')
    return isText(p.requestId) && isText(p.reason)
      ? { requestId: p.requestId, reason: p.reason, cancelledBy: 'SYSTEM' }
      : undefined;
  const note = p.customerNote ?? undefined;
  if (
    !isText(p.requestId) ||
    !CANCEL_REASONS.has(p.reason) ||
    p.cancelledBy !== 'STAFF' ||
    (note !== undefined && typeof note !== 'string')
  )
    return undefined;
  return {
    requestId: p.requestId,
    reason: p.reason as StaffCancelReason,
    cancelledBy: 'STAFF',
    ...(note === undefined ? {} : { customerNote: note }),
  };
}

const DEFERRED_REASONS: ReadonlySet<unknown> = new Set([
  'HUMAN_SESSION',
  'WINDOW_CLOSED',
]);

/** One feed / pending-deliveries item; null when malformed. */
export function parseFeedItem(item: unknown): FeedItem | null {
  if (
    !isRecord(item) ||
    !isText(item.cursor) ||
    !isText(item.deliveryId) ||
    !isText(item.type)
  )
    return null;
  // Informational and its backend shape is not final: a malformed one is
  // ACKed STALE as unknown rather than rejecting the whole page.
  if (item.type === 'request.merged')
    return (
      parseMerged(item, item.cursor, item.deliveryId) ?? {
        type: 'unknown',
        rawType: item.type,
        cursor: item.cursor,
        deliveryId: item.deliveryId,
        raw: item,
      }
    );
  // Informational too: a malformed one is ACKed STALE as unknown.
  if (item.type === 'request.overdue_notice')
    return (
      parseOverdueNotice(item, item.cursor, item.deliveryId) ?? {
        type: 'unknown',
        rawType: item.type,
        cursor: item.cursor,
        deliveryId: item.deliveryId,
        raw: item,
      }
    );
  // Unit 11: a malformed live item is ACKed STALE as unknown rather than
  // rejecting the page (a rejected page would block the whole feed).
  if (LIVE_TYPES.has(item.type))
    return (
      parseLiveItem(item, item.cursor, item.deliveryId) ?? {
        type: 'unknown',
        rawType: item.type,
        cursor: item.cursor,
        deliveryId: item.deliveryId,
        raw: item,
      }
    );
  // Unit 14: a malformed scheduled item is ACKed STALE as unknown too.
  if (SCHEDULE_TYPES.has(item.type))
    return (
      parseScheduleItem(item, item.cursor, item.deliveryId) ?? {
        type: 'unknown',
        rawType: item.type,
        cursor: item.cursor,
        deliveryId: item.deliveryId,
        raw: item,
      }
    );
  // Pay in store: a malformed sale item is ACKed STALE as unknown too.
  if (isSalePickupType(item.type))
    return (
      parseSalePickupItem(item, item.cursor, item.deliveryId) ?? {
        type: 'unknown',
        rawType: item.type,
        cursor: item.cursor,
        deliveryId: item.deliveryId,
        raw: item,
      }
    );
  // Audit S25a: a malformed payment reminder is ACKed STALE as unknown too.
  if (item.type === SALE_PAYMENT_REMINDER_TYPE)
    return (
      parseSalePaymentReminderItem(item, item.cursor, item.deliveryId) ?? {
        type: 'unknown',
        rawType: item.type,
        cursor: item.cursor,
        deliveryId: item.deliveryId,
        raw: item,
      }
    );
  // T19b: a malformed staff-cancel item is ACKed STALE as unknown too.
  if (item.type === SALE_CANCELED_BY_STAFF_TYPE)
    return (
      parseSaleCanceledByStaffItem(item, item.cursor, item.deliveryId) ?? {
        type: 'unknown',
        rawType: item.type,
        cursor: item.cursor,
        deliveryId: item.deliveryId,
        raw: item,
      }
    );
  // T19e: a malformed cancel decision item is ACKed STALE as unknown too.
  if (isSaleCancelDecisionType(item.type))
    return (
      parseSaleCancelDecisionItem(item, item.cursor, item.deliveryId) ?? {
        type: 'unknown',
        rawType: item.type,
        cursor: item.cursor,
        deliveryId: item.deliveryId,
        raw: item,
      }
    );
  // T19f: a malformed refund.settled is ACKed STALE as unknown too.
  if (item.type === REFUND_SETTLED_TYPE)
    return (
      parseRefundSettledItem(item, item.cursor, item.deliveryId) ?? {
        type: 'unknown',
        rawType: item.type,
        cursor: item.cursor,
        deliveryId: item.deliveryId,
        raw: item,
      }
    );
  // Restock backorder: a malformed backorder item is ACKed STALE as unknown
  // too; an unknown future backorder.* type still parses as a typed item.
  if (isBackorderType(item.type))
    return (
      parseBackorderItem(item, item.cursor, item.deliveryId) ?? {
        type: 'unknown',
        rawType: item.type,
        cursor: item.cursor,
        deliveryId: item.deliveryId,
        raw: item,
      }
    );
  // Every other type, an unknown sale.* included, is unknown: ACKed STALE,
  // never a rejected page. Only request.answered / request.cancelled below
  // require a requestId.
  if (item.type !== 'request.answered' && item.type !== 'request.cancelled')
    return {
      type: 'unknown',
      rawType: item.type,
      cursor: item.cursor,
      deliveryId: item.deliveryId,
      raw: item,
    };
  const { deferredReason } = item;
  if (
    !isText(item.requestId) ||
    !isNullableString(item.conversationRef) ||
    !isNullableString(item.notBefore) ||
    !isNullableString(item.expiresAt) ||
    !isRecord(item.payload) ||
    (deferredReason !== undefined &&
      deferredReason !== null &&
      !DEFERRED_REASONS.has(deferredReason))
  )
    return null;
  const envelope: FeedItemEnvelope = {
    cursor: item.cursor,
    deliveryId: item.deliveryId,
    requestId: item.requestId,
    conversationRef: item.conversationRef,
    notBefore: item.notBefore,
    expiresAt: item.expiresAt,
    ...(deferredReason === undefined || deferredReason === null
      ? {}
      : { deferredReason: deferredReason as DeferredReason }),
  };
  if (item.type === 'request.answered') {
    const payload = parseAnswered(item.payload);
    return payload === undefined
      ? null
      : { ...envelope, type: 'request.answered', payload };
  }
  const payload = parseCancelled(item.payload);
  return payload === undefined
    ? null
    : { ...envelope, type: 'request.cancelled', payload };
}

/** `request.merged` (backend slice 4b): tolerant of the envelope fields the
 *  informational item may omit; `requestId` and `intoRequestId` may arrive in
 *  the payload or at the top level until the backend shape is final (top-level
 *  `requestId` wins; `intoRequestId` is the first valid text of payload, then
 *  top level). */
function parseMerged(
  item: Record<string, unknown>,
  cursor: string,
  deliveryId: string,
): RequestMergedItem | null {
  const optional = (value: unknown): value is string | null | undefined =>
    value === undefined || isNullableString(value);
  if (
    !optional(item.conversationRef) ||
    !optional(item.notBefore) ||
    !optional(item.expiresAt) ||
    (item.payload !== undefined && !isRecord(item.payload))
  )
    return null;
  const payload = isRecord(item.payload) ? item.payload : {};
  const requestId = [item.requestId, payload.requestId].find(isText);
  const intoRequestId = [payload.intoRequestId, item.intoRequestId].find(
    isText,
  );
  if (requestId === undefined || intoRequestId === undefined) return null;
  return {
    cursor,
    deliveryId,
    requestId,
    conversationRef: item.conversationRef ?? null,
    notBefore: item.notBefore ?? null,
    expiresAt: item.expiresAt ?? null,
    type: 'request.merged',
    payload: { intoRequestId },
  };
}

/** `request.overdue_notice` (backend unit 7c): needs the envelope
 *  `requestId` and a payload with a known `clock`; every other field is
 *  tolerated (the bot only needs the request and its conversation). */
function parseOverdueNotice(
  item: Record<string, unknown>,
  cursor: string,
  deliveryId: string,
): RequestOverdueNoticeItem | null {
  const optional = (value: unknown): value is string | null | undefined =>
    value === undefined || isNullableString(value);
  const { payload } = item;
  if (
    !isText(item.requestId) ||
    !optional(item.conversationRef) ||
    !optional(item.notBefore) ||
    !optional(item.expiresAt) ||
    !isRecord(payload) ||
    (payload.clock !== 'CLAIM' && payload.clock !== 'RESOLVE')
  )
    return null;
  const text = (value: unknown): string | null =>
    typeof value === 'string' ? value : null;
  const { deferredReason } = item;
  return {
    cursor,
    deliveryId,
    requestId: item.requestId,
    conversationRef: item.conversationRef ?? null,
    notBefore: item.notBefore ?? null,
    expiresAt: item.expiresAt ?? null,
    ...(typeof deferredReason === 'string' &&
    DEFERRED_REASONS.has(deferredReason)
      ? { deferredReason: deferredReason as DeferredReason }
      : {}),
    type: 'request.overdue_notice',
    payload: {
      requestId: item.requestId,
      folio: text(payload.folio),
      kind: text(payload.kind),
      subtype: text(payload.subtype),
      clock: payload.clock,
      overdueAt: text(payload.overdueAt),
      assigned: payload.assigned === true,
    },
  };
}

const LIVE_TYPES: ReadonlySet<string> = new Set([
  'conversation.started',
  'conversation.staff_message',
  'template.requested',
  'conversation.reassigned',
  'conversation.ended',
]);
const END_REASONS: ReadonlySet<unknown> = new Set([
  'FINISHED',
  'FORCED',
  'IDLE_TIMEOUT',
  'START_TIMEOUT',
]);
/** True for the five typed unit 11 items (`conversation.*`,
 *  `template.requested`). */
export const isLiveConversationItem = (
  item: FeedItem,
): item is LiveConversationItem =>
  item.type !== 'unknown' && LIVE_TYPES.has(item.type);
/** Contract: staff text is 1 to 4096 characters. */
export const STAFF_TEXT_MAX_LENGTH = 4096;
const DEFAULT_TEMPLATE_LANGUAGE = 'es_MX';
const LANGUAGE_CODE = /^[a-z]{2}(_[A-Z]{2})?$/;
const isEpoch = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;

/** `null` when the key is not a string; an empty name is no name. */
const nameOrNull = (value: unknown): string | null | undefined =>
  value === undefined || value === null || value === ''
    ? null
    : typeof value === 'string'
      ? value
      : undefined;

function parseLiveItem(
  item: Record<string, unknown>,
  cursor: string,
  deliveryId: string,
): LiveConversationItem | null {
  const optional = (value: unknown): value is string | null | undefined =>
    value === undefined || isNullableString(value);
  const { payload, deferredReason } = item;
  if (
    !optional(item.conversationRef) ||
    !optional(item.notBefore) ||
    !optional(item.expiresAt) ||
    !isRecord(payload) ||
    (deferredReason !== undefined &&
      deferredReason !== null &&
      !DEFERRED_REASONS.has(deferredReason))
  )
    return null;
  // The envelope and the payload name the same request.
  const requestId = [item.requestId, payload.requestId].find(isText);
  if (
    requestId === undefined ||
    (item.requestId !== undefined && item.requestId !== requestId) ||
    (payload.requestId !== undefined && payload.requestId !== requestId) ||
    !isEpoch(payload.handoffEpoch)
  )
    return null;
  const handoffEpoch = payload.handoffEpoch;
  const envelope: FeedItemEnvelope = {
    cursor,
    deliveryId,
    requestId,
    conversationRef: item.conversationRef ?? null,
    notBefore: item.notBefore ?? null,
    expiresAt: item.expiresAt ?? null,
    ...(typeof deferredReason === 'string'
      ? { deferredReason: deferredReason as DeferredReason }
      : {}),
  };

  switch (item.type) {
    case 'conversation.started': {
      const staffFirstName = nameOrNull(payload.staffFirstName);
      if (staffFirstName === undefined) return null;
      return {
        ...envelope,
        type: 'conversation.started',
        payload: {
          requestId,
          handoffEpoch,
          staffFirstName,
          // Informational only: a malformed estimate never costs the item.
          whatsappWindowClosesAt: isText(payload.whatsappWindowClosesAt)
            ? payload.whatsappWindowClosesAt
            : null,
        },
      };
    }
    case 'conversation.reassigned': {
      const staffFirstName = nameOrNull(payload.staffFirstName);
      if (staffFirstName === undefined) return null;
      return {
        ...envelope,
        type: 'conversation.reassigned',
        payload: { requestId, handoffEpoch, staffFirstName },
      };
    }
    case 'conversation.ended':
      if (
        !END_REASONS.has(payload.reason) ||
        typeof payload.farewell !== 'boolean' ||
        typeof payload.resumeNotice !== 'boolean'
      )
        return null;
      return {
        ...envelope,
        type: 'conversation.ended',
        payload: {
          requestId,
          handoffEpoch,
          reason: payload.reason as ConversationEndReason,
          farewell: payload.farewell,
          resumeNotice: payload.resumeNotice,
        },
      };
    case 'conversation.staff_message': {
      if (!isCount(payload.seq) || !isText(payload.messageId)) return null;
      const common = {
        requestId,
        handoffEpoch,
        seq: payload.seq,
        messageId: payload.messageId,
      };
      if (payload.type === 'TEXT') {
        // Verbatim: never trimmed or rewritten.
        if (
          !isText(payload.text) ||
          payload.text.length > STAFF_TEXT_MAX_LENGTH
        )
          return null;
        return {
          ...envelope,
          type: 'conversation.staff_message',
          payload: { ...common, type: 'TEXT', text: payload.text },
        };
      }
      if (payload.type !== 'IMAGE' && payload.type !== 'DOCUMENT') return null;
      const caption = payload.caption ?? null;
      if (
        !isText(payload.mediaId) ||
        !isText(payload.mimeType) ||
        !isText(payload.filename) ||
        !isNullableString(caption)
      )
        return null;
      return {
        ...envelope,
        type: 'conversation.staff_message',
        payload: {
          ...common,
          type: payload.type,
          mediaId: payload.mediaId,
          mimeType: payload.mimeType,
          filename: payload.filename,
          caption,
        },
      };
    }
    case 'template.requested': {
      const languageCode = payload.languageCode ?? DEFAULT_TEMPLATE_LANGUAGE;
      if (
        !isCount(payload.seq) ||
        !isText(payload.messageId) ||
        !isText(payload.templateName) ||
        typeof languageCode !== 'string' ||
        !LANGUAGE_CODE.test(languageCode)
      )
        return null;
      return {
        ...envelope,
        type: 'template.requested',
        payload: {
          requestId,
          handoffEpoch,
          seq: payload.seq,
          messageId: payload.messageId,
          templateName: payload.templateName,
          languageCode,
        },
      };
    }
    default:
      return null;
  }
}

const SCHEDULE_TYPES: ReadonlySet<string> = new Set([
  'conversation.scheduled_reminder',
  'conversation.rescheduled',
]);
/** True for the two typed unit 14 items. */
export const isScheduledConversationItem = (
  item: FeedItem,
): item is ScheduledConversationItem =>
  item.type !== 'unknown' && SCHEDULE_TYPES.has(item.type);

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const isInstantText = (value: unknown): value is string =>
  typeof value === 'string' &&
  ISO_INSTANT.test(value) &&
  !Number.isNaN(Date.parse(value));
const isScheduleVersion = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;
/** An IANA zone this runtime can format with; anything else is no zone. */
const zoneOrNull = (value: unknown): string | null => {
  if (!isText(value)) return null;
  try {
    new Intl.DateTimeFormat('es-MX', { timeZone: value });
    return value;
  } catch {
    return null;
  }
};

/** `conversation.scheduled_reminder` / `conversation.rescheduled` (unit 14):
 *  needs the request, `scheduledFor` and `scheduleVersion` (and
 *  `previousScheduledFor` for a reschedule); the zone and the window estimate
 *  are informational. Null (→ unknown) when malformed. */
function parseScheduleItem(
  item: Record<string, unknown>,
  cursor: string,
  deliveryId: string,
): ScheduledConversationItem | null {
  const optional = (value: unknown): value is string | null | undefined =>
    value === undefined || isNullableString(value);
  const { payload } = item;
  if (
    !optional(item.conversationRef) ||
    !optional(item.notBefore) ||
    !optional(item.expiresAt) ||
    !isRecord(payload)
  )
    return null;
  // The envelope and the payload name the same request.
  const requestId = [item.requestId, payload.requestId].find(isText);
  if (
    requestId === undefined ||
    (item.requestId !== undefined && item.requestId !== requestId) ||
    (payload.requestId !== undefined && payload.requestId !== requestId) ||
    !isInstantText(payload.scheduledFor) ||
    !isScheduleVersion(payload.scheduleVersion)
  )
    return null;
  const envelope: FeedItemEnvelope = {
    cursor,
    deliveryId,
    requestId,
    conversationRef: item.conversationRef ?? null,
    notBefore: item.notBefore ?? null,
    expiresAt: item.expiresAt ?? null,
  };
  const common = {
    requestId,
    scheduledFor: payload.scheduledFor,
    scheduleVersion: payload.scheduleVersion,
    timeZone: zoneOrNull(payload.timeZone),
    whatsappWindowClosesAt: isInstantText(payload.whatsappWindowClosesAt)
      ? payload.whatsappWindowClosesAt
      : null,
  };
  if (item.type === 'conversation.scheduled_reminder')
    return {
      ...envelope,
      type: 'conversation.scheduled_reminder',
      payload: common,
    };
  if (item.type !== 'conversation.rescheduled') return null;
  if (!isInstantText(payload.previousScheduledFor)) return null;
  return {
    ...envelope,
    type: 'conversation.rescheduled',
    payload: { ...common, previousScheduledFor: payload.previousScheduledFor },
  };
}

/** `sale.pickup_reminder` / `_expired` / `_extended` / `_expired_review`
 *  (pay in store): needs `requestId` null (or absent), the envelope
 *  `saleId` (a payload copy must agree), a nullable folio, `holdVersion`
 *  >= 1 and, except for the two expiries, an ISO `holdUntil`. Null (→
 *  unknown) when malformed. The additive fields of the templates change
 *  (`branchName`, `previousHoldUntil`, `direction`) are optional: absent or
 *  out of contract → left out, never a lost item. */
function parseSalePickupItem(
  item: Record<string, unknown>,
  cursor: string,
  deliveryId: string,
): SalePickupItem | null {
  const optional = (value: unknown): value is string | null | undefined =>
    value === undefined || isNullableString(value);
  const { payload } = item;
  if (
    (item.requestId !== undefined && item.requestId !== null) ||
    !optional(item.conversationRef) ||
    !optional(item.notBefore) ||
    !optional(item.expiresAt) ||
    !isRecord(payload) ||
    !optional(payload.conversationRef)
  )
    return null;
  // The envelope always names the sale; the payload copy must agree.
  const saleId = item.saleId;
  if (
    !isText(saleId) ||
    (payload.saleId !== undefined && payload.saleId !== saleId) ||
    !(payload.folio === undefined || isNullableString(payload.folio)) ||
    !isScheduleVersion(payload.holdVersion)
  )
    return null;
  const envelope: SaleFeedItemEnvelope = {
    cursor,
    deliveryId,
    requestId: null,
    saleId,
    conversationRef:
      [item.conversationRef, payload.conversationRef].find(isText) ?? null,
    notBefore: item.notBefore ?? null,
    expiresAt: item.expiresAt ?? null,
  };
  const common = {
    saleId,
    folio: isText(payload.folio) ? payload.folio : null,
    holdVersion: payload.holdVersion,
    ...(isNullableString(payload.branchName)
      ? { branchName: payload.branchName }
      : {}),
  };
  if (item.type === 'sale.pickup_expired')
    return { ...envelope, type: 'sale.pickup_expired', payload: common };
  if (item.type === 'sale.pickup_expired_review')
    return { ...envelope, type: 'sale.pickup_expired_review', payload: common };
  if (!isInstantText(payload.holdUntil)) return null;
  const withDeadline = { ...common, holdUntil: payload.holdUntil };
  if (item.type === 'sale.pickup_reminder')
    return { ...envelope, type: 'sale.pickup_reminder', payload: withDeadline };
  if (item.type === 'sale.pickup_extended')
    return {
      ...envelope,
      type: 'sale.pickup_extended',
      payload: {
        ...withDeadline,
        ...(isInstantText(payload.previousHoldUntil)
          ? { previousHoldUntil: payload.previousHoldUntil }
          : {}),
        ...(payload.direction === 'EXTENDED' ||
        payload.direction === 'SHORTENED'
          ? { direction: payload.direction }
          : {}),
      },
    };
  return null;
}

/** `sale.payment_reminder` (audit S25a): the `sale.pickup_*` envelope rules
 *  (requestId null or absent, envelope saleId, a payload copy must agree),
 *  a nullable folio, a non-negative integer `totalCents`, an ISO `dueAt`
 *  (never null) and a known `kind`. Null (→ unknown) when malformed. */
function parseSalePaymentReminderItem(
  item: Record<string, unknown>,
  cursor: string,
  deliveryId: string,
): SalePaymentReminderItem | null {
  const optional = (value: unknown): value is string | null | undefined =>
    value === undefined || isNullableString(value);
  const { payload } = item;
  if (
    (item.requestId !== undefined && item.requestId !== null) ||
    !optional(item.conversationRef) ||
    !optional(item.notBefore) ||
    !optional(item.expiresAt) ||
    !isRecord(payload) ||
    !optional(payload.conversationRef)
  )
    return null;
  const saleId = item.saleId;
  if (
    !isText(saleId) ||
    (payload.saleId !== undefined && payload.saleId !== saleId) ||
    !(payload.folio === undefined || isNullableString(payload.folio)) ||
    !isCount(payload.totalCents) ||
    !isInstantText(payload.dueAt) ||
    (payload.kind !== 'AFTER_ORDER' && payload.kind !== 'BEFORE_DUE')
  )
    return null;
  return {
    type: 'sale.payment_reminder',
    cursor,
    deliveryId,
    requestId: null,
    saleId,
    conversationRef:
      [item.conversationRef, payload.conversationRef].find(isText) ?? null,
    notBefore: item.notBefore ?? null,
    expiresAt: item.expiresAt ?? null,
    payload: {
      saleId,
      folio: isText(payload.folio) ? payload.folio : null,
      totalCents: payload.totalCents,
      dueAt: payload.dueAt,
      kind: payload.kind,
    },
  };
}

/** `backorder.*` (restock backorder T2): needs `requestId` null (or absent),
 *  a record payload naming its `backorderId`, and nullable envelope fields.
 *  The common payload members are read loosely (wrong type → `null`) and the
 *  whole payload is kept in `raw`, so a new optional member or an unknown
 *  future type never breaks the page. Null (→ unknown) when malformed. */
function parseBackorderItem(
  item: Record<string, unknown>,
  cursor: string,
  deliveryId: string,
): BackorderFeedItem | null {
  const optional = (value: unknown): value is string | null | undefined =>
    value === undefined || isNullableString(value);
  const { payload } = item;
  if (
    (item.requestId !== undefined && item.requestId !== null) ||
    !optional(item.conversationRef) ||
    !optional(item.notBefore) ||
    !optional(item.expiresAt) ||
    !isRecord(payload) ||
    !isText(payload.backorderId)
  )
    return null;
  const text = (value: unknown): string | null =>
    isText(value) ? value : null;
  return {
    type: item.type as `backorder.${string}`,
    cursor,
    deliveryId,
    requestId: null,
    conversationRef: text(item.conversationRef),
    notBefore: item.notBefore ?? null,
    expiresAt: item.expiresAt ?? null,
    payload: {
      backorderId: payload.backorderId,
      folio: text(payload.folio),
      productName: text(payload.productName),
      variantName: text(payload.variantName),
      quantity: isCount(payload.quantity) ? payload.quantity : null,
      branchName: text(payload.branchName),
      customerFirstName: text(payload.customerFirstName),
      version: isCount(payload.version) ? payload.version : null,
      raw: payload,
    },
  };
}

/** `sale.canceled_by_staff` (T19b): the `sale.pickup_*` envelope rules
 *  (requestId null or absent, envelope saleId, a payload copy must agree), a
 *  nullable folio; `refund` is an object or null (its `refundPendingCents`
 *  read loosely). Null (→ unknown) when malformed. The phone, the name and
 *  the masked destination are not kept. */
function parseSaleCanceledByStaffItem(
  item: Record<string, unknown>,
  cursor: string,
  deliveryId: string,
): SaleCanceledByStaffItem | null {
  const optional = (value: unknown): value is string | null | undefined =>
    value === undefined || isNullableString(value);
  const { payload } = item;
  if (
    (item.requestId !== undefined && item.requestId !== null) ||
    !optional(item.conversationRef) ||
    !optional(item.notBefore) ||
    !optional(item.expiresAt) ||
    !isRecord(payload) ||
    !optional(payload.conversationRef)
  )
    return null;
  const saleId = item.saleId;
  if (
    !isText(saleId) ||
    (payload.saleId !== undefined && payload.saleId !== saleId) ||
    !(payload.folio === undefined || isNullableString(payload.folio)) ||
    !(
      payload.refund === undefined ||
      payload.refund === null ||
      isRecord(payload.refund)
    )
  )
    return null;
  const refund = isRecord(payload.refund) ? payload.refund : null;
  return {
    type: 'sale.canceled_by_staff',
    cursor,
    deliveryId,
    requestId: null,
    saleId,
    conversationRef:
      [item.conversationRef, payload.conversationRef].find(isText) ?? null,
    notBefore: item.notBefore ?? null,
    expiresAt: item.expiresAt ?? null,
    payload: {
      saleId,
      folio: isText(payload.folio) ? payload.folio : null,
      canceledAt: isInstantText(payload.canceledAt) ? payload.canceledAt : null,
      refundPendingCents:
        refund !== null && isCount(refund.refundPendingCents)
          ? refund.refundPendingCents
          : null,
      ...storeCredited(refund),
    },
  };
}

/** T19i: `{storeCreditedCents}` when the refund returned something to the
 *  store credit balance; `{}` otherwise (older payloads unchanged). */
const storeCredited = (
  refund: Record<string, unknown> | null,
): { storeCreditedCents?: number } =>
  refund !== null &&
  isCount(refund.storeCreditedCents) &&
  refund.storeCreditedCents > 0
    ? { storeCreditedCents: refund.storeCreditedCents }
    : {};

/** `sale.cancel_*` (T19e): the `sale.canceled_by_staff` envelope rules; a
 *  nullable folio, request id/folio read loosely, `refund` an object or
 *  null (approved), `customerReason` a string or absent (rejected). Null
 *  (→ unknown) when malformed. The phone, the name and the masked
 *  destination are not kept. */
function parseSaleCancelDecisionItem(
  item: Record<string, unknown>,
  cursor: string,
  deliveryId: string,
): SaleCancelDecisionItem | null {
  const optional = (value: unknown): value is string | null | undefined =>
    value === undefined || isNullableString(value);
  const { payload } = item;
  if (
    !isSaleCancelDecisionType(item.type as string) ||
    (item.requestId !== undefined && item.requestId !== null) ||
    !optional(item.conversationRef) ||
    !optional(item.notBefore) ||
    !optional(item.expiresAt) ||
    !isRecord(payload) ||
    !optional(payload.conversationRef)
  )
    return null;
  const saleId = item.saleId;
  if (
    !isText(saleId) ||
    (payload.saleId !== undefined && payload.saleId !== saleId) ||
    !(payload.folio === undefined || isNullableString(payload.folio)) ||
    !(
      payload.refund === undefined ||
      payload.refund === null ||
      isRecord(payload.refund)
    ) ||
    !optional(payload.customerReason)
  )
    return null;
  const refund = isRecord(payload.refund) ? payload.refund : null;
  const text = (value: unknown): string | null =>
    isText(value) ? value : null;
  return {
    type: item.type as SaleCancelDecisionType,
    cursor,
    deliveryId,
    requestId: null,
    saleId,
    conversationRef:
      [item.conversationRef, payload.conversationRef].find(isText) ?? null,
    notBefore: item.notBefore ?? null,
    expiresAt: item.expiresAt ?? null,
    payload: {
      saleId,
      folio: text(payload.folio),
      requestId: text(payload.requestId),
      requestFolio: text(payload.requestFolio),
      refundPendingCents:
        refund !== null && isCount(refund.refundPendingCents)
          ? refund.refundPendingCents
          : null,
      deductions: readRefundDeductions(refund?.deductions),
      customerReason: text(payload.customerReason),
      clabeLast4: maskedClabeLast4(refund?.destination),
      ...storeCredited(refund),
    },
  };
}

/** `refund.settled` (T19f): the sale-item envelope rules; a nullable folio,
 *  a non-negative integer `amountCents` (required), the destination read
 *  only for its masked last four. Null (→ unknown) when malformed. */
function parseRefundSettledItem(
  item: Record<string, unknown>,
  cursor: string,
  deliveryId: string,
): RefundSettledItem | null {
  const optional = (value: unknown): value is string | null | undefined =>
    value === undefined || isNullableString(value);
  const { payload } = item;
  if (
    (item.requestId !== undefined && item.requestId !== null) ||
    !optional(item.conversationRef) ||
    !optional(item.notBefore) ||
    !optional(item.expiresAt) ||
    !isRecord(payload) ||
    !optional(payload.conversationRef)
  )
    return null;
  const saleId = item.saleId;
  if (
    !isText(saleId) ||
    (payload.saleId !== undefined && payload.saleId !== saleId) ||
    !(payload.folio === undefined || isNullableString(payload.folio)) ||
    !isCount(payload.amountCents)
  )
    return null;
  return {
    type: 'refund.settled',
    cursor,
    deliveryId,
    requestId: null,
    saleId,
    conversationRef:
      [item.conversationRef, payload.conversationRef].find(isText) ?? null,
    notBefore: item.notBefore ?? null,
    expiresAt: item.expiresAt ?? null,
    payload: {
      saleId,
      folio: isText(payload.folio) ? payload.folio : null,
      refundId: isText(payload.refundId) ? payload.refundId : null,
      amountCents: payload.amountCents,
      clabeLast4: maskedClabeLast4(payload.destination),
      ...(payload.method === 'STORE_CREDIT' ||
      maskedDestinationType(payload.destination) === 'STORE_CREDIT'
        ? { toStoreCredit: true as const }
        : {}),
      ...settledParts(payload.settlements),
    },
  };
}

/** T19j (W3): the parts of a settled refund from `settlements[]`; `{}`
 *  when absent, empty or any entry is malformed. T19l (L80): only
 *  BANK_TRANSFER is the customer's account; generic TRANSFER apart. */
function settledParts(settlements: unknown): { parts?: RefundSettledParts } {
  if (!Array.isArray(settlements) || settlements.length === 0) return {};
  const parts: RefundSettledParts = {
    bankCents: 0,
    transferCents: 0,
    creditCents: 0,
    otherCents: 0,
  };
  for (const entry of settlements) {
    if (
      !isRecord(entry) ||
      !isCount(entry.amountCents) ||
      typeof entry.method !== 'string'
    )
      return {};
    const key =
      entry.method === 'STORE_CREDIT'
        ? 'creditCents'
        : entry.method === 'BANK_TRANSFER'
          ? 'bankCents'
          : entry.method === 'TRANSFER'
            ? 'transferCents'
            : 'otherCents';
    parts[key] += entry.amountCents;
  }
  return Number.isSafeInteger(
    parts.bankCents +
      parts.transferCents +
      parts.creditCents +
      parts.otherCents,
  )
    ? { parts }
    : {};
}

function parseItems(items: unknown): FeedItem[] | null {
  if (!Array.isArray(items)) return null;
  const parsed: FeedItem[] = [];
  for (const raw of items) {
    const item = parseFeedItem(raw);
    if (item === null) return null;
    parsed.push(item);
  }
  return parsed;
}

/** A whole page; null when the page or any item breaks the contract. */
export function parseFeedPage(
  body: unknown,
): { items: FeedItem[]; nextCursor: string } | null {
  if (!isRecord(body) || typeof body.nextCursor !== 'string') return null;
  const items = parseItems(body.items);
  return items === null ? null : { items, nextCursor: body.nextCursor };
}

export function parsePendingDeliveries(body: unknown): FeedItem[] | null {
  return isRecord(body) ? parseItems(body.items) : null;
}

const LIFECYCLE_STATUSES: ReadonlySet<unknown> = new Set([
  'NEW',
  'IN_PROGRESS',
  'RESOLVED',
  'CANCELLED',
]);

function parseOpenRequest(raw: unknown): OpenHumanRequest | null {
  if (!isRecord(raw)) return null;
  const {
    id,
    folio,
    kind,
    subtype,
    status,
    conversationRef,
    legacyId,
    whatsappWindowClosesAt,
    cancelReason,
    createdAt,
    updatedAt,
    closedAt,
    undeliveredTruncated,
    undeliveredResumeAfter,
  } = raw;
  if (
    !isText(id) ||
    !isNullableString(folio) ||
    !isText(kind) ||
    !isText(subtype) ||
    !LIFECYCLE_STATUSES.has(status) ||
    !isNullableString(conversationRef) ||
    !isNullableString(legacyId) ||
    !isNullableString(whatsappWindowClosesAt) ||
    !isNullableString(cancelReason) ||
    !isText(createdAt) ||
    !isText(updatedAt) ||
    !isNullableString(closedAt) ||
    typeof undeliveredTruncated !== 'boolean' ||
    !(undeliveredResumeAfter === null || isText(undeliveredResumeAfter)) ||
    (undeliveredTruncated && undeliveredResumeAfter === null)
  )
    return null;
  const pendingDeliveries = parseItems(raw.pendingDeliveries);
  // A known item must belong to this request.
  if (
    pendingDeliveries === null ||
    pendingDeliveries.some(
      (item) =>
        item.type !== 'unknown' &&
        item.requestId !== null &&
        item.requestId !== id,
    )
  )
    return null;
  return {
    id,
    folio,
    kind,
    subtype,
    status: status as HumanRequestLifecycleStatus,
    conversationRef,
    legacyId,
    whatsappWindowClosesAt,
    cancelReason,
    createdAt,
    updatedAt,
    closedAt,
    pendingDeliveries,
    undeliveredTruncated,
    undeliveredResumeAfter,
  };
}

/** A recovery page; null when the page or any request breaks the contract. */
export function parseOpenRequestsPage(body: unknown): {
  items: OpenHumanRequest[];
  nextCursor: string;
  nextPage: string | null;
  saleUndeliveredResumeAfter?: string | null;
} | null {
  if (
    !isRecord(body) ||
    !Array.isArray(body.items) ||
    !isText(body.nextCursor) ||
    !(body.nextPage === null || isText(body.nextPage)) ||
    // Pay in store: absent (backend before it) or null → no sale position.
    !(
      body.saleUndeliveredResumeAfter === undefined ||
      body.saleUndeliveredResumeAfter === null ||
      isText(body.saleUndeliveredResumeAfter)
    )
  )
    return null;
  const items: OpenHumanRequest[] = [];
  for (const raw of body.items) {
    const request = parseOpenRequest(raw);
    if (request === null) return null;
    items.push(request);
  }
  return {
    items,
    nextCursor: body.nextCursor,
    nextPage: body.nextPage,
    // Absent (backend before pay in store) stays absent.
    ...(body.saleUndeliveredResumeAfter === undefined
      ? {}
      : {
          saleUndeliveredResumeAfter: isText(body.saleUndeliveredResumeAfter)
            ? body.saleUndeliveredResumeAfter
            : null,
        }),
  };
}

/** Local create check; the backend owns the full validation (400). */
export function isCreateHumanRequestInput(
  input: unknown,
): input is CreateHumanRequestInput {
  if (!isRecord(input) || !isText(input.sourceRequestId)) return false;
  if (input.subtype === 'SHIPPING_CHARGE') {
    const detail = normalizeShippingChargeIntake(input.detail);
    return (
      detail !== null &&
      // Raw bytes: the envelope key, the detail key and the header match.
      detail.sourceRequestId === input.sourceRequestId &&
      (input.customer === undefined || isRecord(input.customer)) &&
      (input.summary === undefined ||
        (isText(input.summary) &&
          input.summary.length <= HUMAN_REQUEST_SUMMARY_MAX_LENGTH))
    );
  }
  if (
    input.subtype === 'RESTOCK' ||
    input.subtype === 'EXPIRATION' ||
    input.subtype === 'DELIVERY_ZONE'
  )
    return isRecord(input.detail);
  if (
    input.subtype !== 'UNKNOWN_QUESTION' &&
    input.subtype !== 'TALK_TO_HUMAN' &&
    input.subtype !== 'COMPLAINT'
  )
    return false;
  return (
    isRecord(input.customer) &&
    isText(input.conversationRef) &&
    isText(input.lastCustomerMessageAt) &&
    isText(input.summary) &&
    input.summary.length <= HUMAN_REQUEST_SUMMARY_MAX_LENGTH &&
    (input.scheduledFor === undefined ||
      input.scheduledFor === null ||
      isText(input.scheduledFor))
  );
}

/** Wire body: only defined keys, so an unknown key never reaches the backend. */
export function toCreateHumanRequestBody(
  input: CreateHumanRequestInput,
): Record<string, unknown> {
  const keys = [
    'sourceRequestId',
    'subtype',
    'customer',
    'conversationRef',
    'lastCustomerMessageAt',
    'summary',
    'needs',
    'context',
    'dedupKey',
    'triggerWaMessageId',
    'detail',
    'scheduledFor',
  ] as const;
  const source = input as Partial<Record<(typeof keys)[number], unknown>>;
  const body: Record<string, unknown> = {};
  for (const key of keys)
    if (source[key] !== undefined && source[key] !== null)
      body[key] = source[key];
  // SHIPPING_CHARGE: only the exact §7.1 keys, as validated.
  if (input.subtype === 'SHIPPING_CHARGE') {
    const detail = normalizeShippingChargeIntake(input.detail);
    if (detail !== null) body.detail = detail;
  }
  return body;
}
