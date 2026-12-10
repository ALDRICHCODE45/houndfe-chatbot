import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  CHATBOT_API_CLIENT,
  type ChatbotApiClient,
} from '../../chatbot-api/domain/chatbot-api.client';
import type { PaymentDetail } from '../../chatbot-api/domain/dtos/payment-details.dto';
import { PAY_IN_STORE_SALE_ALREADY_PAID } from '../../chatbot-api/domain/dtos/pay-in-store.dto';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import {
  CONVERSATION_STORE,
  type ConversationStore,
} from '../../conversation/domain/conversation-store';
import {
  HumanRequestCreateService,
  type AskTeamOutcome,
} from '../../human-requests/application/human-request-create.service';
import {
  payInStoreConfirmButtons,
  paymentMethodButtons,
  type CustomerReplyInteractive,
} from '../domain/customer-reply';
import {
  PAY_IN_STORE_CONFIRM_ASK,
  PAY_IN_STORE_CONFIRM_PROMPT,
  pickupPaymentChoiceReply,
} from '../domain/order-payment';
import { isPayRemainderRequest } from '../domain/minimal-order-requests';
import {
  PAY_IN_STORE_FAILED_REPLY,
  payInStoreHeldReply,
} from '../../pay-in-store/domain/pay-in-store-copy';
import {
  PAYMENT_METHODS,
  paymentMethodsFor,
  type PaymentMethod,
} from '../domain/payment-methods';
import {
  ReceiptReviewStatusRegistry,
  type ReceiptReviewStatusPort,
} from '../domain/receipt-review-status';
import { bold, money, sectionTitle } from '../domain/whatsapp-format';
import { STORE_CREDIT_REST_UNREAD_REPLY } from '../domain/store-credit';
import { parseMexicanWhatsAppPhone } from '../../sale-flow/domain/mexican-whatsapp-phone';
import {
  parseMinimalCart,
  type MinimalCartState,
} from './minimal-cart.service';

/** Asked right after the folio; one button per payment method. */
export const MINIMAL_PAYMENT_QUESTION =
  'Para terminar solo falta el pago. ¿Cómo desea pagar?';
/** Short body for the buttons when the reply text exceeds Meta's limit. */
export const MINIMAL_PAYMENT_BUTTONS_PROMPT = '¿Cómo desea pagar?';
/** The order is paid: no methods, no details, no team request (S6). */
export const MINIMAL_PAYMENT_ALREADY_PAID_REPLY = 'Su pedido ya está pagado.';
/**
 * S6: a payment question while a NEW cart exists after a paid order. The paid
 * order has nothing to pay and the new one is not registered yet, so no bank
 * details exist to share; the team is never asked for them.
 */
export const MINIMAL_PAYMENT_NEW_ORDER_REPLY =
  'Su pedido anterior ya está pagado. Los datos de pago de su nuevo pedido se los comparto en cuanto lo confirme.';
/**
 * Retest S3 (N19): the placed order already has a receipt in review. No bank
 * details (a second transfer is the risk) and no team request.
 */
export function minimalReceiptInReviewReply(folio: string | null): string {
  const order = folio === null ? 'del pedido' : `del pedido ${folio}`;
  return `Ya recibimos su comprobante ${order} y lo estamos revisando; no hace falta que vuelva a pagar. Le aviso en cuanto quede confirmado.`;
}
/**
 * natural-language T3 (S3): «ya pagué» typed while the placed order is
 * unpaid and no receipt is in review: ask for the receipt photo, as the
 * payment step does.
 */
export function minimalReportedPaymentReply(folio: string | null): string {
  const order = folio === null ? '' : ` del pedido ${folio}`;
  return `Gracias. Para confirmar su pago${order}, envíe aquí la foto de su comprobante de transferencia.`;
}
/**
 * natural-language T3 (S3): «ya pagué» for an order held to pay in store:
 * the store records a payment at the counter; a transfer needs the photo.
 */
