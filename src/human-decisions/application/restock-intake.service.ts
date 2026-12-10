/**
 * R3b3-c4 bot-only, INERT RESTOCK intake coordinator. It composes the committed
 * `SharedReservationPort` + `RestockPostLedgerPort` + the `createRestockRequest`
 * backend seam (NL T5: `POST /chatbot-api/requests` subtype RESTOCK) into ONE ordered attempt: reserve RESTOCK → beginPost → (only on
 * `authorize_post`) a SINGLE backend POST → strict historical receipt
 * normalization → atomic `recordReceipt`. No DI, route, Meta, or customer send.
 *
 * `sourceRequestId` is CALLER-OWNED: it is normalized from the caller's intake
 * and reused verbatim as the reservation key and backend idempotency key. The
 * service never mints an id and never assumes webhook dedup proves one; wiring a
 * caller is a later cut, after a durable inbound-event mapping exists.
 *
 * Success is only a durable recorded id. The returned id is a HISTORICAL poll
 * key, never current decision state or device delivery; an ambiguous outcome
 * yields a conservative hold and never a fabricated durable claim.
 */
import { Logger } from '@nestjs/common';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import {
  isBulkDisplayUnit,
  type BulkUnit,
} from '../../chatbot-api/domain/dtos/bulk-quantity';
import {
  normalizeRestockIntake,
  normalizeRestockIntakeReceipt,
  type RestockIntakeInput,
} from '../../chatbot-api/domain/dtos/human-decisions.dto';
import type {
  RestockPostDecision,
  RestockPostLedgerPort,
} from '../domain/restock-post-ledger';
import type {
  ReservationDecision,
  SharedReservationPort,
} from '../domain/shared-reservation';
import {
  buildWrappedRequestEnvelope,
  restockNeeds,
  subjectContext,
} from '../domain/wrapped-request-envelope';

/** T23: a well-formed bulk descriptor of the request, else null (unit). */
function bulkOf(request: RestockIntakeRequest): BulkUnit | null {
  try {
    const bulk = request.bulk;
    if (typeof bulk !== 'object' || bulk === null) return null;
    const { scale, unit } = bulk as Record<string, unknown>;
    return typeof scale === 'number' &&
      Number.isSafeInteger(scale) &&
      scale > 1 &&
      isBulkDisplayUnit(unit)
      ? { scale, unit }
      : null;
  } catch {
    return null;
  }
}

export interface RestockIntakeRequest {
  readonly senderId: string;
  readonly intake: unknown;
  /**
   * natural-language T23 (S25c): the product is sold in bulk (the preflight's
   * fresh stock read): the intake quantities are in base units and the team
   * line words them in kilos. Never part of the 10-key intake / reservation.
   */
  readonly bulk?: unknown;
}

export type RestockIntakeHoldReason =
  | 'post_in_flight'
  | 'unknown_hold'
  | 'record_unconfirmed';
export type RestockIntakeBlockReason =
  | 'malformed_input'
  | 'occupied'
  | 'open_limit'
  | 'collision'
  | 'reservation_blocked'
  /** T7 (S8): 422 catalog references refused by the backend; nothing stored. */
  | 'catalog_reference_rejected';

export type RestockIntakeOutcome =
  | { readonly decision: 'recorded'; readonly historicalPollId: string }
  | { readonly decision: 'existing'; readonly historicalPollId: string }
  | { readonly decision: 'hold'; readonly reason: RestockIntakeHoldReason }
  | { readonly decision: 'blocked'; readonly reason: RestockIntakeBlockReason };

/**
 * natural-language T7 (S8, backend contract §1.1): the 422 codes of the
 * RESTOCK intake's catalog-reference check. Nothing is stored for the refused
 * body (no decision, no request, no folio).
 */
const CATALOG_REFERENCE_CODES: ReadonlySet<string> = new Set([
  'PRODUCT_NOT_FOUND',
  'VARIANT_NOT_FOUND',
  'VARIANT_NOT_OF_PRODUCT',
]);
const logger = new Logger('RestockIntakeService');

/** The fixed 422 catalog-reference code of a refused POST, or `null`. */
function catalogReferenceCode(error: unknown): string | null {
  if (!(error instanceof ChatbotApiError) || error.statusCode !== 422)
    return null;
  const code = error.errorCode;
  return typeof code === 'string' && CATALOG_REFERENCE_CODES.has(code)
    ? code
    : null;
}

/** DI token for the inert, bot-only RESTOCK intake coordinator. */
export const RESTOCK_INTAKE_SERVICE = Symbol('RESTOCK_INTAKE_SERVICE');

