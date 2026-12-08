import { money } from '../../llm-agent/domain/whatsapp-format';
import { pickupNewDeadline } from '../../pay-in-store/domain/pay-in-store-copy';

/**
 * Audit S25/S25a (odd/tasks/audit-fixes.md): the customer copy of the
 * `sale.payment_reminder` feed items, in usted (the tú variants are the
 * curated pairs in `customer-style.ts`). Dates are rendered in
 * America/Mexico_City with the pay-in-store formatter.
 */

/**
 * The Meta utility template of the BEFORE_DUE reminder outside the 24 h
 * window (the owner creates and gets it approved; body in
 * docs/human-request-feed.md "Payment reminders").
 */
export const PAYMENT_REMINDER_TEMPLATE = {
  languageCode: 'es_MX',
  /** {{1}} folio, {{2}} total, {{3}} «el {fecha y hora}» of the due date. */
  name: 'pedido_pago_pendiente',
  /** The approved body, rendered for the agent's last bot message. {{3}}
   *  ends in «p. m.», so it is never followed by a period. */
  body: 'Hola, le recordamos que su pedido {{1}} por {{2}} sigue pendiente de pago. Vence {{3}} y, si desea pagarlo por transferencia, responda a este mensaje y con gusto le pasamos los datos.',
} as const;

/** Short body of the payment buttons (the methods question). */
export const PAYMENT_REMINDER_BUTTONS_PROMPT = '¿Cómo desea pagar?';

/** «Su pedido A-1» / «Su pedido» (no folio). */
const subject = (folio: string | null): string =>
  folio === null || folio.trim() === '' ? 'Su pedido' : `Su pedido ${folio}`;

/**
 * S25a: «¡Hola! Su pedido {folio} por {total} sigue pendiente de pago.
 * Cuando quiera le paso los datos para la transferencia.»; BEFORE_DUE adds
 * « Vence el {fecha y hora}» (the date already ends in «p. m.» / «a. m.»).
 */
export function paymentReminderText(input: {
  folio: string | null;
  totalCents: number;
  /** BEFORE_DUE only: the due instant (ISO). */
  dueAt?: string;
}): string {
  const base = `¡Hola! ${subject(input.folio)} por ${money(input.totalCents)} sigue pendiente de pago. Cuando quiera le paso los datos para la transferencia.`;
  return input.dueAt === undefined
    ? base
    : `${base} Vence ${paymentReminderDueDate(input.dueAt)}`;
}

/** «el jueves 10 de diciembre a las 12:30 p. m.» (template {{3}} too). */
export function paymentReminderDueDate(dueAt: string): string {
  return pickupNewDeadline(dueAt);
}

/** The template body with its parameters (what the customer reads). */
export function paymentReminderTemplateText(
  parameters: readonly [string, string, string],
): string {
  return PAYMENT_REMINDER_TEMPLATE.body
    .replace('{{1}}', parameters[0])
    .replace('{{2}}', parameters[1])
    .replace('{{3}}', parameters[2]);
}