export function minimalHeldReportedPaymentReply(folio: string | null): string {
  const order = folio === null ? 'Su pedido' : `Su pedido ${folio}`;
  return `${order} está apartado para pagar en tienda; el pago en caja lo registra el equipo. Si pagó por transferencia, envíe aquí la foto de su comprobante de transferencia.`;
}
/**
 * Audit S23a: the payment step a team answer ends with while the placed
 * order is unpaid (usted base; tú via the customer-style pairs).
 */
export function minimalPaymentResumeText(folio: string | null): string {
  const order = folio === null ? 'Su pedido' : `Su pedido ${folio}`;
  return `${order} sigue pendiente de pago. ${MINIMAL_PAYMENT_BUTTONS_PROMPT}`;
}
/**
 * natural-language T14 (S18): the bank details could not be read for an
 * order that is not this chat's placed order (no team request exists for
 * it, so nothing is promised).
 */
export const MINIMAL_PAYMENT_DETAILS_RETRY_REPLY =
  'No pude obtener los datos de pago en este momento. Intente de nuevo en unos minutos.';
export const MINIMAL_PAYMENT_UNAVAILABLE_REPLY =
  'No pude obtener los datos en este momento; ya le avisé al equipo y se los comparto en cuanto estén.';

/**
 * Transfer instructions from the backend's active bank account, as a block
 * (message formatting S2): bold title, one bold label per line, the photo
 * instruction apart. F3b-fix H2: values are shown exactly as configured
 * (never `plain`: a CLABE, account or masked «****6789» must stay intact);
 * a missing or empty value omits its line.
 */
export function minimalPaymentInstructions(
  detail: Pick<
    PaymentDetail,
    'bankName' | 'beneficiary' | 'clabe' | 'accountNumber'
  >,
): string {
  const field = (label: string, value: string | null | undefined) => {
    const shown = typeof value === 'string' ? value.trim() : '';
    return shown === '' ? [] : [`${bold(`${label}:`)} ${shown}`];
  };
  return [
    sectionTitle('Pago por transferencia'),
    ...field('Banco', detail.bankName),
    ...field('Beneficiario', detail.beneficiary),
    ...field('CLABE', detail.clabe),
    ...field('Cuenta', detail.accountNumber),
    '',
    'Cuando haga la transferencia, envíe aquí la foto de su comprobante.',
  ].join('\n');
}

type PlacedSale = NonNullable<MinimalCartState['placedSale']>;

/** What the customer is told; `paymentOffer` keeps a later yes bound to it. */
export interface MinimalPaymentReply {
  reply: string;
  paymentOffer?: { saleId: string };
}

/** The placed order as the customer sees it (S5); buttons only when unpaid. */
export interface MinimalPlacedOrderStatus extends MinimalPaymentReply {
  interactive?: CustomerReplyInteractive;
}

/** Audit S23a: the unpaid order's payment step, always with its buttons. */
export interface MinimalPaymentResume {
  reply: string;
  interactive: CustomerReplyInteractive;
  paymentOffer: { saleId: string };
}

/** Where the request is anchored: the triggering inbound, when known. */
export interface MinimalPaymentTrigger {
  inboundAt?: string;
  triggerWaMessageId?: string;
}

/**
 * Payment step after an order: bank details on demand (fetched when asked,
 * not at order time) and the team notice with a persisted marker when they
 * cannot be read. The backend stays the source of truth for the details.
 */
@Injectable()
export class MinimalPaymentService {
  private readonly logger = new Logger(MinimalPaymentService.name);

  constructor(
    @Inject(CHATBOT_API_CLIENT) private readonly api: ChatbotApiClient,
    @Inject(CONVERSATION_STORE) private readonly store: ConversationStore,
    // Explicit token: a `Pick<>` type would emit `Object` as DI metadata.
    @Optional()
    @Inject(HumanRequestCreateService)
    private readonly team?: Pick<HumanRequestCreateService, 'askTeam'>,
    // Retest S3: a receipt already in review withholds the bank details.
    @Optional()
    @Inject(ReceiptReviewStatusRegistry)
    private readonly receipts?: ReceiptReviewStatusPort,
  ) {}

