import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Logger } from '@nestjs/common';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import type { WhatsappSenderPort } from '../../whatsapp/domain/whatsapp-sender.port';
import {
  checkHandoffSendHold,
  type HandoffModeReader,
} from '../../conversation/application/handoff-send-hold';
import {
  applyCustomerStyle,
  type CustomerStyle,
} from '../../customer-profile/domain/notice-style';
import { backorderEstimatedAt } from '../../backorders/domain/backorder';
import {
  BACKORDER_OFFER_CLOSING,
  BACKORDER_OFFER_PROMPT,
  backorderOfferButtons,
  type BackorderOfferCapability,
} from '../../backorders/domain/backorder-offer';
import type { RestockApplicationCandidateService } from './restock-application-candidate.service';
import type { PostgresRestockApplicationPreparationStore } from '../infrastructure/postgres-restock-application-preparation.store';
import type { PostgresRestockApplicationClaimStore } from '../infrastructure/postgres-restock-application-claim.store';
import type { PostgresRestockApplicationCompletionStore } from '../infrastructure/postgres-restock-application-completion.store';
import type { RestockApplicationLedgerPort } from '../domain/restock-application-ledger.port';
import { classifyRestockApplication } from '../domain/restock-application-policy';
import { normalizeRestockApplicationLedgerRow } from '../domain/restock-application-ledger-row';
import { classifyRestockApplicationAcceptance } from '../domain/restock-application-ledger-acceptance';
import { prepareRestockApplicationOutcome } from '../domain/restock-application-ledger-ack-preparation';
import { classifyRestockApplicationAckRecord } from '../domain/restock-application-ledger-ack-record';
import type { RestockApplicationLedgerRow } from '../domain/restock-application-ledger-row';
import type {
  RestockCandidateHoldReason,
  RestockCandidateResult,
} from './restock-application-candidate.service';
import type { RestockDecisionResolved } from '../../chatbot-api/domain/dtos/human-decisions.dto';

type Ports = Pick<RestockApplicationCandidateService, 'pollForSender'> &
  Pick<PostgresRestockApplicationPreparationStore, 'preparePending'> &
  Pick<PostgresRestockApplicationClaimStore, 'claimPending'> &
  Pick<RestockApplicationLedgerPort, 'recordAcceptance' | 'recordOutcomeAck'> &
  Partial<Pick<RestockApplicationLedgerPort, 'readByDecision'>> &
  Pick<PostgresRestockApplicationCompletionStore, 'closeAcknowledged'> &
  Pick<ChatbotApiClient, 'recordRestockApplicationOutcome'> &
  Pick<WhatsappSenderPort, 'sendText'> &
  Partial<Pick<WhatsappSenderPort, 'sendInteractive'>> & {
    /** S1: the stored customer style; null/failure keeps the usted text. */
    customerStyle?(senderId: string): Promise<CustomerStyle | null>;
    /**
     * Restock backorder S1: the late-bound capability that arms the offer
     * the estimate closes with. `null` (not registered yet) still sends the
     * offer wording but arms nothing.
     */
    backorderOffer?(): BackorderOfferCapability | null;
  } & Partial<HandoffModeReader>;
type TerminalRow = Extract<
  RestockApplicationLedgerRow,
  { state: 'PROVIDER_ACCEPTED' | 'PROVIDER_ACCEPTED_LATE' | 'STALE' }
>;
type PendingRow = Extract<
  RestockApplicationLedgerRow,
  { state: 'PENDING_DELIVERY' }
>;
type Candidate = Extract<RestockCandidateResult, { action: 'candidate' }>;
const HOLD = Object.freeze({ action: 'hold' as const });
const ACK = Object.freeze({ action: 'ack_recorded' as const });

const logger = new Logger('RestockApplicationCoordinator');

