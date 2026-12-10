import type {
  CancelBlockReason,
  OrderHistoryResponse,
} from '../../chatbot-api/domain/dtos/sales.dto';
import { bold, money } from './whatsapp-format';

/**
 * natural-language T19b (S23, owner decision 2026-12-10): cancel a PLACED
 * order (folio A-…) from WhatsApp, always with confirmation; paid → the team
 * refunds; shipped / delivered / shipment active → the team. Usted base copy;
 * the tú variants are curated pairs in `customer-style.ts`. Pure, no I/O.
 */

const folioPart = (folio: string | null): string =>
  folio === null || folio.trim() === '' ? '' : ` ${bold(folio)}`;

/** The refund line (paid orders), after the cancel and in the staff notice. */
export function saleRefundLine(cents: number): string {
  return `El equipo le reembolsa ${money(cents)}; le aviso cuando quede.`;
}

/**
 * The ONE confirmation question: «¿Cancelo su pedido *A-…* ($X)?» and, when
 * something was paid, «Le reembolsamos $Y.» (the history's `paidCents`;
 * the refund destination comes with backend T3).
 */
export function saleCancelQuestion(
  order: Pick<OrderHistoryResponse, 'folio' | 'totalCents' | 'paidCents'>,
): string {
  const question = `¿Cancelo su pedido${folioPart(order.folio)} (${money(order.totalCents)})?`;
  return order.paidCents > 0
    ? `${question} Le reembolsamos ${money(order.paidCents)}.`
    : question;
}

/** Short body of the [Sí, cancelar] [No] buttons (Meta body limit). */
export function saleCancelPrompt(folio: string | null): string {
  return folio === null
    ? '¿Cancelo su pedido?'
    : `¿Cancelo su pedido ${folio}?`;
}

/** 200 CANCELED: done, plus the refund line when the team owes something. */
export function saleCanceledReply(
  folio: string | null,
  refundPendingCents: number,
): string {
  const done = `Listo, cancelé su pedido${folioPart(folio)}.`;
  return refundPendingCents > 0
    ? `${done} ${saleRefundLine(refundPendingCents)}`
    : done;
}

/** 202 PENDING_APPROVAL (backend T2): the sale stays active. */
export const SALE_CANCEL_PENDING_REPLY =
  'Su solicitud de cancelación quedó en revisión con el equipo; le aviso por aquí.';

/** A cancel request already open for the order (T2). */
export function saleCancelAlreadyPendingReply(folio: string | null): string {
  return `Su solicitud de cancelación del pedido${folioPart(folio)} ya está en revisión con el equipo; le aviso por aquí.`;
}

/** «No» to the question. */
export function saleCancelKeptReply(folio: string | null): string {
  return folio === null
    ? 'Perfecto, no lo cancelo.'
    : `Perfecto, no lo cancelo. Su pedido${folioPart(folio)} sigue en curso.`;
}

export const SALE_CANCEL_PICK_PROMPT = '¿Cuál pedido quiere cancelar?';

/** Several open orders and no reference: which one. */
export function saleCancelPickReply(
  orders: ReadonlyArray<Pick<OrderHistoryResponse, 'folio' | 'totalCents'>>,
): string {
  return [
    SALE_CANCEL_PICK_PROMPT,
    '',
    ...orders.map(
      (order) =>
        `• ${order.folio ?? 'Pedido sin folio'} · ${money(order.totalCents)}`,
    ),
  ].join('\n');
}

/** Reasons that go to the team (L1: shipped / delivered → al equipo). */
export type SaleCancelTeamReason =
  | 'SHIPPED'
  | 'DELIVERED'
  | 'SHIPMENT_ACTIVE'
  | 'NOT_CONFIRMED'
  | 'REFUND_REVIEW';

/** Why it cannot be cancelled from the chat (first sentence). */
export function saleCancelBlockedLead(
  folio: string | null,
  reason: SaleCancelTeamReason,
): string {
  const order = `Su pedido${folioPart(folio)}`;
  switch (reason) {
    case 'SHIPPED':
      return `${order} ya va en camino, así que ya no puedo cancelarlo desde aquí.`;
    case 'DELIVERED':
      return `${order} ya fue entregado, así que no puedo cancelarlo desde aquí.`;
    case 'SHIPMENT_ACTIVE':
      return `${order} ya tiene guía de envío, así que ya no puedo cancelarlo desde aquí.`;
    case 'NOT_CONFIRMED':
      return `${order} no se puede cancelar desde aquí.`;
    case 'REFUND_REVIEW':
      return `Para cancelar su pedido${folioPart(folio)} necesito que el equipo revise el reembolso.`;
  }
}