  /** Pay in store S3 (always on, odd/tasks/env-cleanup.md S2): an unpaid
   *  pickup order (placed with its checkout key and branch). */
  private canPayInStore(sale: PlacedSale): boolean {
    return sale.paid !== true && sale.pickup !== undefined;
  }

  /**
   * The methods the sender's placed order is offered (the buttons and the
   * typed answer to them): «Pagar en tienda» joins for an unpaid pickup
   * order; otherwise the transfer only.
   */
  async offeredMethods(senderId: string): Promise<readonly PaymentMethod[]> {
    const sale = (await this.read(senderId))?.cart.placedSale;
    return sale === undefined
      ? PAYMENT_METHODS
      : paymentMethodsFor({ payInStore: this.canPayInStore(sale) });
  }

  /**
   * The methods the payment question shows as buttons for the sender's
   * placed order: like `offeredMethods`, minus «Pagar en tienda» while a
   * receipt of the order is in review (follow-ups S6). A bare yes to the
   * question picks a method only when exactly one is shown.
   */
  async shownMethods(senderId: string): Promise<readonly PaymentMethod[]> {
    const sale = (await this.read(senderId))?.cart.placedSale;
    return sale === undefined
      ? PAYMENT_METHODS
      : paymentMethodsFor({
          payInStore: await this.showsPayInStore(senderId, sale),
        });
  }

  /** «Pagar en tienda» is shown: offered and no receipt in review (fails open). */
  private async showsPayInStore(
    senderId: string,
    sale: PlacedSale,
  ): Promise<boolean> {
    return (
      this.canPayInStore(sale) && !(await this.receiptInReview(senderId, sale))
    );
  }

  /**
   * Pay in store S3: «Pagar en tienda» for the sender's placed order
   * `saleId`. Exactly one PATCH payment-intent per call (the backend is
   * idempotent: a re-tap gets the current hold and the same text). The
   * paid and receipt-in-review rules keep priority (no PATCH). `null`: not
   * offered for this order (another or no placed order, not pickup, flag
   * off), so the caller answers as for a stale button.
   */
  async payInStore(
    senderId: string,
    saleId: string,
  ): Promise<MinimalPaymentReply | null> {
    const sale = (await this.read(senderId))?.cart.placedSale;
    if (sale === undefined || sale.saleId !== saleId) return null;
    if (sale.paid === true)
      return { reply: MINIMAL_PAYMENT_ALREADY_PAID_REPLY };
    if (!this.canPayInStore(sale) || sale.pickup === undefined) return null;
    if (await this.receiptInReview(senderId, sale))
      return { reply: minimalReceiptInReviewReply(sale.folio) };
    const failed = {
      reply: PAY_IN_STORE_FAILED_REPLY,
      // A later «transferencia» still answers this offer.
      paymentOffer: { saleId: sale.saleId },
    };
    if (typeof this.api.setPayInStoreIntent !== 'function') return failed;
    try {
      const hold = await this.api.setPayInStoreIntent(sale.saleId);
      if (sale.pickup.held !== true) await this.markHeld(senderId, sale.saleId);
      return {
        reply: payInStoreHeldReply({
          folio: hold.folio ?? sale.folio,
          holdUntil: hold.holdUntil,
          location: sale.pickup.location,
        }),
      };
    } catch (error) {
      const status = error instanceof ChatbotApiError ? error.statusCode : null;
      const code = error instanceof ChatbotApiError ? error.errorCode : null;
      this.logger.warn(
        `pay in store not set: status=${status ?? 'none'} code=${code ?? 'none'}`,
      );
      if (status === 409 && code === PAY_IN_STORE_SALE_ALREADY_PAID)
        return { reply: MINIMAL_PAYMENT_ALREADY_PAID_REPLY };
      return failed;
    }
  }

