import type { BackorderBot } from '../../backorders/domain/backorder';
import {
  bulkBackorderOf,
  bulkLineCents,
  type BulkBackorderQuantity,
} from '../../chatbot-api/domain/dtos/bulk-quantity';
import {
  bold,
  italic,
  itemDetail,
  itemLine,
  money,
  plain,
} from './whatsapp-format';

/**
 * Restock backorder S1/S2/S14: the exact customer copy of the answering turn,
 * in usted (the tú variants are curated phrase pairs in `customer-style.ts`).
 * Server-owned data only: names, folio, price and dates come from the
 * backend's backorder, never from the model.
 */

export const BACKORDER_TIME_ZONE = 'America/Mexico_City';

export const BACKORDER_DECLINE_REPLY = 'Entendido. ¡Que esté muy bien!';
/** S14: no count was stated when asking. */
export const BACKORDER_ASK_QUANTITY_REPLY = '¿Cuántas piezas le aparto?';
/** natural-language T23 (S25c): the same question for a product sold in bulk. */
export const backorderAskBulkQuantityReply = (unit: 'kg' | 'l'): string =>
  unit === 'l' ? '¿Cuántos litros le aparto?' : '¿Cuántos kilos le aparto?';
export const BACKORDER_ASK_NAME_REPLY = '¿A nombre de quién lo agendo?';
/** Nothing could be scheduled, and trying again may work. */
export const BACKORDER_RETRY_REPLY =
  'No pude agendar su pedido en este momento. Intente de nuevo en unos minutos.';
/** Nothing could be scheduled, and the same request would fail again. */
export const BACKORDER_FAILED_REPLY = 'No pude agendar su pedido por ahora.';
/**
 * T26 (S32): a schedule that failed in a way a retry would not fix. The offer
 * stays open (its buttons go with this reply) and the team was told.
 */
export const BACKORDER_FAILED_TEAM_REPLY =
  'Tuve un problema para apartarlo; ya avisé al equipo y le escriben por aquí. Si quiere, intente de nuevo con *Sí, apártamelo*.';
/** T26 (S32): «sí, apártamelo» with no offer and nothing reserved. */
export const BACKORDER_SET_ASIDE_WHAT_REPLY =
  '¿Qué producto quiere que le aparte?';

const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/** "27 de noviembre" in Mexico City time; with the year when it is not this one. */
export function backorderDate(iso: string, now: Date): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BACKORDER_TIME_ZONE,
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
  }).formatToParts(at);
  const part = (type: string) =>
    Number(parts.find((candidate) => candidate.type === type)?.value);
  const thisYear = Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: BACKORDER_TIME_ZONE,
      year: 'numeric',
    }).format(now),
  );
  const date = `${part('day')} de ${MONTHS[part('month') - 1]}`;
  return part('year') === thisYear ? date : `${date} de ${part('year')}`;
}

const label = (backorder: Pick<BackorderBot, 'productName' | 'variantName'>) =>
  backorder.variantName === null
    ? backorder.productName
    : `${backorder.productName} (${backorder.variantName})`;

/**
 * Message formatting F3c (S2, S4): one backorder line in the item layout of
 * the cart and the order summary — «• <producto>» (a `plain` value, so it
 * never breaks the markup), «   2 × $1,149.00 = *$2,298.00*», and an
 * optional italic note under it.
 */
export function backorderItemLines(input: {
  label: string;
  quantity: number;
  unitPriceCents: number;
  note?: string | null;
  /**
   * natural-language T23 (S25c): a backorder of a product sold in bulk
   * (`bulkBackorderOf`): «2.5 kg × $85.00 = *$212.50*», the price per kg and
   * the line rounded on the grams (never grams × price).
   */
  bulk?: BulkBackorderQuantity | null;
}): string[] {
  const bulk = input.bulk ?? null;
  const detail =
    bulk === null
      ? `${input.quantity} × ${money(input.unitPriceCents)} = ${bold(money(input.quantity * input.unitPriceCents))}`
      : `${bulk.text} × ${money(input.unitPriceCents)} = ${bold(money(bulkLineCents(bulk.amount, bulk.scale, input.unitPriceCents)))}`;
  return [
    itemLine(plain(input.label)),
    itemDetail(detail),
    ...(input.note === undefined || input.note === null
      ? []
      : [itemDetail(italic(input.note))]),
  ];
}

