import { toApprovedShippingQuote } from '../../chatbot-api/domain/dtos/human-decisions-shipping-charge.dto';
import { parseMexicanWhatsAppPhone } from '../../sale-flow/domain/mexican-whatsapp-phone';
import type {
  ShippingChargeCheckoutResumer,
  ShippingChargeResumeResult,
  ShippingChargeReviewResumeInput,
} from '../../shipping-charge-reviews/domain/shipping-charge-review-resume';
import {
  ORDER_BUTTONS_PROMPT,
  orderConfirmationButtons,
} from '../domain/customer-reply';
import { MINIMAL_ORDER_SUMMARY_HEADING } from '../domain/minimal-order-confirmation';
import type { MinimalOrderService } from './minimal-order.service';
import type { MinimalShippingService } from './minimal-shipping.service';

const UNAVAILABLE: ShippingChargeResumeResult = { kind: 'unavailable' };

/**
 * Phase 2 S5: a staff-approved SHIPPING_CHARGE review resumes the customer's
 * checkout without asking them to request shipping again (mirrors
 * `MinimalZoneResumeService`). It runs OUTSIDE a customer turn (the
 * SHIPPING_CHARGE notifier), so every precondition is re-read from the
 * stored state:
 *
 *   - the sender is the customer of the review (same phone);
 *   - `MinimalShippingService.storeApprovedReviewQuote` stores the approved
 *     quote under one cart CAS only while the cart lines, prices, total and
 *     confirmed destination still equal the review pins (an expired approved
 *     quote is re-quoted once and must come back deliverable, never review);
 *   - the order summary is prepared through `MinimalOrderService`, whose
 *     pending summary stays unarmed until the notifier reports the send
 *     (`arm`), exactly like a summary sent in a turn.
 *
 * `stale` = the cart changed (the notifier ACKs STALE); `unavailable` = any
 * other miss. Both send the «pídame de nuevo el envío» notice.
 */
export class MinimalShippingReviewResumeService implements ShippingChargeCheckoutResumer {
  constructor(
    private readonly shipping: MinimalShippingService,
    private readonly order: MinimalOrderService,
  ) {}

  async prepare(
    input: ShippingChargeReviewResumeInput,
  ): Promise<ShippingChargeResumeResult> {
    const { senderId } = input;
    // The reference of the summary THIS resume prepared; only that one is
    // ever dropped (a customer turn may have armed its own meanwhile).
    let ownReference: string | null = null;
    const discardOwn = () => this.dismissOwn(senderId, ownReference);
    try {
      if (!this.order.enabled) return UNAVAILABLE;
      const phone = parseMexicanWhatsAppPhone(senderId);
      if (
        phone === null ||
        phone.phoneCountryCode !== input.intake.phoneCountryCode ||
        phone.phone !== input.intake.phone
      )
        return { kind: 'stale' };
      const approved = toApprovedShippingQuote(input.approved);
      if (approved === null) return UNAVAILABLE;
      const stored = await this.shipping.storeApprovedReviewQuote(senderId, {
        approved,
        pins: input.pins,
        expectedTotalCents: input.intake.expectedTotalCents,
      });
      if (stored.kind !== 'stored') return stored;
      // The notice has no inbound message; a synthetic id can never equal a
      // real wamid, so only a genuine later turn can answer the summary.
      const prepared = await this.order.prepareOrder(senderId, {
        receivingPhoneNumberId: input.receivingPhoneNumberId,
        senderId,
        messageId: `shipping-review-resume:${input.sourceRequestId}`,
      });
      const status = this.order.offerStatus(senderId);
      if (prepared.onSent !== undefined && status !== null && !status.armed)
        ownReference = status.reference;
      if (
        prepared.onSent === undefined ||
        status === null ||
        status.armed ||
        !prepared.reply.includes(MINIMAL_ORDER_SUMMARY_HEADING)
      ) {
        discardOwn();
        return UNAVAILABLE;
      }
      const arm = prepared.onSent;
      const buttons = orderConfirmationButtons(
        status.reference,
        ORDER_BUTTONS_PROMPT,
      );
      return {
        kind: 'resumed',
        resume: {
          summary: {
            text: prepared.reply,
            buttons: buttons.type === 'buttons' ? buttons.buttons : [],
            prompt: ORDER_BUTTONS_PROMPT,
          },
          arm,
          discard: discardOwn,
        },
      };
    } catch {
      try {
        discardOwn();
      } catch {
        // Nothing pending to drop.
      }
      return UNAVAILABLE;
    }
  }

  /** Dismiss the pending summary only while it is still the one prepared here. */
  private dismissOwn(senderId: string, reference: string | null): void {
    if (reference === null) return;
    if (this.order.offerStatus(senderId)?.reference === reference)
      this.order.dismiss(senderId);
  }
}