  /**
   * llm-cost-caching T4 (S3): the live deadline (ISO) of the pay-in-store
   * hold of the sender's placed order `saleId`, for the policy answer. Only
   * an order this chat held (PATCH payment-intent succeeded) is read (one
   * GET /checkouts/status); before the hold the backend sets the deadline
   * per sale, so there is none to state. `null` when unknown, expired
   * (stage 2), past, or the read fails (never throws).
   */
  async payInStoreHoldUntil(
    senderId: string,
    saleId: string,
  ): Promise<string | null> {
    try {
      const sale = (await this.read(senderId))?.cart.placedSale;
      if (
        sale === undefined ||
        sale.saleId !== saleId ||
        sale.paid === true ||
        sale.pickup?.held !== true
      )
        return null;
      const status = await this.api.getCheckoutStatus(sale.pickup.checkoutKey);
      const hold = status.status === 'succeeded' ? status.hold : null;
      if (
        hold === undefined ||
        hold === null ||
        hold.expiresAt === null ||
        hold.stage >= 2 ||
        Date.parse(hold.expiresAt) <= Date.now()
      )
        return null;
      return hold.expiresAt;
    } catch {
      return null;
    }
  }

  /** The sender's last placed order, or `null`. */
  async placedSale(senderId: string): Promise<PlacedSale | null> {
    return (await this.read(senderId))?.cart.placedSale ?? null;
  }

  /**
   * S5: the sender's placed order (folio, total, payment status / next step).
   * Unpaid: the payment-step lead and the method question, bound to the sale.
   * `null`: no placed order.
   */
  async placedOrderStatus(
    senderId: string,
  ): Promise<MinimalPlacedOrderStatus | null> {
    const sale = await this.knownDue(senderId);
    if (sale === null) return null;
    if (sale.paid === true)
      return {
        reply: `Pedido ${orderLabel(sale)}. Total: ${money(sale.totalCents)}.\n${MINIMAL_PAYMENT_ALREADY_PAID_REPLY}`,
      };
    // T19j (B1): credit applied, the rest unknown: no amount, no buttons.
    if (sale.amountDueUnknown === true)
      return { reply: STORE_CREDIT_REST_UNREAD_REPLY };
    // Follow-ups S6: no «Pagar en tienda» button while a receipt of this
    // order is in review (a tap or a typed «en tienda» still gets the
    // in-review reply). Read only when the button could be shown; an
    // unreadable receipt state keeps today's offer (fails open).
    const payInStore = await this.showsPayInStore(senderId, sale);
    return {
      reply: `${paymentLead(sale)}\n\n${MINIMAL_PAYMENT_QUESTION}`,
      interactive: paymentMethodButtons(
        sale.saleId,
        MINIMAL_PAYMENT_BUTTONS_PROMPT,
        paymentMethodsFor({ payInStore }),
      ),
      paymentOffer: { saleId: sale.saleId },
    };
  }

  /**
   * Audit S23a: the resume step for the sender's UNPAID placed order (the
   * placedOrderStatus buttons: «Pagar en tienda» hidden while a receipt is
   * in review), bound to the sale; `null` with no placed order or paid.
   */
  async paymentResume(senderId: string): Promise<MinimalPaymentResume | null> {
    // T19k (W-a): an unknown rest is read first; still unknown → no step.
    const sale = await this.knownDue(senderId);
    if (sale === null || sale.paid === true || sale.amountDueUnknown === true)
      return null;
    const payInStore = await this.showsPayInStore(senderId, sale);
    return {
      reply: minimalPaymentResumeText(sale.folio),
      interactive: paymentMethodButtons(
        sale.saleId,
        MINIMAL_PAYMENT_BUTTONS_PROMPT,
        paymentMethodsFor({ payInStore }),
      ),
      paymentOffer: { saleId: sale.saleId },
    };
  }

