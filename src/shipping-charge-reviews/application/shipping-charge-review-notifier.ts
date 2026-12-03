import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ChatbotApiClient,
  ShippingChargeDecisionsClient,
} from '../../chatbot-api/domain/chatbot-api.client';
import type { ShippingChargeApprovedResolution } from '../../chatbot-api/domain/dtos/human-decisions-shipping-charge.dto';
import type { RestockApplicationOutcomeRequest } from '../../chatbot-api/domain/dtos/human-decisions.dto';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import {
  checkHandoffSendHold,
  type HandoffModeReader,
} from '../../conversation/application/handoff-send-hold';
import {
  applyCustomerStyle,
  type CustomerStyle,
} from '../../customer-profile/domain/notice-style';
import type { CustomerInboundObservationStore } from '../../human-decisions/domain/customer-inbound-observation-store.port';
import type { WhatsappSenderPort } from '../../whatsapp/domain/whatsapp-sender.port';
import {
  SHIPPING_CHARGE_REVIEW_APPROVED_TEXT,
  SHIPPING_CHARGE_REVIEW_REJECTED_TEXT,
  SHIPPING_CHARGE_REVIEW_RESUMED_TEXT,
  SHIPPING_CHARGE_REVIEW_TEMPLATE,
  type ShippingChargeReviewDeliveryOutcome,
  type ShippingChargeReviewRequesterRow,
  type ShippingChargeReviewRequesterStore,
} from '../domain/shipping-charge-review-requester';
import type {
  ShippingChargeCheckoutResume,
  ShippingChargeResumeResult,
  ShippingChargeReviewResumeInput,
} from '../domain/shipping-charge-review-resume';

/** The fixed copy in the stored style; unchanged usted without one. */
const styled = (text: string, style: CustomerStyle | null): string =>
  style === null ? text : applyCustomerStyle(text, style);

/** WhatsApp customer service window. */
const CUSTOMER_WINDOW_MS = 86_400_000;

type AckOutcome = NonNullable<ShippingChargeReviewRequesterRow['ackOutcome']>;

export type ShippingChargeReviewNotifierPorts = ShippingChargeDecisionsClient &
  Pick<ChatbotApiClient, 'recordRestockApplicationOutcome'> &
  Pick<WhatsappSenderPort, 'sendText' | 'sendTemplate' | 'sendInteractive'> &
  Pick<CustomerInboundObservationStore, 'readLatest'> & {
    /** S10: the stored customer style; null/failure keeps the usted text. */
    customerStyle?(senderId: string): Promise<CustomerStyle | null>;
    /**
     * S5: store the approved quote and prepare the order summary for a
     * customer whose cart and destination still match the review pins.
     * Absent = no resume (the «pídame de nuevo» notice).
     */
    resumeCheckout?(
      input: ShippingChargeReviewResumeInput,
    ): Promise<ShippingChargeResumeResult>;
  } & Partial<HandoffModeReader>;

/**
 * Advances one SHIPPING_CHARGE requester row (phase 2 S4-S8), mirroring
 * `DeliveryZoneNotifier`: poll → (RESOLVED) mark SEND_STARTED → send text or
 * the `envio_revisado` template → NOTIFIED → ACK → CLOSED. Every step is a
 * status CAS, so a send happens at most once per row; a crash after
 * SEND_STARTED is recovered as DELIVERY_UNKNOWN, never resent.
 *
 * Outcome convention (DELIVERY_ZONE's): PROVIDER_ACCEPTED when the provider
 * accepted before `applyBefore`, PROVIDER_ACCEPTED_LATE after it (recorded
 * locally only), DELIVERY_UNKNOWN when the send failed. An accepted approval
 * notice whose cart changed (S6) is ACKed STALE (§7.3).
 */
export class ShippingChargeReviewNotifier {
  private readonly logger = new Logger(ShippingChargeReviewNotifier.name);

  constructor(
    private readonly store: ShippingChargeReviewRequesterStore,
    private readonly ports: ShippingChargeReviewNotifierPorts,
    private readonly receivingPhoneNumberId: string,
    private readonly clock: () => Date = () => new Date(),
    private readonly attemptIdFactory: () => string = randomUUID,
  ) {}

