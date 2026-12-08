import { Logger } from '@nestjs/common';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import type { SalePaymentReminderItem } from '../../chatbot-api/domain/dtos/human-requests.dto';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import type { CustomerStyle } from '../../customer-profile/domain/notice-style';
import type {
  PaymentResumeStep,
  PaymentResumeStepPort,
} from '../../llm-agent/application/payment-resume-step';
import { paymentMethodButtons } from '../../llm-agent/domain/customer-reply';
import { paymentMethodsFor } from '../../llm-agent/domain/payment-methods';
import { money } from '../../llm-agent/domain/whatsapp-format';
import { parseMexicanWhatsAppPhone } from '../../sale-flow/domain/mexican-whatsapp-phone';
import {
  PAYMENT_REMINDER_BUTTONS_PROMPT,
  PAYMENT_REMINDER_TEMPLATE,
  paymentReminderDueDate,
  paymentReminderTemplateText,
  paymentReminderText,
} from '../domain/payment-reminder-copy';
import {
  senderIdFromRef,
  styleFixedCopy,
  type DeliveryDecision,
  type DeliveryRow,
} from '../domain/human-request-feed';
import type {
  LiveSendResult,
  NoticeTemplate,
} from './live-conversation.service';
import type { PayInStoreSaleRecord } from './sale-pickup-notice.service';

export interface SalePaymentReminderPorts {
  /** The sender's placed order (paid flag, pickup checkout key), `null`
   *  when none. Rejects when the read fails (the feed retries the item). */
  placedSale(senderId: string): Promise<PayInStoreSaleRecord | null>;
  /** `GET /chatbot-api/customers/by-phone/:phone/orders`: the live
   *  `paymentState` / `paymentDueAt` / `confirmedAt` of the sale. Rejects →
   *  retry. */
  api: Pick<ChatbotApiClient, 'getOrderHistory'>;
  /** Local 24 h window; rejects when the read fails (never "closed"). */
  isWindowOpen(senderId: string): Promise<boolean>;
  /** Provider time of the customer's latest inbound message, `null` when
   *  none is known. Rejects when the read fails. */
  lastCustomerMessageAt(senderId: string): Promise<Date | null>;
  /** Stored customer style; null/failure keeps the usted copy. */
  customerStyle?(senderId: string): Promise<CustomerStyle | null>;
  /** Audit S23a port: records the sent reminder as the bot's last message
   *  with its payment offer (a typed «transferencia» answers it). */
  paymentResume?: Pick<PaymentResumeStepPort, 'recordPaymentResume'>;
}

/** What the delivery service executes (see its `Plan`). */
export type SalePaymentReminderPlan =
  | { action: 'stale'; decision: DeliveryDecision }
  | {
      action: 'send';
      decision: DeliveryDecision;
      senderId: string;
      text: string;
      /** Outside the window (BEFORE_DUE): sent as this template. */
      template?: NoticeTemplate;
      buttons?: ReadonlyArray<{ id: string; title: string }>;
      shortBody?: string;
      /** A definite refusal of the buttons sends the text alone. */
      textFallback?: boolean;
      after: (result: LiveSendResult) => Promise<void>;
    };

export interface SalePaymentReminderHandler {
  plan(
    row: DeliveryRow,
    item: SalePaymentReminderItem,
  ): Promise<SalePaymentReminderPlan>;
}

/**
 * Audit S25a (odd/tasks/audit-fixes.md; backend contract v0.3, L30): the
 * `sale.payment_reminder` feed items of an unpaid bot order. BOT notices,
 * never deferred (the backend refuses DEFERRED_* for sale items), so the
 * delivery service ACKs PROVIDER_ACCEPTED, DELIVERY_UNKNOWN or STALE, and a
 * HUMAN chat is STALE (HUMAN_SESSION) like the pickup notices.
 *
 * Before any send the sale is re-checked live through the order history:
 * only `paymentState` PENDING is reminded (PAID / CANCELED → SALE_CLOSED,
 * anything else or no state → PAYMENT_NOT_PENDING). STALE as well: no
 * conversation, not the chat's placed order or missing from the history
 * (SALE_UNKNOWN), locally paid (SALE_CLOSED). AFTER_ORDER only inside the
 * 24 h window (else WINDOW_CLOSED) and only while the customer has not
 * written since the order (else CUSTOMER_REPLIED). BEFORE_DUE inside the
 * window is the same text plus «Vence …»; outside it the
 * `pedido_pago_pendiente` template (a refusal, or no folio, is
 * WINDOW_CLOSED). The sent reminder is recorded with its payment offer.
 *
 * Nothing here logs the conversation ref or the phone.
 */
export class SalePaymentReminderService implements SalePaymentReminderHandler {
  private readonly logger = new Logger(SalePaymentReminderService.name);

  constructor(private readonly ports: SalePaymentReminderPorts) {}

