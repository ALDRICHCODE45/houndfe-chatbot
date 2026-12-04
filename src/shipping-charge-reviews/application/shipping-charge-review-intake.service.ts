import { CHATBOT_API_TIMEOUTS_MS } from '../../chatbot-api/infrastructure/chatbot-api-http.client';
import { conversationRefFor } from '../../backend-outbox/domain/backend-outbox';
import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { HumanRequestsClient } from '../../chatbot-api/domain/chatbot-api.client';
import {
  normalizeShippingChargeIntake,
  type ShippingChargeDecision,
  type ShippingChargeIntakeInput,
} from '../../chatbot-api/domain/dtos/human-decisions-shipping-charge.dto';
import type {
  CreateHumanRequestResult,
  HumanRequestCreated,
} from '../../chatbot-api/domain/dtos/human-requests.dto';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import type { CustomerInboundObservationStore } from '../../human-decisions/domain/customer-inbound-observation-store.port';
import { parseMexicanWhatsAppPhone } from '../../sale-flow/domain/mexican-whatsapp-phone';
import {
  shippingChargeReviewPinsKey,
  shippingChargeReviewSummary,
  type ShippingChargeReviewIntakeOutcomeCode,
  type ShippingChargeReviewPins,
  type ShippingChargeReviewRequesterRow,
  type ShippingChargeReviewRequesterStore,
} from '../domain/shipping-charge-review-requester';

/** The review answer's cart and destination, exactly as the quote sent them,
 * plus the pins kept for the resume and the place shown in the summary. */
export interface ShippingChargeReviewIntakeRequest {
  senderId: string;
  items: ShippingChargeIntakeInput['items'];
  destination: ShippingChargeIntakeInput['destination'];
  /** The merchandise total the bot saw (not the shipping). */
  expectedTotalCents: number;
  pins: ShippingChargeReviewPins;
  place: { zipCode: string | null; neighborhood: string | null };
}

/** Why no review is tracked; the customer gets the phase-1 reply. */
export type ShippingChargeReviewIntakeFailure =
  | 'review_not_required'
  | 'expected_total_mismatch'
  | 'delivery_zone_denied'
  | 'quote_error'
  | 'customer_open_limit'
  | 'customer_rate_limited'
  | 'rate_limited'
  | 'idempotency_conflict'
  | 'version_conflict'
  | 'validation_error'
  | 'not_found'
  /** A documented answer that does not belong to this subtype, or an ok
   *  answer without a parsed review. */
  | 'unexpected_answer'
  /** Transport, auth, 5xx or a contract-breaking body (the client threw). */
  | 'backend_unavailable'
  /** The sender or the pins cannot form a §7.1 body; nothing was sent. */
  | 'invalid_input'
  /** The requester could not be read or written. */
  | 'store_unavailable';

export type ShippingChargeReviewIntakeOutcome =
  | {
      kind: 'registered';
      decisionId: string;
      answer:
        | Exclude<ShippingChargeReviewIntakeOutcomeCode, 'MERGED'>
        | 'ALREADY_OPEN';
    }
  | { kind: 'merged'; decisionId: string }
  | { kind: 'failed'; reason: ShippingChargeReviewIntakeFailure };

/** Never throws: a failed intake must not break the customer reply. */
export interface ShippingChargeReviewIntakePort {
  register(
    request: ShippingChargeReviewIntakeRequest,
  ): Promise<ShippingChargeReviewIntakeOutcome>;
}

export const SHIPPING_CHARGE_REVIEW_INTAKE = Symbol(
  'SHIPPING_CHARGE_REVIEW_INTAKE',
);

const FAILURES: Readonly<Record<string, ShippingChargeReviewIntakeFailure>> = {
  SHIPPING_CHARGE_REVIEW_NOT_REQUIRED: 'review_not_required',
  EXPECTED_TOTAL_MISMATCH: 'expected_total_mismatch',
  DELIVERY_ZONE_DENIED: 'delivery_zone_denied',
  SHIPPING_QUOTE_ERROR: 'quote_error',
  CUSTOMER_OPEN_LIMIT: 'customer_open_limit',
  CUSTOMER_RATE_LIMITED: 'customer_rate_limited',
  RATE_LIMITED: 'rate_limited',
  IDEMPOTENCY_CONFLICT: 'idempotency_conflict',
  VERSION_CONFLICT: 'version_conflict',
  VALIDATION_ERROR: 'validation_error',
  NOT_FOUND: 'not_found',
};

const failed = (
  reason: ShippingChargeReviewIntakeFailure,
): ShippingChargeReviewIntakeOutcome => ({ kind: 'failed', reason });

/**
 * Registers a SHIPPING_CHARGE review for the staff (phase 2 S2) through
 * `POST /chatbot-api/requests` (fields-s7.md §7.0), once per cart +
 * destination. Unlike DELIVERY_ZONE, the requester is stored only after the
 * backend answered with a review to poll (`legacy.id`): a rejected intake
 * leaves no row and the customer gets the phase-1 reply instead.
 */
export class ShippingChargeReviewIntakeService implements ShippingChargeReviewIntakePort {
  private readonly logger = new Logger(ShippingChargeReviewIntakeService.name);

  constructor(
    private readonly store: ShippingChargeReviewRequesterStore,
    private readonly client: Pick<HumanRequestsClient, 'createHumanRequest'>,
    private readonly inbound: Pick<
      CustomerInboundObservationStore,
      'readLatest'
    >,
    private readonly receivingPhoneNumberId: string,
    private readonly clock: () => Date = () => new Date(),
    private readonly idFactory: () => string = randomUUID,
  ) {}

