import { Logger } from '@nestjs/common';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import { parseMexicanWhatsAppPhone } from '../../sale-flow/domain/mexican-whatsapp-phone';
import type {
  RefundSettledItem,
  SaleCancelDecisionItem,
  SaleCanceledByStaffItem,
} from '../../chatbot-api/domain/dtos/human-requests.dto';
import type { CustomerStyle } from '../../customer-profile/domain/notice-style';
import {
  refundSettledNotice,
  saleCancelApprovedNotice,
  saleCancelRejectedNotice,
  saleCancelStillPendingNotice,
  saleCanceledByStaffNotice,
} from '../../llm-agent/domain/sale-cancel-copy';
import {
  senderIdFromRef,
  styleFixedCopy,
  type DeliveryDecision,
  type DeliveryRow,
} from '../domain/human-request-feed';
import type { LivePlan } from './live-conversation.service';

export interface SaleCancelNoticePorts {
  /** Local 24 h window; rejects when the read fails (never "closed"). */
  isWindowOpen(senderId: string): Promise<boolean>;
  /** Stored customer style; null/failure keeps the usted copy. */
  customerStyle?(senderId: string): Promise<CustomerStyle | null>;
  /** S16: the sent notice becomes the agent's last bot message (so «¿por
   *  qué?» is about it and older offers are spent). Never throws. */
  recordNotice?(senderId: string, text: string): void;
  /**
   * T19e (contract §7.3): `true` while the order history still shows the
   * sale's cancel request open (`pendingCancellation`); `false` when it was
   * decided or withdrawn. Rejects when unreadable. Absent → the
   * `sale.cancel_still_pending` notice is never sent (STALE).
   */
  cancellationStillPending?(senderId: string, saleId: string): Promise<boolean>;
}

export type SaleCancelFeedItem =
  | SaleCanceledByStaffItem
  | SaleCancelDecisionItem
  /** T19f: the team paid the refund in full. */
  | RefundSettledItem;

export interface SaleCancelHandler {
  plan(row: DeliveryRow, item: SaleCancelFeedItem): Promise<LivePlan>;
}

/** Placeholder of the team's reason while the copy around it is styled. */
const REASON_SLOT = '\u0000REASON\u0000';

/**
 * The decision of a sent notice. Reuses `CANCEL_NOTICE` (a cancellation
 * notice was sent): the ledger's decision CHECK (migration 6100) has no
 * sale-cancel value and this slice adds no migration.
 */
const SENT: DeliveryDecision = 'CANCEL_NOTICE';

/**
 * natural-language T19b (S23; backend sale-cancel contract v2 §7.4): staff
 * cancelled a bot sale from the POS → «El equipo canceló su pedido *A-…*.»
 * plus the refund line when the payload's refund has something pending. A
 * BOT notice: never deferred (the backend refuses DEFERRED_* for sale
 * items), so a HUMAN chat is STALE (HUMAN_SESSION, by the delivery service)
 * and a closed window is STALE (WINDOW_CLOSED: no approved template). No
 * conversation → STALE (NO_CONVERSATION). Nothing here logs the
 * conversation ref, the phone or the customer's name.
 */
export class SaleCancelNoticeService implements SaleCancelHandler {
  private readonly logger = new Logger(SaleCancelNoticeService.name);

  constructor(private readonly ports: SaleCancelNoticePorts) {}

