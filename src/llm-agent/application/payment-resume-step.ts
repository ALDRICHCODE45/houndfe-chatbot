import type { CustomerStyle } from '../domain/customer-style';

/**
 * Audit S23a (odd/tasks/audit-fixes.md): a team answer (EXPIRATION decision,
 * CLARIFICATION reply) delivered while the customer has a placed order that
 * is still unpaid ends with the payment step to resume: «Su pedido {folio}
 * sigue pendiente de pago. ¿Cómo desea pagar?» and the payment buttons.
 *
 * Owned by the llm-agent side (it knows the cart, the order summary, the
 * checkout confirmation and the payment offer); implemented by
 * `MinimalCatalogAgentService`. Leaf file on purpose (no Nest module
 * imports): the human-decisions and human-requests modules depend on it
 * while `LlmAgentModule` imports them.
 */
export interface PaymentResumeStep {
  /** The resume copy in the customer's style (appended after a blank line). */
  text: string;
  /** One reply button per shown payment method, bound to the sale. */
  buttons: ReadonlyArray<{ id: string; title: string }>;
  /** Short body of the buttons when the whole text exceeds Meta's limit. */
  shortBody: string;
  /** The offer a typed method («transferencia») answers afterwards. */
  paymentOffer: { saleId: string };
}

export interface PaymentResumeStepPort {
  /**
   * The step to resume, or `null` unless the customer has an unpaid placed
   * order, an empty cart and no open order summary / checkout confirmation.
   * `style` null → usted. May reject (callers send the answer unchanged).
   */
  paymentResumeStep(
    senderId: string,
    style: CustomerStyle | null,
  ): Promise<PaymentResumeStep | null>;
  /**
   * Records the delivered message `text` (answer + step) as the bot's last
   * message together with the step's payment offer. Synchronous; may throw
   * (callers never let it affect the message already sent).
   */
  recordPaymentResume(
    senderId: string,
    text: string,
    step: PaymentResumeStep,
  ): void;
}

/**
 * Late-bound holder: provided by `PaymentResumeStepModule`, registered by
 * `LlmAgentModule` at boot. Until then `current()` is `null` (answers are
 * sent unchanged).
 */
export class PaymentResumeStepRegistry {
  private port: PaymentResumeStepPort | null = null;

  register(port: PaymentResumeStepPort): void {
    this.port = port;
  }

  current(): PaymentResumeStepPort | null {
    return this.port;
  }

  /** A port resolved at call time: `null` step / no-op record while empty. */
  lateBound(): PaymentResumeStepPort {
    return {
      paymentResumeStep: (senderId, style) =>
        this.port?.paymentResumeStep(senderId, style) ?? Promise.resolve(null),
      recordPaymentResume: (senderId, text, step) =>
        this.port?.recordPaymentResume(senderId, text, step),
    };
  }
}

/** The team answer followed by a blank line and the resume step. */
export function withPaymentResumeStep(
  answer: string,
  step: PaymentResumeStep,
): string {
  return `${answer}\n\n${step.text}`;
}

/** Reads the step; a missing port or any failure is `null` (never blocks). */
export async function readPaymentResumeStep(
  port: PaymentResumeStepPort | undefined,
  senderId: string,
  style: CustomerStyle | null,
): Promise<PaymentResumeStep | null> {
  if (port === undefined) return null;
  try {
    return (await port.paymentResumeStep(senderId, style)) ?? null;
  } catch {
    return null;
  }
}

/** Records the delivered message; a failure is swallowed (already sent). */
export function recordPaymentResumeSafely(
  port: PaymentResumeStepPort | undefined,
  senderId: string,
  text: string,
  step: PaymentResumeStep,
): void {
  if (port === undefined) return;
  try {
    port.recordPaymentResume(senderId, text, step);
  } catch {
    // The message is out; a lost record only loses the typed-method shortcut.
  }
}