  /**
   * natural-language T14 (S17): «¿cómo le pago?» for an unpaid PICKUP order
   * asks how to pay first — «Su pedido … es para recoger en tienda: puede
   * pagarlo por transferencia o en la tienda al recogerlo. ¿Cómo desea
   * pagar?» with the payment-step buttons, bound to the sale. `null` when
   * «Pagar en tienda» is not shown (not pickup, paid, receipt in review, no
   * placed order): the transfer details answer as before.
   */
  async paymentMethodChoice(
    senderId: string,
  ): Promise<MinimalPlacedOrderStatus | null> {
    const sale = (await this.read(senderId))?.cart.placedSale;
    if (
      sale === undefined ||
      sale.amountDueUnknown === true ||
      !(await this.showsPayInStore(senderId, sale))
    )
      return null;
    return {
      reply: pickupPaymentChoiceReply(sale.folio, amountDueCents(sale)),
      interactive: paymentMethodButtons(
        sale.saleId,
        MINIMAL_PAYMENT_BUTTONS_PROMPT,
        paymentMethodsFor({ payInStore: true }),
      ),
      paymentOffer: { saleId: sale.saleId },
    };
  }

  /**
   * natural-language T14 (S18): «¿lo puedo pagar en la tienda?» about the
   * sender's unpaid pickup order `saleId`: yes, and ask before the hold —
   * «Sí, puede pagarlo en la tienda al recogerlo. ¿Quiere que se lo deje
   * así?» with [Sí, pagar en tienda] [Transferencia] (the payment-step ids,
   * so a tap or a yes runs the [Pagar en tienda] path). Nothing is set
   * here. `null` when «Pagar en tienda» is not shown for that sale.
   */
  async payInStoreAsk(
    senderId: string,
    saleId: string,
  ): Promise<MinimalPlacedOrderStatus | null> {
    const placed = (await this.read(senderId))?.cart.placedSale;
    if (placed === undefined || placed.saleId !== saleId) return null;
    // T19k (W-a): an unknown rest is read first; still unknown → no buttons.
    const sale = await this.knownDue(senderId);
    if (sale === null || sale.saleId !== saleId) return null;
    if (sale.amountDueUnknown === true && sale.paid !== true)
      return { reply: STORE_CREDIT_REST_UNREAD_REPLY };
    if (!(await this.showsPayInStore(senderId, sale))) return null;
    return {
      reply: PAY_IN_STORE_CONFIRM_ASK,
      interactive: payInStoreConfirmButtons(
        sale.saleId,
        PAY_IN_STORE_CONFIRM_PROMPT,
      ),
      paymentOffer: { saleId: sale.saleId },
    };
  }

  /**
   * natural-language T14 (S18): the transfer details of ONE open order
   * (`saleId`, which may be an earlier order than this chat's), after
   * `lead`. This chat's placed order keeps the paymentDetails rules (paid,
   * receipt in review, team notice on a failed read); another order gets
   * the details, or a retry line when they cannot be read.
   */
  async orderTransferDetails(
    senderId: string,
    saleId: string,
    lead: string,
    trigger: MinimalPaymentTrigger = {},
  ): Promise<MinimalPaymentReply> {
    const sale = (await this.read(senderId))?.cart.placedSale;
    if (sale?.saleId === saleId) {
      const own = await this.paymentDetails(senderId, trigger, undefined, {
        lead,
      });
      if (own !== null) return own;
    }
    try {
      const detail = await this.api.getPaymentDetails();
      return { reply: `${lead}\n\n${minimalPaymentInstructions(detail)}` };
    } catch (error) {
      const status = error instanceof ChatbotApiError ? error.statusCode : null;
      const code = error instanceof ChatbotApiError ? error.errorCode : null;
      this.logger.warn(
        `payment details unavailable (earlier order): status=${status ?? 'none'} code=${code ?? 'none'}`,
      );
      return { reply: MINIMAL_PAYMENT_DETAILS_RETRY_REPLY };
    }
  }

  /**
   * Retest S3: the in-review reply when the sender's unpaid placed order has
   * a receipt waiting for review; `null` otherwise (no placed order, paid,
   * no receipt in review, or the receipt state could not be read).
   */
  async receiptInReviewReply(
    senderId: string,
  ): Promise<MinimalPaymentReply | null> {
    const sale = (await this.read(senderId))?.cart.placedSale;
    if (sale === undefined || sale.paid === true) return null;
    return (await this.receiptInReview(senderId, sale))
      ? { reply: minimalReceiptInReviewReply(sale.folio) }
      : null;
  }

