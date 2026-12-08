import type { HumanRequestBusinessHours } from '../../chatbot-api/domain/dtos/human-requests.dto';
import { formatWhen } from '../../common/business-time';

/**
 * T8 / S5: the customer copy for "quiero hablar con una persona". Owner
 * approved, usted; `applyCustomerStyle` turns it into tú through the curated
 * pairs in `customer-style.ts`.
 */
export const TALK_TO_HUMAN_IN_HOURS_REPLY =
  'Con gusto, ya le pedí a una persona del equipo que le atienda. En cuanto alguien esté disponible, le escribe por aquí.';
/**
 * Out of hours when the reopening time is unknown (no `nextOpenAt`, no
 * `timeZone`, or it cannot be formatted) and whenever a policy fails. Never a
 * hardcoded weekly schedule: the owner configures hours and closed dates per
 * branch in the backoffice.
 */
export const TALK_TO_HUMAN_OUT_OF_HOURS_FALLBACK_REPLY =
  'En este momento estamos fuera de horario. Ya dejé su solicitud y le escriben en cuanto abramos.';

/**
 * The out-of-hours copy from the create answer's calendar verdict: with a
 * `nextOpenAt` and the branch `timeZone`, "Volvemos a atender {cuándo}"
 * (`formatWhen`: "mañana a las 9:00 a. m." | "el lunes a las 9:00 a. m." |
 * "el lunes 14 de diciembre a las 9:00 a. m."), so a holiday or a changed
 * schedule is told right; otherwise the fallback. Never throws.
 */
export function outOfHoursReplyFor(
  businessHours: HumanRequestBusinessHours,
  now: Date,
): string {
  const { openNow, nextOpenAt, timeZone } = businessHours;
  if (openNow || nextOpenAt === null || !timeZone)
    return TALK_TO_HUMAN_OUT_OF_HOURS_FALLBACK_REPLY;
  let when: string;
  try {
    when = formatWhen(nextOpenAt, timeZone, now);
  } catch {
    return TALK_TO_HUMAN_OUT_OF_HOURS_FALLBACK_REPLY;
  }
  return `En este momento estamos fuera de horario. Volvemos a atender ${when}; ya dejé su solicitud y le escriben en cuanto abramos.`;
}

/** What the policy knows about the request the backend just accepted. */
export interface OutOfHoursContext {
  /** Raw Meta wa_id. */
  senderId: string;
  requestId: string | null;
  /** The ask merged into an already open request. */
  merged: boolean;
  /** The create answer's calendar verdict; `openNow` is false here. */
  businessHours: HumanRequestBusinessHours;
}

/** A clear talk-to-human ask, before anything is created. */
export interface AskContext {
  /** Raw Meta wa_id. */
  senderId: string;
  /** The inbound's time (ISO), null when absent or unparsable. */
  inboundAt: string | null;
  triggerWaMessageId: string | null;
}

/**
 * What the policy decides BEFORE the unscheduled create (unit 14: it needs
 * to know whether the branch is open before creating anything):
 *  - `default`: today's flow (create, then in-hours / out-of-hours copy).
 *  - `reply`: the policy answered (e.g. the slot offer); NO request is
 *    created now.
 *  - `create_then_reply`: create the unscheduled request as today; when the
 *    create answer says the branch is closed, answer `closedReply` instead of
 *    `outOfHoursReply` (e.g. "no hay horarios, le escriben cuando abramos").
 * Texts are usted (the dispatcher styles them).
 */
export type AskPlan =
  | { kind: 'default' }
  | { kind: 'reply'; text: string; list?: PolicyReplyList }
  | { kind: 'create_then_reply'; closedReply: string };

/**
 * S9a: the interactive LIST sent with a slot offer (out-of-hours offer,
 * reschedule offer, slot taken, not understood). Row ids are
 * `slot_pick:<n>` (1-based offer index); texts are usted like `text` (the
 * dispatcher styles body and rows). A failed list send falls back to `text`.
 */
export interface PolicyReplyList {
  buttonText: string;
  rows: ReadonlyArray<{ id: string; title: string; description: string }>;
}

/**
 * S15a: reply BUTTONS sent with a policy question (1-3, titles ≤ 20 chars,
 * usted like `text`; the dispatcher styles them). Ids are the appointment
 * reply ids (`appt_<action>:<requestId>`), routed back to `handleReply`
 * with `replyId`. A failed send falls back to `text`. Never together with
 * `list`.
 */
export interface PolicyReplyButtons {
  buttons: ReadonlyArray<{ id: string; title: string }>;
}

/** A policy answer for the customer: usted text, plus the slot list when
 *  it offers slots, or reply buttons when it asks a question (S15a). */
export interface PolicyReply {
  text: string;
  list?: PolicyReplyList;
  buttons?: PolicyReplyButtons;
}

/** A plain customer text while the policy may hold an open offer. */
export interface ReplyContext {
  senderId: string;
  text: string;
  inboundAt: string | null;
  messageId: string;
  /** S15a: the id of a tapped appointment reply button (`text` is then its
   *  fixed wording). Absent for typed text and slot list taps. */
  replyId?: string;
}

/** `pass`: not for the policy, run the normal turn. */
export type ReplyOutcome =
  | { kind: 'pass' }
  | {
      kind: 'reply';
      text: string;
      list?: PolicyReplyList;
      buttons?: PolicyReplyButtons;
    };

/**
 * The branch point for out-of-hours talk-to-human requests. `outOfHoursReply`
 * is called AFTER an unscheduled request was created (the unit 11 behavior,
 * and the default). Unit 14 (scheduled conversations) provides
 * `OUT_OF_HOURS_POLICY` with the optional hooks: `planAsk` runs BEFORE the
 * create and may take over the ask (offer slots), and `handleReply` sees the
 * customer's next plain text BEFORE the LLM turn (the slot choice). All
 * return usted copy (the dispatcher styles it) and may throw: the callers
 * then fall back (`planAsk` → default flow, `handleReply` → normal turn,
 * `outOfHoursReply` → the fallback text).
 */
export interface OutOfHoursPolicy {
  outOfHoursReply(context: OutOfHoursContext): Promise<string>;
  planAsk?(context: AskContext): Promise<AskPlan>;
  handleReply?(context: ReplyContext): Promise<ReplyOutcome>;
  /**
   * natural-language T3 (S3): the LLM agent understood a change / cancel of
   * the open appointment that the anchored matchers missed. Change: the
   * same reschedule flow (slot list); cancel: the confirmation question,
   * never a direct cancel. `pass` when nothing may be said.
   */
  requestAppointmentChange?(context: ReplyContext): Promise<ReplyOutcome>;
  requestAppointmentCancel?(context: ReplyContext): Promise<ReplyOutcome>;
}

export const OUT_OF_HOURS_POLICY = Symbol('OUT_OF_HOURS_POLICY');

export interface BusinessHoursPolicyOptions {
  /** Injectable for tests; "hoy"/"mañana" are relative to it. */
  clock?: () => Date;
}

/** Default: the reopening time from the create answer's `businessHours`. */
export class BusinessHoursOutOfHoursPolicy implements OutOfHoursPolicy {
  private readonly clock: () => Date;

  constructor(options: BusinessHoursPolicyOptions = {}) {
    this.clock = options.clock ?? (() => new Date());
  }

  outOfHoursReply(context: OutOfHoursContext): Promise<string> {
    return Promise.resolve(
      outOfHoursReplyFor(context.businessHours, this.clock()),
    );
  }
}
