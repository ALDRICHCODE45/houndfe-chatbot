/**
 * natural-language T22 (S25d): the talk-to-human answer depends on the
 * store hours (open → the TALK_TO_HUMAN request is created; closed → the
 * scheduling slot offer, the already-booked question or the no-slots
 * request). The app has no clock to pin, so a scenario accepts both paths
 * with strict expectations for each, via a `run` step.
 */
import type { RunContext } from '../scenario';
import { isCustomerMessage, readableText, type GraphEvent } from './events';

export type HoursPath = 'in-hours' | 'after-hours';

/** The customer messages of the latest turn that sent anything. */
export function latestTurnMessages(
  events: GraphEvent[],
  waId: string,
): GraphEvent[] {
  const messages = events.filter((e) => isCustomerMessage(e, waId));
  if (messages.length === 0) return [];
  const last = Math.max(...messages.map((e) => e.turn));
  return messages.filter((e) => e.turn === last);
}

const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const IN_HOURS = 'persona del equipo';
const OFFER = 'nuestro equipo ya no esta disponible (abrimos';
const BOOKED = /ya tiene una cita para .+ ¿quiere cambiarla\?/;
const NO_SLOTS = 'por ahora no tenemos horarios disponibles';

/**
 * Strict check of the talk-to-human answer: exactly one of the paths, with
 * its own markers; anything else throws (the step fails).
 */
export function talkToHumanPath(
  events: GraphEvent[],
  waId: string,
): { path: HoursPath; detail: string } {
  const turn = latestTurnMessages(events, waId);
  const text = fold(turn.map(readableText).join('\n'));
  if (text === '') throw new Error('no reply to the talk-to-human request');
  if (text.includes('no entendi')) throw new Error('«no entendí» answer');
  const slotRows = turn.flatMap((e) => e.list?.rows ?? []);
  if (text.includes(IN_HOURS)) {
    if (slotRows.length > 0 || text.includes(OFFER))
      throw new Error('in-hours answer also carries a slot offer');
    return { path: 'in-hours', detail: 'request created (persona del equipo)' };
  }
  if (text.includes(OFFER)) {
    if (!slotRows.some((row) => row.id.startsWith('slot_pick:')))
      throw new Error('slot offer without the «Ver horarios» rows');
    return {
      path: 'after-hours',
      detail: `slot offer (${slotRows.length} rows)`,
    };
  }
  if (BOOKED.test(text))
    return { path: 'after-hours', detail: 'already booked question' };
  if (text.includes(fold(NO_SLOTS)))
    return { path: 'after-hours', detail: 'no slots, request left' };
  throw new Error(`neither path matched: ${text.slice(0, 160)}`);
}

/** A `run` step for scenarios: checks the path and reports which one. */
export function expectTalkToHumanPath(label = 'talk-to-human path') {
  return {
    run: {
      label,
      fn: ({ waId, events }: RunContext) => {
        const { path, detail } = talkToHumanPath(events(), waId);
        return Promise.resolve(`${path}: ${detail}`);
      },
    },
  };
}