  async process(row: ShippingChargeReviewRequesterRow): Promise<void> {
    try {
      let current: ShippingChargeReviewRequesterRow | null = row;
      if (current.status === 'PENDING') current = await this.poll(current);
      if (current?.status === 'RESOLVED') current = await this.deliver(current);
      if (current?.status === 'SEND_STARTED')
        current = await this.recover(current);
      if (current?.status === 'NOTIFIED') await this.acknowledge(current);
    } catch (error) {
      this.logger.warn(
        `SHIPPING_CHARGE requester step failed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }

  private now(): string {
    return this.clock().toISOString();
  }

  private async poll(
    row: ShippingChargeReviewRequesterRow,
  ): Promise<ShippingChargeReviewRequesterRow | null> {
    const now = this.now();
    let decision;
    try {
      decision = await this.ports.getShippingChargeDecision(row.decisionId);
    } catch {
      await this.store.transition(row.sourceRequestId, 'PENDING', {
        lastPolledAt: now,
        updatedAt: now,
      });
      return null;
    }
    if (decision.status === 'PENDING')
      return this.store.transition(row.sourceRequestId, 'PENDING', {
        lastPolledAt: now,
        updatedAt: now,
      });
    return this.store.transition(row.sourceRequestId, 'PENDING', {
      status: 'RESOLVED',
      resolution: decision.resolution,
      applyBefore: decision.applyBefore,
      lastPolledAt: now,
      updatedAt: now,
    });
  }

  private async insideCustomerWindow(
    senderId: string,
    nowMs: number,
  ): Promise<boolean> {
    try {
      const latest = await this.ports.readLatest(
        senderId,
        this.receivingPhoneNumberId,
      );
      if (latest.kind !== 'found') return false;
      const providerMs =
        Number(latest.observation.providerTimestampSeconds) * 1000;
      return (
        Number.isSafeInteger(providerMs) &&
        providerMs <= nowMs &&
        nowMs < providerMs + CUSTOMER_WINDOW_MS
      );
    } catch {
      return false;
    }
  }

  private async deliver(
    row: ShippingChargeReviewRequesterRow,
  ): Promise<ShippingChargeReviewRequesterRow | null> {
    const { resolution, applyBefore } = row;
    if (resolution === null || applyBefore === null) return null;
    // No notice while the conversation is HUMAN (or the mode is unreadable).
    // The row stays RESOLVED, so a later tick retries it; the poll time only
    // moves it behind the other due rows.
    if ((await this.handoffHold(row.senderId)).hold) {
      const now = this.now();
      await this.store.transition(row.sourceRequestId, 'RESOLVED', {
        lastPolledAt: now,
        updatedAt: now,
      });
      return null;
    }
    const attemptedAt = this.now();
    const text = await this.insideCustomerWindow(
      row.senderId,
      Date.parse(attemptedAt),
    );
    // Read before the durable marker; nothing async between it and send.
    const style = text ? await this.customerStyle(row.senderId) : null;
    // Durable marker BEFORE the provider call: a crash after it never resends.
    const started = await this.store.transition(
      row.sourceRequestId,
      'RESOLVED',
      {
        status: 'SEND_STARTED',
        channel: text ? 'TEXT' : 'TEMPLATE',
        attemptId: this.attemptIdFactory(),
        attemptedAt,
        updatedAt: attemptedAt,
      },
    );
    if (started === null) return null;
    // S5: prepared after the durable marker so only the single winner of the
    // CAS stores the approved quote and prepares a summary. Only inside the
    // chat window and before `applyBefore`.
    const result =
      text &&
      resolution.outcome === 'APPROVED' &&
      Date.parse(attemptedAt) < Date.parse(applyBefore)
        ? await this.prepareResume(row, resolution)
        : null;
    const resume = result?.kind === 'resumed' ? result.resume : null;
    let providerMessageId: string | null = null;
    try {
      const receipt = text
        ? await this.ports.sendText({
            to: row.senderId,
            text: styled(
              resolution.outcome === 'REJECTED'
                ? SHIPPING_CHARGE_REVIEW_REJECTED_TEXT
                : resume !== null
                  ? SHIPPING_CHARGE_REVIEW_RESUMED_TEXT
                  : SHIPPING_CHARGE_REVIEW_APPROVED_TEXT,
              style,
            ),
          })
        : await this.ports.sendTemplate({
            to: row.senderId,
            ...SHIPPING_CHARGE_REVIEW_TEMPLATE,
            bodyParameters: [],
          });
      providerMessageId = receipt.providerMessageId;
    } catch (error) {
      this.logger.warn(
        `SHIPPING_CHARGE ${text ? 'text' : 'template'} send failed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
    const observed = this.now();
    const outcome: ShippingChargeReviewDeliveryOutcome =
      providerMessageId === null
        ? 'DELIVERY_UNKNOWN'
        : Date.parse(observed) < Date.parse(applyBefore)
          ? 'PROVIDER_ACCEPTED'
          : 'PROVIDER_ACCEPTED_LATE';
    const notified = await this.store.transition(
      row.sourceRequestId,
      'SEND_STARTED',
      {
        status: 'NOTIFIED',
        deliveryOutcome: outcome,
        providerMessageId,
        providerAcceptedObservedAt:
          providerMessageId === null ? null : observed,
        notifiedAt: observed,
        // S6: the planned STALE ACK (cart changed), durable for the retries.
        ackOutcome:
          result?.kind === 'stale' && outcome === 'PROVIDER_ACCEPTED'
            ? 'STALE'
            : null,
        ackedAt: null,
        updatedAt: observed,
      },
    );
    if (resume !== null) {
      if (providerMessageId === null) this.discardResume(resume);
      else await this.sendSummary(row.senderId, resume, style);
    }
    return notified;
  }

  /** Any failure (or no capability) is `unavailable`: the S6 notice. */
  private async prepareResume(
    row: ShippingChargeReviewRequesterRow,
    approved: ShippingChargeApprovedResolution,
  ): Promise<ShippingChargeResumeResult> {
    if (this.ports.resumeCheckout === undefined) return { kind: 'unavailable' };
    try {
      return await this.ports.resumeCheckout({
        senderId: row.senderId,
        sourceRequestId: row.sourceRequestId,
        intake: row.intake,
        pins: row.pins,
        approved,
        receivingPhoneNumberId: this.receivingPhoneNumberId,
      });
    } catch {
      return { kind: 'unavailable' };
    }
  }

  /**
   * S5: the order summary right after the accepted notice. Buttons when the
   * sender supports them, the same text otherwise. The pending summary is
   * armed only once Meta accepted it, exactly like a summary sent in a turn.
   */
  private async sendSummary(
    senderId: string,
    resume: ShippingChargeCheckoutResume,
    style: CustomerStyle | null,
  ): Promise<void> {
    try {
      // The mode is read right before each send.
      if ((await this.handoffHold(senderId)).hold) {
        this.discardResume(resume);
        return;
      }
      const body = styled(resume.summary.text, style);
      let accepted = false;
      if (this.ports.sendInteractive !== undefined) {
        try {
          await this.ports.sendInteractive({
            to: senderId,
            body,
            interactive: { type: 'buttons', buttons: resume.summary.buttons },
            shortBody: styled(resume.summary.prompt, style),
          });
          accepted = true;
        } catch (error) {
          this.logger.warn(
            `SHIPPING_CHARGE summary buttons failed; sending text: ${error instanceof Error ? error.name : 'unknown'}`,
          );
        }
      }
      if (!accepted) await this.ports.sendText({ to: senderId, text: body });
      resume.arm();
    } catch (error) {
      this.discardResume(resume);
      this.logger.warn(
        `SHIPPING_CHARGE summary send failed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }

  private discardResume(resume: ShippingChargeCheckoutResume): void {
    try {
      resume.discard();
    } catch {
      // A pending summary that cannot be dropped still expires by itself.
    }
  }

  private handoffHold(senderId: string) {
    const { isHumanMode } = this.ports;
    return checkHandoffSendHold(
      isHumanMode === undefined
        ? undefined
        : { isHumanMode: (id) => isHumanMode.call(this.ports, id) },
      senderId,
    );
  }

  /** Never throws: a missing or failed profile read sends the usted text. */
  private async customerStyle(senderId: string): Promise<CustomerStyle | null> {
    if (this.ports.customerStyle === undefined) return null;
    try {
      return await this.ports.customerStyle(senderId);
    } catch {
      return null;
    }
  }

  /** SEND_STARTED found on a later pass = crashed mid-send: unknown, no resend. */
  private recover(
    row: ShippingChargeReviewRequesterRow,
  ): Promise<ShippingChargeReviewRequesterRow | null> {
    const now = this.now();
    return this.store.transition(row.sourceRequestId, 'SEND_STARTED', {
      status: 'NOTIFIED',
      deliveryOutcome: 'DELIVERY_UNKNOWN',
      providerMessageId: null,
      providerAcceptedObservedAt: null,
      notifiedAt: now,
      ackOutcome: null,
      ackedAt: null,
      updatedAt: now,
    });
  }

  private async acknowledge(
    row: ShippingChargeReviewRequesterRow,
  ): Promise<void> {
    const now = this.now();
    const request = ackRequest(row);
    const insideAckWindow =
      row.applyBefore !== null &&
      row.resolution !== null &&
      Date.parse(now) >= Date.parse(row.resolution.resolvedAt) &&
      Date.parse(now) < Date.parse(row.applyBefore);
    if (
      request === null ||
      row.deliveryOutcome === 'PROVIDER_ACCEPTED_LATE' ||
      !insideAckWindow
    ) {
      await this.close(row, null, now);
      return;
    }
    try {
      await this.ports.recordRestockApplicationOutcome(row.decisionId, request);
    } catch (error) {
      // 4xx (conflict, window, not found) will never succeed: close locally.
      // Transport/5xx/429 stay NOTIFIED for the next pass (same attemptId).
      if (
        error instanceof ChatbotApiError &&
        error.statusCode !== null &&
        error.statusCode >= 400 &&
        error.statusCode < 500 &&
        error.statusCode !== 429
      )
        await this.close(row, null, now);
      return;
    }
    await this.close(row, request.outcome, now);
  }

  private async close(
    row: ShippingChargeReviewRequesterRow,
    ackOutcome: AckOutcome | null,
    now: string,
  ): Promise<void> {
    await this.store.transition(row.sourceRequestId, 'NOTIFIED', {
      status: 'CLOSED',
      ackOutcome,
      ackedAt: ackOutcome === null ? null : now,
      updatedAt: now,
    });
  }
}

/**
 * DELIVERY_ZONE-identical ACK body (fields-s7.md §7.3) built only from
 * persisted evidence. A planned STALE (S6: accepted notice, cart changed)
 * carries no send evidence.
 */
function ackRequest(
  row: ShippingChargeReviewRequesterRow,
): RestockApplicationOutcomeRequest | null {
  const { attemptId, attemptedAt, deliveryOutcome } = row;
  if (attemptId === null || attemptedAt === null || deliveryOutcome === null)
    return null;
  if (deliveryOutcome === 'DELIVERY_UNKNOWN')
    return {
      attemptId,
      expectedResolutionVersion: 2,
      outcome: 'DELIVERY_UNKNOWN',
      attemptedAt,
      ...(row.providerMessageId === null
        ? {}
        : { providerMessageId: row.providerMessageId }),
    };
  if (
    deliveryOutcome === 'PROVIDER_ACCEPTED' &&
    row.ackOutcome === 'STALE' &&
    row.ackedAt === null
  )
    return { attemptId, expectedResolutionVersion: 2, outcome: 'STALE' };
  if (row.providerMessageId === null || row.providerAcceptedObservedAt === null)
    return null;
  return {
    attemptId,
    expectedResolutionVersion: 2,
    outcome: deliveryOutcome,
    attemptedAt,
    providerMessageId: row.providerMessageId,
    providerAcceptedObservedAt: row.providerAcceptedObservedAt,
  };
}
