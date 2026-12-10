import { Logger } from '@nestjs/common';
import type { SaleCanceledByStaffItem } from '../../chatbot-api/domain/dtos/human-requests.dto';
import type { CustomerStyle } from '../../customer-profile/domain/notice-style';
import { saleCanceledByStaffNotice } from '../../llm-agent/domain/sale-cancel-copy';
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
}

export interface SaleCancelHandler {
  plan(row: DeliveryRow, item: SaleCanceledByStaffItem): Promise<LivePlan>;
}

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

  async plan(
    row: DeliveryRow,
    item: SaleCanceledByStaffItem,
  ): Promise<LivePlan> {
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
    const style = await this.readStyle(senderId);
    const text = styleFixedCopy(
      saleCanceledByStaffNotice(
        item.payload.folio,
        item.payload.refundPendingCents,
      ),
      style,
    );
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
