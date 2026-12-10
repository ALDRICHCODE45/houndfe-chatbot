import type {
  CancelBlockReason,
  OrderHistoryResponse,
  RefundDeduction,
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

/**
 * T19e (contract §4.6/§4.7, T2): why the refund is less than what was paid
 * — «se descontó el envío, $99.00» (applied) / «se descuenta el 10%,
 * $89.80» (expected). `''` without deductions.
 */
export function deductionNote(
  deductions: readonly RefundDeduction[],
  tense: 'applied' | 'expected',
): string {
  if (deductions.length === 0) return '';
  const verb = (plural: boolean): string =>
    tense === 'applied'
      ? plural
        ? 'se descontaron'
        : 'se descontó'
      : plural
        ? 'se descuentan'
        : 'se descuenta';
  const parts = deductions.map((d) => {
    const amount = money(d.amountCents);
    if (d.kind === 'SHIPPING') return `${verb(false)} el envío, ${amount}`;
    if (d.kind === 'PERCENT' && d.percent !== null)
      return `${verb(false)} el ${percentText(d.percent)}, ${amount}`;
    return `${verb(true)} ${amount}`;
  });
  return ` (${parts.join(' y ')})`;
}

const percentText = (percent: number): string =>
  `${Number.isInteger(percent) ? String(percent) : percent.toFixed(2).replace(/0$/, '')}%`;

/** The refund line (paid orders), after the cancel and in the staff notice.
 *  T19e: with the deductions applied, the net and what was deducted. */
export function saleRefundLine(
  cents: number,
  deductions: readonly RefundDeduction[] = [],
  clabeLast4: string | null = null,
): string {
  return `El equipo le reembolsa ${money(cents)}${deductionNote(deductions, 'applied')}${accountPart(clabeLast4)}; le aviso cuando quede.`;
}

/**
 * T19f (contract §4.3): the masked refund account — « a la cuenta
 * terminación 1234» — or `''` without one. Only the last four digits are
 * ever shown (the backend's `clabeLast4`, or the captured CLABE's).
 */
export function accountPart(clabeLast4: string | null | undefined): string {
  return typeof clabeLast4 === 'string' && /^\d{4}$/.test(clabeLast4)
    ? ` a la cuenta terminación ${clabeLast4}`
    : '';
}

/**
 * The ONE confirmation question: «¿Cancelo su pedido *A-…* ($X)?» and, when
 * something was paid, «Le reembolsamos hasta $Y.» (the history's
 * `paidCents`). T19e: «hasta» because the branch may deduct (paid shipping,
 * a percentage) and the expected net is only known after the POST
 * (`refundPreview` of the 202, `refund` of the 200) — never overstated.
 */
export function saleCancelQuestion(
  order: Pick<OrderHistoryResponse, 'folio' | 'totalCents' | 'paidCents'>,
): string {
  const question = `¿Cancelo su pedido${folioPart(order.folio)} (${money(order.totalCents)})?`;
  return order.paidCents > 0
    ? `${question} Le reembolsamos hasta ${money(order.paidCents)}.`
    : question;
}

/** Short body of the [Sí, cancelar] [No] buttons (Meta body limit). */
export function saleCancelPrompt(folio: string | null): string {
  return folio === null
    ? '¿Cancelo su pedido?'
    : `¿Cancelo su pedido ${folio}?`;
}

/**
 * T19i (contract §4.6, T4): the refund sentence of a cancelled sale from its
 * refund block — only money owed by the team → `saleRefundLine`; only store
 * credit → «Le abonamos $S como saldo a favor; lo puede usar en su próxima
 * compra.»; both (a sale paid partly with credit) → «Le regresamos $S a su
 * saldo a favor y el equipo le reembolsa $P…; le aviso cuando quede.» (the
 * deductions come off the money part first, T4-3). `''` when nothing.
 */
export function refundOutcomeLine(input: {
  storeCreditedCents: number;
  refundPendingCents: number;
  deductions?: readonly RefundDeduction[];
  clabeLast4?: string | null;
}): string {
  const credit = Math.max(0, input.storeCreditedCents);
  const owed = Math.max(0, input.refundPendingCents);
  const deductions = input.deductions ?? [];
  const last4 = input.clabeLast4 ?? null;
  if (credit === 0)
    return owed > 0 ? saleRefundLine(owed, deductions, last4) : '';
  if (owed === 0)
    return `Le abonamos ${money(credit)} como saldo a favor${deductionNote(deductions, 'applied')}; ${STORE_CREDIT_USE_TAIL}`;
  return `Le regresamos ${money(credit)} a su saldo a favor y el equipo le reembolsa ${money(owed)}${deductionNote(deductions, 'applied')}${accountPart(last4)}; le aviso cuando quede.`;
}

/** T19i: how the store credit is used (owner L41: next purchase, never
 *  expires). */
export const STORE_CREDIT_USE_TAIL = 'lo puede usar en su próxima compra.';

/** 200 CANCELED: done, plus the refund line when the team owes something
 *  (T19i: or when part or all of it went back to the store credit). */
export function saleCanceledReply(
  folio: string | null,
  refundPendingCents: number,
  deductions: readonly RefundDeduction[] = [],
  clabeLast4: string | null = null,
  storeCreditedCents = 0,
): string {
  const done = `Listo, cancelé su pedido${folioPart(folio)}.`;
  const refund = refundOutcomeLine({
    storeCreditedCents,
    refundPendingCents,
    deductions,
    clabeLast4,
  });
  return refund === '' ? done : `${done} ${refund}`;
}

/** 202 PENDING_APPROVAL without a folio (legacy sale-flow tool). */
export const SALE_CANCEL_PENDING_REPLY =
  'Su solicitud de cancelación quedó en revisión con el equipo; le aviso por aquí.';

/**
 * T19e: 202 PENDING_APPROVAL — «Su solicitud de cancelación del pedido
 * *A-…* quedó en revisión con el equipo (folio S-…); le aviso por aquí.»
 * plus «Si la aprueban, le reembolsamos $net.» when the preview has a net
 * (after the expected deductions, with why). The sale stays active.
 */
export function saleCancelPendingReply(input: {
  folio: string | null;
  requestFolio: string | null;
  expectedNetCents: number | null;
  deductions: readonly RefundDeduction[];
  /** T19f: the masked refund account (last four digits). */
  clabeLast4?: string | null;
  /** T19i: the destination is the store credit balance. */
  storeCredit?: boolean;
  /** T19j (W4): the preview split (balance part / money part); `null` or
   *  absent when the 202 has none. */
  split?: { storeCreditedCents: number; refundPendingCents: number } | null;
  /** T19j (W4): part of the sale was paid with store credit (it returns to
   *  the balance); `false` / absent: none or unknown. */
  creditPaid?: boolean;
}): string {
  const request =
    input.requestFolio === null || input.requestFolio.trim() === ''
      ? ''
      : ` (folio ${input.requestFolio})`;
  const lead = `Su solicitud de cancelación del pedido${folioPart(input.folio)} quedó en revisión con el equipo${request}; le aviso por aquí.`;
  if (input.expectedNetCents === null || input.expectedNetCents <= 0)
    return lead;
  const note = deductionNote(input.deductions, 'expected');
  const account = accountPart(input.clabeLast4);
  if (input.storeCredit === true)
    return `${lead} Si la aprueban, le abonamos ${money(input.expectedNetCents)} como saldo a favor${note}.`;
  const split = input.split ?? null;
  if (split !== null && split.storeCreditedCents > 0)
    return split.refundPendingCents > 0
      ? `${lead} Si la aprueban, le regresamos ${money(split.storeCreditedCents)} a su saldo a favor y le reembolsamos ${money(split.refundPendingCents)}${note}${account}.`
      : `${lead} Si la aprueban, le abonamos ${money(split.storeCreditedCents)} como saldo a favor${note}.`;
  if (split === null && input.creditPaid === true)
    // An older 202 without the split: never the whole net to the account.
    return `${lead} Si la aprueban, lo que pagó con saldo a favor vuelve a su saldo y le reembolsamos el resto${note}${account}.`;
  const cents =
    split === null ? input.expectedNetCents : split.refundPendingCents;
  return `${lead} Si la aprueban, le reembolsamos ${money(cents)}${note}${account}.`;
}

/** T19e feed `sale.cancel_approved`: approved (+ the refund line). */
export function saleCancelApprovedNotice(
  folio: string | null,
  refundPendingCents: number | null,
  deductions: readonly RefundDeduction[],
  clabeLast4: string | null = null,
  /** T19i: what went back to the store credit balance. */
  storeCreditedCents = 0,
): string {
  const lead = `El equipo aprobó la cancelación de su pedido${folioPart(folio)}.`;
  const refund = refundOutcomeLine({
    storeCreditedCents,
    refundPendingCents: refundPendingCents ?? 0,
    deductions,
    clabeLast4,
  });
  return refund === '' ? lead : `${lead} ${refund}`;
}

// ------------------------------------------------ T19f: refund account

/**
 * natural-language T19f (S23; contract §4.3, T3): the refund account of a
 * paid cancel, captured deterministically (never by the model). Today the
 * only destination is BANK_TRANSFER (CLABE + holder); STORE_CREDIT plugs in
 * as a choice step before this question once the backend offers it (T4).
 */
/**
 * T19i (owner L40-L41): «¿Cómo prefiere su reembolso de $X?» with
 * [Transferencia] [Saldo a favor], asked on 422 REFUND_DESTINATION_REQUIRED.
 * `$X` is what was paid in money (what was paid with store credit always
 * returns to the balance); no amount when unknown.
 */
export function refundDestinationQuestion(cents: number | null): string {
  return cents !== null && cents > 0
    ? `¿Cómo prefiere su reembolso de ${money(cents)}?`
    : '¿Cómo prefiere su reembolso?';
}
/** Short body of the destination buttons (same in usted and tú: the
 *  styled reply above carries the question). */
export const REFUND_DESTINATION_PROMPT = 'Elija una opción:';
/** T19i: STORE_CREDIT_NOT_AVAILABLE (older backend): the CLABE flow. */
export const REFUND_STORE_CREDIT_UNAVAILABLE =
  'Por ahora no puedo abonarlo como saldo a favor.';

export const REFUND_ACCOUNT_ASK =
  'Para el reembolso necesito una cuenta: mándeme la CLABE (18 dígitos) y el nombre del titular.';
/** A valid CLABE arrived without the holder. */
export const REFUND_HOLDER_ASK = 'Gracias. ¿A nombre de quién está la cuenta?';
/** The holder arrived without the CLABE. */
export const REFUND_CLABE_ASK = 'Gracias. Ahora mándeme la CLABE (18 dígitos).';
/** A number that is not 18 digits (card, account, typo). */
export const REFUND_CLABE_BAD_LENGTH =
  'La CLABE tiene 18 dígitos (no es el número de tarjeta ni de cuenta). Revísela y mándemela otra vez.';
/** 18 digits with a wrong check digit (local), or 422 CLABE_INVALID. */
export const REFUND_CLABE_BAD_CHECK =
  'Esa CLABE no es válida. Revise los 18 dígitos y mándemela otra vez.';
/** «déjeme buscarla», «un momento»: the question stays open. */
export const REFUND_ACCOUNT_WAIT =
  'Claro, aquí espero la CLABE (18 dígitos) y el nombre del titular.';
/** [Corregir] / «no» to the confirmation: the account is asked again. */
export const REFUND_ACCOUNT_FIX =
  'Va, mándeme otra vez la CLABE (18 dígitos) y el nombre del titular.';
/** [Sí, es correcta] after the account was dropped (expiry, restart). */
export const REFUND_ACCOUNT_EXPIRED = `Por seguridad ya no tengo la cuenta que me mandó. ${REFUND_ACCOUNT_ASK}`;
/** An account-like number with no account question open: not kept. */
export const REFUND_ACCOUNT_NOT_KEPT =
  'Por seguridad no guardé ese número de cuenta. Si quiere cancelar un pedido pagado, dígame cuál y ahí le pido la cuenta.';

/** The masked account read back: «terminación 1234, a nombre de X». */
export function refundAccountConfirm(
  clabeLast4: string,
  holderName: string,
): string {
  return `La cuenta para su reembolso es la CLABE con terminación ${clabeLast4}, a nombre de ${holderName}. ¿Es correcta?`;
}

/** Short body of the [Sí, es correcta] [Corregir] buttons. */
export function refundAccountPrompt(clabeLast4: string): string {
  return `¿La cuenta terminación ${clabeLast4} es correcta?`;
}

/**
 * T19f feed `refund.settled` (contract §7.5, T3): the team paid the whole
 * refund — «Listo, el equipo ya le reembolsó $X de su pedido *A-…* a la
 * cuenta terminación 1234.» (no account part when the destination is
 * unknown or not a bank account).
 *
 * T19j (W3; contract «Adiciones T4.1»): `amountCents` is the whole net,
 * including what went back to the balance, so with `parts` (from
 * `settlements[]`) the money line says only what was paid in money and the
 * balance part is named apart; `parts === null` (no usable settlements) →
 * neutral wording without an amount. `parts` absent: the T19f/T19i copy
 * with `amountCents`.
 *
 * T19l (L80): only BANK_TRANSFER (`bankCents`) is paid to the account the
 * customer gave («a la cuenta terminación 1234»); a generic TRANSFER
 * (`transferCents`) says «por transferencia», other means «por otro medio».
 * One money part: «…reembolsó $X de su pedido *A-…*[ part].»; several:
 * «…reembolsó $T de su pedido *A-…*: $a a la cuenta terminación 1234, $b
 * por transferencia y $c por otro medio.» Account digits unknown: the
 * BANK_TRANSFER part is told as a transfer.
 */
export function refundSettledNotice(
  folio: string | null,
  amountCents: number,
  clabeLast4: string | null,
  /** T19i (contract T4-5): the team moved the refund to the store credit
   *  balance. */
  toStoreCredit = false,
  parts?: {
    bankCents: number;
    transferCents: number;
    creditCents: number;
    otherCents: number;
  } | null,
): string {
  const order =
    folio === null || folio.trim() === ''
      ? 'de su pedido'
      : `de su pedido ${bold(folio)}`;
  const credited = (cents: number) =>
    `Listo, el equipo le abonó ${money(cents)} ${order} como saldo a favor; ${STORE_CREDIT_USE_TAIL}`;
  const refunded = (cents: number, account: string) =>
    `Listo, el equipo ya le reembolsó ${money(cents)} ${order}${account}`;
  if (parts === undefined)
    return toStoreCredit
      ? credited(amountCents)
      : `${refunded(amountCents, accountPart(clabeLast4))}.`;
  if (parts === null)
    return toStoreCredit
      ? `Listo, el equipo abonó a su saldo a favor el reembolso ${order}; ${STORE_CREDIT_USE_TAIL}`
      : `Listo, el equipo ya liquidó el reembolso ${order}.`;
  const account = accountPart(clabeLast4);
  const TRANSFER = ' por transferencia';
  // Account digits unknown: the BANK_TRANSFER part is a transfer as well.
  const bankAsTransfer = account === '' && parts.transferCents > 0;
  const candidates: Array<[cents: number, label: string]> = [
    [bankAsTransfer ? 0 : parts.bankCents, account],
    [parts.transferCents + (bankAsTransfer ? parts.bankCents : 0), TRANSFER],
    [parts.otherCents, ' por otro medio'],
  ];
  const moneyParts = candidates.filter(([cents]) => cents > 0);
  const moneyCents = moneyParts.reduce((sum, [cents]) => sum + cents, 0);
  const creditCents = parts.creditCents;
  if (moneyCents === 0 && creditCents === 0)
    return toStoreCredit
      ? `Listo, el equipo abonó a su saldo a favor el reembolso ${order}; ${STORE_CREDIT_USE_TAIL}`
      : `Listo, el equipo ya liquidó el reembolso ${order}.`;
  if (moneyCents === 0) return credited(creditCents);
  let line: string;
  if (moneyParts.length === 1) {
    // One money part: today's copy (other means: no account part).
    const [, label] = moneyParts[0];
    line = refunded(moneyCents, label === ' por otro medio' ? '' : label);
  } else {
    const named = moneyParts.map(
      ([cents, label]) => `${money(cents)}${label === '' ? TRANSFER : label}`,
    );
    line = `${refunded(moneyCents, '')}: ${named.slice(0, -1).join(', ')} y ${named[named.length - 1]}`;
  }
  return creditCents === 0
    ? `${line}.`
    : `${line}; además, ${money(creditCents)} volvieron a su saldo a favor.`;
}

/**
 * T19e feed `sale.cancel_rejected`: the team's `customerReason` (staff
 * text: the caller styles the copy around it, never the reason itself).
 */
export function saleCancelRejectedNotice(
  folio: string | null,
  customerReason: string | null,
): string {
  const reason = (customerReason ?? '').trim().replace(/[.\s]+$/u, '');
  const lead = `El equipo no aprobó la cancelación de su pedido${folioPart(folio)}`;
  return reason === ''
    ? `${lead}. Su pedido sigue en curso.`
    : `${lead}: ${reason}. Su pedido sigue en curso.`;
}

/** T19e feed `sale.cancel_still_pending` (once per request). */
export function saleCancelStillPendingNotice(folio: string | null): string {
  return `Su solicitud de cancelación del pedido${folioPart(folio)} sigue en revisión; le aviso en cuanto el equipo responda.`;
}

/** T19e: the customer withdrew the cancel request (CUSTOMER_WITHDREW). */
export function saleCancelWithdrawnReply(folio: string | null): string {
  return `Listo, retiré su solicitud; su pedido${folioPart(folio)} sigue en curso.`;
}

export const SALE_CANCEL_WITHDRAW_FAILED_REPLY =
  'No pude retirar su solicitud en este momento. Intente de nuevo en unos minutos.';

/** Withdraw after the team approved (409 ALREADY_RESOLVED). */
export function saleCancelAlreadyApprovedReply(folio: string | null): string {
  return `El equipo ya había aprobado la cancelación de su pedido${folioPart(folio)}, así que ya está cancelado.`;
}

/** Withdraw after the team rejected (409 ALREADY_RESOLVED). */
export function saleCancelAlreadyRejectedReply(folio: string | null): string {
  return `El equipo ya había revisado su solicitud: su pedido${folioPart(folio)} sigue en curso.`;
}

/** Several cancel requests in review and no folio named. */
export function saleCancelWithdrawWhichReply(
  folios: readonly string[],
): string {
  return `Tiene varias solicitudes de cancelación en revisión: ${folios.join(', ')}. ¿Cuál retiro?`;
}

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
      // T19e: «el equipo tiene que revisar» (an infinitive): the tú pass
      // never turns a third-person «revise» into «revisa».
      return `Para cancelar su pedido${folioPart(folio)}, el equipo tiene que revisar el reembolso.`;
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
  /** T19i: what went back to the store credit balance. */
  storeCreditedCents = 0,
): string {
  const lead = `El equipo canceló su pedido${folioPart(folio)}.`;
  const refund = refundOutcomeLine({
    storeCreditedCents,
    refundPendingCents: refundPendingCents ?? 0,
  });
  return refund === '' ? lead : `${lead} ${refund}`;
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
  'equipo le reembolsa lo pagado (la sucursal puede descontar el envío ' +
  'pagado o un porcentaje) y algunas cancelaciones las aprueba el equipo ' +
  'antes; si ya va en camino o ya se entregó, lo revisa el equipo. Si el ' +
  'estado dice «cancelación solicitada, en revisión con el equipo», no la ' +
  'pida otra vez: ya está en revisión y le avisamos por aquí.';

/**
 * T19e: prompt rule of withdrawMyCancelRequest (offered only while a
 * cancellation of the customer is in review).
 */
export const WITHDRAW_CANCEL_RULE =
  ' withdrawMyCancelRequest: si tiene una cancelación en revisión y dice ' +
  'que ya no quiere cancelar («siempre sí lo quiero», «déjenlo así», «que ' +
  'no lo cancelen»); folio solo si lo dijo. La aplicación retira la ' +
  'solicitud y le responde; nunca diga que la retiró sin llamarla.';