export class RestockIntakeService {
  constructor(
    private readonly reservations: SharedReservationPort,
    private readonly ledger: RestockPostLedgerPort,
    private readonly client: Pick<ChatbotApiClient, 'createRestockRequest'>,
    private readonly onReceiptRecorded?: (
      senderId: string,
      sourceRequestId: string,
    ) => void,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async coordinate(
    request: RestockIntakeRequest,
  ): Promise<RestockIntakeOutcome> {
    const intake = normalizeRestockIntake(request.intake);
    if (intake === null) {
      return { decision: 'blocked', reason: 'malformed_input' };
    }
    const senderId = request.senderId;
    const sourceRequestId = intake.sourceRequestId;

    let reservation: ReservationDecision;
    try {
      reservation = await this.reservations.reserve({
        senderId,
        route: 'RESTOCK',
        requestKey: sourceRequestId,
        intake,
      });
    } catch {
      return { decision: 'hold', reason: 'unknown_hold' };
    }
    if (
      reservation.action === 'occupied' ||
      reservation.action === 'occupied_legacy'
    ) {
      return { decision: 'blocked', reason: 'occupied' };
    }
    // The sender already holds the maximum number of open requests.
    if (reservation.action === 'limit_reached') {
      return { decision: 'blocked', reason: 'open_limit' };
    }
    if (reservation.action === 'conflict') {
      return { decision: 'blocked', reason: 'collision' };
    }
    if (reservation.action === 'blocked') {
      return { decision: 'blocked', reason: 'reservation_blocked' };
    }
    // 'claim' or an exact 'replay' may proceed to the ledger step.

    let begun: RestockPostDecision;
    try {
      begun = await this.ledger.beginPost({ senderId, sourceRequestId });
    } catch {
      await this.markUnknownQuietly(senderId, sourceRequestId);
      return { decision: 'hold', reason: 'unknown_hold' };
    }
    if (begun.action === 'historical_receipt') {
      return {
        decision: 'existing',
        historicalPollId: begun.backendDecisionId,
      };
    }
    if (begun.action === 'hold') {
      return {
        decision: 'hold',
        reason:
          begun.reason === 'post_in_flight' ? 'post_in_flight' : 'unknown_hold',
      };
    }
    if (begun.action === 'blocked') {
      return { decision: 'blocked', reason: 'reservation_blocked' };
    }
    if (begun.action !== 'authorize_post') {
      return { decision: 'hold', reason: 'unknown_hold' };
    }
    return this.postAndRecord(
      senderId,
      sourceRequestId,
      intake,
      bulkOf(request),
    );
  }

  private async postAndRecord(
    senderId: string,
    sourceRequestId: string,
    intake: RestockIntakeInput,
    bulk: BulkUnit | null,
  ): Promise<RestockIntakeOutcome> {
    let response: unknown;
    try {
      // NL T5 (S28): wrapped create through /chatbot-api/requests, linked to
      // the customer and the conversation, with what the customer needs.
      const envelope = buildWrappedRequestEnvelope({
        senderId,
        now: this.clock(),
        needs: restockNeeds(intake.productName, intake.requestedQuantity, bulk),
        // T23: a bulk base-unit figure in `context.quantity` would read as
        // units in the POS; the need line carries the kilos instead.
        context: subjectContext(
          intake.productId,
          intake.variantId,
          bulk === null ? intake.requestedQuantity : null,
        ),
      });
      const create = this.client.createRestockRequest;
      if (typeof create !== 'function') throw new Error('no requests client');
      response = await create.call(this.client, intake, envelope);
    } catch (error) {
      await this.markUnknownQuietly(senderId, sourceRequestId);
      // T7 (S8): a definitive 422 catalog-reference refusal is not an
      // ambiguous outcome; log the fixed code (no ids, no PII).
      const code = catalogReferenceCode(error);
      if (code !== null) {
        logger.warn(
          `restock_intake_rejected status=422 code=${code} variant=${intake.variantId === null ? 'none' : 'set'}`,
        );
        return { decision: 'blocked', reason: 'catalog_reference_rejected' };
      }
      return { decision: 'hold', reason: 'unknown_hold' };
    }
    const receipt = normalizeRestockIntakeReceipt(response, intake);
    if (receipt === null) {
      await this.markUnknownQuietly(senderId, sourceRequestId);
      return { decision: 'hold', reason: 'unknown_hold' };
    }
    const backendDecisionId = receipt.id;

    let recorded: RestockPostDecision;
    try {
      recorded = await this.ledger.recordReceipt({
        senderId,
        sourceRequestId,
        backendDecisionId,
      });
    } catch {
      return this.afterAmbiguousRecord(
        senderId,
        sourceRequestId,
        backendDecisionId,
      );
    }
    if (
      recorded.action === 'record_receipt' &&
      recorded.backendDecisionId === backendDecisionId
    ) {
      // Synchronous enqueue-only hint, never sender authority or delivery proof.
      try {
        this.onReceiptRecorded?.(senderId, sourceRequestId);
      } catch {
        // Enqueue failure cannot undo the confirmed durable receipt.
      }
      return { decision: 'recorded', historicalPollId: backendDecisionId };
    }
    if (
      recorded.action === 'replay_receipt' &&
      recorded.backendDecisionId === backendDecisionId
    ) {
      return { decision: 'existing', historicalPollId: backendDecisionId };
    }
    return this.afterAmbiguousRecord(
      senderId,
      sourceRequestId,
      backendDecisionId,
    );
  }

  /** An ambiguous record is held, never claimed; a safe readback may still
   * surface the SAME historical id, otherwise the outcome stays unconfirmed. */
  private async afterAmbiguousRecord(
    senderId: string,
    sourceRequestId: string,
    backendDecisionId: string,
  ): Promise<RestockIntakeOutcome> {
    await this.markUnknownQuietly(senderId, sourceRequestId);
    try {
      const readback: RestockPostDecision = await this.ledger.beginPost({
        senderId,
        sourceRequestId,
      });
      if (
        readback.action === 'historical_receipt' &&
        readback.backendDecisionId === backendDecisionId
      ) {
        return { decision: 'existing', historicalPollId: backendDecisionId };
      }
    } catch {
      // fall through to the unconfirmed hold
    }
    return { decision: 'hold', reason: 'record_unconfirmed' };
  }

  private async markUnknownQuietly(
    senderId: string,
    sourceRequestId: string,
  ): Promise<void> {
    try {
      await this.ledger.markUnknown({ senderId, sourceRequestId });
    } catch {
      // ignored: the caller still receives a conservative hold, never a claim
    }
  }
}
