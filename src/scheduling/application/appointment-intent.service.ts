import { isClearNewIntent } from '../domain/slot-question-escape';
import { Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { conversationRefFor } from '../../backend-outbox/domain/backend-outbox';
import type { HumanRequestsClient } from '../../chatbot-api/domain/chatbot-api.client';
import type { SchedulingClient } from '../../chatbot-api/domain/scheduling.port';
import { describeError } from '../../common/log-safe';
import {
  effectiveRescheduleCount,
  isOfferExpired,
  MAX_OFFERED_SLOTS,
  type SchedulingAppointment,
  type SchedulingOffer,
  type SchedulingState,
} from '../../conversation/domain/scheduling-state';
import {
  maskConversationRef,
  type HumanRequestFeedStore,
} from '../../human-requests/domain/human-request-feed';
import type {
  ReplyContext,
  ReplyOutcome,
} from '../../whatsapp/domain/out-of-hours-policy';
import {
  parseAppointmentReplyId,
  type AppointmentReplyAction,
} from '../../llm-agent/domain/customer-reply';
import {
  isChangeConfirmation,
  isLooseAppointmentQuestion,
  parseAppointmentIntent,
  parseCancelAnswer,
  parseNearAppointmentReply,
  type NearAppointmentReply,
} from '../domain/appointment-intent';
import { lastCustomerMessageAtFor } from '../domain/scheduled-booking';
import {
  appointmentKeptText,
  cancelConfirmButtons,
  cancelConfirmText,
  cancelledText,
  nearAckStartedText,
  nearAckText,
  notUnderstoodText,
  rescheduleOfferText,
  rescheduledText,
  slotList,
  rescheduleHintButtons,
  rescheduleHintText,
  slotTakenText,
  waitingText,
  whatTimeText,
} from '../domain/scheduling-copy';
import { parseSlotChoice } from '../domain/slot-choice';
import { formatWhen, slotLabel } from '../domain/slot-time';
import type { SchedulingStateService } from './scheduling-state.service';

export interface AppointmentIntentPorts {
  scheduling: Pick<SchedulingClient, 'listSlots' | 'rescheduleRequest'>;
  /** The existing customer cancel route (`CUSTOMER_WITHDREW`). */
  requests: Pick<HumanRequestsClient, 'cancelHumanRequest'>;
  state: Pick<
    SchedulingStateService,
    | 'getAppointment'
    | 'clearChangeAsked'
    | 'markChangeAsked'
    | 'markCancelAsked'
    | 'clearCancelAsked'
    | 'markNotice'
    | 'startReschedule'
    | 'storeOffer'
    | 'bumpUnclear'
    | 'clearOffer'
    | 'recordCustomerReschedule'
    | 'learnTimeZone'
    | 'clearAppointment'
    | 'readBackendSchedule'
  >;
  /** The local open-request registry: a cancelled request is closed in it,
   *  like the cancel outbox adapter does. S15a: `getRequest` (when wired)
   *  tells whether the near appointment is still OPEN, like the policy's
   *  `openAppointment`. */
  registry: Pick<HumanRequestFeedStore, 'closeRequest'> &
    Partial<Pick<HumanRequestFeedStore, 'getRequest'>>;
}

export interface AppointmentIntentOptions {
  clock?: () => Date;
  /** The reschedule idempotency key of a new offer (a UUID). */
  newKey?: () => string;
}

/** Max customer reschedules per conversation (S3). */
export const MAX_CUSTOMER_RESCHEDULES = 3;
/** «¿Quiere cambiarla?» is answered by the very next "sí", not much later. */
export const CHANGE_QUESTION_TTL_MS = 10 * 60_000;
/** The branch zone when neither the appointment nor the API names one. */
const DEFAULT_ZONE = 'America/Mexico_City';
/** A second unclear answer drops the offer. */
const MAX_UNCLEAR = 2;
/** S15a: "near" = from 3 h before to 3 h after the appointment's time. */
export const NEAR_WINDOW_MS = 3 * 60 * 60_000;

/** S15a: the appointment's time is within the near window of `now`. */
function isNear(appointment: SchedulingAppointment, now: Date): boolean {
  const at = Date.parse(appointment.scheduledFor);
  return !Number.isNaN(at) && Math.abs(now.getTime() - at) <= NEAR_WINDOW_MS;
}

const PASS: ReplyOutcome = { kind: 'pass' };

/** A stable v4-shaped UUID from a seed: the same cancel message always
 *  carries the same idempotency key. */
function uuidFrom(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex');
  const variant = (8 + (parseInt(h[16], 16) % 4)).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Unit 14 T4: what the customer says about the appointment the bot holds,
 * handled deterministically BEFORE the LLM turn: "¿a qué hora quedé?",
 * change it (offer slots, then the reschedule call) and cancel it. The
 * matchers are conservative and anchored (`appointment-intent.ts`).
 *
 * `handle` returns `null` when the message is not for this service (the
 * caller goes on with its own logic) and `{kind:'pass'}` when it was for it
 * but nothing may be said (the normal turn runs). Every text is an approved
 * usted builder. Nothing here logs a phone or a message id (S5).
 */
export class AppointmentIntentService {
  private readonly logger = new Logger(AppointmentIntentService.name);
  private readonly clock: () => Date;
  private readonly newKey: () => string;

  constructor(
    private readonly ports: AppointmentIntentPorts,
    options: AppointmentIntentOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
    this.newKey = options.newKey ?? randomUUID;
  }

  async handle(
    context: ReplyContext,
    state: SchedulingState,
  ): Promise<ReplyOutcome | null> {
    const outcome = await this.route(context, state);
    // R3-001: a message that goes on to the normal turn ends the notice.
    if (
      (outcome === null || outcome.kind === 'pass') &&
      state.appointment?.noticeAt !== undefined
    )
      await this.setNotice(context.senderId, null);
    return outcome;
  }

  /**
   * natural-language T3 (S3): the model understood a change request the
   * anchored matchers missed. The SAME change flow as the typed intent (the
   * reschedule cap, the free slots, the stored reschedule offer and its slot
   * list). `null`: no appointment; `pass`: nothing approved to say.
   */
  async requestChange(
    context: ReplyContext,
    state: SchedulingState,
  ): Promise<ReplyOutcome | null> {
    return this.startChange(context, this.clock(), state);
  }

  /**
   * natural-language T3 (S3): the model understood a cancel request. Never
   * a direct cancel: the S15a case-4 confirmation «¿Quiere que cancele su
   * cita de {día} a las {hora}?» with [Sí, cancelarla] [No, mantenerla] (the
   * next typed «sí» or the tap cancels through the usual route). `null`: no
   * OPEN appointment.
   */
  async requestCancel(context: ReplyContext): Promise<ReplyOutcome | null> {
    const appointment = await this.openAppointment(context.senderId);
    if (appointment === null) return null;
    return this.askCancel(context, appointment, this.clock());
  }

  private async route(
    context: ReplyContext,
    state: SchedulingState,
  ): Promise<ReplyOutcome | null> {
    const { senderId, text } = context;
    const now = this.clock();
    // S15a: a tapped appointment button is routed by its id, never by text.
    const tap =
      context.replyId === undefined
        ? null
        : parseAppointmentReplyId(context.replyId);
    if (tap !== null) return this.onButton(context, tap, now, state);
    const intent = parseAppointmentIntent(text);
    const appointment = state.appointment;
    const cancelStored = appointment?.cancelAskedAt !== undefined;
    const cancelFresh =
      appointment !== null &&
      cancelStored &&
      now.getTime() - Date.parse(appointment.cancelAskedAt as string) <
        CHANGE_QUESTION_TTL_MS;
    // S15a: a short near-appointment message, only when the stored
    // appointment is inside the window and no offer is being answered (the
    // registry check comes later, only for a match). R3-001: an ack or a
    // reschedule only answers an appointment notice (else it may be a «sí»
    // to a cart or checkout question).
    const parsed: NearAppointmentReply | null =
      appointment !== null && state.offer === null && isNear(appointment, now)
        ? parseNearAppointmentReply(text)
        : null;
    const near =
      appointment?.noticeAt !== undefined ||
      (parsed !== 'ack' && parsed !== 'reschedule')
        ? parsed
        : null;
    const questionStored = appointment?.changeAskedAt !== undefined;
    const questionFresh =
      appointment !== null &&
      questionStored &&
      now.getTime() - Date.parse(appointment.changeAskedAt as string) <
        CHANGE_QUESTION_TTL_MS;
    const rescheduleOffer =
      state.offer?.rescheduleRequestId !== undefined ? state.offer : null;
    // S12a (2): the looser question shape; answered only when an upcoming
    // appointment exists (checked in `whatTime`), never a change or cancel.
    const looseQuestion = intent === null && isLooseAppointmentQuestion(text);

    // The hot path: an ordinary message costs nothing here.
    if (
      intent === null &&
      !looseQuestion &&
      !questionStored &&
      !cancelStored &&
      near === null &&
      rescheduleOffer === null
    )
      return null;

    // S15a case 4: the typed answer to «¿Quiere que cancele su cita…?».
    if (cancelStored) {
      const answer = cancelFresh ? parseCancelAnswer(text) : null;
      await this.dropCancelQuestion(senderId);
      if (answer === 'yes') return (await this.cancel(context)) ?? PASS;
      if (answer === 'no')
        return { kind: 'reply', text: appointmentKeptText() };
    }

    // S15a case 2: after the time (within 3 h) a what-time question is a
    // waiting customer: the apology, never a new request.
    if (
      (intent === 'what_time' || looseQuestion) &&
      appointment !== null &&
      isNear(appointment, now) &&
      Date.parse(appointment.scheduledFor) <= now.getTime()
    ) {
      const open = await this.nearOpen(senderId, now);
      if (open !== null && open.started) {
        if (questionStored) await this.dropQuestion(senderId);
        return { kind: 'reply', text: waitingText() };
      }
    }

    if (intent === 'cancel') return this.cancel(context);
    if (intent === 'change') return this.startChange(context, now, state);
    if (intent === 'what_time') {
      if (questionStored) await this.dropQuestion(senderId);
      return this.whatTime(context, now);
    }
    if (looseQuestion) {
      const answer = await this.whatTime(context, now, { upcomingOnly: true });
      if (answer !== null) {
        if (questionStored) await this.dropQuestion(senderId);
        return answer;
      }
    }
    if (questionFresh && isChangeConfirmation(text))
      return this.startChange(context, now, state);
    if (questionStored) await this.dropQuestion(senderId);
    if (near !== null) {
      const answer = await this.nearReply(context, near, now);
      if (answer !== null) return answer;
    }
    if (rescheduleOffer !== null)
      return this.chooseSlot(context, rescheduleOffer, appointment, now);
    return null;
  }

  // ----------------------------------------------- S15a: near the appointment

  /** The OPEN appointment (stored, and not closed in the registry) when it
   *  is inside the near window; `started` once its time has come. */
  private async nearOpen(
    senderId: string,
    now: Date,
  ): Promise<{ appointment: SchedulingAppointment; started: boolean } | null> {
    const appointment = await this.openAppointment(senderId);
    if (appointment === null || !isNear(appointment, now)) return null;
    return {
      appointment,
      started: Date.parse(appointment.scheduledFor) <= now.getTime(),
    };
  }

  /** Cases 1-5 for a matched short message; null = not for this path. */
  private async nearReply(
    context: ReplyContext,
    kind: NearAppointmentReply,
    now: Date,
  ): Promise<ReplyOutcome | null> {
    const { senderId } = context;
    const open = await this.nearOpen(senderId, now);
    if (open === null) return null;
    const { appointment, started } = open;
    switch (kind) {
      case 'ack': {
        await this.setNotice(senderId, now.toISOString());
        if (started) return { kind: 'reply', text: nearAckStartedText() };
        const label = await this.labelOf(context, appointment, now);
        return { kind: 'reply', text: nearAckText(label.time) };
      }
      case 'greeting':
      case 'waiting':
        // Case 2 is only after the time; before it the normal turn runs.
        return started ? { kind: 'reply', text: waitingText() } : null;
      case 'reschedule':
        await this.armChange(senderId, appointment.requestId, now);
        return {
          kind: 'reply',
          text: rescheduleHintText(),
          buttons: rescheduleHintButtons(appointment.requestId),
        };
      case 'not_needed':
        return this.askCancel(context, appointment, now);
    }
  }

  /** Case 4: «¿Quiere que cancele su cita de {día} a las {hora}?» + buttons;
   *  the next typed «sí»/«no» answers it. */
  private async askCancel(
    context: ReplyContext,
    appointment: SchedulingAppointment,
    now: Date,
  ): Promise<ReplyOutcome> {
    const label = await this.labelOf(context, appointment, now);
    try {
      await this.ports.state.markCancelAsked(
        context.senderId,
        appointment.requestId,
        now.toISOString(),
      );
    } catch (error) {
      this.warn('cancel question not armed', context.senderId, error);
    }
    return {
      kind: 'reply',
      text: cancelConfirmText(label),
      buttons: cancelConfirmButtons(appointment.requestId),
    };
  }

  /** A tapped [Cambiar horario] / [Cancelar cita] / [Sí, cancelarla] /
   *  [No, mantenerla]: only for the appointment it was asked about (else
   *  `pass`: the caller answers a stale tap). */
  private async onButton(
    context: ReplyContext,
    tap: { action: AppointmentReplyAction; requestId: string },
    now: Date,
    state: SchedulingState,
  ): Promise<ReplyOutcome> {
    const { senderId } = context;
    const appointment = await this.openAppointment(senderId);
    if (appointment === null || appointment.requestId !== tap.requestId)
      return PASS;
    switch (tap.action) {
      case 'change':
        return (await this.startChange(context, now, state)) ?? PASS;
      case 'cancel':
        return this.askCancel(context, appointment, now);
      case 'cancel_yes':
        await this.dropCancelQuestion(senderId);
        return (await this.cancel(context)) ?? PASS;
      case 'cancel_no':
        await this.dropCancelQuestion(senderId);
        return { kind: 'reply', text: appointmentKeptText() };
    }
  }

  /** The stored appointment unless its registry row is closed (then it is
   *  dropped), mirroring the policy's `openAppointment`. */
  private async openAppointment(
    senderId: string,
  ): Promise<SchedulingAppointment | null> {
    const appointment = await this.ports.state.getAppointment(senderId);
    if (appointment === null || this.ports.registry.getRequest === undefined)
      return appointment;
    try {
      const record = await this.ports.registry.getRequest(
        appointment.requestId,
      );
      if (record === null || record.status === 'OPEN') return appointment;
    } catch (error) {
      this.warn('registry status not read', senderId, error);
      return appointment;
    }
    try {
      await this.ports.state.clearAppointment(senderId, appointment.requestId);
    } catch (error) {
      this.warn('stale appointment not dropped', senderId, error);
    }
    return null;
  }

  private async labelOf(
    context: ReplyContext,
    appointment: SchedulingAppointment,
    now: Date,
  ) {
    const zone =
      appointment.timeZone ??
      (await this.resolveZone(context, appointment, now));
    return slotLabel(appointment.scheduledFor, zone, now);
  }

  // ------------------------------------------------------------ what time

  /** `upcomingOnly` (the S12a loose match): no upcoming appointment is
   *  `null`, so the caller's own logic / the normal turn runs. */
  private async whatTime(
    context: ReplyContext,
    now: Date,
    options: { upcomingOnly?: boolean } = {},
  ): Promise<ReplyOutcome | null> {
    const { senderId } = context;
    const appointment = await this.ports.state.getAppointment(senderId);
    if (appointment === null) return null;
    // A time that already passed is not announced as upcoming.
    if (Date.parse(appointment.scheduledFor) < now.getTime())
      return options.upcomingOnly === true ? null : PASS;
    const zone =
      appointment.timeZone ??
      (await this.resolveZone(context, appointment, now));
    await this.setNotice(senderId, now.toISOString());
    return {
      kind: 'reply',
      text: whatTimeText(slotLabel(appointment.scheduledFor, zone, now)),
    };
  }

  /** The zone of a recovered appointment: one slots read, else the default. */
  private async resolveZone(
    context: ReplyContext,
    appointment: SchedulingAppointment,
    now: Date,
  ): Promise<string> {
    const { senderId } = context;
    try {
      const answer = await this.ports.scheduling.listSlots({
        conversationRef: conversationRefFor(senderId),
        lastCustomerMessageAt: lastCustomerMessageAtFor(context.inboundAt, now),
      });
      if (answer.kind !== 'ok') return DEFAULT_ZONE;
      await this.learnZone(senderId, appointment, answer.timeZone);
      return answer.timeZone;
    } catch (error) {
      this.warn('time zone read failed, using the default', senderId, error);
      return DEFAULT_ZONE;
    }
  }

  private async learnZone(
    senderId: string,
    appointment: SchedulingAppointment,
    timeZone: string,
  ): Promise<void> {
    if (appointment.timeZone !== null) return;
    try {
      await this.ports.state.learnTimeZone(
        senderId,
        appointment.requestId,
        timeZone,
      );
    } catch (error) {
      this.warn('time zone not stored', senderId, error);
    }
  }

  // --------------------------------------------------------------- change

  private async startChange(
    context: ReplyContext,
    now: Date,
    state: SchedulingState,
  ): Promise<ReplyOutcome | null> {
    const { senderId } = context;
    const appointment = await this.ports.state.getAppointment(senderId);
    if (appointment === null) return null;
    // The cap is per conversation (F5), not per appointment.
    if (
      Math.max(effectiveRescheduleCount(state), appointment.rescheduleCount) >=
      MAX_CUSTOMER_RESCHEDULES
    )
      return PASS;
    let answer;
    try {
      answer = await this.ports.scheduling.listSlots({
        conversationRef: conversationRefFor(senderId),
        lastCustomerMessageAt: lastCustomerMessageAtFor(context.inboundAt, now),
      });
    } catch (error) {
      this.warn('slots read failed, no reschedule offer', senderId, error);
      return PASS;
    }
    if (answer.kind !== 'ok') return PASS;
    const slots = answer.slots.slice(0, MAX_OFFERED_SLOTS).map((slot) => ({
      startsAt: slot.startsAt,
      withinWindow: slot.withinWindow,
    }));
    if (slots.length === 0) return PASS;
    const openWhen = formatWhen(
      answer.businessHours.nextOpenAt ?? slots[0].startsAt,
      answer.timeZone,
      now,
    );
    const offer: SchedulingOffer = {
      slots,
      timeZone: answer.timeZone,
      offeredAt: now.toISOString(),
      subtype:
        appointment.subtype === 'COMPLAINT' ? 'COMPLAINT' : 'TALK_TO_HUMAN',
      // The reschedule's idempotency key, stored BEFORE the call so a retry
      // of the same choice replays it.
      sourceRequestId: this.newKey(),
      openWhen,
      unclearCount: 0,
      rescheduleRequestId: appointment.requestId,
    };
    await this.ports.state.startReschedule(senderId, offer);
    await this.learnZone(senderId, appointment, answer.timeZone);
    const labels = slots.map((slot) =>
      slotLabel(slot.startsAt, offer.timeZone, now),
    );
    return {
      kind: 'reply',
      text: rescheduleOfferText(labels),
      list: slotList(labels),
    };
  }

  private async chooseSlot(
    context: ReplyContext,
    offer: SchedulingOffer,
    appointment: SchedulingAppointment | null,
    now: Date,
  ): Promise<ReplyOutcome> {
    const { senderId } = context;
    const requestId = offer.rescheduleRequestId as string;
    if (isOfferExpired(offer, now) || appointment?.requestId !== requestId) {
      await this.ports.state.clearOffer(senderId);
      return PASS;
    }
    const choice = parseSlotChoice(context.text, offer.slots, {
      timeZone: offer.timeZone,
      now,
    });
    if (choice.kind === 'unclear') {
      // natural-language T22 (S25a): a clear new intent wins over the
      // reschedule question (offer dropped, the normal turn answers).
      if (
        offer.unclearCount + 1 >= MAX_UNCLEAR ||
        isClearNewIntent(context.text)
      ) {
        await this.ports.state.clearOffer(senderId);
        return PASS;
      }
      await this.ports.state.bumpUnclear(senderId);
      // S9a: the same offer again as a list, so the customer can tap it.
      return {
        kind: 'reply',
        text: notUnderstoodText(),
        list: slotList(
          offer.slots.map((slot) =>
            slotLabel(slot.startsAt, offer.timeZone, now),
          ),
        ),
      };
    }
    return this.reschedule(context, offer, appointment, choice.startsAt, now);
  }

  /** The reschedule call under the offer's key. An IDEMPOTENCY_CONFLICT (the
   *  key already holds a call, e.g. one that timed out after committing) gets
   *  ONE recovery read, then ONE retry under a fresh key. */
  private async reschedule(
    context: ReplyContext,
    offer: SchedulingOffer,
    appointment: SchedulingAppointment | null,
    startsAt: string,
    now: Date,
    mayRotateKey = true,
  ): Promise<ReplyOutcome> {
    const { senderId } = context;
    const requestId = offer.rescheduleRequestId as string;
    let result;
    try {
      result = await this.ports.scheduling.rescheduleRequest(
        requestId,
        {
          scheduledFor: startsAt,
          lastCustomerMessageAt: lastCustomerMessageAtFor(
            context.inboundAt,
            now,
          ),
          ...(context.messageId === ''
            ? {}
            : { triggerWaMessageId: context.messageId }),
        },
        offer.sourceRequestId,
      );
    } catch (error) {
      // The offer (and its key) stay: a retry replays the same call.
      this.warn('reschedule call failed, keeping the offer', senderId, error);
      return PASS;
    }
    switch (result.kind) {
      case 'ok':
        return this.onRescheduled(senderId, offer, appointment, result, now);
      case 'SLOT_UNAVAILABLE':
        return this.onSlotTaken(senderId, offer, result, now);
      case 'IDEMPOTENCY_CONFLICT':
        if (mayRotateKey)
          return this.onKeyConflict(context, offer, appointment, startsAt, now);
        this.logger.error(
          `reschedule refused (${result.kind}) for ${this.masked(senderId)}`,
        );
        await this.ports.state.clearOffer(senderId);
        return PASS;
      case 'REQUEST_CLOSED':
      case 'NOT_SCHEDULED':
      case 'NOT_FOUND':
        // clearAppointment also drops this request's reschedule offer.
        await this.ports.state.clearAppointment(senderId, requestId);
        return PASS;
      case 'RETRYABLE':
      case 'RATE_LIMITED':
        return PASS;
      case 'RESCHEDULE_NOT_ALLOWED':
        // A live session started: the words go to the attendee.
        await this.ports.state.clearOffer(senderId);
        return PASS;
      default:
        this.logger.error(
          `reschedule refused (${result.kind}) for ${this.masked(senderId)}`,
        );
        await this.ports.state.clearOffer(senderId);
        return PASS;
    }
  }

  /** Mirrors the booking path: one recovery read of the backend's schedule.
   *  A newer appointment found is stored (answered as rescheduled when it is
   *  the chosen slot, else with the what-time text); otherwise the choice is
   *  retried ONCE under a fresh key, stored first. */
  private async onKeyConflict(
    context: ReplyContext,
    offer: SchedulingOffer,
    appointment: SchedulingAppointment | null,
    startsAt: string,
    now: Date,
  ): Promise<ReplyOutcome> {
    const { senderId } = context;
    const requestId = offer.rescheduleRequestId as string;
    const found = await this.ports.state.readBackendSchedule(
      senderId,
      requestId,
    );
    if (found !== null) {
      const foundMs = Date.parse(found.scheduledFor);
      const matchesChoice = foundMs === Date.parse(startsAt);
      const moved =
        appointment === null ||
        foundMs !== Date.parse(appointment.scheduledFor) ||
        (appointment.scheduleVersion !== 0 &&
          found.scheduleVersion > appointment.scheduleVersion);
      if (matchesChoice || moved) {
        try {
          await this.ports.state.recordCustomerReschedule(senderId, {
            requestId,
            subtype: appointment?.subtype ?? found.subtype,
            scheduledFor: found.scheduledFor,
            scheduleVersion: found.scheduleVersion,
            timeZone: offer.timeZone,
            // The chosen move committed: it counts. Another time is only
            // learned (whoever moved it was counted when it happened).
            counted: matchesChoice && moved,
          });
        } catch (error) {
          this.warn('recovered appointment not stored', senderId, error);
          try {
            await this.ports.state.clearAppointment(senderId, requestId);
          } catch (clearError) {
            this.warn('stale appointment not dropped', senderId, clearError);
          }
        }
        const label = slotLabel(found.scheduledFor, offer.timeZone, now);
        return {
          kind: 'reply',
          text: matchesChoice ? rescheduledText(label) : whatTimeText(label),
        };
      }
    }
    const fresh: SchedulingOffer = { ...offer, sourceRequestId: this.newKey() };
    await this.ports.state.storeOffer(senderId, fresh);
    return this.reschedule(context, fresh, appointment, startsAt, now, false);
  }

  private async onRescheduled(
    senderId: string,
    offer: SchedulingOffer,
    appointment: SchedulingAppointment | null,
    result: {
      status: 'RESCHEDULED' | 'UNCHANGED';
      scheduledFor: string;
      scheduleVersion: number;
    },
    now: Date,
  ): Promise<ReplyOutcome> {
    const requestId = offer.rescheduleRequestId as string;
    try {
      await this.ports.state.recordCustomerReschedule(senderId, {
        requestId,
        subtype: appointment?.subtype ?? offer.subtype,
        scheduledFor: result.scheduledFor,
        scheduleVersion: result.scheduleVersion,
        timeZone: offer.timeZone,
        counted: result.status === 'RESCHEDULED',
      });
    } catch (error) {
      // The backend changed it: the customer is told. A stale local time
      // must never answer later, so drop it (the next question recovers).
      this.warn('rescheduled appointment not stored', senderId, error);
      try {
        await this.ports.state.clearAppointment(senderId, requestId);
      } catch (clearError) {
        this.warn('stale appointment not dropped', senderId, clearError);
      }
    }
    return {
      kind: 'reply',
      text: rescheduledText(
        slotLabel(result.scheduledFor, offer.timeZone, now),
      ),
    };
  }

  private async onSlotTaken(
    senderId: string,
    offer: SchedulingOffer,
    result: {
      slots: readonly { startsAt: string; withinWindow: boolean }[];
      timeZone: string;
    },
    now: Date,
  ): Promise<ReplyOutcome> {
    const slots = result.slots.slice(0, MAX_OFFERED_SLOTS).map((slot) => ({
      startsAt: slot.startsAt,
      withinWindow: slot.withinWindow,
    }));
    if (slots.length === 0) {
      await this.ports.state.clearOffer(senderId);
      return PASS;
    }
    const fresh: SchedulingOffer = {
      ...offer,
      slots,
      timeZone: result.timeZone,
      offeredAt: now.toISOString(),
      sourceRequestId: this.newKey(),
      unclearCount: 0,
    };
    await this.ports.state.storeOffer(senderId, fresh);
    const labels = slots.map((slot) =>
      slotLabel(slot.startsAt, result.timeZone, now),
    );
    return {
      kind: 'reply',
      text: slotTakenText(labels),
      list: slotList(labels),
    };
  }

  // --------------------------------------------------------------- cancel

  private async cancel(context: ReplyContext): Promise<ReplyOutcome | null> {
    const { senderId, messageId } = context;
    const appointment = await this.ports.state.getAppointment(senderId);
    if (appointment === null) return null;
    const { requestId } = appointment;
    let result;
    try {
      result = await this.ports.requests.cancelHumanRequest(
        requestId,
        { reason: 'CUSTOMER_WITHDREW', triggerWaMessageId: messageId },
        uuidFrom(`appointment-cancel:${requestId}:${messageId}`),
      );
    } catch (error) {
      this.warn('cancel call failed', senderId, error);
      return PASS;
    }
    switch (result.kind) {
      case 'ok':
        await this.forget(senderId, requestId, 'CANCELLED');
        return { kind: 'reply', text: cancelledText() };
      case 'ALREADY_RESOLVED':
        await this.forget(senderId, requestId, 'RESOLVED');
        return PASS;
      case 'REQUEST_CLOSED':
      case 'NOT_FOUND':
        await this.forget(senderId, requestId, null);
        return PASS;
      default:
        // CANCEL_NOT_ALLOWED, IDEMPOTENCY_CONFLICT, RATE_LIMITED: nothing
        // approved to say; the appointment stays.
        this.logger.warn(
          `appointment cancel not done (${result.kind}) for ${this.masked(senderId)}`,
        );
        return PASS;
    }
  }

  /** The request is over: close its registry row and drop the appointment.
   *  Both best-effort (the backend already answered). */
  private async forget(
    senderId: string,
    requestId: string,
    closeAs: 'CANCELLED' | 'RESOLVED' | null,
  ): Promise<void> {
    if (closeAs !== null) {
      try {
        await this.ports.registry.closeRequest(requestId, closeAs);
      } catch (error) {
        this.warn('registry row not closed', senderId, error);
      }
    }
    try {
      await this.ports.state.clearAppointment(senderId, requestId);
    } catch (error) {
      this.warn('appointment not cleared', senderId, error);
    }
  }

  // -------------------------------------------------------------- helpers

  /** Case 3/5: «¿Quiere que cambiemos su cita…?» was asked; a typed «sí»
   *  starts the change flow like the «¿Quiere cambiarla?» answer. */
  private async armChange(
    senderId: string,
    requestId: string,
    now: Date,
  ): Promise<void> {
    try {
      await this.ports.state.markChangeAsked(
        senderId,
        requestId,
        now.toISOString(),
      );
    } catch (error) {
      this.warn('change question not armed', senderId, error);
    }
  }

  /** R3-001: best-effort notice mark (`null` clears it). */
  private async setNotice(senderId: string, at: string | null): Promise<void> {
    try {
      await this.ports.state.markNotice(senderId, at);
    } catch (error) {
      this.warn('appointment notice not stored', senderId, error);
    }
  }

  private async dropCancelQuestion(senderId: string): Promise<void> {
    try {
      await this.ports.state.clearCancelAsked(senderId);
    } catch (error) {
      this.warn('cancel question not dropped', senderId, error);
    }
  }

  private async dropQuestion(senderId: string): Promise<void> {
    try {
      await this.ports.state.clearChangeAsked(senderId);
    } catch (error) {
      this.warn('change question not dropped', senderId, error);
    }
  }

  private masked(senderId: string): string {
    return maskConversationRef(conversationRefFor(senderId));
  }

  private warn(what: string, senderId: string, error: unknown): void {
    this.logger.warn(
      `appointment intents: ${what} for ${this.masked(senderId)}: ${describeError(error)}`,
    );
  }
}
