import { Logger } from '@nestjs/common';
import type { TalkToHumanOutcome } from '../../human-requests/application/human-request-create.service';
import {
  TALK_TO_HUMAN_IN_HOURS_REPLY,
  type OutOfHoursPolicy,
} from '../domain/out-of-hours-policy';
import { conversationActionsFor } from './conversation-actions';

/**
 * natural-language T3 (S3): the actions the composition root hands the LLM
 * agent are the dispatcher's own paths: talk-to-human through
 * TalkToHumanService (create + out-of-hours policy) and the scheduling
 * policy's appointment hooks.
 */
const SENDER = '5215550001111';
const TALK = {
  senderId: SENDER,
  text: '¿me puede contestar alguien de carne y hueso?',
  inboundAt: '2026-11-20T15:00:00.000Z',
  triggerWaMessageId: 'wamid.T1',
};
const APPOINTMENT = {
  senderId: SENDER,
  text: '¿lo movemos para la tarde?',
  inboundAt: '2026-11-20T15:00:00.000Z',
  messageId: 'wamid.A1',
};

const registered = (): Promise<TalkToHumanOutcome> =>
  Promise.resolve({
    kind: 'registered',
    requestId: 'req-1',
    merged: false,
    businessHours: null,
  });

describe('conversationActionsFor (natural-language T3)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('talkToHuman runs the talk-to-human path: the TALK_TO_HUMAN create and the in-hours copy', async () => {
    const requestTalkToHuman = jest.fn(registered);
    const actions = conversationActionsFor({ team: { requestTalkToHuman } });
    await expect(actions.talkToHuman!(TALK)).resolves.toEqual({
      text: TALK_TO_HUMAN_IN_HOURS_REPLY,
    });
    expect(requestTalkToHuman).toHaveBeenCalledWith(TALK);
  });

  it('talkToHuman consults the policy before the create (a slot offer comes back with its list, nothing created)', async () => {
    const requestTalkToHuman = jest.fn(registered);
    const list = {
      buttonText: 'Ver horarios',
      rows: [{ id: 'slot_pick:1', title: 'Mañana', description: '9:00 a. m.' }],
    };
    const policy: OutOfHoursPolicy = {
      outOfHoursReply: jest.fn(),
      planAsk: jest.fn(() =>
        Promise.resolve({ kind: 'reply' as const, text: 'Elija', list }),
      ),
    };
    const actions = conversationActionsFor({
      team: { requestTalkToHuman },
      policy,
    });
    await expect(actions.talkToHuman!(TALK)).resolves.toEqual({
      text: 'Elija',
      list,
    });
    expect(requestTalkToHuman).not.toHaveBeenCalled();
  });

  it('talkToHuman: a create that promised nothing is null', async () => {
    const actions = conversationActionsFor({
      team: {
        requestTalkToHuman: jest.fn(() =>
          Promise.resolve<TalkToHumanOutcome>({
            kind: 'failed',
            reason: 'unavailable',
          } as TalkToHumanOutcome),
        ),
      },
    });
    await expect(actions.talkToHuman!(TALK)).resolves.toBeNull();
  });

  it('the appointment hooks delegate to the policy; pass is null', async () => {
    const buttons = { buttons: [{ id: 'appt_cancel_yes:r', title: 'Sí' }] };
    const policy: OutOfHoursPolicy = {
      outOfHoursReply: jest.fn(),
      requestAppointmentChange: jest.fn(() =>
        Promise.resolve({ kind: 'pass' as const }),
      ),
      requestAppointmentCancel: jest.fn(() =>
        Promise.resolve({ kind: 'reply' as const, text: '¿Cancelo?', buttons }),
      ),
    };
    const actions = conversationActionsFor({ policy });
    await expect(actions.changeAppointment!(APPOINTMENT)).resolves.toBeNull();
    await expect(actions.cancelAppointment!(APPOINTMENT)).resolves.toEqual({
      text: '¿Cancelo?',
      buttons,
    });
    expect(policy.requestAppointmentChange).toHaveBeenCalledWith(APPOINTMENT);
  });

  it('a hook exists only with its dependency', () => {
    expect(conversationActionsFor({})).toEqual({});
    const policy: OutOfHoursPolicy = { outOfHoursReply: jest.fn() };
    const actions = conversationActionsFor({ policy });
    expect(actions.talkToHuman).toBeUndefined();
    expect(actions.changeAppointment).toBeUndefined();
    expect(actions.cancelAppointment).toBeUndefined();
  });
});
