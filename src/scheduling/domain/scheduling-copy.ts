/**
 * S3 customer texts for scheduled conversations (usted; S14a «Amable y
 * breve» wording since T10), as pure builders over the already-formatted
 * pieces (see `slot-time.ts`). The tú
 * variants are NOT here: the bot styles these through `styleFixedCopy` /
 * `applyCustomerStyle`, whose phrase-level pairs (`TU_PHRASES` in
 * `llm-agent/domain/customer-style.ts`) rewrite only the usted wording and
 * never the interpolated day/time pieces.
 *
 * The only deviation from the literal template is grammatical: "a las
 * {hora}" becomes "a la 1:00 p. m." for one o'clock (`atTime`).
 */
import { MAX_OFFERED_SLOTS } from '../../conversation/domain/scheduling-state';
import {
  appointmentReplyId,
  slotPickReplyId,
} from '../../llm-agent/domain/customer-reply';
import type {
  PolicyReplyButtons,
  PolicyReplyList,
} from '../../whatsapp/domain/out-of-hours-policy';
import { atTime, type SlotLabel } from './slot-time';

/** S9a: the button that opens the slot list (Meta: at most 20 chars). */
export const SLOT_LIST_BUTTON = 'Ver horarios';

/** S9a: the call to action under every numbered slot offer. */
const PICK_INVITE =
  'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.';

/** S14a: the kind close of the confirmations and notices. */
const SEE_YOU = '¡Le esperamos!';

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
    `En este momento nuestro equipo ya no está disponible (abrimos ${openWhen}), ` +
    'pero con gusto le agendo para que una persona le atienda. ¿Qué horario le queda mejor?\n' +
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
    'Claro, estos son los horarios disponibles para su cita:\n' +
    `${numbered(slots)}\n` +
    PICK_INVITE
  );
}

export function notUnderstoodText(): string {
  return 'Perdón, no entendí qué horario prefiere. Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora.';
}

export function bookedText(slot: SlotLabel): string {
  return (
    `¡Listo! Quedó agendado para ${stop(at(slot))} ` +
    `A esa hora una persona de nuestro equipo le escribe por aquí. ${SEE_YOU}`
  );
}

export function bookedOutOfWindowText(slot: SlotLabel): string {
  return (
    `¡Listo! Quedó agendado para ${stop(at(slot))} ` +
    'A esa hora le escribimos; cuando le llegue el mensaje, respóndanos para continuar.'
  );
}

export function slotTakenText(slots: readonly SlotLabel[]): string {
  return (
    'Lo siento, ese horario se acaba de ocupar. Estos siguen disponibles:\n' +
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
    'Si quiere que una persona de nuestro equipo le atienda, dígame y con gusto le muestro los horarios de nuevo.'
  );
}

/** `openWhen` is `{cuándo}`. */
export function noSlotsText(openWhen: string): string {
  return (
    'Por ahora no tenemos horarios disponibles en los próximos días, ' +
    `pero ya dejé su solicitud: una persona de nuestro equipo le escribe en cuanto abramos (${openWhen}).`
  );
}

export function alreadyBookedText(slot: SlotLabel): string {
  return `Ya tiene una cita para ${stop(at(slot))} ¿Quiere cambiarla?`;
}

export function rescheduledText(slot: SlotLabel): string {
  return `¡Listo! Cambié su cita para ${stop(at(slot))} ${SEE_YOU}`;
}

export function cancelledText(): string {
  return 'Listo, cancelé su cita. Si necesita algo más, aquí estoy para ayudarle.';
}

export function whatTimeText(slot: SlotLabel): string {
  return (
    `Su cita quedó para ${stop(at(slot))} ` +
    `A esa hora una persona de nuestro equipo le escribe por aquí. ${SEE_YOU}`
  );
}

/**
 * S14a: the reminder greeting by the APPOINTMENT's local hour (0-23, branch
 * zone): before 12:00 «Buenos días», 12:00-18:59 «Buenas tardes», from
 * 19:00 «Buenas noches».
 */