  async plan(
    row: DeliveryRow,
    item: SalePaymentReminderItem,
  ): Promise<SalePaymentReminderPlan> {
    const kind = item.payload.kind;
    const stale = (
      decision: DeliveryDecision,
      why: string,
    ): SalePaymentReminderPlan => {
      this.logger.log(
        `feed item ${row.deliveryId} (${item.type} ${kind}) not sent: ${why} (${decision})`,
      );
      return { action: 'stale', decision };
    };
    const senderId = senderIdFromRef(item.conversationRef);
    if (senderId === null)
      return stale('NO_CONVERSATION', 'no usable conversationRef');
    const record = await this.ports.placedSale(senderId);
    if (record === null || record.saleId !== item.saleId)
      return stale('SALE_UNKNOWN', 'not the conversation placed order');
    if (record.paid) return stale('SALE_CLOSED', 'the sale is paid');
    const order = await this.liveOrder(senderId, item.saleId);
    if (order === null)
      return stale('SALE_UNKNOWN', 'the sale is not in the order history');
    if (order.paymentState === 'PAID' || order.paymentState === 'CANCELED')
      return stale('SALE_CLOSED', `payment state ${order.paymentState}`);
    if (order.paymentState !== 'PENDING')
      return stale(
        'PAYMENT_NOT_PENDING',
        `payment state ${order.paymentState ?? 'unknown'}`,
      );
    // Backend contract (v0.3 correction): a PENDING sale whose live
    // paymentDueAt is null switched to pay in store after the reminder was
    // enqueued; never remind a transfer then.
    if (typeof order.paymentDueAt !== 'string')
      return stale('PAYMENT_NOT_PENDING', 'no live payment deadline');
    const windowOpen = await this.ports.isWindowOpen(senderId);
    const dueAt = order.paymentDueAt;
    const step = this.step(item, record);
    if (kind === 'AFTER_ORDER') {
      if (!windowOpen)
        return stale('WINDOW_CLOSED', 'the 24 h window is closed');
      if (await this.customerWroteAfter(senderId, order.confirmedAt))
        return stale('CUSTOMER_REPLIED', 'the customer wrote after the order');
    } else if (!windowOpen) {
      const folio = item.payload.folio;
      if (folio === null || folio.trim() === '')
        return stale('WINDOW_CLOSED', 'no folio for the template');
      const parameters: [string, string, string] = [
        folio,
        money(item.payload.totalCents),
        paymentReminderDueDate(dueAt),
      ];
      const text = paymentReminderTemplateText(parameters);
      return {
        action: 'send',
        decision: 'PAYMENT_REMINDER',
        senderId,
        text,
        template: {
          templateName: PAYMENT_REMINDER_TEMPLATE.name,
          languageCode: PAYMENT_REMINDER_TEMPLATE.languageCode,
          bodyParameters: parameters,
          // Meta refused it (not approved, missing): nothing reached them.
          refusedDecision: 'WINDOW_CLOSED',
        },
        after: this.recordWhenAccepted(senderId, text, { ...step, text }),
      };
    }
    const style = await this.readStyle(senderId);
    const text = styleFixedCopy(
      paymentReminderText({
        folio: item.payload.folio,
        totalCents: item.payload.totalCents,
        ...(kind === 'BEFORE_DUE' ? { dueAt } : {}),
      }),
      style,
    );
    const shortBody = styleFixedCopy(PAYMENT_REMINDER_BUTTONS_PROMPT, style);
    const styled: PaymentResumeStep = { ...step, text, shortBody };
    return {
      action: 'send',
      decision: 'PAYMENT_REMINDER',
      senderId,
      text,
      buttons: styled.buttons,
      shortBody,
      textFallback: true,
      after: this.recordWhenAccepted(senderId, text, styled),
    };
  }

  /** The payment buttons of the order (S23a / placedOrderStatus rules):
   *  «Transferencia», plus «Pagar en tienda» for an unpaid pickup order. A
   *  PENDING state means no receipt is in review. */
  private step(
    item: SalePaymentReminderItem,
    record: PayInStoreSaleRecord,
  ): PaymentResumeStep {
    const interactive = paymentMethodButtons(
      item.saleId,
      PAYMENT_REMINDER_BUTTONS_PROMPT,
      paymentMethodsFor({ payInStore: record.checkoutKey !== null }),
    );
    return {
      text: '',
      buttons:
        interactive.type === 'buttons'
          ? interactive.buttons.map(({ id, title }) => ({ id, title }))
          : [],
      shortBody: PAYMENT_REMINDER_BUTTONS_PROMPT,
      paymentOffer: { saleId: item.saleId },
    };
  }

  /** Recorded only once Meta accepted the message (never on a refusal). */
  private recordWhenAccepted(
    senderId: string,
    text: string,
    step: PaymentResumeStep,
  ): (result: LiveSendResult) => Promise<void> {
    return (result) => {
      if (result.kind === 'ACCEPTED')
        try {
          this.ports.paymentResume?.recordPaymentResume(senderId, text, step);
        } catch {
          // Already sent; a lost record only loses the typed-method shortcut.
        }
      return Promise.resolve();
    };
  }

  /** The sale's row of the customer's order history, `null` when the phone
   *  is not a Mexican WhatsApp id or the sale is not listed. Rejects when
   *  the read fails (retried). */
  private async liveOrder(
    senderId: string,
    saleId: string,
  ): Promise<OrderHistoryResponse | null> {
    const phone = parseMexicanWhatsAppPhone(senderId);
    if (phone === null) return null;
    const history = await this.ports.api.getOrderHistory(
      phone.phone,
      phone.phoneCountryCode,
    );
    return history.find((order) => order.saleId === saleId) ?? null;
  }

  /** True when the customer's latest message is later than the order. An
   *  unknown order time or no known message is no evidence: false. */
  private async customerWroteAfter(
    senderId: string,
    confirmedAt: string | null,
  ): Promise<boolean> {
    const placedMs = confirmedAt === null ? NaN : Date.parse(confirmedAt);
    if (Number.isNaN(placedMs)) return false;
    const latest = await this.ports.lastCustomerMessageAt(senderId);
    return latest !== null && latest.getTime() > placedMs;
  }

  private async readStyle(senderId: string): Promise<CustomerStyle | null> {
    if (this.ports.customerStyle === undefined) return null;
    try {
      return await this.ports.customerStyle(senderId);
    } catch {
      return null;
    }
  }
}