/**
 * S1/S2: the confirmation states the folio, the count, the product and the
 * reference price. The 24 h reservation is NOT mentioned (it ships with the
 * backend's arrival matching). A past estimate has no date to promise.
 */
export function backorderScheduledReply(
  backorder: Pick<
    BackorderBot,
    | 'folio'
    | 'quantity'
    | 'productName'
    | 'variantName'
    | 'referencePriceCents'
    | 'estimatedAt'
  >,
  now: Date,
): string {
  const date =
    Date.parse(backorder.estimatedAt) > now.getTime()
      ? backorderDate(backorder.estimatedAt, now)
      : null;
  // Message formatting F3c: bold folio, the item block, the ETA apart.
  return [
    `Listo, quedó agendado su pedido ${bold(backorder.folio)}:`,
    ...backorderItemLines({
      label: label(backorder),
      quantity: backorder.quantity,
      unitPriceCents: backorder.referencePriceCents,
      bulk: bulkBackorderOf(backorder),
    }),
    '',
    `Le aviso en cuanto llegue${date === null ? '' : ` (aprox. el ${date})`}; ` +
      'no paga nada hasta entonces.',
  ].join('\n');
}

/** 409 STOCK_AVAILABLE_NOW: the stock came back while the customer decided. */
export function backorderAvailableNowReply(productName: string): string {
  return (
    `¡Buenas noticias! Ya tenemos ${productName} disponible. ` +
    '¿Cuántas piezas le agrego al carrito?'
  );
}

/** 409 BACKORDER_DUPLICATE: an active backorder already exists. */
export function backorderDuplicateReply(
  backorder: Pick<BackorderBot, 'folio' | 'productName' | 'variantName'> | null,
): string {
  return backorder === null
    ? 'Ya tiene agendado ese producto. Le aviso en cuanto llegue.'
    : `Ya tiene agendado su pedido ${backorder.folio} de ${label(backorder)}. Le aviso en cuanto llegue.`;
}

// --- T6: replay of a decision whose backorder is no longer active ---------

