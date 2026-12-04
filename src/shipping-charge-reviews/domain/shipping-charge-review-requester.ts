import { createHash } from 'node:crypto';
import type {
  ShippingChargeIntakeInput,
  ShippingChargeResolution,
} from '../../chatbot-api/domain/dtos/human-decisions-shipping-charge.dto';
import type { RestockApplicationOutcomeCode } from '../../chatbot-api/domain/dtos/human-decisions.dto';
import type {
  MinimalShippingCartLine,
  MinimalShippingDestination,
} from '../../llm-agent/domain/minimal-shipping';

/**
 * One chatbot SHIPPING_CHARGE review requester (docs/contracts/
 * shipping-charge-review/fields-s7.md §7). A row exists only after the
 * backend answered the wrapper intake with a review to poll (`legacy.id`):
 *
 *   PENDING → RESOLVED → SEND_STARTED → NOTIFIED → CLOSED
 *   RESOLVED at intake (a replay of an already resolved review)
 *   PENDING → CLOSED (tracking dropped)
 *
 * SEND_STARTED is written BEFORE the provider call (as DELIVERY_ZONE), so a
 * crash between the two never resends.
 */
export type ShippingChargeReviewRequesterStatus =
  | 'PENDING'
  | 'RESOLVED'
  | 'SEND_STARTED'
  | 'NOTIFIED'
  | 'CLOSED';

/** How the wrapper answered the intake (fields-s7.md §7.0 table). */
export type ShippingChargeReviewIntakeOutcomeCode =
  | 'CREATED'
  | 'REPLAYED'
  | 'MERGED'
  /** `id: null`: the existing review's request was already cancelled. */
  | 'NO_REQUEST';

export type ShippingChargeReviewDeliveryOutcome = Exclude<
  RestockApplicationOutcomeCode,
  'STALE'
>;

/** What the review was asked for, kept for the S5 checkout resume: the cart
 * lines with their prices and the confirmed destination pin. */
export interface ShippingChargeReviewPins {
  cartLines: MinimalShippingCartLine[];
  destination: MinimalShippingDestination;
}

