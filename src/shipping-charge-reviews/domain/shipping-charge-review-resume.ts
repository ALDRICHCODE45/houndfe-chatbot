import type {
  ShippingChargeApprovedResolution,
  ShippingChargeIntakeInput,
} from '../../chatbot-api/domain/dtos/human-decisions-shipping-charge.dto';
import type { ShippingChargeReviewPins } from './shipping-charge-review-requester';

/**
 * Phase 2 S5: what the SHIPPING_CHARGE notifier needs to resume a checkout
 * that was waiting for the staff's shipping-charge review. The capability
 * lives in the LLM agent module (it owns the cart, shipping and order
 * summary); the notifier only sees this port, exactly like
 * `DeliveryZoneResumeRegistry`.
 */
export interface ShippingChargeReviewResumeInput {
  senderId: string;
  sourceRequestId: string;
  /** The §7.1 body the review was asked with (phone, expected total). */
  intake: ShippingChargeIntakeInput;
  /** Cart lines (with prices) and confirmed destination at intake. */
  pins: ShippingChargeReviewPins;
  /** The staff-approved quote (§7.2 APPROVED resolution). */
  approved: ShippingChargeApprovedResolution;
  receivingPhoneNumberId: string;
}

/**
 * A checkout ready to send: the order summary over the approved quote.
 * Text is unstyled usted copy; the notifier applies the stored style.
 */
export interface ShippingChargeCheckoutResume {
  readonly summary: {
    readonly text: string;
    readonly buttons: ReadonlyArray<{ id: string; title: string }>;
    /** Short body used when the summary exceeds Meta's interactive limit. */
    readonly prompt: string;
  };
  /** Arms the pending summary; call ONLY after Meta accepted the summary. */
  arm(): void;
  /** Drops the pending summary when it will not (or could not) be delivered. */
  discard(): void;
}

/**
 * - `resumed`: the approved quote is stored and the summary is prepared.
 * - `stale`: the cart changed since the review (lines, prices, destination,
 *   customer, or another delivery/pickup choice): ACK STALE (§7.3).
 * - `unavailable`: the checkout cannot resume for another reason (order in
 *   flight, re-quote not deliverable, cart write lost, no capability).
 */
export type ShippingChargeResumeResult =
  | { kind: 'resumed'; resume: ShippingChargeCheckoutResume }
  | { kind: 'stale' }
  | { kind: 'unavailable' };

export interface ShippingChargeCheckoutResumer {
  /** Never throws; nothing stays pending unless `resumed`. */
  prepare(
    input: ShippingChargeReviewResumeInput,
  ): Promise<ShippingChargeResumeResult>;
}

/**
 * Late-bound holder of the resumer. The LLM agent module registers itself at
 * boot; the notifier resolves it at call time. Until one is registered an
 * approval gets the «pídame de nuevo el envío» notice (no resume).
 */
export class ShippingChargeReviewResumeRegistry {
  private resumer: ShippingChargeCheckoutResumer | null = null;

  register(resumer: ShippingChargeCheckoutResumer): void {
    this.resumer = resumer;
  }

  current(): ShippingChargeCheckoutResumer | null {
    return this.resumer;
  }
}
