import { Logger } from '@nestjs/common';
import type { HumanRequestCreateService } from '../../human-requests/application/human-request-create.service';
import {
  ASK_TEAM_OPEN_LIMIT_REPLY,
  ASK_TEAM_RATE_LIMITED_REPLY,
  TALK_TO_HUMAN_QUEUED_REPLY,
} from '../../human-requests/domain/human-request-create';
import {
  TALK_TO_HUMAN_IN_HOURS_REPLY,
  TALK_TO_HUMAN_OUT_OF_HOURS_FALLBACK_REPLY,
  type OutOfHoursPolicy,
} from '../domain/out-of-hours-policy';
import { TalkToHumanService } from './talk-to-human.service';

const SENDER = '5215550001111';
const INPUT = {
  senderId: SENDER,
  text: 'quiero hablar con una persona',
  inboundAt: '2026-11-12T16:00:00.000Z',
  triggerWaMessageId: 'wamid.T1',
};

type Outcome = Awaited<
  ReturnType<HumanRequestCreateService['requestTalkToHuman']>
>;

const registered = (
  patch: Partial<Extract<Outcome, { kind: 'registered' }>> = {},
): Outcome => ({
  kind: 'registered',
  requestId: 'r-1',
  merged: false,
  businessHours: null,
  ...patch,
});

function setup(outcome: Outcome | Error, policy?: OutOfHoursPolicy) {
  const requestTalkToHuman = jest.fn(() =>
    outcome instanceof Error
      ? Promise.reject(outcome)
      : Promise.resolve(outcome),
  );
  const service = new TalkToHumanService({
    team: { requestTalkToHuman },
    ...(policy === undefined ? {} : { policy }),
  });
  return { service, requestTalkToHuman };
}