  /**
   * natural-language T3 (S3): the customer says they already paid. Answered
   * from the placed order's state, never claimed: paid → it is paid; a
   * receipt in review → the in-review text; held to pay in store → the store
   * records it (a transfer still needs the photo); otherwise the receipt
   * photo, as the payment step asks. `null`: no placed order.
   */
  async reportedPayment(senderId: string): Promise<MinimalPaymentReply | null> {
    const sale = (await this.read(senderId))?.cart.placedSale;
    if (sale === undefined) return null;
    if (sale.paid === true)
      return { reply: MINIMAL_PAYMENT_ALREADY_PAID_REPLY };
    if (await this.receiptInReview(senderId, sale))
      return { reply: minimalReceiptInReviewReply(sale.folio) };
    if (sale.pickup?.held === true)
      return { reply: minimalHeldReportedPaymentReply(sale.folio) };
    return { reply: minimalReportedPaymentReply(sale.folio) };
  }

  /**
   * Bank details for the sender's placed order (`null`: no placed order).
   * A paid order answers that it is paid: no details, marker or request.
   * A receipt already in review answers that it is being reviewed (S3),
   * unless `customerText` says the customer must pay the rest or another
   * amount.
   * A failed read tells the customer the team was notified, persists the
   * marker and creates ONE request per sale; a later success clears it.
   */
  async paymentDetails(
    senderId: string,
    trigger: MinimalPaymentTrigger = {},
    customerText?: string,
    /**
     * natural-language T14 (S17): the line before the details (e.g. why
     * transfer is the only method of a delivery order); default: the
     * folio and the total to pay.
     */
    options: { lead?: string } = {},
  ): Promise<MinimalPaymentReply | null> {
    const sale = await this.knownDue(senderId);
    if (sale === null) return null;
    if (sale.paid === true)
      return { reply: MINIMAL_PAYMENT_ALREADY_PAID_REPLY };
    // T19j (B1): never bank details with a wrong amount.
    if (sale.amountDueUnknown === true)
      return { reply: STORE_CREDIT_REST_UNREAD_REPLY };
    if (
      !isPayRemainderRequest(customerText) &&
      (await this.receiptInReview(senderId, sale))
    )
      return { reply: minimalReceiptInReviewReply(sale.folio) };
    let detail: PaymentDetail;
    try {
      detail = await this.api.getPaymentDetails();
    } catch (error) {
      return this.unavailable(senderId, sale, error, trigger);
    }
    if (sale.paymentPending === true)
      await this.setMarker(senderId, sale.saleId, false);
    return {
      reply: `${options.lead ?? paymentLead(sale)}\n\n${minimalPaymentInstructions(detail)}`,
    };
  }

  private async unavailable(
    senderId: string,
    sale: PlacedSale,
    error: unknown,
    trigger: MinimalPaymentTrigger,
  ): Promise<MinimalPaymentReply> {
    const status = error instanceof ChatbotApiError ? error.statusCode : null;
    const code = error instanceof ChatbotApiError ? error.errorCode : null;
    // Status and code only: the message or body could carry bank data.
    this.logger.warn(
      `payment details unavailable: status=${status ?? 'none'} code=${code ?? 'none'}`,
    );
    const reply = {
      reply: MINIMAL_PAYMENT_UNAVAILABLE_REPLY,
      paymentOffer: { saleId: sale.saleId },
    };
    // One request per sale: the marker is written first, so a failed write
    // creates nothing and the next attempt tries again.
    if (sale.paymentPending === true || this.team === undefined) return reply;
    const marked = await this.setMarker(senderId, sale.saleId, true);
    // The order was paid while the read failed: no marker, no request.
    if (marked === 'paid') return { reply: MINIMAL_PAYMENT_ALREADY_PAID_REPLY };
    if (marked === 'failed') return reply;
    let outcome: AskTeamOutcome;
    try {
      outcome = await this.team.askTeam({
        senderId,
        question: pendingQuestion(sale),
        summary: pendingSummary(sale),
        ...(trigger.inboundAt === undefined
          ? {}
          : { inboundAt: trigger.inboundAt }),
        ...(trigger.triggerWaMessageId === undefined
          ? {}
          : { triggerWaMessageId: trigger.triggerWaMessageId }),
      });
    } catch {
      outcome = { kind: 'failed', reason: 'unavailable' };
    }
    // No request exists: drop the marker so the next attempt asks again.
    if (outcome.kind === 'failed') {
      this.logger.warn(
        `payment pending request not created: reason=${outcome.reason}`,
      );
      await this.setMarker(senderId, sale.saleId, false);
    }
    return reply;
  }