/**
 * S29a (2)/(3): what one application attempt did and why. `retry` marks a
 * transient hold the poller may repeat (never after `retryUntilMs`, the
 * decision's `applyBefore`); `sent` is true once Meta accepted the notice,
 * even when a later local step held. Only holds BEFORE the claim are ever
 * retryable: after `SEND_STARTED` the ledger forbids a second send.
 */
export type RestockApplyReason =
  | 'sent'
  | 'stale'
  | 'decision_pending'
  | 'human_mode'
  | RestockCandidateHoldReason
  | 'candidate_hold'
  | 'candidate_mismatch'
  | 'invalid_text'
  | 'prepare_hold'
  | 'claim_hold'
  | 'post_claim_check'
  | 'send_failed'
  | 'acceptance_unrecorded'
  | 'ack_failed'
  | 'unexpected_error';
export type RestockApplyOutcome = Readonly<{
  action: 'hold' | 'pending' | 'ack_recorded';
  reason?: RestockApplyReason;
  retry?: boolean;
  sent?: boolean;
  retryUntilMs?: number;
}>;
const TRANSIENT_CANDIDATE: ReadonlySet<string> = new Set([
  'context_read_failed',
  'decision_read_failed',
  'decision_unparsable',
  'unexpected_error',
  'candidate_hold',
]);
function outcome(
  action: RestockApplyOutcome['action'],
  reason: RestockApplyReason,
  extra: { retry?: boolean; sent?: boolean; retryUntilMs?: number } = {},
): RestockApplyOutcome {
  const retryUntilMs = extra.retryUntilMs;
  return Object.freeze({
    action,
    reason,
    retry: extra.retry ?? false,
    sent: extra.sent ?? false,
    ...(retryUntilMs !== undefined && Number.isFinite(retryUntilMs)
      ? { retryUntilMs }
      : {}),
  });
}

function format(decision: RestockDecisionResolved): string {
  const { productName, sku } = decision.snapshot;
  const subject = sku ? `${productName} (SKU: ${sku})` : productName;
  if (decision.resolution.action !== 'PROVIDE_RESTOCK_ESTIMATE') {
    return (
      '¡Gracias por la espera! 😊 Por ahora el equipo no pudo confirmar un ' +
      `estimado de reposición para «${subject}».`
    );
  }
  const days = decision.resolution.restockDays;
  const label = days === 1 ? '1 día' : `${days} días`;
  return (
    `¡Gracias por la espera! 😊 El equipo nos confirmó un estimado de ${label} ` +
    `para la reposición de «${subject}», contados desde su confirmación. ` +
    `La fecha puede variar. ${BACKORDER_OFFER_CLOSING}`
  );
}

async function readStyle(
  ports: Ports,
  senderId: string,
): Promise<CustomerStyle | null> {
  if (ports.customerStyle === undefined) return null;
  try {
    return await ports.customerStyle(senderId);
  } catch {
    return null;
  }
}

/** Trusted-adapter orchestration, not Meta fencing/device delivery.
 * No internal retries or legacy markers; each outcome tells the poller whether
 * a retry is safe (only holds before the claim). Closes only after a matching
 * durable ACK; ambiguous SEND_STARTED remains started. History/owner
 * guarantees belong to adapters. */
export class RestockApplicationCoordinator {
  constructor(
    private readonly ports: Ports,
    private readonly branchId: string,
    private readonly receivingPhoneNumberId: string,
    private readonly clock: () => Date,
    private readonly tokenFactory: () => string = randomUUID,
  ) {}

  private handoffHold(senderId: string) {
    const { isHumanMode } = this.ports;
    return checkHandoffSendHold(
      isHumanMode === undefined
        ? undefined
        : { isHumanMode: (id) => isHumanMode.call(this.ports, id) },
      senderId,
    );
  }

  private offerCapability(): BackorderOfferCapability | null {
    try {
      return this.ports.backorderOffer?.() ?? null;
    } catch {
      return null;
    }
  }