export function reminderGreeting(hour: number): string {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new RangeError(`Expected an hour 0-23, got ${hour}`);
  }
  if (hour < 12) return 'Buenos días';
  if (hour < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

const CLOCK = /^(\d{1,2}):[0-5]\d ([ap])\. m\.$/;

/** The local hour (0-23) of a `{hora}` written by `formatClock` ("7:00 p. m." → 19). */
export function hourOfClock(time: string): number {
  const match = CLOCK.exec(time);
  const twelve = match === null ? NaN : Number(match[1]);
  if (match === null || twelve < 1 || twelve > 12) {
    throw new RangeError(`Not a 12 h clock time: ${time}`);
  }
  return (twelve % 12) + (match[2] === 'p' ? 12 : 0);
}

/**
 * `time` is `{hora}` ("9:30 a. m.") and `hour` the same instant's local hour
 * (0-23, from `zonedParts`). Callers that hold the instant pass the hour;
 * without it, it is read back from `time` (`hourOfClock`).
 */
export function reminderText(
  time: string,
  hour: number = hourOfClock(time),
): string {
  return (
    `¡${reminderGreeting(hour)}! Le recuerdo que hoy ${atTime(time)} ` +
    `una persona de nuestro equipo le atiende por aquí. ${SEE_YOU}`
  );
}

export function staffChangedText(slot: SlotLabel): string {
  return `Le aviso que nuestro equipo cambió su cita para ${stop(at(slot))} ${SEE_YOU}`;
}

// ------------------------------------------------- S15a: near the appointment

/** «a las 9:30 a. m.» at the start of a sentence. */
const capitalized = (text: string): string =>
  text.charAt(0).toLocaleUpperCase('es') + text.slice(1);

/** Case 1, before the time: `time` is `{hora}` ("9:30 a. m."). */
export function nearAckText(time: string): string {
  return (
    `¡Perfecto! ${capitalized(atTime(time))} ` +
    `una persona de nuestro equipo le escribe por aquí. ${SEE_YOU}`
  );
}

/** Case 1, at or after the time. */
export function nearAckStartedText(): string {
  return '¡Perfecto! En unos minutos una persona de nuestro equipo le escribe por aquí.';
}

/** Case 2: after the time, the customer asks or waits. */
export function waitingText(): string {
  return (
    'Una disculpa por la espera. Su solicitud ya está con nuestro equipo y en breve una persona le escribe por aquí. ' +
    'Mientras tanto, si busca algún producto, con gusto le ayudo.'
  );
}

/** Case 3/5: the customer cannot make it. */
export function rescheduleHintText(): string {
  return '¿Quiere que cambiemos su cita a otro horario?';
}

/** [Cambiar horario] [Cancelar cita], bound to the appointment's request. */
export function rescheduleHintButtons(requestId: string): PolicyReplyButtons {
  return {
    buttons: [
      { id: appointmentReplyId('change', requestId), title: 'Cambiar horario' },
      { id: appointmentReplyId('cancel', requestId), title: 'Cancelar cita' },
    ],
  };
}

/** Case 4: the confirmation before cancelling. */
export function cancelConfirmText(slot: SlotLabel): string {
  return `¿Quiere que cancele su cita de ${at(slot)}?`;
}

/** [Sí, cancelarla] [No, mantenerla], bound to the appointment's request. */
export function cancelConfirmButtons(requestId: string): PolicyReplyButtons {
  return {
    buttons: [
      {
        id: appointmentReplyId('cancel_yes', requestId),
        title: 'Sí, cancelarla',
      },
      {
        id: appointmentReplyId('cancel_no', requestId),
        title: 'No, mantenerla',
      },
    ],
  };
}

/** Case 4, «no»: the appointment stays. */
export function appointmentKeptText(): string {
  return `Perfecto, su cita sigue en pie. ${SEE_YOU}`;
}
