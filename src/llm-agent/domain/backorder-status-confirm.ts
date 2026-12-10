import type { BackorderBot } from '../../backorders/domain/backorder';
import {
  BACKORDER_CONFIRM_QUESTION,
  backorderConfirmButtons,
} from '../../backorders/domain/backorder-notices';
import type { CustomerReplyInteractive } from './customer-reply';

/**
 * natural-language T18 (S22c): the status of ONE arrived (RESERVED)
 * backorder ends with the arrival notice's question and buttons
 * ([Confirmar pedido] [Ya no lo quiero], the same reply ids), so a tap
 * goes through the existing confirm / cancel-pick paths. Only while the
 * hold is live (a confirm after `reservedUntil` answers the expiry, so no
 * button is offered for it); `null` for anything else.
 */
export function reservedBackorderConfirm(
  backorder: Pick<BackorderBot, 'id' | 'status' | 'reservedUntil'>,
  now: Date,
): { question: string; interactive: CustomerReplyInteractive } | null {
  if (backorder.status !== 'RESERVED' || backorder.reservedUntil === null)
    return null;
  const until = Date.parse(backorder.reservedUntil);
  if (!(until > now.getTime())) return null;
  return {
    question: BACKORDER_CONFIRM_QUESTION,
    interactive: {
      type: 'buttons',
      buttons: backorderConfirmButtons(backorder.id),
      prompt: BACKORDER_CONFIRM_QUESTION,
    },
  };
}

/** The status text with the confirm question as its own closing line. */
export function withReservedConfirm(
  reply: string,
  confirm: { question: string },
): string {
  return `${reply}\n\n${confirm.question}`;
}