export interface ShippingChargeReviewRequesterRow {
  sourceRequestId: string;
  senderId: string;
  /** SHA-256 of the intake pins (items, destination, expected total). */
  pinsKey: string;
  /** Exact §7.1 body sent as the wrapper `detail`. */
  intake: ShippingChargeIntakeInput;
  /** Envelope `summary` the staff saw. */
  summary: string;
  pins: ShippingChargeReviewPins;
  /** The review to poll: the create answer's `legacy.id`. */
  decisionId: string;
  /** Inbox request id/folio; null on the request-less answer. */
  requestId: string | null;
  folio: string | null;
  intakeOutcome: ShippingChargeReviewIntakeOutcomeCode;
  status: ShippingChargeReviewRequesterStatus;
  lastPolledAt: string | null;
  resolution: ShippingChargeResolution | null;
  applyBefore: string | null;
  channel: 'TEXT' | 'TEMPLATE' | null;
  attemptId: string | null;
  attemptedAt: string | null;
  deliveryOutcome: ShippingChargeReviewDeliveryOutcome | null;
  providerMessageId: string | null;
  providerAcceptedObservedAt: string | null;
  notifiedAt: string | null;
  /**
   * Outcome the backend acknowledged (STALE: the cart changed, §7.3). While
   * the row is NOTIFIED with `ackedAt: null`, `'STALE'` is the planned ACK:
   * the approval notice was accepted but the cart changed (S6), so the ACK
   * is STALE instead of PROVIDER_ACCEPTED (kept durable for the retries).
   */
  ackOutcome: RestockApplicationOutcomeCode | null;
  ackedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ShippingChargeReviewRequesterPatch = Partial<
  Omit<
    ShippingChargeReviewRequesterRow,
    | 'sourceRequestId'
    | 'senderId'
    | 'pinsKey'
    | 'intake'
    | 'summary'
    | 'pins'
    | 'createdAt'
  >
>;

/** Still tracked (a review id is tracked by at most one open row per sender). */
export const OPEN_SHIPPING_CHARGE_REVIEW_STATUSES: readonly ShippingChargeReviewRequesterStatus[] =
  ['PENDING', 'RESOLVED', 'SEND_STARTED', 'NOTIFIED'];

export interface ShippingChargeReviewPollPolicy {
  intervalMs: number;
  slowAfterMs: number;
  slowIntervalMs: number;
}

/** Same cadence as DELIVERY_ZONE (60 s, slower after an hour). */
export const DEFAULT_SHIPPING_CHARGE_REVIEW_POLL_POLICY: ShippingChargeReviewPollPolicy =
  { intervalMs: 60_000, slowAfterMs: 3_600_000, slowIntervalMs: 300_000 };

/** Due selection (mirrored by the Postgres `listDue` query). */
export function isShippingChargeReviewRequesterDue(
  row: Pick<
    ShippingChargeReviewRequesterRow,
    'status' | 'lastPolledAt' | 'createdAt'
  >,
  nowMs: number,
  policy: ShippingChargeReviewPollPolicy,
): boolean {
  if (
    row.status === 'RESOLVED' ||
    row.status === 'SEND_STARTED' ||
    row.status === 'NOTIFIED'
  )
    return true;
  if (row.status !== 'PENDING') return false;
  if (row.lastPolledAt === null) return true;
  const gap =
    nowMs - Date.parse(row.createdAt) >= policy.slowAfterMs
      ? policy.slowIntervalMs
      : policy.intervalMs;
  return nowMs - Date.parse(row.lastPolledAt) >= gap;
}

/**
 * Durable requester store. One PENDING row per (sender, pins): a repeated
 * review answer for the same cart + destination reuses it. Every mutation is
 * a CAS on `status`.
 */
export interface ShippingChargeReviewRequesterStore {
  findPending(
    senderId: string,
    pinsKey: string,
  ): Promise<ShippingChargeReviewRequesterRow | null>;
  /** Insert, or return the row already holding its pins slot or review. */
  insertOrGet(
    row: ShippingChargeReviewRequesterRow,
  ): Promise<ShippingChargeReviewRequesterRow>;
  transition(
    sourceRequestId: string,
    from: ShippingChargeReviewRequesterStatus,
    patch: ShippingChargeReviewRequesterPatch,
  ): Promise<ShippingChargeReviewRequesterRow | null>;
  listDue(
    now: string,
    limit: number,
    policy: ShippingChargeReviewPollPolicy,
  ): Promise<ShippingChargeReviewRequesterRow[]>;
}

export const SHIPPING_CHARGE_REVIEW_REQUESTER_STORE = Symbol(
  'SHIPPING_CHARGE_REVIEW_REQUESTER_STORE',
);

/**
 * Chatbot-owned utility template for notices outside the 24 h window (the
 * owner creates it; Meta approves it). Body (es_MX, no parameters): «Hola,
 * nuestro equipo ya revisó el costo de envío de su pedido. Escríbanos por
 * aquí y le mostramos cómo continuar.»
 */
export const SHIPPING_CHARGE_REVIEW_TEMPLATE = Object.freeze({
  templateName: 'envio_revisado',
  languageCode: 'es_MX',
});

/** S5: the approval notice before the order summary (resumed checkout). */
export const SHIPPING_CHARGE_REVIEW_RESUMED_TEXT =
  '¡Listo! Nuestro equipo revisó el costo de envío de su pedido.';

/** S6: approved, but the checkout cannot resume by itself. */
export const SHIPPING_CHARGE_REVIEW_APPROVED_TEXT =
  '¡Listo! Nuestro equipo revisó el costo de envío de su pedido. Pídame de nuevo el envío y le muestro el costo.';

/** S7: the staff rejected the charge; store pickup or a person. */
export const SHIPPING_CHARGE_REVIEW_REJECTED_TEXT =
  'Nuestro equipo revisó su pedido y no podemos enviarlo con ese costo. Si quiere, puede recogerlo en tienda sin costo de envío, o dígame «hablar con una persona» y el equipo le ayuda.';

/** Contract: the wrapper `summary` is 1..140 chars, no control characters. */
export const SHIPPING_CHARGE_REVIEW_SUMMARY_MAX_LENGTH = 140;

/**
 * The staff summary: what the customer ordered and where it goes, e.g.
 * «2 productos · CP 06700, Roma Norte». Only the ZIP and neighborhood, which
 * DELIVERY_ZONE already sends; never the street or the customer's name.
 */
export function shippingChargeReviewSummary(place: {
  units: number;
  zipCode: string | null;
  neighborhood: string | null;
}): string {
  const clean = (value: string | null) =>
    value === null
      ? ''
      : value
          .replace(/\p{Cc}/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim();
  const units = `${place.units} producto${place.units === 1 ? '' : 's'}`;
  const zip = clean(place.zipCode);
  const neighborhood = clean(place.neighborhood);
  const where =
    zip === ''
      ? 'envío a domicilio'
      : `CP ${zip}${neighborhood === '' ? '' : `, ${neighborhood}`}`;
  const text = `${units} · ${where}`;
  if (text.length <= SHIPPING_CHARGE_REVIEW_SUMMARY_MAX_LENGTH) return text;
  // Cut on code points (never half a surrogate pair), then add the ellipsis.
  const points = [...text];
  while (points.join('').length > SHIPPING_CHARGE_REVIEW_SUMMARY_MAX_LENGTH - 1)
    points.pop();
  return `${points.join('').trimEnd()}…`;
}

/** Canonical pins of one review (backend merge: same phone and pins). */
export function shippingChargeReviewPinsKey(
  intake: Pick<
    ShippingChargeIntakeInput,
    'items' | 'destination' | 'expectedTotalCents'
  >,
): string {
  const items = intake.items
    .map((line) => [
      line.productId.toLowerCase(),
      (line.variantId ?? '').toLowerCase(),
      line.quantity,
    ])
    .sort((a, b) => `${a[0]}:${a[1]}`.localeCompare(`${b[0]}:${b[1]}`));
  const d = intake.destination;
  const destination =
    'shippingAddressId' in d
      ? { shippingAddressId: d.shippingAddressId.toLowerCase() }
      : {
          zipCode: d.zipCode,
          state: d.state,
          municipality: d.municipality,
          neighborhood: d.neighborhood,
        };
  return createHash('sha256')
    .update(
      JSON.stringify({
        items,
        destination,
        expectedTotalCents: intake.expectedTotalCents,
      }),
    )
    .digest('hex');
}