  /**
   * Follow-ups S7: records that the customer held `saleId` to pay in store
   * (`placedSale.pickup.held`). One CAS attempt, never retried and never
   * thrown: without the record a later SALE_NOT_PAYABLE receipt refusal
   * keeps today's generic text.
   */
  private async markHeld(senderId: string, saleId: string): Promise<void> {
    let saved = false;
    try {
      const read = await this.read(senderId);
      const sale = read?.cart.placedSale;
      if (
        read !== null &&
        sale?.saleId === saleId &&
        sale.pickup !== undefined &&
        typeof this.store.commitMinimalCart === 'function'
      )
        saved = await this.store.commitMinimalCart(
          senderId,
          read.raw,
          {
            ...read.cart,
            placedSale: { ...sale, pickup: { ...sale.pickup, held: true } },
          },
          new Date().toISOString(),
        );
    } catch {
      saved = false;
    }
    if (!saved) this.logger.warn('pay in store hold not recorded locally');
  }

  /**
   * natural-language T19b (S23): the placed order `saleId` was cancelled;
   * this chat no longer offers its payment (buttons, details, pay in store,
   * receipt). One CAS attempt; `false` when it is not the placed order or
   * the write failed (never throws).
   */
  async forgetPlacedSale(senderId: string, saleId: string): Promise<boolean> {
    try {
      const read = await this.read(senderId);
      if (
        read === null ||
        read.cart.placedSale?.saleId !== saleId ||
        typeof this.store.commitMinimalCart !== 'function'
      )
        return false;
      const { placedSale: _cancelled, ...rest } = read.cart;
      void _cancelled;
      const saved = await this.store.commitMinimalCart(
        senderId,
        read.raw,
        rest,
        new Date().toISOString(),
      );
      if (!saved) this.logger.warn('cancelled placed sale not forgotten');
      return saved;
    } catch {
      this.logger.warn('cancelled placed sale not forgotten');
      return false;
    }
  }

  /**
   * natural-language T19j (B1): the sender's placed order; when store
   * credit was applied but what is left was unknown, the order history is
   * read once (its `debtCents`) and the answer stored (one CAS attempt).
   * Unreadable: the order as stored (still unknown). Never throws.
   */
  private async knownDue(senderId: string): Promise<PlacedSale | null> {
    const read = await this.read(senderId);
    const sale = read?.cart.placedSale;
    if (read === null || sale === undefined) return null;
    if (sale.amountDueUnknown !== true || sale.paid === true) return sale;
    const phone = parseMexicanWhatsAppPhone(senderId);
    if (phone === null) return sale;
    let debt: unknown;
    try {
      const history = await this.api.getOrderHistory(
        phone.phone,
        phone.phoneCountryCode,
      );
      debt = history.find((order) => order.saleId === sale.saleId)?.debtCents;
    } catch (error) {
      this.logger.warn(
        `placed order rest not read: status=${error instanceof ChatbotApiError ? (error.statusCode ?? 'none') : 'none'}`,
      );
      return sale;
    }
    if (typeof debt !== 'number' || !Number.isSafeInteger(debt) || debt < 0)
      return sale;
    const { amountDueUnknown: _unknown, ...rest } = sale;
    void _unknown;
    const known: PlacedSale =
      debt === 0 ? { ...rest, paid: true } : { ...rest, amountDueCents: debt };
    try {
      if (typeof this.store.commitMinimalCart === 'function')
        await this.store.commitMinimalCart(
          senderId,
          read.raw,
          { ...read.cart, placedSale: known },
          new Date().toISOString(),
        );
    } catch {
      this.logger.warn('placed order rest not stored');
    }
    return known;
  }