/** «el 21 de noviembre a las 9:00 a. m.» in Mexico City time. */
export function backorderDateTime(iso: string, now: Date): string | null {
  const day = backorderDate(iso, now);
  const at = new Date(iso);
  if (day === null || Number.isNaN(at.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BACKORDER_TIME_ZONE,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(at);
  const part = (type: string) =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  const period = part('dayPeriod').toUpperCase() === 'PM' ? 'p. m.' : 'a. m.';
  return `el ${day} a las ${part('hour')}:${part('minute')} ${period}`;
}

/** The backorder states that still wait for the customer or for stock. */
export const isActiveBackorder = (backorder: Pick<BackorderBot, 'status'>) =>
  backorder.status === 'WAITING' || backorder.status === 'RESERVED';

/**
 * L11 note 2: a replayed create (200) can answer a backorder that is no
 * longer active. «Quedó agendado» would be false, so the reply states what
 * the backend says. Nothing is rescheduled here.
 */
export function backorderInactiveReply(
  backorder: Pick<BackorderBot, 'folio' | 'status'>,
): string {
  switch (backorder.status) {
    case 'CANCELLED':
      return `Su pedido ${backorder.folio} ya estaba cancelado, así que no está agendado.`;
    case 'EXPIRED':
      return `Su pedido ${backorder.folio} ya venció, así que no está agendado.`;
    case 'CONFIRMED':
      return `Su pedido ${backorder.folio} ya está confirmado.`;
    default:
      return BACKORDER_FAILED_REPLY;
  }
}

// --- T6 / S8: customer cancel and status from the chat ---------------------

export const BACKORDER_CANCEL_FAILED_REPLY = 'No pude cancelarlo por ahora.';
export const BACKORDER_STATUS_FAILED_REPLY =
  'No pude consultar su pedido por ahora.';
/** Short body of the pick list when the full text exceeds Meta's limit. */
export const BACKORDER_CANCEL_PICK_PROMPT = '¿Cuál pedido desea cancelar?';
export const BACKORDER_CANCEL_YES_TITLE = 'Sí, cancelar';
export const BACKORDER_CANCEL_NO_TITLE = 'No';

type Labelled = Pick<
  BackorderBot,
  'folio' | 'quantity' | 'productName' | 'variantName'
>;

/**
 * «2 × Producto» for a unit backorder; T23 (S25c): «2.5 kg de Producto» for
 * one of a product sold in bulk (its `quantity` is in grams).
 */
function quantityOf(backorder: Labelled): string {
  const bulk = bulkBackorderOf(backorder);
  return bulk === null
    ? `${backorder.quantity} × ${label(backorder)}`
    : `${bulk.text} de ${label(backorder)}`;
}

/** S8: asked once, naming the backorder. */
export function backorderCancelQuestion(backorder: Labelled): string {
  return `¿Cancelo su pedido ${backorder.folio} de ${quantityOf(backorder)}?`;
}

/** Short body of the confirm buttons when the question is too long. */
export function backorderCancelPrompt(backorder: Pick<Labelled, 'folio'>) {
  return `¿Cancelo su pedido ${backorder.folio}?`;
}

export function backorderCancelledReply(
  backorder: Pick<BackorderBot, 'folio'>,
): string {
  return `Listo, cancelé su pedido ${backorder.folio}.`;
}

export function backorderCancelKeptReply(
  backorder: Pick<BackorderBot, 'folio'>,
): string {
  return `Entendido, su pedido ${backorder.folio} sigue agendado.`;
}

/** 409 BACKORDER_NOT_CANCELLABLE for a state that is not CANCELLED. */
export function backorderNotCancellableReply(
  backorder: Pick<BackorderBot, 'folio'>,
  status: string | null,
): string {
  if (status === 'EXPIRED')
    return `Su pedido ${backorder.folio} ya venció, así que no hay nada que cancelar.`;
  if (status === 'CONFIRMED')
    return `Su pedido ${backorder.folio} ya está confirmado, así que ya no puedo cancelarlo desde aquí.`;
  return BACKORDER_CANCEL_FAILED_REPLY;
}

/** Several active backorders: the text lists them, the buttons/rows pick. */
export function backorderCancelPickReply(
  backorders: readonly Labelled[],
): string {
  return [
    'Tiene varios pedidos por reposición. ¿Cuál desea cancelar?',
    ...backorders.map(
      (backorder) => `• ${backorder.folio}: ${quantityOf(backorder)}`,
    ),
  ].join('\n');
}

const waitingLine = (
  backorder: Pick<BackorderBot, 'folio' | 'estimatedAt'>,
  now: Date,
): string => {
  const date =
    Date.parse(backorder.estimatedAt) > now.getTime()
      ? backorderDate(backorder.estimatedAt, now)
      : null;
  return date === null
    ? `Su pedido ${backorder.folio} sigue en espera; estamos confirmando la fecha con el equipo. Le aviso en cuanto llegue.`
    : `Su pedido ${backorder.folio} sigue en espera; llega aprox. el ${date}. Le aviso en cuanto llegue.`;
};

/** «a. m.» already ends with its period: never «a. m..». */
const endSentence = (text: string): string =>
  text.endsWith('.') ? text : `${text}.`;

const reservedWhen = (
  backorder: Pick<BackorderBot, 'reservedUntil'>,
  now: Date,
): string | null =>
  backorder.reservedUntil !== null &&
  Date.parse(backorder.reservedUntil) > now.getTime()
    ? backorderDateTime(backorder.reservedUntil, now)
    : null;

/**
 * S8 status of ONE active backorder. T5 owns the arrival notice and the
 * confirm checkout, so a RESERVED answer only says it is set aside.
 */
export function backorderStatusReply(
  backorder: Pick<
    BackorderBot,
    'folio' | 'status' | 'estimatedAt' | 'reservedUntil'
  >,
  now: Date,
): string {
  if (backorder.status === 'RESERVED') {
    const when = reservedWhen(backorder, now);
    return when === null
      ? '¡Ya llegó! Estamos confirmando con el equipo hasta cuándo se lo tenemos apartado.'
      : `¡Ya llegó! Se lo tenemos apartado hasta ${endSentence(when)}`;
  }
  return waitingLine(backorder, now);
}

/**
 * natural-language T11 (S12): the status of ONE backorder with its detail —
 * the status sentence (bold folio), the item block of the scheduled copy
 * (`backorderItemLines`: «• <producto>», «   3 × $89.00 = *$267.00*») and,
 * while it waits, the arrival notice. Used where the customer asks about
 * that one order (the status route, getMyOrders with one match, a detail
 * follow-up); the sentence-only `backorderStatusReply` stays for replays.
 */
export function backorderStatusDetailReply(
  backorder: Pick<
    BackorderBot,
    | 'folio'
    | 'status'
    | 'estimatedAt'
    | 'reservedUntil'
    | 'quantity'
    | 'productName'
    | 'variantName'
    | 'referencePriceCents'
    | 'finalPriceCents'
  >,
  now: Date,
): string {
  const folio = bold(backorder.folio);
  const items = backorderItemLines({
    label: label(backorder),
    quantity: backorder.quantity,
    unitPriceCents: backorder.finalPriceCents ?? backorder.referencePriceCents,
    bulk: bulkBackorderOf(backorder),
  });
  if (backorder.status === 'RESERVED') {
    const when = reservedWhen(backorder, now);
    return [
      when === null
        ? `¡Ya llegó su pedido ${folio}! Estamos confirmando con el equipo hasta cuándo se lo tenemos apartado.`
        : `¡Ya llegó su pedido ${folio}! Se lo tenemos apartado hasta ${endSentence(when)}`,
      ...items,
    ].join('\n');
  }
  const date =
    Date.parse(backorder.estimatedAt) > now.getTime()
      ? backorderDate(backorder.estimatedAt, now)
      : null;
  return [
    date === null
      ? `Su pedido ${folio} sigue en espera; estamos confirmando la fecha con el equipo.`
      : `Su pedido ${folio} sigue en espera; llega aprox. el ${date}.`,
    ...items,
    'Le aviso en cuanto llegue.',
  ].join('\n');
}

/** S8 status of several active backorders, one line each (folio named). */
export function backorderStatusListReply(
  backorders: readonly Pick<
    BackorderBot,
    'folio' | 'status' | 'estimatedAt' | 'reservedUntil'
  >[],
  now: Date,
): string {
  const shown = backorders.slice(0, 5);
  const lines = shown.map((backorder) => {
    if (backorder.status !== 'RESERVED') return waitingLine(backorder, now);
    const when = reservedWhen(backorder, now);
    return when === null
      ? `Su pedido ${backorder.folio} ya llegó; estamos confirmando con el equipo hasta cuándo se lo tenemos apartado.`
      : `Su pedido ${backorder.folio} ya llegó y se lo tenemos apartado hasta ${endSentence(when)}`;
  });
  const more = backorders.length - shown.length;
  return [
    'Tiene varios pedidos por reposición:',
    ...lines,
    ...(more > 0 ? [`Y ${more} más.`] : []),
  ].join('\n');
}

// --- T5b / S6: confirm, checkout and reschedule ---------------------------

export const BACKORDER_CONFIRM_NOT_FOUND_REPLY =
  'No encontré ese pedido apartado.';
export const BACKORDER_CONFIRM_FAILED_REPLY =
  'No pude consultar su pedido apartado por ahora. Intente de nuevo en unos minutos.';
export const BACKORDER_CONFIRMED_ALREADY_REPLY =
  'Ese pedido ya está confirmado.';
export const BACKORDER_CANCELLED_ALREADY_REPLY =
  'Ese pedido apartado ya está cancelado.';
/** The reschedule question and the short body of its buttons. */
export const BACKORDER_RESCHEDULE_QUESTION =
  '¿Quiere que se lo agende de nuevo? Quedaría al final de la fila de espera.';
export const BACKORDER_RESCHEDULE_PROMPT = '¿Lo agendo de nuevo?';
export const BACKORDER_RESCHEDULE_DECLINE_REPLY = 'Entendido.';
/** No decision to schedule from: it cannot be rescheduled automatically. */
export const BACKORDER_RESCHEDULE_UNAVAILABLE_REPLY =
  'No puedo agendarlo de nuevo de forma automática. Si quiere, dígame «hablar con una persona» y el equipo le ayuda.';

/** «Se venció el apartado de su pedido BO-000012.» */
export function backorderExpiredReply(
  backorder: Pick<BackorderBot, 'folio'>,
): string {
  return `Se venció el apartado de su pedido ${backorder.folio}.`;
}

/** The backorder has not arrived (or went back to waiting): nothing to confirm. */
export function backorderNotReservedYetReply(
  backorder: Pick<BackorderBot, 'folio'>,
): string {
  return `Su pedido ${backorder.folio} todavía no está apartado. Le aviso en cuanto llegue.`;
}

/**
 * The confirm tap was valid: the reserved backorder is now a line of the
 * cart (at its final price) and the normal checkout continues.
 */
export function backorderAddedReply(
  backorder: Pick<
    BackorderBot,
    | 'folio'
    | 'quantity'
    | 'productName'
    | 'variantName'
    | 'finalPriceCents'
    | 'reservedUntil'
  >,
  now: Date,
): string {
  const until =
    backorder.reservedUntil !== null &&
    Date.parse(backorder.reservedUntil) > now.getTime()
      ? backorderDateTime(backorder.reservedUntil, now)
      : null;
  // Message formatting F3c: bold folio, the item block, the bold deadline.
  return [
    `Listo, su pedido apartado ${bold(backorder.folio)} ya está en su carrito:`,
    ...backorderItemLines({
      label: label(backorder),
      quantity: backorder.quantity,
      unitPriceCents: backorder.finalPriceCents ?? 0,
    }),
    ...(until === null
      ? []
      : ['', `Se lo tenemos apartado hasta ${bold(until)}`]),
  ].join('\n');
}

/** What went wrong with the backorder line at checkout (all nothing-created). */
export type BackorderLineDrop =
  | 'expired'
  | 'confirmed'
  | 'cancelled'
  | 'waiting'
  | 'lost'
  | 'not_found'
  | 'unknown';

/**
 * The checkout refused a backorder line and created nothing: say why, that
 * the line left the cart, and (expired) the offer to schedule it again.
 */
export function backorderLineDroppedReply(
  why: BackorderLineDrop,
  backorder: Pick<BackorderBot, 'folio'> | null,
): string {
  const folio = backorder === null ? '' : ` ${backorder.folio}`;
  const removed = 'Quité esa pieza de su carrito y no se creó ningún pedido.';
  switch (why) {
    case 'expired':
      return `Se venció el apartado de su pedido${folio}. ${removed}`;
    case 'confirmed':
      return `Ese pedido ya está confirmado, así que no lo agrego de nuevo. ${removed}`;
    case 'cancelled':
      return `Ese pedido apartado ya está cancelado. ${removed}`;
    case 'waiting':
      return `Su pedido${folio} todavía no está apartado. Le aviso en cuanto llegue. ${removed}`;
    case 'lost':
      return `Lo siento, el lote apartado de su pedido${folio} venció y ya no se lo tenemos apartado. Sigue primero en la fila: le aviso en cuanto llegue de nuevo. ${removed}`;
    case 'not_found':
      return `No encontré ese pedido apartado. ${removed}`;
    default:
      return `Ese pedido apartado ya no está disponible para confirmar. ${removed}`;
  }
}

/** BACKORDER_RESERVATION_UNAVAILABLE: a data fault the team must resolve. */
export const BACKORDER_RESERVATION_UNAVAILABLE_REPLY =
  'Hubo un problema al confirmar su pedido apartado; el equipo le va a llamar para resolverlo. No se creó ningún pedido.';
/** BACKORDER_MISMATCH: the line no longer matches the reservation. */
export const BACKORDER_MISMATCH_REPLY =
  'No pude confirmar su pedido apartado porque no coincide con la reserva. Quité esa pieza de su carrito y no se creó ningún pedido. Pida ayuda al equipo si lo necesita.';
/** The reserved line must be refreshed before another summary. */
export const BACKORDER_REPRICE_FAILED_REPLY =
  'No pude actualizar el precio de su pedido apartado; no se creó ningún pedido. Intente de nuevo en unos minutos.';

/** The rescheduled backorder is not new (still active or already a sale). */
export function backorderRescheduleStateReply(
  backorder: Pick<BackorderBot, 'folio' | 'status'>,
): string {
  if (backorder.status === 'CONFIRMED')
    return `Su pedido ${backorder.folio} ya está confirmado.`;
  return `Su pedido ${backorder.folio} sigue agendado; no hace falta agendarlo de nuevo.`;
}