  async register(
    request: ShippingChargeReviewIntakeRequest,
  ): Promise<ShippingChargeReviewIntakeOutcome> {
    try {
      return await this.registerOnce(request);
    } catch (error) {
      this.logger.warn(`SHIPPING_CHARGE intake failed: ${describe(error)}`);
      return failed('store_unavailable');
    }
  }

  private async registerOnce(
    request: ShippingChargeReviewIntakeRequest,
  ): Promise<ShippingChargeReviewIntakeOutcome> {
    const { senderId } = request;
    const phone = parseMexicanWhatsAppPhone(senderId);
    if (phone === null) return failed('invalid_input');
    const now = this.clock().toISOString();
    const intake = normalizeShippingChargeIntake({
      sourceRequestId: this.idFactory(),
      type: 'SHIPPING_CHARGE',
      phoneCountryCode: phone.phoneCountryCode,
      phone: phone.phone,
      conversationRef: conversationRefFor(senderId),
      lastCustomerMessageAt: await this.lastCustomerMessageAt(senderId, now),
      items: request.items,
      destination: request.destination,
      expectedTotalCents: request.expectedTotalCents,
    });
    if (intake === null) {
      this.logger.warn(
        'SHIPPING_CHARGE intake skipped: the pins do not meet the contract',
      );
      return failed('invalid_input');
    }
    const pinsKey = shippingChargeReviewPinsKey(intake);
    const open = await this.store.findPending(senderId, pinsKey);
    if (open)
      return {
        kind: 'registered',
        decisionId: open.decisionId,
        answer: 'ALREADY_OPEN',
      };
    const summary = shippingChargeReviewSummary({
      units: intake.items.reduce((sum, line) => sum + line.quantity, 0),
      zipCode: request.place.zipCode,
      neighborhood: request.place.neighborhood,
    });
    let result: CreateHumanRequestResult;
    try {
      result = await this.client.createHumanRequest({
        sourceRequestId: intake.sourceRequestId,
        subtype: 'SHIPPING_CHARGE',
        customer: {
          phoneCountryCode: intake.phoneCountryCode,
          phone: intake.phone,
        },
        summary,
        // The backend re-quotes synchronously (a live carrier quote for
        // CARRIER_ONLY): give it the quote's budget, not the 10 s default.
        timeoutMs: CHATBOT_API_TIMEOUTS_MS.shippingQuote,
        detail: intake,
      });
    } catch (error) {
      this.logger.warn(`SHIPPING_CHARGE intake failed: ${describe(error)}`);
      return failed('backend_unavailable');
    }
    if (result.kind !== 'ok') {
      const reason = Object.hasOwn(FAILURES, result.kind)
        ? FAILURES[result.kind]
        : 'unexpected_answer';
      this.logger.warn(`SHIPPING_CHARGE intake rejected: ${result.kind}`);
      return failed(reason);
    }
    const decision = result.shippingChargeDecision;
    if (decision === undefined) {
      this.logger.warn('SHIPPING_CHARGE intake answer carried no review');
      return failed('unexpected_answer');
    }
    const intakeOutcome = outcomeOf(result.response);
    const row = await this.store.insertOrGet(
      newRow({
        senderId,
        pinsKey,
        intake,
        summary,
        pins: request.pins,
        decision,
        response: result.response,
        intakeOutcome,
        now,
      }),
    );
    return intakeOutcome === 'MERGED'
      ? { kind: 'merged', decisionId: row.decisionId }
      : {
          kind: 'registered',
          decisionId: row.decisionId,
          answer: intakeOutcome,
        };
  }

  /** Provider time of the latest verified inbound, else now (as DELIVERY_ZONE). */
  private async lastCustomerMessageAt(
    senderId: string,
    now: string,
  ): Promise<string> {
    try {
      const latest = await this.inbound.readLatest(
        senderId,
        this.receivingPhoneNumberId,
      );
      if (latest.kind !== 'found') return now;
      const ms = Number(latest.observation.providerTimestampSeconds) * 1000;
      return Number.isSafeInteger(ms) && ms <= Date.parse(now)
        ? new Date(ms).toISOString()
        : now;
    } catch {
      return now;
    }
  }
}

function outcomeOf(
  response: HumanRequestCreated,
): ShippingChargeReviewIntakeOutcomeCode {
  if (response.id === null) return 'NO_REQUEST';
  return response.outcome;
}

function newRow(input: {
  senderId: string;
  pinsKey: string;
  intake: ShippingChargeIntakeInput;
  summary: string;
  pins: ShippingChargeReviewPins;
  decision: ShippingChargeDecision;
  response: HumanRequestCreated;
  intakeOutcome: ShippingChargeReviewIntakeOutcomeCode;
  now: string;
}): ShippingChargeReviewRequesterRow {
  const { decision, response, now } = input;
  return {
    sourceRequestId: input.intake.sourceRequestId,
    senderId: input.senderId,
    pinsKey: input.pinsKey,
    intake: input.intake,
    summary: input.summary,
    pins: structuredClone(input.pins),
    decisionId: decision.id,
    requestId: response.id,
    folio: response.id === null ? null : response.folio,
    intakeOutcome: input.intakeOutcome,
    status: decision.status,
    lastPolledAt: now,
    resolution: decision.resolution,
    applyBefore: decision.applyBefore,
    channel: null,
    attemptId: null,
    attemptedAt: null,
    deliveryOutcome: null,
    providerMessageId: null,
    providerAcceptedObservedAt: null,
    notifiedAt: null,
    ackOutcome: null,
    ackedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function describe(error: unknown): string {
  if (error instanceof ChatbotApiError)
    return `${error.name} ${error.statusCode ?? '-'} ${error.errorCode ?? '-'}`;
  return error instanceof Error ? error.name : 'unknown error';
}