  async plan(row: DeliveryRow, item: SaleCancelFeedItem): Promise<LivePlan> {
    const stale = (decision: DeliveryDecision, why: string): LivePlan => {
      this.logger.log(
        `feed item ${row.deliveryId} (${item.type}) not sent: ${why} (${decision})`,
      );
      return { action: 'stale', decision };
    };
    const senderId = senderIdFromRef(item.conversationRef);
    if (senderId === null)
      return stale('NO_CONVERSATION', 'no usable conversationRef');
    if (!(await this.ports.isWindowOpen(senderId)))
      return stale(
        'WINDOW_CLOSED',
        'the 24 h window is closed (no template for this notice)',
      );
    if (item.type === 'sale.cancel_still_pending') {
      // Contract §7.3: decided or withdrawn meanwhile → nothing to say.
      const open = await this.stillPending(senderId, item.saleId);
      if (open !== true)
        return stale(
          open === false ? 'REQUEST_CLOSED' : 'LOCAL_FAILURE',
          open === false
            ? 'the cancel request is no longer open'
            : 'the order history could not be read',
        );
    }
    const style = await this.readStyle(senderId);
    const text = this.text(item, style);
    return {
      action: 'send',
      decision: SENT,
      senderId,
      text,
      after: (result) => {
        if (result.kind === 'ACCEPTED') this.record(senderId, text);
        return Promise.resolve();
      },
    };
  }

  /** The customer notice of the item, in the stored style; a rejection's
   *  staff reason is inserted after styling (never restyled). */
  private text(item: SaleCancelFeedItem, style: CustomerStyle | null): string {
    switch (item.type) {
      case 'sale.canceled_by_staff':
        return styleFixedCopy(
          saleCanceledByStaffNotice(
            item.payload.folio,
            item.payload.refundPendingCents,
            item.payload.storeCreditedCents ?? 0,
          ),
          style,
        );
      case 'sale.cancel_approved':
        return styleFixedCopy(
          saleCancelApprovedNotice(
            item.payload.folio,
            item.payload.refundPendingCents,
            item.payload.deductions,
            item.payload.clabeLast4,
            item.payload.storeCreditedCents ?? 0,
          ),
          style,
        );
      case 'sale.cancel_rejected': {
        const reason = (item.payload.customerReason ?? '')
          .trim()
          .replace(/[.\s]+$/u, '');
        const styled = styleFixedCopy(
          saleCancelRejectedNotice(
            item.payload.folio,
            reason === '' ? null : REASON_SLOT,
          ),
          style,
        );
        return styled.replace(REASON_SLOT, () => reason);
      }
      case 'sale.cancel_still_pending':
        return styleFixedCopy(
          saleCancelStillPendingNotice(item.payload.folio),
          style,
        );
      case 'refund.settled':
        return styleFixedCopy(
          refundSettledNotice(
            item.payload.folio,
            item.payload.amountCents,
            item.payload.clabeLast4,
            item.payload.toStoreCredit === true,
            // T19j (W3): the money / balance parts, or neutral (null).
            item.payload.parts ?? null,
          ),
          style,
        );
    }
  }

  /** `true` / `false` from the port; `null` when absent or unreadable. */
  private async stillPending(
    senderId: string,
    saleId: string,
  ): Promise<boolean | null> {
    if (this.ports.cancellationStillPending === undefined) return null;
    try {
      return await this.ports.cancellationStillPending(senderId, saleId);
    } catch {
      return null;
    }
  }

  private record(senderId: string, text: string): void {
    try {
      this.ports.recordNotice?.(senderId, text);
    } catch {
      this.logger.warn('sale cancel notice not recorded in the agent session');
    }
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

/**
 * T19e: the `cancellationStillPending` port over the order history (by the
 * customer's phone). A sale gone from the history (cancelled) or without an
 * open request → `false`; a non-Mexican sender or a failed read rejects.
 */
export async function cancellationStillPending(
  api: Pick<ChatbotApiClient, 'getOrderHistory'>,
  senderId: string,
  saleId: string,
): Promise<boolean> {
  const phone = parseMexicanWhatsAppPhone(senderId);
  if (phone === null) throw new Error('not a Mexican wa_id');
  const history = await api.getOrderHistory(
    phone.phone,
    phone.phoneCountryCode,
  );
  const order = history.find((o) => o.saleId === saleId);
  return (
    order !== undefined &&
    (order.pendingCancellation != null ||
      order.cancelBlockReason === 'CANCEL_PENDING_APPROVAL')
  );
}