  private async readStatedQuantity(
    capability: BackorderOfferCapability,
    senderId: string,
    decision: RestockDecisionResolved,
  ): Promise<number | null> {
    try {
      return await capability.statedQuantity(
        senderId,
        decision.snapshot.productId,
        decision.snapshot.variantId,
      );
    } catch {
      return null;
    }
  }

  /**
   * natural-language T23 (S25c): the bulk unit noted with the request, or
   * null (unit product, no capability method, a failing read, or an unknown
   * value).
   */
  private async readQuantityUnit(
    capability: BackorderOfferCapability,
    senderId: string,
    decision: RestockDecisionResolved,
  ): Promise<'kg' | 'l' | null> {
    try {
      if (typeof capability.quantityUnit !== 'function') return null;
      const unit = await capability.quantityUnit(
        senderId,
        decision.snapshot.productId,
        decision.snapshot.variantId,
      );
      return unit === 'kg' || unit === 'l' ? unit : null;
    } catch {
      return null;
    }
  }

  /**
   * The estimate with the offer and its two reply buttons; plain text with
   * the same wording when the sender cannot send buttons. A rejected send is
   * never retried as text (the buttons may already be out): it propagates to
   * the caller's HOLD like a rejected text.
   */
  private async sendOffer(
    senderId: string,
    decisionId: string,
    text: string,
    style: CustomerStyle | null,
  ): Promise<{ providerMessageId: string }> {
    const { sendInteractive, sendText } = this.ports;
    if (sendInteractive === undefined)
      return sendText.call(this.ports, { to: senderId, text });
    const prompt =
      style === null
        ? BACKORDER_OFFER_PROMPT
        : applyCustomerStyle(BACKORDER_OFFER_PROMPT, style);
    return sendInteractive.call(this.ports, {
      to: senderId,
      body: text,
      interactive: {
        type: 'buttons',
        buttons: backorderOfferButtons(decisionId),
      },
      shortBody: prompt,
    });
  }