/** The team request was created. */
export const SALE_CANCEL_TEAM_REPLY =
  'Ya pasé su caso al equipo; le escriben por aquí en cuanto lo revisen.';
/** The team request could not be created. */
export const SALE_CANCEL_TEAM_FAILED_REPLY =
  'No pude pasarle su caso al equipo en este momento. Intente de nuevo en unos minutos.';

/** Summary the team sees in «Solicitudes» (never the phone). */
export function saleCancelTeamSummary(
  folio: string | null,
  reason: SaleCancelTeamReason,
): string {
  const what: Record<SaleCancelTeamReason, string> = {
    SHIPPED: 'ya va en camino',
    DELIVERED: 'ya fue entregado',
    SHIPMENT_ACTIVE: 'tiene guía de envío activa',
    NOT_CONFIRMED: 'no está confirmado',
    REFUND_REVIEW: 'pagado; el reembolso necesita revisión',
  };
  return `El cliente quiere cancelar su pedido ${folio ?? 'sin folio'} (${what[reason]}).`;
}

export function saleAlreadyCanceledReply(folio: string | null): string {
  return `Su pedido${folioPart(folio)} ya está cancelado.`;
}

/** 404 SALE_NOT_FOUND (also another customer's order). */
export const SALE_CANCEL_NOT_FOUND_REPLY =
  'No encuentro ese pedido a su nombre. ¿Me dice el folio?';
/** 409 SALE_NOT_CANCELLABLE. */
export function saleNotCancellableReply(folio: string | null): string {
  return `Su pedido${folioPart(folio)} ya no se puede cancelar desde aquí.`;
}
export const SALE_CANCEL_FAILED_REPLY =
  'No pude cancelar su pedido en este momento. Intente de nuevo en unos minutos.';
export const SALE_CANCEL_HISTORY_FAILED_REPLY =
  'No pude revisar sus pedidos por ahora. Intente de nuevo en unos minutos.';

/** The team reason of a block reason; `null` when it is not the team's. */
export function teamReasonOf(
  reason: CancelBlockReason | null | undefined,
): SaleCancelTeamReason | null {
  switch (reason) {
    case 'SHIPPED':
    case 'DELIVERED':
    case 'SHIPMENT_ACTIVE':
    case 'NOT_CONFIRMED':
      return reason;
    default:
      return null;
  }
}

/** sale.canceled_by_staff (contract §7.4): the customer notice. */
export function saleCanceledByStaffNotice(
  folio: string | null,
  refundPendingCents: number | null,
): string {
  const lead = `El equipo canceló su pedido${folioPart(folio)}.`;
  return refundPendingCents !== null && refundPendingCents > 0
    ? `${lead} ${saleRefundLine(refundPendingCents)}`
    : lead;
}

/**
 * Prompt rule of the cancelMyOrder tool, with the policy the model answers
 * questions about cancelling with (never the tool for those).
 */
export const CANCEL_ORDER_RULE =
  ' cancelMyOrder: si quiere cancelar un pedido registrado (folio A-…; «ya ' +
  'no quiero mi pedido», «cancela el de 459», «cancela el otro»); folio solo ' +
  'si lo dijo. La aplicación le pregunta si lo cancela (con botones) o le ' +
  'explica por qué no; nunca lo dé por cancelado. Para un pedido apartado o ' +
  'por reposición (BO-…) use cancelMyBackorder. No la use para una pregunta ' +
  'sobre cancelar («¿si cancelo me cobran algo?», «¿me devuelven mi ' +
  'dinero?»): respóndala con esta política: puede cancelar desde aquí un ' +
  'pedido sin pagar o pagado que todavía no se envía; si ya lo pagó, el ' +
  'equipo le reembolsa lo pagado; si ya va en camino o ya se entregó, lo ' +
  'revisa el equipo.';