describe('TalkToHumanService.handle', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('creates the request with the customer text and the trigger', async () => {
    const h = setup(registered());
    await h.service.handle(INPUT);
    expect(h.requestTalkToHuman).toHaveBeenCalledWith(INPUT);
  });

  it('in hours (businessHours.openNow true): the in-hours text', async () => {
    const h = setup(
      registered({ businessHours: { openNow: true, nextOpenAt: null } }),
    );
    await expect(h.service.handle(INPUT)).resolves.toBe(
      TALK_TO_HUMAN_IN_HOURS_REPLY,
    );
  });

  it('businessHours null is not "closed": the in-hours text', async () => {
    const h = setup(registered({ businessHours: null }));
    await expect(h.service.handle(INPUT)).resolves.toBe(
      TALK_TO_HUMAN_IN_HOURS_REPLY,
    );
  });

  it('out of hours (openNow false): the fallback text by default (no timeZone)', async () => {
    const h = setup(
      registered({
        businessHours: {
          openNow: false,
          nextOpenAt: '2026-11-13T15:00:00.000Z',
        },
      }),
    );
    await expect(h.service.handle(INPUT)).resolves.toBe(
      TALK_TO_HUMAN_OUT_OF_HOURS_FALLBACK_REPLY,
    );
  });

  it('out of hours with nextOpenAt + timeZone: the default policy says when the team reopens', async () => {
    const h = setup(
      registered({
        businessHours: {
          openNow: false,
          // Far from any plausible "now": the absolute wording is stable.
          nextOpenAt: '2030-03-04T15:00:00.000Z',
          timeZone: 'America/Mexico_City',
        },
      }),
    );
    await expect(h.service.handle(INPUT)).resolves.toBe(
      'En este momento estamos fuera de horario. Volvemos a atender el lunes 4 de marzo a las 9:00 a. m.; ya dejé su solicitud y le escriben en cuanto abramos.',
    );
  });

  it('a failing policy fallback is never a weekly schedule', async () => {
    const h = setup(
      registered({ businessHours: { openNow: false, nextOpenAt: null } }),
      { outOfHoursReply: () => Promise.reject(new Error('boom')) },
    );
    await expect(h.service.handle(INPUT)).resolves.toBe(
      'En este momento estamos fuera de horario. Ya dejé su solicitud y le escriben en cuanto abramos.',
    );
  });

  it('out of hours goes through the OutOfHoursPolicy (unit 14 branch point)', async () => {
    const outOfHoursReply = jest.fn(() => Promise.resolve('texto de agenda'));
    const businessHours = {
      openNow: false,
      nextOpenAt: '2026-11-13T15:00:00.000Z',
    };
    const h = setup(
      registered({ requestId: 'r-9', merged: true, businessHours }),
      { outOfHoursReply },
    );
    await expect(h.service.handle(INPUT)).resolves.toBe('texto de agenda');
    expect(outOfHoursReply).toHaveBeenCalledWith({
      senderId: SENDER,
      requestId: 'r-9',
      merged: true,
      businessHours,
    });
  });

  it('the policy is not consulted in hours', async () => {
    const outOfHoursReply = jest.fn(() => Promise.resolve('x'));
    const h = setup(
      registered({ businessHours: { openNow: true, nextOpenAt: null } }),
      { outOfHoursReply },
    );
    await h.service.handle(INPUT);
    expect(outOfHoursReply).not.toHaveBeenCalled();
  });

  it('a failing policy falls back to the out-of-hours fallback text', async () => {
    const h = setup(
      registered({ businessHours: { openNow: false, nextOpenAt: null } }),
      { outOfHoursReply: () => Promise.reject(new Error('boom')) },
    );
    await expect(h.service.handle(INPUT)).resolves.toBe(
      TALK_TO_HUMAN_OUT_OF_HOURS_FALLBACK_REPLY,
    );
  });

  it('a repeated ask (merged) gets the same copy', async () => {
    const h = setup(registered({ merged: true }));
    await expect(h.service.handle(INPUT)).resolves.toBe(
      TALK_TO_HUMAN_IN_HOURS_REPLY,
    );
  });

  it.each([
    [{ kind: 'queued' } as const, TALK_TO_HUMAN_QUEUED_REPLY],
    [{ kind: 'open_limit' } as const, ASK_TEAM_OPEN_LIMIT_REPLY],
    [{ kind: 'customer_rate_limited' } as const, ASK_TEAM_RATE_LIMITED_REPLY],
  ])('%j answers the matching fixed copy', async (outcome, copy) => {
    const h = setup(outcome);
    await expect(h.service.handle(INPUT)).resolves.toBe(copy);
  });

  it('a failed create promises nothing: null (the agent turn runs)', async () => {
    const h = setup({ kind: 'failed', reason: 'SUBTYPE_DISABLED' });
    await expect(h.service.handle(INPUT)).resolves.toBeNull();
  });

  describe('unit 14 branch point: OutOfHoursPolicy.planAsk (before the create)', () => {
    const closed = {
      openNow: false,
      nextOpenAt: '2026-11-13T15:00:00.000Z',
    };

    it('asks the policy first with the sender, the inbound time and the trigger', async () => {
      const planAsk = jest.fn(() =>
        Promise.resolve({ kind: 'default' as const }),
      );
      const h = setup(registered(), {
        outOfHoursReply: () => Promise.resolve('x'),
        planAsk,
      });
      await h.service.handle(INPUT);
      expect(planAsk).toHaveBeenCalledWith({
        senderId: SENDER,
        inboundAt: INPUT.inboundAt,
        triggerWaMessageId: INPUT.triggerWaMessageId,
      });
    });

    it('missing inbound time / trigger reach the policy as null', async () => {
      const planAsk = jest.fn(() =>
        Promise.resolve({ kind: 'default' as const }),
      );
      const h = setup(registered(), {
        outOfHoursReply: () => Promise.resolve('x'),
        planAsk,
      });
      await h.service.handle({ senderId: SENDER, text: 'quiero un asesor' });
      expect(planAsk).toHaveBeenCalledWith({
        senderId: SENDER,
        inboundAt: null,
        triggerWaMessageId: null,
      });
    });

    it("default plan: today's flow (create, then the usual copy)", async () => {
      const h = setup(registered({ businessHours: closed }), {
        outOfHoursReply: () => Promise.resolve('texto fijo'),
        planAsk: () => Promise.resolve({ kind: 'default' }),
      });
      await expect(h.service.handle(INPUT)).resolves.toBe('texto fijo');
      expect(h.requestTalkToHuman).toHaveBeenCalledTimes(1);
    });

    it('reply plan: the policy answered (offer sent); NO request is created', async () => {
      const h = setup(registered(), {
        outOfHoursReply: () => Promise.resolve('x'),
        planAsk: () => Promise.resolve({ kind: 'reply', text: 'oferta' }),
      });
      await expect(h.service.handle(INPUT)).resolves.toBe('oferta');
      expect(h.requestTalkToHuman).not.toHaveBeenCalled();
    });

    it('S9a: respond() keeps the slot list of a reply plan; a plain copy has none', async () => {
      const list = {
        buttonText: 'Ver horarios',
        rows: [
          { id: 'slot_pick:1', title: 'Mañana', description: '9:00 a. m.' },
        ],
      };
      const offered = setup(registered(), {
        outOfHoursReply: () => Promise.resolve('x'),
        planAsk: () => Promise.resolve({ kind: 'reply', text: 'oferta', list }),
      });
      await expect(offered.service.respond(INPUT)).resolves.toEqual({
        text: 'oferta',
        list,
      });
      await expect(offered.service.handle(INPUT)).resolves.toBe('oferta');
      const plain = setup(registered({ businessHours: null }));
      await expect(plain.service.respond(INPUT)).resolves.toEqual({
        text: TALK_TO_HUMAN_IN_HOURS_REPLY,
      });
      const failed = setup(new Error('down'));
      await expect(failed.service.respond(INPUT)).resolves.toBeNull();
    });

    it('create_then_reply: creates the unscheduled request and, closed, answers the plan copy', async () => {
      const outOfHoursReply = jest.fn(() => Promise.resolve('texto fijo'));
      const h = setup(registered({ businessHours: closed }), {
        outOfHoursReply,
        planAsk: () =>
          Promise.resolve({
            kind: 'create_then_reply',
            closedReply: 'sin horarios',
          }),
      });
      await expect(h.service.handle(INPUT)).resolves.toBe('sin horarios');
      expect(h.requestTalkToHuman).toHaveBeenCalledTimes(1);
      expect(outOfHoursReply).not.toHaveBeenCalled();
    });

    it.each([
      ['open now', { openNow: true, nextOpenAt: null }],
      ['calendar unknown (null)', null],
    ])(
      'create_then_reply but the create answer says %s: the in-hours copy',
      async (_c, businessHours) => {
        const h = setup(registered({ businessHours }), {
          outOfHoursReply: () => Promise.resolve('x'),
          planAsk: () =>
            Promise.resolve({
              kind: 'create_then_reply',
              closedReply: 'sin horarios',
            }),
        });
        await expect(h.service.handle(INPUT)).resolves.toBe(
          TALK_TO_HUMAN_IN_HOURS_REPLY,
        );
      },
    );

    it('create_then_reply keeps the fixed copies for queued / open limit', async () => {
      const h = setup(
        { kind: 'queued' },
        {
          outOfHoursReply: () => Promise.resolve('x'),
          planAsk: () =>
            Promise.resolve({
              kind: 'create_then_reply',
              closedReply: 'sin horarios',
            }),
        },
      );
      await expect(h.service.handle(INPUT)).resolves.toBe(
        TALK_TO_HUMAN_QUEUED_REPLY,
      );
    });

    it('a throwing planAsk falls back to the default flow', async () => {
      const h = setup(registered({ businessHours: closed }), {
        outOfHoursReply: () => Promise.resolve('texto fijo'),
        planAsk: () => Promise.reject(new Error(`boom ${SENDER}`)),
      });
      await expect(h.service.handle(INPUT)).resolves.toBe('texto fijo');
      expect(h.requestTalkToHuman).toHaveBeenCalledTimes(1);
    });

    it('a policy without planAsk behaves exactly as before', async () => {
      const h = setup(registered({ businessHours: closed }), {
        outOfHoursReply: () => Promise.resolve('texto fijo'),
      });
      await expect(h.service.handle(INPUT)).resolves.toBe('texto fijo');
    });

    it('the default policy (none provided) never asks a plan', async () => {
      const h = setup(registered({ businessHours: closed }));
      await expect(h.service.handle(INPUT)).resolves.toBe(
        TALK_TO_HUMAN_OUT_OF_HOURS_FALLBACK_REPLY,
      );
    });
  });

  it('a throwing team service also yields null and never the phone in logs', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const h = setup(new Error(`boom ${SENDER}`));
    await expect(h.service.handle(INPUT)).resolves.toBeNull();
    const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).not.toContain(SENDER);
  });
});
