import type { HumanRequestCreateService } from '../../human-requests/application/human-request-create.service';
import type {
  AppointmentActionInput,
  ConversationActionReply,
  ConversationActionsPort,
} from '../../llm-agent/domain/conversation-actions';
import type {
  OutOfHoursPolicy,
  ReplyOutcome,
} from '../domain/out-of-hours-policy';
import { TalkToHumanService } from './talk-to-human.service';

/** A policy outcome as an action reply; `pass` promised nothing. */
function actionReply(outcome: ReplyOutcome): ConversationActionReply | null {
  if (outcome.kind === 'pass') return null;
  return {
    text: outcome.text,
    ...(outcome.list === undefined ? {} : { list: outcome.list }),
    ...(outcome.buttons === undefined ? {} : { buttons: outcome.buttons }),
  };
}

/**
 * natural-language T3 (S3): the actions the LLM agent may run that live on
 * the dispatcher's side, built from the SAME pieces the dispatcher uses:
 * talk to a person through `TalkToHumanService` (the TALK_TO_HUMAN create
 * and the out-of-hours policy, exactly like the deterministic intent), and
 * the scheduling policy's appointment hooks. A hook exists only when its
 * dependency is wired (no team service → no talkToHuman; a policy without
 * the hooks → no appointment actions).
 */
export function conversationActionsFor(ports: {
  team?: Pick<HumanRequestCreateService, 'requestTalkToHuman'>;
  policy?: OutOfHoursPolicy;
}): ConversationActionsPort {
  const { team, policy } = ports;
  const actions: ConversationActionsPort = {};
  if (team !== undefined) {
    const talkToHuman = new TalkToHumanService({
      team,
      ...(policy === undefined ? {} : { policy }),
    });
    actions.talkToHuman = (input) => talkToHuman.respond(input);
  }
  const change = policy?.requestAppointmentChange?.bind(policy);
  if (change !== undefined)
    actions.changeAppointment = async (input: AppointmentActionInput) =>
      actionReply(await change(input));
  const cancel = policy?.requestAppointmentCancel?.bind(policy);
  if (cancel !== undefined)
    actions.cancelAppointment = async (input: AppointmentActionInput) =>
      actionReply(await cancel(input));
  return actions;
}
