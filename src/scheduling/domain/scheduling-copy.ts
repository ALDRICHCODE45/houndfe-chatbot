/**
 * S3 approved customer texts for scheduled conversations (usted), as pure
 * builders over the already-formatted pieces (see `slot-time.ts`). The tú
 * variants are NOT here: the bot styles these through `styleFixedCopy` /
 * `applyCustomerStyle`, whose phrase-level pairs (`TU_PHRASES` in
 * `llm-agent/domain/customer-style.ts`) rewrite only the usted wording and
 * never the interpolated day/time pieces.
 *
 * The only deviation from the literal template is grammatical: "a las
 * {hora}" becomes "a la 1:00 p. m." for one o'clock (`atTime`).
 */
import { MAX_OFFERED_SLOTS } from '../../conversation/domain/scheduling-state';
import { slotPickReplyId } from '../../llm-agent/domain/customer-reply';
import type { PolicyReplyList } from '../../whatsapp/domain/out-of-hours-policy';
import { atTime, type SlotLabel } from './slot-time';

/** S9a: the button that opens the slot list (Meta: at most 20 chars). */
export const SLOT_LIST_BUTTON = 'Ver horarios';

/** S9a: the call to action under every numbered slot offer. */
const PICK_INVITE =
  'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.';

/** Meta list row limits (`INTERACTIVE_LIMITS`). */
const ROW_TITLE_MAX = 24;

const at = (slot: SlotLabel): string => `${slot.day} ${atTime(slot.time)}`;

/** "a. m." already ends in a period: never write "a. m.." */
const stop = (text: string): string => (text.endsWith('.') ? text : `${text}.`);

function checkCount(slots: readonly SlotLabel[]): void {
  if (slots.length < 1 || slots.length > MAX_OFFERED_SLOTS) {
    throw new RangeError(
      `Expected 1-${MAX_OFFERED_SLOTS} slots, got ${slots.length}`,
    );
  }
}

function numbered(slots: readonly SlotLabel[]): string {
  checkCount(slots);
  return slots.map((slot, index) => `${index + 1}. ${at(slot)}`).join('\n');
}

/**
 * A list row title from `{día}`: capitalized ("Mañana", "El lunes 16 de
 * noviembre"); over Meta's 24 chars the leading "El " goes, then the month
 * is shortened ("Miércoles 30 de sep.").
 */
function rowTitle(day: string): string {
  let title = day.charAt(0).toLocaleUpperCase('es') + day.slice(1);
  if (title.length <= ROW_TITLE_MAX) return title;
  title = title.replace(/^El (\S)/u, (_m, first: string) =>
    first.toLocaleUpperCase('es'),
  );
  if (title.length <= ROW_TITLE_MAX) return title;
  return title.replace(/ de (\p{L}{3})\p{L}+$/u, ' de $1.');
}

/**
 * S9a: the interactive LIST sent with every slot offer: one row per offered
 * slot in offer order (title = day, description = time), id `slot_pick:<n>`
 * (1-based offer index), so a tap books exactly like typing that number.
 */
export function slotList(slots: readonly SlotLabel[]): PolicyReplyList {
  checkCount(slots);
  return {
    buttonText: SLOT_LIST_BUTTON,
    rows: slots.map((slot, index) => ({
      id: slotPickReplyId(index + 1),
      title: rowTitle(slot.day),
      description: slot.time,
    })),
  };
}

/** `openWhen` is `{cuándo}` ("hoy a las 4:00 p. m."). */
export function offerText(
  openWhen: string,
  slots: readonly SlotLabel[],
): string {
  return (
    `Ahorita nuestro equipo no está disponible (abrimos ${openWhen}). ` +
    '¿Quiere que una persona le atienda en alguno de estos horarios?\n' +
    `${numbered(slots)}\n` +
    PICK_INVITE
  );
}

/**
 * The offer when the customer CHANGES an existing appointment: the branch may
 * well be open, so the out-of-hours wording of `offerText` does not apply.
 */
export function rescheduleOfferText(slots: readonly SlotLabel[]): string {
  return (
    'Estos son los horarios disponibles para su cita:\n' +
    `${numbered(slots)}\n` +
    PICK_INVITE
  );
}

export function notUnderstoodText(): string {
  return 'No entendí qué horario prefiere. Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora.';
}

export function bookedText(slot: SlotLabel): string {
  return (
    `Listo, quedó agendado para ${stop(at(slot))} ` +
    'A esa hora una persona del equipo le escribe por aquí.'
  );
}

export function bookedOutOfWindowText(slot: SlotLabel): string {
  return (
    `Listo, quedó agendado para ${stop(at(slot))} ` +
    'A esa hora le escribimos; cuando le llegue el mensaje, respóndanos para continuar.'
  );
}

export function slotTakenText(slots: readonly SlotLabel[]): string {
  return (
    'Ese horario se acaba de ocupar. Estos siguen disponibles:\n' +
    `${numbered(slots)}\n` +
    PICK_INVITE
  );
}

/**
 * S9a: a slot list row tapped when no offer is open (expired, booked or an
 * old message). Fixed so the bare «2» never reaches the agent as a catalog
 * pick.
 */
export function staleSlotTapText(): string {
  return (
    'Esos horarios ya no están disponibles. ' +
    'Si quiere que una persona del equipo le atienda, dígame y le muestro los horarios de nuevo.'
  );
}

/** `openWhen` is `{cuándo}`. */
export function noSlotsText(openWhen: string): string {
  return (
    'Por ahora no tenemos horarios disponibles en los próximos días. ' +
    `Ya dejé su solicitud y le escriben en cuanto abramos (${openWhen}).`
  );
}

export function alreadyBookedText(slot: SlotLabel): string {
  return `Ya tiene una cita para ${stop(at(slot))} ¿Quiere cambiarla?`;
}

export function rescheduledText(slot: SlotLabel): string {
  return `Listo, cambié su cita para ${stop(at(slot))}`;
}

export function cancelledText(): string {
  return 'Listo, cancelé su cita. Si necesita algo más, aquí sigo para ayudarle.';
}

export function whatTimeText(slot: SlotLabel): string {
  return (
    `Su cita es ${stop(at(slot))} ` +
    'Una persona del equipo le escribe por aquí a esa hora.'
  );
}

/** `time` is `{hora}` ("9:30 a. m."). */
export function reminderText(time: string): string {
  return `Le recuerdo que ${atTime(time)} una persona del equipo le atiende por aquí.`;
}

export function staffChangedText(slot: SlotLabel): string {
  return `El equipo cambió su cita para ${stop(at(slot))}`;
}