  /** Fails open: an unreadable receipt state never withholds the details. */
  private async receiptInReview(
    senderId: string,
    sale: PlacedSale,
  ): Promise<boolean> {
    if (this.receipts === undefined) return false;
    try {
      return (
        (await this.receipts.hasReceiptInReview(senderId, sale.saleId)) === true
      );
    } catch {
      this.logger.warn('receipt review status unavailable');
      return false;
    }
  }

  private async read(senderId: string) {
    try {
      const raw: unknown = (await this.store.get(senderId))?.data.minimalCart;
      const cart = parseMinimalCart(raw);
      return cart === null ? null : { raw, cart };
    } catch {
      return null;
    }
  }

  /**
   * One CAS attempt on the owned cart slot; `failed` never retries. Setting
   * the marker on a sale the fresh read shows as paid is refused (`paid`).
   */
  private async setMarker(
    senderId: string,
    saleId: string,
    pending: boolean,
  ): Promise<'written' | 'paid' | 'failed'> {
    if (typeof this.store.commitMinimalCart !== 'function') return 'failed';
    const read = await this.read(senderId);
    const sale = read?.cart.placedSale;
    if (read === null || sale === undefined || sale.saleId !== saleId)
      return 'failed';
    if (pending && sale.paid === true) return 'paid';
    const { paymentPending: _previous, ...rest } = sale;
    void _previous;
    try {
      const saved = await this.store.commitMinimalCart(
        senderId,
        read.raw,
        {
          ...read.cart,
          placedSale: pending ? { ...rest, paymentPending: true } : rest,
        },
        new Date().toISOString(),
      );
      return saved ? 'written' : 'failed';
    } catch {
      return 'failed';
    }
  }
}

const orderLabel = (sale: PlacedSale) =>
  sale.folio === null ? 'sin folio' : `con folio ${sale.folio}`;

/** natural-language T19i: what is left to pay after the store credit. */
function amountDueCents(sale: PlacedSale): number {
  // T19j (B1): the backend's debt when stored.
  return (
    sale.amountDueCents ??
    Math.max(0, sale.totalCents - (sale.storeCreditCents ?? 0))
  );
}

function paymentLead(sale: PlacedSale): string {
  // T19i: with store credit applied, what is left to pay (and why).
  if (sale.storeCreditCents !== undefined && sale.storeCreditCents > 0)
    return `Pedido ${orderLabel(sale)}. Resta por pagar: ${money(amountDueCents(sale))} (ya se aplicaron ${money(sale.storeCreditCents)} de su saldo a favor).`;
  // T19j: a part already paid (the backend's debt is less than the total).
  return sale.amountDueCents !== undefined &&
    sale.amountDueCents !== sale.totalCents
    ? `Pedido ${orderLabel(sale)}. Resta por pagar: ${money(sale.amountDueCents)}.`
    : `Pedido ${orderLabel(sale)}. Total a pagar: ${money(sale.totalCents)}.`;
}

function pendingQuestion(sale: PlacedSale): string {
  return (
    `El cliente quiere pagar por transferencia el pedido ${orderLabel(sale)} ` +
    `(${amountDueCents(sale) !== sale.totalCents ? 'resta' : 'total'} ${money(amountDueCents(sale))}) y no pude obtener los datos bancarios; ` +
    'necesita que el equipo se los comparta.'
  );
}

function pendingSummary(sale: PlacedSale): string {
  return `Pago por transferencia pendiente del pedido ${orderLabel(sale)}: no se pudieron leer los datos bancarios.`;
}
