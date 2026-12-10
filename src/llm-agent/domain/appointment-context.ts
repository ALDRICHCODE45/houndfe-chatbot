/**
 * S15b (audit): what every minimal-catalog agent turn knows about the
 * customer's OPEN appointment with a person of the team, from before its
 * time until 3 h after it. Pure: the day/time come from the scheduling copy's
 * own formatters (`slotLabel` / `atTime`, read-only), so the agent names the
 * appointment exactly like the reminder and the confirmations do.
 *
 * No appointment (or outside the window) is `''`: the prompt is then
 * byte-identical to before.
 */
import { atTime, slotLabel } from '../../scheduling/domain/slot-time';

/** The appointment facts the context needs (a `SchedulingAppointment`). */
export interface AppointmentFact {
  scheduledFor: string;
  timeZone: string | null;
}

/** S15a "near": up to 3 h after the appointment time. */
export const APPOINTMENT_CONTEXT_AFTER_MS = 3 * 60 * 60 * 1000;

/** The branch zone when the appointment's own zone is not known yet. */
const DEFAULT_ZONE = 'America/Mexico_City';

/** S15b: the rule that goes with the context line. */
export const APPOINTMENT_CONTEXT_RULE =
  'Regla de la cita: esta conversación no es nueva; nunca salude como si empezara una conversación ni pregunte «¿en qué puedo ayudarle?» como respuesta a un mensaje sobre la cita, y nunca diga «Esa función aún no está disponible» sobre la cita. ' +
  'Si el cliente habla de la cita (agradece, confirma que está al pendiente, pregunta la hora o cuándo le escriben), respóndale que una persona del equipo le escribe por aquí a esa hora. ' +
  'Si pide moverla, adelantarla, pasarla a otra hora o día, o cancelarla (aunque lo pregunte: «¿se puede más temprano?», «¿la recorremos al jueves?»), eso no es hablar de la hora: use changeAppointment o cancelAppointment. ' +
  'Con los productos ayude normalmente.';

const PAST_NOTE =
  'La hora de la cita ya pasó: si el cliente habla de la cita, dígale que en breve una persona del equipo le escribe por aquí.';

/** `''` or `\n\n{line}\n{rule}` (plus the past-time note after the time). */
export function appointmentContext(
  appointment: AppointmentFact | null,
  now: Date,
): string {
  if (appointment === null) return '';
  const at = Date.parse(appointment.scheduledFor);
  if (Number.isNaN(at)) return '';
  if (now.getTime() > at + APPOINTMENT_CONTEXT_AFTER_MS) return '';
  const zone = appointment.timeZone ?? DEFAULT_ZONE;
  let slot: { day: string; time: string };
  try {
    slot = slotLabel(appointment.scheduledFor, zone, now);
  } catch {
    // An invalid zone name: name it in the branch default instead.
    slot = slotLabel(appointment.scheduledFor, DEFAULT_ZONE, now);
  }
  // "a. m." already ends in a period: never write "a. m..".
  const when = `${slot.day} ${atTime(slot.time)}`;
  const line = `El cliente tiene una cita para que una persona del equipo le atienda ${when.endsWith('.') ? when : `${when}.`}`;
  const past = now.getTime() >= at ? `\n${PAST_NOTE}` : '';
  return `\n\n${line}\n${APPOINTMENT_CONTEXT_RULE}${past}`;
}