  private async armOffer(
    capability: BackorderOfferCapability,
    senderId: string,
    decision: RestockDecisionResolved,
    statedQuantity: number | null,
    quantityUnit: 'kg' | 'l' | null = null,
  ): Promise<void> {
    try {
      const { resolution, snapshot } = decision;
      const estimatedAt =
        resolution.action === 'PROVIDE_RESTOCK_ESTIMATE'
          ? backorderEstimatedAt(resolution.resolvedAt, resolution.restockDays)
          : null;
      if (estimatedAt === null) return;
      const armed = await capability.arm({
        senderId,
        decisionId: decision.id,
        productId: snapshot.productId,
        variantId: snapshot.variantId,
        productName: snapshot.productName,
        estimatedAt,
        statedQuantity,
        ...(quantityUnit === null ? {} : { quantityUnit }),
      });
      if (!armed)
        logger.warn('backorder offer was sent but could not be armed');
    } catch (error) {
      logger.warn(
        `backorder offer was sent but could not be armed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }

  async applyOnce(
    senderId: string,
    sourceRequestId: string,
  ): Promise<RestockApplyOutcome> {
    const branchId = this.branchId;
    const phone = this.receivingPhoneNumberId;
    const ports = this.ports;
    const clock = this.clock;
    const tokenFactory = this.tokenFactory;
    // Where an unexpected throw happened decides whether a retry is safe.
    let stage: 'before_claim' | 'claimed' | 'sending' | 'sent' = 'before_claim';
    let windowEnd: number | undefined;
    try {
      const candidate = await ports.pollForSender(senderId, sourceRequestId);
      if (candidate.action === 'pending')
        return outcome('pending', 'decision_pending');
      if (candidate.action !== 'candidate') {
        const reason: RestockApplyReason =
          ('reason' in candidate ? candidate.reason : undefined) ??
          'candidate_hold';
        return outcome('hold', reason, {
          retry: TRANSIENT_CANDIDATE.has(reason),
        });
      }
      const { decision, context } = candidate;
      if (
        context.reservation.senderId !== senderId ||
        context.reservation.requestKey !== sourceRequestId ||
        decision.sourceRequestId !== sourceRequestId ||
        decision.snapshot.branchId !== branchId
      )
        return outcome('hold', 'candidate_mismatch');
      windowEnd = Date.parse(decision.applyBefore);
      const transient = (reason: RestockApplyReason) =>
        outcome('hold', reason, { retry: true, retryUntilMs: windowEnd });
      // S7: no notice while the conversation is HUMAN (or the mode is
      // unreadable). `pending` before any durable step makes the poller
      // retry; an already expired candidate goes on (it never sends).
      if (
        candidate.classification.action === 'ready' &&
        (await this.handoffHold(senderId)).hold
      )
        return outcome('pending', 'human_mode');
      // S1: read before the claim; nothing async between the final check
      // and the send. A missing or failed read keeps the usted copy.
      const style = await readStyle(ports, senderId);
      const text =
        style === null
          ? format(decision)
          : applyCustomerStyle(format(decision), style);
      if (!text.trim() || text.length > 4096)
        return outcome('hold', 'invalid_text');
      // Restock backorder S1: only the estimate carries the offer. The count
      // the customer stated is read here, before the claim, for the same
      // reason as the style: nothing async between the final check and send.
      const offered = decision.resolution.action === 'PROVIDE_RESTOCK_ESTIMATE';
      const capability = offered ? this.offerCapability() : null;
      const statedQuantity =
        capability === null
          ? null
          : await this.readStatedQuantity(capability, senderId, decision);
      // T23 (S25c): read before the claim too (bulk amounts are kilos).
      const quantityUnit =
        capability === null
          ? null
          : await this.readQuantityUnit(capability, senderId, decision);
      const prepared = await ports.preparePending(candidate);
      if (prepared.action !== 'prepared') return transient('prepare_hold');
      const sendToken = tokenFactory();
      const claimed = await ports.claimPending(
        candidate,
        prepared.row,
        sendToken,
      );
      // A claim hold changed nothing durable (collision, lock, provider
      // window not yet provable): safe to retry inside the send window.
      if (claimed.action !== 'started' && claimed.action !== 'stale')
        return transient('claim_hold');
      let terminal;
      if (claimed.action === 'stale') terminal = claimed.row;
      else {
        stage = 'claimed';
        const { row, evidence } = claimed;
        // natural-language T22 (verify of 769dbf6b): a staff claim may have
        // landed while the claim was taken. A HUMAN (or unreadable) mode
        // sends nothing. The ledger is SEND_STARTED now, so this hold is
        // final (no resend after SEND_STARTED); it is read before the
        // post-claim check so nothing async sits between that check and send.
        if ((await this.handoffHold(senderId)).hold)
          return outcome('hold', 'human_mode');
        const now = Date.prototype.toISOString.call(clock());
        const nowMs = Date.parse(now);
        const providerMs = Number(evidence.providerTimestampSeconds) * 1000;
        const policy = classifyRestockApplication({
          senderId,
          branchId,
          reservation: context.reservation,
          backendDecisionId: context.backendDecisionId,
          decision,
          now,
        });
        if (
          policy.action !== 'ready' ||
          candidate.classification.action !== 'ready' ||
          policy.attemptId !== candidate.classification.attemptId ||
          policy.decisionId !== candidate.classification.decisionId
        )
          return outcome('hold', 'post_claim_check');
        const expected = normalizeRestockApplicationLedgerRow({
          state: 'SEND_STARTED',
          senderId,
          sourceRequestId,
          branchId,
          decisionId: decision.id,
          resolutionVersion: 2,
          attemptId: policy.attemptId,
          resolvedAt: decision.resolution.resolvedAt,
          applyBefore: decision.applyBefore,
          sendToken,
          attemptedAt: row.attemptedAt,
        });
        if (
          !expected ||
          !isDeepStrictEqual(row, expected) ||
          policy.decisionId !== row.decisionId ||
          evidence.senderId !== senderId ||
          evidence.sourceRequestId !== sourceRequestId ||
          evidence.receivingPhoneNumberId !== phone ||
          !(nowMs >= Date.parse(row.attemptedAt)) ||
          !(providerMs <= nowMs && nowMs < providerMs + 86_400_000) ||
          !(Date.parse(evidence.observedAt) <= nowMs)
        )
          return outcome('hold', 'post_claim_check');
        // Nothing asynchronous may intervene between the final check and send.
        stage = 'sending';
        const receipt = offered
          ? await this.sendOffer(senderId, decision.id, text, style)
          : await ports.sendText({ to: senderId, text });
        stage = 'sent';
        const providerAcceptedObservedAt =
          Date.prototype.toISOString.call(clock());
        // Meta accepted the estimate: the offer it carries can now be armed.
        // Best effort and before the acceptance is recorded, so a failure
        // here never touches HOLD/ACK semantics (the message already went).
        if (capability !== null)
          await this.armOffer(
            capability,
            senderId,
            decision,
            statedQuantity,
            quantityUnit,
          );
        const event = Object.freeze({
          kind: 'provider_accepted' as const,
          attemptId: row.attemptId,
          sendToken,
          providerMessageId: receipt.providerMessageId,
          providerAcceptedObservedAt,
        });
        const acceptance = classifyRestockApplicationAcceptance({ row, event });
        if (acceptance.action !== 'propose_cas')
          return outcome('hold', 'acceptance_unrecorded', { sent: true });
        const recorded = await ports.recordAcceptance({ row, event });
        if (
          (recorded.action !== 'updated' && recorded.action !== 'replay') ||
          !isDeepStrictEqual(recorded.row, acceptance.next)
        )
          return outcome('hold', 'acceptance_unrecorded', { sent: true });
        terminal = recorded.row;
      }
      const sent = stage === 'sent';
      const finished = await this.finish(
        terminal,
        senderId,
        sourceRequestId,
        decision.id,
        context.backendDecisionId,
      );
      if (finished.action !== 'ack_recorded')
        return outcome('hold', 'ack_failed', { sent });
      return outcome('ack_recorded', sent ? 'sent' : 'stale', { sent });
    } catch {
      if (stage === 'sending') return outcome('hold', 'send_failed');
      if (stage === 'sent')
        return outcome('hold', 'acceptance_unrecorded', { sent: true });
      if (stage === 'claimed') return outcome('hold', 'post_claim_check');
      return outcome('hold', 'unexpected_error', {
        retry: true,
        retryUntilMs: windowEnd,
      });
    }
  }

  /**
   * Expired-only on-demand reconciliation. It NEVER sends Meta: only an
   * already-expired (`stale`) candidate is eligible, and every persisted or
   * freshly claimed terminal is `STALE`. SEND_STARTED / PROVIDER_ACCEPTED / a
   * claim race therefore hold without resend, expiry fabrication or closure.
   * The old request identity is taken only from the trusted recorded snapshot
   * (`pollForSender`), never from the current customer/product/source turn.
   */
  async reconcileExpiredOnce(
    senderId: string,
    sourceRequestId: string,
  ): Promise<typeof HOLD | typeof ACK> {
    const branchId = this.branchId;
    const ports = this.ports;
    try {
      const candidate = await ports.pollForSender(senderId, sourceRequestId);
      if (candidate.action !== 'candidate') return HOLD;
      const { decision, context } = candidate;
      if (
        context.reservation.senderId !== senderId ||
        context.reservation.requestKey !== sourceRequestId ||
        decision.sourceRequestId !== sourceRequestId ||
        decision.snapshot.branchId !== branchId
      )
        return HOLD;
      if (candidate.classification.action !== 'stale') return HOLD;
      let pending: PendingRow | undefined;
      const read = ports.readByDecision;
      if (typeof read === 'function') {
        const found = await read(context.backendDecisionId);
        if (found.action === 'hold') return HOLD;
        if (found.action === 'found') {
          if (found.row.state === 'STALE') {
            if (!this.matchesExpiredSnapshot(found.row, candidate)) return HOLD;
            return this.finish(
              found.row,
              senderId,
              sourceRequestId,
              decision.id,
              context.backendDecisionId,
            );
          }
          if (found.row.state !== 'PENDING_DELIVERY') return HOLD;
          pending = found.row;
        }
      }
      if (!pending) {
        const prepared = await ports.preparePending(candidate);
        if (prepared.action !== 'prepared') return HOLD;
        pending = prepared.row;
      }
      const claimed = await ports.claimPending(
        candidate,
        pending,
        this.tokenFactory(),
      );
      if (claimed.action !== 'stale') return HOLD;
      if (!this.matchesExpiredSnapshot(claimed.row, candidate)) return HOLD;
      return this.finish(
        claimed.row,
        senderId,
        sourceRequestId,
        decision.id,
        context.backendDecisionId,
      );
    } catch {
      return HOLD;
    }
  }

  /** A persisted STALE row must equal the derived snapshot in every field; a
   * `normalize` round-trip also proves a valid stale timestamp, not just a
   * matching decision id. */
  private matchesExpiredSnapshot(
    row: RestockApplicationLedgerRow,
    candidate: Candidate,
  ): boolean {
    if (row.state !== 'STALE') return false;
    const derived = normalizeRestockApplicationLedgerRow({
      state: 'STALE',
      senderId: candidate.context.reservation.senderId,
      sourceRequestId: candidate.context.reservation.requestKey,
      branchId: this.branchId,
      decisionId: candidate.decision.id,
      resolutionVersion: 2,
      attemptId: candidate.classification.attemptId,
      resolvedAt: candidate.decision.resolution.resolvedAt,
      applyBefore: candidate.decision.applyBefore,
      staleObservedAt: row.staleObservedAt,
    });
    return derived !== null && isDeepStrictEqual(row, derived);
  }

  /** Shared terminal tail: report the outcome, durably ACK it, then close the
   * exact local record. Used by `applyOnce` (send or stale) and the expired-only
   * reconciliation; it never sends and never retries. */
  private async finish(
    terminal: TerminalRow,
    senderId: string,
    sourceRequestId: string,
    expectedDecisionId: string,
    expectedBackendDecisionId: string,
  ): Promise<typeof HOLD | typeof ACK> {
    const ports = this.ports;
    const branchId = this.branchId;
    try {
      // Bind the exact terminal to the trusted candidate before any report.
      if (
        terminal.senderId !== senderId ||
        terminal.sourceRequestId !== sourceRequestId ||
        terminal.branchId !== branchId ||
        terminal.decisionId !== expectedDecisionId ||
        terminal.decisionId !== expectedBackendDecisionId
      )
        return HOLD;
      const outcome = prepareRestockApplicationOutcome(terminal);
      if (outcome.action !== 'prepared') return HOLD;
      const receipt = await ports.recordRestockApplicationOutcome(
        outcome.decisionId,
        outcome.request,
      );
      const ack = await ports.recordOutcomeAck(terminal, receipt);
      if (ack.action !== 'recorded' && ack.action !== 'replay') return HOLD;
      const verified = classifyRestockApplicationAckRecord(
        terminal,
        receipt,
        ack.record,
      );
      if (verified.action !== 'replay') return HOLD;
      const { record } = verified;
      const { row } = record;
      if (
        row.senderId !== senderId ||
        row.sourceRequestId !== sourceRequestId ||
        row.branchId !== branchId ||
        row.decisionId !== expectedDecisionId ||
        row.decisionId !== expectedBackendDecisionId
      )
        return HOLD;
      const closed = await ports.closeAcknowledged(record);
      return closed.action === 'closed' || closed.action === 'replay'
        ? ACK
        : HOLD;
    } catch {
      return HOLD;
    }
  }
}
