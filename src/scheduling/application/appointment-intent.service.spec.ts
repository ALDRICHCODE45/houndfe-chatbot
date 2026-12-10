import { Logger } from '@nestjs/common';
import type { HumanRequestsClient } from '../../chatbot-api/domain/chatbot-api.client';
import type { SchedulingClient } from '../../chatbot-api/domain/scheduling.port';
import { conversationRefFor } from '../../backend-outbox/domain/backend-outbox';
import type { CancelHumanRequestResult } from '../../chatbot-api/domain/dtos/human-requests.dto';
import type { GetConversationStateResult } from '../../chatbot-api/domain/dtos/live-conversation.dto';
import type {
  ListSlotsResult,
  RescheduleRequestResult,
} from '../../chatbot-api/domain/dtos/scheduling.dto';
import type {
  SchedulingAppointment,
  SchedulingOffer,
} from '../../conversation/domain/scheduling-state';
import { OFFER_TTL_MS } from '../../conversation/domain/scheduling-state';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import {
  cancelledText,
  notUnderstoodText,
  rescheduleOfferText,
  rescheduledText,
  slotList,
  slotTakenText,
  whatTimeText,
  appointmentKeptText,
  cancelConfirmButtons,
  cancelConfirmText,
  nearAckStartedText,
  nearAckText,
  rescheduleHintButtons,
  rescheduleHintText,
  waitingText,
} from '../domain/scheduling-copy';
import { formatWhen, slotLabel } from '../domain/slot-time';
import {
  interactiveReplyText,
  slotPickReplyId,
} from '../../llm-agent/domain/customer-reply';
import { AppointmentIntentService } from './appointment-intent.service';
import { SchedulingStateService } from './scheduling-state.service';

const SENDER = '5215550001111';
const ZONE = 'America/Mexico_City';
const NOW = new Date('2026-11-12T20:00:00.000Z'); // Thu 14:00 in Mexico City
const INBOUND = '2026-11-12T19:59:30.000Z';
const NEXT_OPEN = '2026-11-13T15:00:00.000Z';
const BOOKED_AT = '2026-11-13T17:00:00.000Z'; // Fri 11:00
const SLOT_1 = '2026-11-13T15:00:00.000Z';
const SLOT_2 = '2026-11-13T15:30:00.000Z';
const SLOT_3 = '2026-11-13T16:00:00.000Z';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const APPOINTMENT: SchedulingAppointment = {
  requestId: 'req-77',
  subtype: 'TALK_TO_HUMAN',
  scheduledFor: BOOKED_AT,
  scheduleVersion: 1,
  timeZone: ZONE,
  rescheduleCount: 0,
};

const THREE = [
  { startsAt: SLOT_1, withinWindow: true },
  { startsAt: SLOT_2, withinWindow: true },
  { startsAt: SLOT_3, withinWindow: false },
];

/** `count` consecutive 30-minute slots from Fri 09:00 (Mexico City). */
const slotsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    startsAt: new Date(Date.parse(SLOT_1) + index * 30 * 60_000).toISOString(),
    withinWindow: index % 2 === 0,
  }));

const slotsOk = (
  slots = THREE,
  nextOpenAt: string | null = NEXT_OPEN,
  openNow = false,
): ListSlotsResult => ({
  kind: 'ok',
  timeZone: ZONE,
  whatsappWindowClosesAt: '2026-11-13T19:59:30.000Z',
  businessHours: {
    openNow,
    nextOpenAt,
    timeZone: ZONE,
    weeklyRanges: [],
    closedDates: [],
  },
  slots,
});

const rescheduled = (
  status: 'RESCHEDULED' | 'UNCHANGED' = 'RESCHEDULED',
  scheduledFor = SLOT_2,
  scheduleVersion = 2,
): RescheduleRequestResult => ({
  kind: 'ok',
  status,
  requestId: 'req-77',
  scheduledFor,
  previousScheduledFor: status === 'UNCHANGED' ? null : BOOKED_AT,
  scheduleVersion,
  requiresTemplateAtStart: false,
  whatsappWindowClosesAt: null,
});

const cancelled: CancelHumanRequestResult = {
  kind: 'ok',
  response: {
    id: 'req-77',
    status: 'CANCELLED',
    reason: 'CUSTOMER_WITHDREW',
    cancelledAt: NOW.toISOString(),
  },
};

const stateRoute = (
  scheduledRequest: {
    requestId: string;
    subtype: string;
    scheduledFor: string;
    needsReschedule: boolean;
    scheduleVersion: number;
  } | null,
): GetConversationStateResult => ({
  kind: 'ok',
  mode: 'BOT',
  handoffEpoch: 0,
  sessionState: null,
  requestId: null,
  assigneeFirstName: null,
  scheduledRequest,
});

const label = (iso: string, zone = ZONE) => slotLabel(iso, zone, NOW);

function setup(
  options: {
    appointment?: SchedulingAppointment | null;
    offer?: SchedulingOffer | null;
    route?: GetConversationStateResult;
    slots?: (ListSlotsResult | Error)[];
    reschedule?: (RescheduleRequestResult | Error)[];
    cancel?: (CancelHumanRequestResult | Error)[];
    closeFails?: boolean;
    registryStatus?: 'OPEN' | 'CANCELLED' | 'RESOLVED';
  } = {},
) {
  const store = new InMemoryConversationStore();
  const clock = () => NOW;
  const getConversationState = jest.fn(() =>
    Promise.resolve(options.route ?? stateRoute(null)),
  );
  const state = new SchedulingStateService(
    { store, live: { getConversationState } },
    { clock },
  );
  const next = <T>(queue: (T | Error)[]) => {
    const item = queue.length > 1 ? queue.shift()! : queue[0];
    return item instanceof Error ? Promise.reject(item) : Promise.resolve(item);
  };
  const slotQueue = [...(options.slots ?? [slotsOk()])];
  const listSlots = jest.fn(() => next(slotQueue));
  const rescheduleQueue = [...(options.reschedule ?? [rescheduled()])];
  const rescheduleRequest = jest.fn<
    ReturnType<SchedulingClient['rescheduleRequest']>,
    Parameters<SchedulingClient['rescheduleRequest']>
  >(() => next(rescheduleQueue));
  const cancelQueue = [...(options.cancel ?? [cancelled])];
  const cancelHumanRequest = jest.fn<
    ReturnType<HumanRequestsClient['cancelHumanRequest']>,
    Parameters<HumanRequestsClient['cancelHumanRequest']>
  >(() => next(cancelQueue));
  const closeRequest = jest.fn(() =>
    options.closeFails
      ? Promise.reject(new Error('registry down'))
      : Promise.resolve(true),
  );
  const getRequest = jest.fn((requestId: string) =>
    Promise.resolve(
      options.registryStatus === undefined
        ? null
        : ({
            requestId,
            conversationRef: 'ref',
            subtype: 'TALK_TO_HUMAN',
            legacyId: null,
            status: options.registryStatus,
            createdAt: NOW,
            updatedAt: NOW,
          } as const),
    ),
  );
  let seq = 0;
  const service = new AppointmentIntentService(
    {
      scheduling: { listSlots, rescheduleRequest },
      requests: { cancelHumanRequest },
      state,
      registry: { closeRequest, getRequest },
    },
    {
      clock,
      newKey: () =>
        `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
    },
  );
  const ready = (async () => {
    if (options.appointment !== null)
      await state.bookAppointment(SENDER, options.appointment ?? APPOINTMENT);
    if (options.offer) await state.storeOffer(SENDER, options.offer);
  })();
  const handle = async (text: string, messageId = 'wamid.IN1') => {
    await ready;
    return service.handle(
      { senderId: SENDER, text, inboundAt: INBOUND, messageId },
      await state.read(SENDER),
    );
  };
  /** S15a: a tapped near-appointment button (its fixed text plus the id). */
  const tap = async (id: string) => {
    await ready;
    return service.handle(
      {
        senderId: SENDER,
        text: interactiveReplyText(id, undefined),
        inboundAt: INBOUND,
        messageId: 'wamid.TAP1',
        replyId: id,
      },
      await state.read(SENDER),
    );
  };
  return {
    service,
    state,
    store,
    handle,
    tap,
    getRequest,
    ready,
    listSlots,
    rescheduleRequest,
    cancelHumanRequest,
    closeRequest,
    getConversationState,
  };
}

const rescheduleOffer = (patch: Partial<SchedulingOffer> = {}) =>
  ({
    slots: THREE,
    timeZone: ZONE,
    offeredAt: NOW.toISOString(),
    subtype: 'TALK_TO_HUMAN',
    sourceRequestId: '11111111-1111-4111-8111-111111111111',
    openWhen: formatWhen(NEXT_OPEN, ZONE, NOW),
    unclearCount: 0,
    rescheduleRequestId: 'req-77',
    ...patch,
  }) as SchedulingOffer;

describe('AppointmentIntentService (T4)', () => {
  const logged: string[] = [];
  beforeEach(() => {
    logged.length = 0;
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const)
      jest
        .spyOn(Logger.prototype, method)
        .mockImplementation((message: unknown) => {
          logged.push(String(message));
        });
  });
  afterEach(() => {
    for (const line of logged) {
      expect(line).not.toContain(SENDER);
      expect(line).not.toMatch(/wamid\.[A-Za-z0-9]/);
    }
    jest.restoreAllMocks();
  });

  describe('not an appointment message', () => {
    it('plain text with no pending question or reschedule offer: null, with no read, no call and no write', async () => {
      const h = setup();
      await h.ready;
      const commit = jest.spyOn(h.store, 'commitScheduling');
      await expect(h.handle('hola, ¿tienen croquetas?')).resolves.toBeNull();
      expect(h.getConversationState).not.toHaveBeenCalled();
      expect(h.listSlots).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
    });

    it('a booking offer (not a reschedule one) is left to the booking policy', async () => {
      const h = setup({
        offer: rescheduleOffer({ rescheduleRequestId: undefined }),
      });
      await expect(h.handle('1')).resolves.toBeNull();
      expect(h.rescheduleRequest).not.toHaveBeenCalled();
    });
  });

  describe('"¿a qué hora quedé?"', () => {
    it('answers the approved text from the local appointment, with no backend call', async () => {
      const h = setup();
      await expect(h.handle('¿a qué hora quedé?')).resolves.toEqual({
        kind: 'reply',
        text: whatTimeText(label(BOOKED_AT)),
      });
      expect(h.getConversationState).not.toHaveBeenCalled();
      expect(h.listSlots).not.toHaveBeenCalled();
    });

    it('"¿cuándo es mi cita?" is the same answer', async () => {
      const h = setup();
      await expect(h.handle('¿Cuándo es mi cita?')).resolves.toEqual({
        kind: 'reply',
        text: whatTimeText(label(BOOKED_AT)),
      });
    });

    it('with no local appointment it recovers once from the state route', async () => {
      const h = setup({
        appointment: null,
        route: stateRoute({
          requestId: 'req-77',
          subtype: 'TALK_TO_HUMAN',
          scheduledFor: BOOKED_AT,
          needsReschedule: false,
          scheduleVersion: 4,
        }),
        slots: [slotsOk()],
      });
      const outcome = await h.handle('a que hora quede');
      expect(h.getConversationState).toHaveBeenCalledTimes(1);
      // The recovered appointment has no zone: one slots read gives it.
      expect(h.listSlots).toHaveBeenCalledTimes(1);
      expect(outcome).toEqual({
        kind: 'reply',
        text: whatTimeText(label(BOOKED_AT)),
      });
      expect((await h.state.read(SENDER)).appointment).toMatchObject({
        requestId: 'req-77',
        scheduleVersion: 4,
        timeZone: ZONE,
      });
      // The zone is now known: the next ask makes no call at all.
      await h.handle('a que hora quede');
      expect(h.listSlots).toHaveBeenCalledTimes(1);
      expect(h.getConversationState).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a failing slots read', [new Error('boom')]],
      ['SCHEDULING_DISABLED', [{ kind: 'SCHEDULING_DISABLED' as const }]],
      [
        'a refused slots read',
        [
          {
            kind: 'RETRYABLE' as const,
            cause: 'timeout' as const,
            status: null,
            retryAfterSeconds: null,
          },
        ],
      ],
    ])(
      'an unknown zone with %s defaults to America/Mexico_City',
      async (_name, slots) => {
        const h = setup({
          appointment: { ...APPOINTMENT, timeZone: null },
          slots: slots,
        });
        await expect(h.handle('¿a qué hora quedé?')).resolves.toEqual({
          kind: 'reply',
          text: whatTimeText(label(BOOKED_AT, 'America/Mexico_City')),
        });
        expect(h.listSlots).toHaveBeenCalledTimes(1);
      },
    );

    it('no appointment anywhere: null (the agent answers)', async () => {
      const h = setup({ appointment: null });
      await expect(h.handle('¿a qué hora quedé?')).resolves.toBeNull();
      expect(h.getConversationState).toHaveBeenCalledTimes(1);
    });

    it('an appointment whose time already passed is not announced', async () => {
      const h = setup({
        appointment: {
          ...APPOINTMENT,
          scheduledFor: '2026-11-12T15:00:00.000Z',
        },
      });
      await expect(h.handle('¿a qué hora quedé?')).resolves.toEqual({
        kind: 'pass',
      });
    });
  });

  describe('S12a: natural questions about the booked appointment', () => {
    const N4 =
      'Hola buenas tardes, a que hora teníamos agendada la atención con un humano?';

    it.each([
      N4,
      '¿a qué hora me agendaron?',
      '¿a qué hora quedó agendada mi cita?',
      '¿cuándo es mi atención con una persona?',
      '¿cuándo me van a contactar?',
      '¿a qué hora tenía la cita?',
    ])('%s: the approved what-time answer', async (text) => {
      const h = setup();
      await expect(h.handle(text)).resolves.toEqual({
        kind: 'reply',
        text: whatTimeText(label(BOOKED_AT)),
      });
      expect(h.listSlots).not.toHaveBeenCalled();
      expect(h.rescheduleRequest).not.toHaveBeenCalled();
      expect(h.cancelHumanRequest).not.toHaveBeenCalled();
    });

    describe('the looser match (only with an upcoming appointment)', () => {
      const LOOSE = [
        '¿y entonces a qué hora me escribe el asesor?',
        'oiga cuándo es que me contactan, ya se me olvidó',
        '¿qué día quedamos para lo de la persona?',
      ];

      it.each(LOOSE)(
        '%s: answered from the local appointment',
        async (text) => {
          const h = setup();
          await expect(h.handle(text)).resolves.toEqual({
            kind: 'reply',
            text: whatTimeText(label(BOOKED_AT)),
          });
          expect(h.getConversationState).not.toHaveBeenCalled();
          expect(h.listSlots).not.toHaveBeenCalled();
          expect(h.rescheduleRequest).not.toHaveBeenCalled();
          expect(h.cancelHumanRequest).not.toHaveBeenCalled();
        },
      );

      it('an appointment recovered from the backend answers too', async () => {
        const h = setup({
          appointment: null,
          route: stateRoute({
            requestId: 'req-77',
            subtype: 'TALK_TO_HUMAN',
            scheduledFor: BOOKED_AT,
            needsReschedule: false,
            scheduleVersion: 4,
          }),
        });
        await expect(h.handle(LOOSE[0])).resolves.toEqual({
          kind: 'reply',
          text: whatTimeText(label(BOOKED_AT)),
        });
        expect(h.getConversationState).toHaveBeenCalledTimes(1);
      });

      it.each(LOOSE)(
        '%s: with no appointment anywhere it is null (the normal turn runs)',
        async (text) => {
          const h = setup({ appointment: null });
          await expect(h.handle(text)).resolves.toBeNull();
          expect(h.listSlots).not.toHaveBeenCalled();
        },
      );

      it('an appointment whose time already passed: null (not upcoming), never a pass', async () => {
        const h = setup({
          appointment: {
            ...APPOINTMENT,
            scheduledFor: '2026-11-12T15:00:00.000Z',
          },
        });
        await expect(h.handle(LOOSE[0])).resolves.toBeNull();
      });

      it('a pending «¿Quiere cambiarla?» is dropped when the loose question is answered', async () => {
        const h = setup();
        await h.ready;
        await h.state.markChangeAsked(SENDER, 'req-77', NOW.toISOString());
        await expect(h.handle(LOOSE[1])).resolves.toEqual({
          kind: 'reply',
          text: whatTimeText(label(BOOKED_AT)),
        });
        expect(
          (await h.state.read(SENDER)).appointment?.changeAskedAt,
        ).toBeUndefined();
      });

      it.each([
        '¿a qué hora abren?',
        '¿a qué hora cierran?',
        '¿a qué hora es la entrega?',
        '¿cuándo llega mi pedido?',
        'cuándo es la cita del perro con el veterinario',
        'no entiendo mi cita',
        '¿cuándo me contactan para el envío?',
      ])('%j stays null even with an upcoming appointment', async (text) => {
        const h = setup();
        await expect(h.handle(text)).resolves.toBeNull();
        expect(h.getConversationState).not.toHaveBeenCalled();
      });

      it.each(['¿cuándo puedo cambiar mi cita?', '¿cuándo cancelo la cita?'])(
        '%j never changes nor cancels through the loose match',
        async (text) => {
          const h = setup();
          await expect(h.handle(text)).resolves.toBeNull();
          expect(h.listSlots).not.toHaveBeenCalled();
          expect(h.rescheduleRequest).not.toHaveBeenCalled();
          expect(h.cancelHumanRequest).not.toHaveBeenCalled();
        },
      );
    });
  });

  describe('change the appointment', () => {
    it('offers the free slots with the approved reschedule offer text (not the out-of-hours one) and stores a reschedule offer with its own key', async () => {
      const h = setup();
      const outcome = await h.handle('quiero cambiar mi cita');
      expect(h.listSlots).toHaveBeenCalledWith({
        conversationRef: conversationRefFor(SENDER),
        lastCustomerMessageAt: INBOUND,
      });
      expect(outcome).toEqual({
        kind: 'reply',
        text: rescheduleOfferText(THREE.map((slot) => label(slot.startsAt))),
        list: slotList(THREE.map((slot) => label(slot.startsAt))),
      });
      const { offer } = await h.state.read(SENDER);
      expect(offer).toMatchObject({
        slots: THREE,
        timeZone: ZONE,
        subtype: 'TALK_TO_HUMAN',
        rescheduleRequestId: 'req-77',
        unclearCount: 0,
      });
      expect(offer?.sourceRequestId).toMatch(UUID);
    });

    it('without nextOpenAt the {cuándo} is the first offered slot', async () => {
      const h = setup({ slots: [slotsOk(THREE, null)] });
      const outcome = await h.handle('¿la puedo mover?');
      expect(outcome).toEqual({
        kind: 'reply',
        text: rescheduleOfferText(THREE.map((slot) => label(slot.startsAt))),
        list: slotList(THREE.map((slot) => label(slot.startsAt))),
      });
    });

    it('with no local appointment it recovers one from the state route first', async () => {
      const h = setup({
        appointment: null,
        route: stateRoute({
          requestId: 'req-77',
          subtype: 'COMPLAINT',
          scheduledFor: BOOKED_AT,
          needsReschedule: false,
          scheduleVersion: 2,
        }),
      });
      await h.handle('quiero cambiar mi cita');
      expect(h.getConversationState).toHaveBeenCalledTimes(1);
      expect((await h.state.read(SENDER)).offer).toMatchObject({
        rescheduleRequestId: 'req-77',
        subtype: 'COMPLAINT',
      });
    });

    it('three reschedules is the cap: no offer, the agent answers', async () => {
      const h = setup({ appointment: { ...APPOINTMENT, rescheduleCount: 3 } });
      await expect(h.handle('quiero cambiar mi cita')).resolves.toEqual({
        kind: 'pass',
      });
      expect(h.listSlots).not.toHaveBeenCalled();
      expect((await h.state.read(SENDER)).offer).toBeNull();
    });

    it('the cap is per conversation: three used reschedules block a different (re)booked appointment (F5)', async () => {
      const h = setup();
      await h.ready;
      await h.store.commitScheduling(
        SENDER,
        (await h.store.getScheduling(SENDER)).raw,
        {
          offer: null,
          appointment: {
            ...APPOINTMENT,
            requestId: 'req-88',
            rescheduleCount: 0,
          },
          rescheduleCount: 3,
        },
        NOW.toISOString(),
      );
      await expect(h.handle('quiero cambiar mi cita')).resolves.toEqual({
        kind: 'pass',
      });
      expect(h.listSlots).not.toHaveBeenCalled();
    });

    it('two reschedules is still allowed', async () => {
      const h = setup({ appointment: { ...APPOINTMENT, rescheduleCount: 2 } });
      const outcome = await h.handle('quiero cambiar mi cita');
      expect(outcome).toMatchObject({ kind: 'reply' });
    });

    it.each([
      ['SCHEDULING_DISABLED', [{ kind: 'SCHEDULING_DISABLED' as const }]],
      ['a throwing read', [new Error('boom')]],
      ['no free slot', [slotsOk([])]],
      [
        'a retryable failure',
        [
          {
            kind: 'RETRYABLE' as const,
            cause: 'network' as const,
            status: null,
            retryAfterSeconds: null,
          },
        ],
      ],
    ])('%s: no offer, no unapproved text', async (_name, slots) => {
      const h = setup({ slots: slots });
      await expect(h.handle('quiero cambiar mi cita')).resolves.toEqual({
        kind: 'pass',
      });
      expect((await h.state.read(SENDER)).offer).toBeNull();
    });

    it.each<[number, number]>([
      [5, 5],
      [10, 10],
      [12, 10],
    ])(
      '%i slots from the API: %i are offered and stored (no cap below 10)',
      async (returned, offered) => {
        const h = setup({ slots: [slotsOk(slotsOf(returned))] });
        await expect(h.handle('quiero cambiar mi cita')).resolves.toEqual({
          kind: 'reply',
          text: rescheduleOfferText(
            slotsOf(offered).map((slot) => label(slot.startsAt)),
          ),
          list: slotList(slotsOf(offered).map((slot) => label(slot.startsAt))),
        });
        expect((await h.state.read(SENDER)).offer?.slots).toEqual(
          slotsOf(offered),
        );
      },
    );

    describe('"sí" right after «¿Quiere cambiarla?»', () => {
      const asked = (at = NOW) => ({
        ...APPOINTMENT,
        changeAskedAt: at.toISOString(),
      });

      it('starts the change and drops the question flag', async () => {
        const h = setup({ appointment: asked() });
        const outcome = await h.handle('sí');
        expect(outcome).toMatchObject({ kind: 'reply' });
        expect(h.listSlots).toHaveBeenCalledTimes(1);
        const { appointment, offer } = await h.state.read(SENDER);
        expect(offer?.rescheduleRequestId).toBe('req-77');
        expect(appointment).not.toHaveProperty('changeAskedAt');
      });

      it('"no" or any other text drops the flag and goes on (a later "sí" is not a change)', async () => {
        for (const text of ['no', 'hola', '¿a qué hora quedé?']) {
          const h = setup({ appointment: asked() });
          const outcome = await h.handle(text);
          expect(h.listSlots).not.toHaveBeenCalled();
          expect((await h.state.read(SENDER)).appointment).not.toHaveProperty(
            'changeAskedAt',
          );
          if (text !== '¿a qué hora quedé?') expect(outcome).toBeNull();
        }
      });

      it('a question older than 10 minutes is no question: "sí" goes to the agent', async () => {
        const h = setup({
          appointment: asked(new Date(NOW.getTime() - 10 * 60_000 - 1)),
        });
        await expect(h.handle('sí')).resolves.toBeNull();
        expect(h.listSlots).not.toHaveBeenCalled();
      });

      it('a plain "sí" with no question asked is never a change', async () => {
        const h = setup();
        await expect(h.handle('sí')).resolves.toBeNull();
      });

      it('at the cap the confirmation falls through to the agent', async () => {
        const h = setup({
          appointment: { ...asked(), rescheduleCount: 3 },
        });
        await expect(h.handle('sí')).resolves.toEqual({ kind: 'pass' });
      });
    });
  });

  describe('the choice of a new slot', () => {
    it('RESCHEDULED: books with the offer key, updates the appointment (+1) and says rescheduledText', async () => {
      const h = setup({ offer: rescheduleOffer() });
      const outcome = await h.handle('2', 'wamid.CHOICE');
      expect(h.rescheduleRequest).toHaveBeenCalledTimes(1);
      expect(h.rescheduleRequest).toHaveBeenCalledWith(
        'req-77',
        {
          scheduledFor: SLOT_2,
          lastCustomerMessageAt: INBOUND,
          triggerWaMessageId: 'wamid.CHOICE',
        },
        '11111111-1111-4111-8111-111111111111',
      );
      expect(outcome).toEqual({
        kind: 'reply',
        text: rescheduledText(label(SLOT_2)),
      });
      await expect(h.state.read(SENDER)).resolves.toEqual({
        offer: null,
        appointment: {
          ...APPOINTMENT,
          scheduledFor: SLOT_2,
          scheduleVersion: 2,
          rescheduleCount: 1,
          noticeAt: NOW.toISOString(),
        },
        rescheduleCount: 1,
      });
    });

    it('S9a: a tapped list row (slot_pick:2) reschedules exactly like typing «2»', async () => {
      const h = setup({ offer: rescheduleOffer() });
      const outcome = await h.handle(
        interactiveReplyText(slotPickReplyId(2), 'Mañana'),
        'wamid.TAP',
      );
      expect(h.rescheduleRequest).toHaveBeenCalledWith(
        'req-77',
        {
          scheduledFor: SLOT_2,
          lastCustomerMessageAt: INBOUND,
          triggerWaMessageId: 'wamid.TAP',
        },
        '11111111-1111-4111-8111-111111111111',
      );
      expect(outcome).toEqual({
        kind: 'reply',
        text: rescheduledText(label(SLOT_2)),
      });
    });

    it('UNCHANGED: the same text, no count', async () => {
      const h = setup({
        offer: rescheduleOffer(),
        reschedule: [rescheduled('UNCHANGED', BOOKED_AT, 1)],
      });
      const outcome = await h.handle('1');
      expect(outcome).toEqual({
        kind: 'reply',
        text: rescheduledText(label(BOOKED_AT)),
      });
      const { appointment, offer } = await h.state.read(SENDER);
      expect(appointment?.rescheduleCount).toBe(0);
      expect(offer).toBeNull();
    });

    it('SLOT_UNAVAILABLE: re-offers the fresh list under a new key, still a reschedule offer', async () => {
      const fresh = [
        { startsAt: SLOT_2, withinWindow: true },
        { startsAt: SLOT_3, withinWindow: false },
      ];
      const h = setup({
        offer: rescheduleOffer(),
        reschedule: [
          {
            kind: 'SLOT_UNAVAILABLE',
            slots: fresh,
            timeZone: ZONE,
            whatsappWindowClosesAt: '2026-11-13T19:59:30.000Z',
          },
        ],
      });
      const outcome = await h.handle('1');
      expect(outcome).toEqual({
        kind: 'reply',
        text: slotTakenText(fresh.map((slot) => label(slot.startsAt))),
        list: slotList(fresh.map((slot) => label(slot.startsAt))),
      });
      const { offer } = await h.state.read(SENDER);
      expect(offer).toMatchObject({
        slots: fresh,
        rescheduleRequestId: 'req-77',
        unclearCount: 0,
      });
      expect(offer?.sourceRequestId).toMatch(UUID);
      expect(offer?.sourceRequestId).not.toBe(
        '11111111-1111-4111-8111-111111111111',
      );
    });

    it.each<[number, number]>([
      [5, 5],
      [12, 10],
    ])(
      'SLOT_UNAVAILABLE with %i fresh slots stores %i',
      async (returned, offered) => {
        const h = setup({
          offer: rescheduleOffer(),
          reschedule: [
            {
              kind: 'SLOT_UNAVAILABLE',
              slots: slotsOf(returned),
              timeZone: ZONE,
              whatsappWindowClosesAt: '2026-11-13T19:59:30.000Z',
            },
          ],
        });
        await expect(h.handle('1')).resolves.toMatchObject({ kind: 'reply' });
        expect((await h.state.read(SENDER)).offer?.slots).toEqual(
          slotsOf(offered),
        );
      },
    );

    it.each<[string]>([['7'], ['la séptima'], ['a las 12:00']])(
      'chooses the 7th of 7 offered slots with %j',
      async (text) => {
        const seven = slotsOf(7);
        const h = setup({
          offer: rescheduleOffer({ slots: seven }),
          reschedule: [rescheduled('RESCHEDULED', seven[6].startsAt)],
        });
        await expect(h.handle(text, 'wamid.CHOICE')).resolves.toEqual({
          kind: 'reply',
          text: rescheduledText(label(seven[6].startsAt)),
        });
        expect(h.rescheduleRequest).toHaveBeenCalledWith(
          'req-77',
          expect.objectContaining({ scheduledFor: seven[6].startsAt }),
          '11111111-1111-4111-8111-111111111111',
        );
      },
    );

    it('SLOT_UNAVAILABLE with nothing free: the offer is dropped and the agent answers', async () => {
      const h = setup({
        offer: rescheduleOffer(),
        reschedule: [
          {
            kind: 'SLOT_UNAVAILABLE',
            slots: [],
            timeZone: ZONE,
            whatsappWindowClosesAt: '2026-11-13T19:59:30.000Z',
          },
        ],
      });
      await expect(h.handle('1')).resolves.toEqual({ kind: 'pass' });
      const { offer, appointment } = await h.state.read(SENDER);
      expect(offer).toBeNull();
      expect(appointment).toEqual(APPOINTMENT);
    });

    it.each([['REQUEST_CLOSED'], ['NOT_SCHEDULED'], ['NOT_FOUND']])(
      '%s: the appointment and the offer are cleared and the agent answers',
      async (kind) => {
        const h = setup({
          offer: rescheduleOffer(),
          reschedule: [{ kind } as RescheduleRequestResult],
        });
        await expect(h.handle('1')).resolves.toEqual({ kind: 'pass' });
        await expect(h.state.read(SENDER)).resolves.toEqual({
          offer: null,
          appointment: null,
        });
      },
    );

    it('RESCHEDULE_NOT_ALLOWED (a live session started): the offer is dropped silently, the appointment is kept', async () => {
      const h = setup({
        offer: rescheduleOffer(),
        reschedule: [{ kind: 'RESCHEDULE_NOT_ALLOWED' }],
      });
      await expect(h.handle('1')).resolves.toEqual({ kind: 'pass' });
      await expect(h.state.read(SENDER)).resolves.toEqual({
        offer: null,
        appointment: APPOINTMENT,
      });
    });

    it.each([['SCHEDULING_DISABLED']])(
      '%s: the offer is dropped, nothing is promised',
      async (kind) => {
        const h = setup({
          offer: rescheduleOffer(),
          reschedule: [{ kind } as RescheduleRequestResult],
        });
        await expect(h.handle('1')).resolves.toEqual({ kind: 'pass' });
        const { offer, appointment } = await h.state.read(SENDER);
        expect(offer).toBeNull();
        expect(appointment).toEqual(APPOINTMENT);
      },
    );

    describe('IDEMPOTENCY_CONFLICT after an uncertain send (F2)', () => {
      const conflict: RescheduleRequestResult = {
        kind: 'IDEMPOTENCY_CONFLICT',
      };
      const route = (
        scheduledFor: string,
        scheduleVersion = 2,
        id = 'req-77',
      ) =>
        stateRoute({
          requestId: id,
          subtype: 'TALK_TO_HUMAN',
          scheduledFor,
          needsReschedule: false,
          scheduleVersion,
        });
      const keys = (h: ReturnType<typeof setup>) =>
        h.rescheduleRequest.mock.calls.map((call) => call[2]);

      it('the backend already holds the chosen slot: it is stored and answered as rescheduled', async () => {
        const h = setup({
          offer: rescheduleOffer(),
          reschedule: [conflict],
          route: route(SLOT_2),
        });
        await expect(h.handle('2')).resolves.toEqual({
          kind: 'reply',
          text: rescheduledText(label(SLOT_2)),
        });
        expect(h.rescheduleRequest).toHaveBeenCalledTimes(1);
        const state = await h.state.read(SENDER);
        expect(state.offer).toBeNull();
        expect(state.appointment).toMatchObject({
          requestId: 'req-77',
          scheduledFor: SLOT_2,
          scheduleVersion: 2,
          rescheduleCount: 1,
        });
        expect(state.rescheduleCount).toBe(1);
      });

      it('the backend holds ANOTHER newer time (an earlier choice committed): stored, answered with the what-time text, offer dropped', async () => {
        const h = setup({
          offer: rescheduleOffer(),
          reschedule: [conflict],
          route: route(SLOT_3),
        });
        await expect(h.handle('1')).resolves.toEqual({
          kind: 'reply',
          text: whatTimeText(label(SLOT_3)),
        });
        expect(h.rescheduleRequest).toHaveBeenCalledTimes(1);
        const state = await h.state.read(SENDER);
        expect(state.offer).toBeNull();
        expect(state.appointment).toMatchObject({
          scheduledFor: SLOT_3,
          scheduleVersion: 2,
        });
      });

      it.each([
        ['no scheduled request', stateRoute(null)],
        ['another request', route(SLOT_2, 2, 'req-other')],
        ['nothing newer than the local appointment', route(BOOKED_AT, 1)],
      ])(
        '%s: a fresh key is stored first and the choice retried once',
        async (_name, answer) => {
          const h = setup({
            offer: rescheduleOffer(),
            reschedule: [conflict, rescheduled()],
            route: answer,
          });
          await expect(h.handle('2')).resolves.toEqual({
            kind: 'reply',
            text: rescheduledText(label(SLOT_2)),
          });
          const [first, second] = keys(h);
          expect(first).toBe('11111111-1111-4111-8111-111111111111');
          expect(second).toMatch(UUID);
          expect(second).not.toBe(first);
          const state = await h.state.read(SENDER);
          expect(state.offer).toBeNull();
          expect(state.appointment).toMatchObject({
            scheduledFor: SLOT_2,
            rescheduleCount: 1,
          });
        },
      );

      it('the fresh key is stored BEFORE the retry', async () => {
        const h = setup({
          offer: rescheduleOffer(),
          reschedule: [conflict, new Error('network')],
          route: stateRoute(null),
        });
        await expect(h.handle('2')).resolves.toEqual({ kind: 'pass' });
        const { offer } = await h.state.read(SENDER);
        expect(offer?.sourceRequestId).toBe(keys(h)[1]);
        expect(offer?.sourceRequestId).not.toBe(
          '11111111-1111-4111-8111-111111111111',
        );
        expect(offer?.rescheduleRequestId).toBe('req-77');
      });

      it('a failing recovery read also rotates the key', async () => {
        const h = setup({
          offer: rescheduleOffer(),
          reschedule: [conflict, rescheduled()],
        });
        h.getConversationState.mockRejectedValue(new Error('down'));
        await expect(h.handle('2')).resolves.toMatchObject({ kind: 'reply' });
        expect(h.rescheduleRequest).toHaveBeenCalledTimes(2);
      });

      it('a second conflict on the fresh key drops the offer (the appointment is kept) and the agent answers', async () => {
        const h = setup({
          offer: rescheduleOffer(),
          reschedule: [conflict],
          route: stateRoute(null),
        });
        await expect(h.handle('2')).resolves.toEqual({ kind: 'pass' });
        expect(h.rescheduleRequest).toHaveBeenCalledTimes(2);
        const state = await h.state.read(SENDER);
        expect(state.offer).toBeNull();
        expect(state.appointment).toEqual(APPOINTMENT);
      });
    });

    it('a transient failure keeps the offer and its key so the retry reuses it', async () => {
      const h = setup({
        offer: rescheduleOffer(),
        reschedule: [
          {
            kind: 'RETRYABLE',
            cause: 'timeout',
            status: null,
            retryAfterSeconds: null,
          },
          new Error('network'),
          rescheduled(),
        ],
      });
      await expect(h.handle('2')).resolves.toEqual({ kind: 'pass' });
      await expect(h.handle('2')).resolves.toEqual({ kind: 'pass' });
      await expect(h.handle('2')).resolves.toMatchObject({ kind: 'reply' });
      const keys = h.rescheduleRequest.mock.calls.map((call) => call[2]);
      expect(new Set(keys)).toEqual(
        new Set(['11111111-1111-4111-8111-111111111111']),
      );
    });

    it('a not-understood choice answers the approved text and counts; the second drops the offer', async () => {
      const h = setup({ offer: rescheduleOffer() });
      await expect(h.handle('el que sea')).resolves.toEqual({
        kind: 'reply',
        text: notUnderstoodText(),
        list: slotList(THREE.map((slot) => label(slot.startsAt))),
      });
      expect((await h.state.read(SENDER)).offer?.unclearCount).toBe(1);
      await expect(h.handle('no sé')).resolves.toEqual({ kind: 'pass' });
      expect((await h.state.read(SENDER)).offer).toBeNull();
      expect(h.rescheduleRequest).not.toHaveBeenCalled();
    });

    // natural-language T22 (S25a): a clear new intent wins over the
    // reschedule slot question too.
    it.each(['borra mis datos', '¿cómo va mi pedido apartado?'])(
      'a clear new intent «%s» drops the reschedule offer and passes',
      async (text) => {
        const h = setup({ offer: rescheduleOffer() });
        await expect(h.handle(text)).resolves.toEqual({ kind: 'pass' });
        expect((await h.state.read(SENDER)).offer).toBeNull();
        expect(h.rescheduleRequest).not.toHaveBeenCalled();
      },
    );

    it('an expired offer is dropped and the agent answers', async () => {
      const h = setup({
        offer: rescheduleOffer({
          offeredAt: new Date(NOW.getTime() - OFFER_TTL_MS).toISOString(),
        }),
      });
      await expect(h.handle('1')).resolves.toEqual({ kind: 'pass' });
      expect((await h.state.read(SENDER)).offer).toBeNull();
      expect(h.rescheduleRequest).not.toHaveBeenCalled();
    });

    it('an offer whose appointment is gone (cancelled meanwhile) is dropped without a call', async () => {
      const h = setup({
        appointment: { ...APPOINTMENT, requestId: 'req-OTHER' },
        offer: rescheduleOffer(),
      });
      await expect(h.handle('1')).resolves.toEqual({ kind: 'pass' });
      expect(h.rescheduleRequest).not.toHaveBeenCalled();
      expect((await h.state.read(SENDER)).offer).toBeNull();
    });

    it('a success whose local write fails still tells the customer (and drops the stale appointment best-effort)', async () => {
      const h = setup({ offer: rescheduleOffer() });
      await h.ready;
      jest
        .spyOn(h.state, 'recordCustomerReschedule')
        .mockRejectedValue(new Error('db down'));
      await expect(h.handle('2')).resolves.toEqual({
        kind: 'reply',
        text: rescheduledText(label(SLOT_2)),
      });
      expect((await h.state.read(SENDER)).appointment).toBeNull();
    });

    it('the time questions are answered while an offer is open (the offer stays)', async () => {
      const h = setup({ offer: rescheduleOffer() });
      await expect(h.handle('¿a qué hora quedé?')).resolves.toEqual({
        kind: 'reply',
        text: whatTimeText(label(BOOKED_AT)),
      });
      expect((await h.state.read(SENDER)).offer).not.toBeNull();
    });
  });

  describe('cancel the appointment', () => {
    it('cancels through the request cancel route with a stable UUID key, clears the appointment and says cancelledText', async () => {
      const h = setup();
      const outcome = await h.handle('cancela mi cita', 'wamid.CANCEL1');
      expect(h.cancelHumanRequest).toHaveBeenCalledTimes(1);
      expect(h.cancelHumanRequest).toHaveBeenCalledWith(
        'req-77',
        { reason: 'CUSTOMER_WITHDREW', triggerWaMessageId: 'wamid.CANCEL1' },
        expect.stringMatching(UUID),
      );
      expect(outcome).toEqual({ kind: 'reply', text: cancelledText() });
      await expect(h.state.read(SENDER)).resolves.toEqual({
        offer: null,
        appointment: null,
      });
      expect(h.closeRequest).toHaveBeenCalledWith('req-77', 'CANCELLED');
    });

    it('the same message redelivered uses the same key; another message another key', async () => {
      const a = setup({ cancel: [new Error('net'), cancelled] });
      await a.handle('cancela mi cita', 'wamid.X');
      await a.handle('cancela mi cita', 'wamid.X');
      await a.handle('cancela mi cita', 'wamid.Y');
      const keys = a.cancelHumanRequest.mock.calls.map((call) => call[2]);
      expect(keys[0]).toBe(keys[1]);
      expect(keys[2]).not.toBe(keys[0]);
    });

    it('a bare "ya no voy a poder" is ambiguous: no cancel call, the message goes on (F4)', async () => {
      const h = setup();
      await expect(h.handle('ya no voy a poder')).resolves.toBeNull();
      await expect(h.handle('ya no puedo ir')).resolves.toBeNull();
      expect(h.cancelHumanRequest).not.toHaveBeenCalled();
      expect((await h.state.read(SENDER)).appointment).not.toBeNull();
    });

    it('"ya no voy a poder ir a la cita" cancels too, and a reschedule offer of that request goes with it', async () => {
      const h = setup({ offer: rescheduleOffer() });
      await expect(h.handle('ya no voy a poder ir a la cita')).resolves.toEqual(
        {
          kind: 'reply',
          text: cancelledText(),
        },
      );
      await expect(h.state.read(SENDER)).resolves.toEqual({
        offer: null,
        appointment: null,
      });
    });

    it('with no appointment anywhere nothing is cancelled and the message goes on', async () => {
      const h = setup({ appointment: null });
      await expect(h.handle('cancela mi cita')).resolves.toBeNull();
      expect(h.cancelHumanRequest).not.toHaveBeenCalled();
    });

    it.each([
      ['REQUEST_CLOSED', 'pass', true],
      ['NOT_FOUND', 'pass', true],
      ['ALREADY_RESOLVED', 'pass', true],
      ['CANCEL_NOT_ALLOWED', 'pass', false],
      ['IDEMPOTENCY_CONFLICT', 'pass', false],
      ['RATE_LIMITED', 'pass', false],
    ])(
      '%s: no cancelled text; appointment cleared: %s',
      async (kind, _outcome, clears) => {
        const h = setup({
          cancel: [
            kind === 'ALREADY_RESOLVED'
              ? { kind, resolution: null }
              : kind === 'RATE_LIMITED'
                ? { kind, retryAfterSeconds: 3 }
                : ({ kind } as CancelHumanRequestResult),
          ],
        });
        await expect(h.handle('cancela mi cita')).resolves.toEqual({
          kind: 'pass',
        });
        expect((await h.state.read(SENDER)).appointment === null).toBe(clears);
      },
    );

    it('ALREADY_RESOLVED closes the registry row as RESOLVED', async () => {
      const h = setup({
        cancel: [{ kind: 'ALREADY_RESOLVED', resolution: null }],
      });
      await h.handle('cancela mi cita');
      expect(h.closeRequest).toHaveBeenCalledWith('req-77', 'RESOLVED');
    });

    it('a throwing cancel keeps the appointment and says nothing', async () => {
      const h = setup({ cancel: [new Error('network')] });
      await expect(h.handle('cancela mi cita')).resolves.toEqual({
        kind: 'pass',
      });
      expect((await h.state.read(SENDER)).appointment).toEqual(APPOINTMENT);
    });

    it('a registry failure after the backend cancelled still answers and clears', async () => {
      const h = setup({ closeFails: true });
      await expect(h.handle('cancela mi cita')).resolves.toEqual({
        kind: 'reply',
        text: cancelledText(),
      });
      expect((await h.state.read(SENDER)).appointment).toBeNull();
    });

    it('a cancelled appointment never answers "¿a qué hora quedé?" again', async () => {
      const h = setup();
      await h.handle('cancela mi cita');
      await expect(h.handle('¿a qué hora quedé?')).resolves.toBeNull();
    });
  });

  // ------------------------------------------------------------- S15a

  describe('S15a: appointment-aware replies near the appointment', () => {
    const MIN = 60_000;
    const at = (offsetMin: number): SchedulingAppointment => ({
      ...APPOINTMENT,
      scheduledFor: new Date(NOW.getTime() + offsetMin * MIN).toISOString(),
      // R3-001: the bot's last message was an appointment notice.
      noticeAt: NOW.toISOString(),
    });
    const LIVE_ACK = 'Buenos dias, si, gracias, estoy al pendiente.';

    describe('R3-001: ack/reschedule only right after an appointment notice', () => {
      const shopping = (offset: number): SchedulingAppointment => {
        const { noticeAt: _notice, ...rest } = at(offset);
        void _notice;
        return rest;
      };

      it.each(['sí', 'SÍ', 'ok', 'claro', 'no puedo', 'no voy a poder hoy'])(
        '%j with no notice (the customer was shopping) reaches the agent',
        async (text) => {
          const h = setup({ appointment: shopping(60) });
          await expect(h.handle(text)).resolves.toBeNull();
        },
      );

      it('right after the reminder the live ack gets the case-1 reply', async () => {
        const h = setup({ appointment: shopping(60) });
        await h.ready;
        await h.state.markNotice(SENDER, NOW.toISOString());
        await expect(h.handle(LIVE_ACK)).resolves.toEqual({
          kind: 'reply',
          text: nearAckText(label(at(60).scheduledFor).time),
        });
      });

      it('reminder → product question (passes, clears) → «sí» passes', async () => {
        const h = setup({ appointment: at(60) });
        await expect(h.handle('¿tienen croquetas?')).resolves.toBeNull();
        const kept = (await h.state.read(SENDER)).appointment;
        expect(kept?.noticeAt).toBeUndefined();
        await expect(h.handle('sí')).resolves.toBeNull();
      });
    });

    describe('case 1: a short acknowledgement', () => {
      it('before the time: «¡Perfecto! A las {hora}…» (the live S15 message), no call, no write', async () => {
        const h = setup({ appointment: at(60) });
        await h.ready;
        const commit = jest.spyOn(h.store, 'commitScheduling');
        await expect(h.handle(LIVE_ACK)).resolves.toEqual({
          kind: 'reply',
          text: nearAckText(label(at(60).scheduledFor).time),
        });
        expect(nearAckText(label(at(60).scheduledFor).time)).toBe(
          '¡Perfecto! A las 3:00 p. m. una persona de nuestro equipo le escribe por aquí. ¡Le esperamos!',
        );
        expect(h.listSlots).not.toHaveBeenCalled();
        expect(h.cancelHumanRequest).not.toHaveBeenCalled();
        expect(commit).not.toHaveBeenCalled();
      });

      it.each([0, -30, -180])(
        'at or after the time (%d min): «En unos minutos…»',
        async (offset) => {
          const h = setup({ appointment: at(offset) });
          await expect(h.handle('ok, gracias')).resolves.toEqual({
            kind: 'reply',
            text: nearAckStartedText(),
          });
        },
      );

      it.each(['👍', 'perfecto', 'aquí estoy', 'de acuerdo', 'sí'])(
        '%j while near (3 h before, inclusive) is acknowledged',
        async (text) => {
          const h = setup({ appointment: at(180) });
          await expect(h.handle(text)).resolves.toEqual({
            kind: 'reply',
            text: nearAckText(label(at(180).scheduledFor).time),
          });
        },
      );

      it.each([181, -181, 600, -600])(
        'outside the window (%d min) nothing changes: null, no registry read',
        async (offset) => {
          const h = setup({ appointment: at(offset) });
          await expect(h.handle(LIVE_ACK)).resolves.toBeNull();
          expect(h.getRequest).not.toHaveBeenCalled();
        },
      );

      it('without an appointment nothing changes', async () => {
        const h = setup({ appointment: null });
        await expect(h.handle('gracias')).resolves.toBeNull();
      });

      it('an appointment closed in the registry is not near: dropped, null', async () => {
        const h = setup({ appointment: at(60), registryStatus: 'CANCELLED' });
        await expect(h.handle('gracias')).resolves.toBeNull();
        expect((await h.state.read(SENDER)).appointment).toBeNull();
      });

      it('an OPEN registry row keeps it near', async () => {
        const h = setup({ appointment: at(60), registryStatus: 'OPEN' });
        await expect(h.handle('gracias')).resolves.toMatchObject({
          kind: 'reply',
        });
      });

      it('a booking offer in progress is left to the booking policy', async () => {
        const h = setup({
          appointment: at(60),
          offer: rescheduleOffer({ rescheduleRequestId: undefined }),
        });
        await expect(h.handle('gracias')).resolves.toBeNull();
      });
    });

    describe('case 2: waiting after the time', () => {
      it.each([
        '¿ya me van a atender?',
        'sigo esperando',
        'nadie me ha escrito',
        '¿a qué hora me atienden?',
        'ya es la hora',
        '¿hola?',
        '¿a qué hora es mi cita?',
      ])(
        '%j after the time: the apology, no new request, no call',
        async (text) => {
          const h = setup({ appointment: at(-20) });
          await expect(h.handle(text)).resolves.toEqual({
            kind: 'reply',
            text: waitingText(),
          });
          expect(h.listSlots).not.toHaveBeenCalled();
          expect(h.cancelHumanRequest).not.toHaveBeenCalled();
          expect(h.rescheduleRequest).not.toHaveBeenCalled();
        },
      );

      it.each(['¿ya me van a atender?', 'sigo esperando', '¿hola?'])(
        '%j before the time is not case 2 (null: the normal turn)',
        async (text) => {
          const h = setup({ appointment: at(30) });
          await expect(h.handle(text)).resolves.toBeNull();
        },
      );

      it('a what-time question before the time keeps the what-time answer', async () => {
        const h = setup({ appointment: at(30) });
        await expect(h.handle('¿a qué hora es mi cita?')).resolves.toEqual({
          kind: 'reply',
          text: whatTimeText(label(at(30).scheduledFor)),
        });
      });

      it('a what-time question more than 3 h after keeps today’s pass', async () => {
        const h = setup({ appointment: at(-200) });
        await expect(h.handle('¿a qué hora es mi cita?')).resolves.toEqual({
          kind: 'pass',
        });
      });

      it('«sigo esperando» more than 3 h after: null', async () => {
        const h = setup({ appointment: at(-200) });
        await expect(h.handle('sigo esperando')).resolves.toBeNull();
      });
    });

    describe('case 3/5: cannot make it', () => {
      it.each([
        'no voy a poder',
        'mejor otro día',
        'se me complicó',
        'voy a llegar tarde',
        '¿me pueden escribir a las 10?',
      ])(
        '%j: «¿Quiere que cambiemos su cita…?» + [Cambiar horario] [Cancelar cita]',
        async (text) => {
          const h = setup({ appointment: at(45) });
          await expect(h.handle(text)).resolves.toEqual({
            kind: 'reply',
            text: rescheduleHintText(),
            buttons: rescheduleHintButtons('req-77'),
          });
          expect(h.listSlots).not.toHaveBeenCalled();
        },
      );

      it('after the time too (within 3 h)', async () => {
        const h = setup({ appointment: at(-60) });
        await expect(h.handle('se me complicó')).resolves.toMatchObject({
          text: rescheduleHintText(),
        });
      });

      it('outside the window: null', async () => {
        const h = setup({ appointment: at(300) });
        await expect(h.handle('no voy a poder')).resolves.toBeNull();
      });

      it('a typed «sí» after the question starts the change flow', async () => {
        const h = setup({ appointment: at(45) });
        await h.handle('se me complicó');
        const labels = THREE.map((slot) => label(slot.startsAt));
        await expect(h.handle('sí')).resolves.toEqual({
          kind: 'reply',
          text: rescheduleOfferText(labels),
          list: slotList(labels),
        });
      });

      it('[Cambiar horario] is the existing change flow (reschedule offer list)', async () => {
        const h = setup({ appointment: at(45) });
        const labels = THREE.map((slot) => label(slot.startsAt));
        await expect(h.tap('appt_change:req-77')).resolves.toEqual({
          kind: 'reply',
          text: rescheduleOfferText(labels),
          list: slotList(labels),
        });
        expect((await h.state.read(SENDER)).offer?.rescheduleRequestId).toBe(
          'req-77',
        );
      });

      it('[Cancelar cita] is the case 4 confirmation (nothing cancelled yet)', async () => {
        const h = setup({ appointment: at(45) });
        await expect(h.tap('appt_cancel:req-77')).resolves.toEqual({
          kind: 'reply',
          text: cancelConfirmText(label(at(45).scheduledFor)),
          buttons: cancelConfirmButtons('req-77'),
        });
        expect(h.cancelHumanRequest).not.toHaveBeenCalled();
      });

      it('a tap bound to another appointment is a pass (stale)', async () => {
        const h = setup({ appointment: at(45) });
        await expect(h.tap('appt_change:req-OLD')).resolves.toEqual({
          kind: 'pass',
        });
        await expect(h.tap('appt_cancel_yes:req-OLD')).resolves.toEqual({
          kind: 'pass',
        });
        expect(h.listSlots).not.toHaveBeenCalled();
        expect(h.cancelHumanRequest).not.toHaveBeenCalled();
      });
    });

    describe('case 4: not needed anymore', () => {
      it.each(['ya no lo necesito', 'ya lo resolví', 'ya no hace falta'])(
        '%j: «¿Quiere que cancele su cita de {día} a las {hora}?» + buttons',
        async (text) => {
          const h = setup({ appointment: at(60) });
          await expect(h.handle(text)).resolves.toEqual({
            kind: 'reply',
            text: cancelConfirmText(label(at(60).scheduledFor)),
            buttons: cancelConfirmButtons('req-77'),
          });
          expect(cancelConfirmText(label(at(60).scheduledFor))).toBe(
            '¿Quiere que cancele su cita de hoy a las 3:00 p. m.?',
          );
          expect(h.cancelHumanRequest).not.toHaveBeenCalled();
        },
      );

      it.each(['sí', 'Sí, por favor'])(
        'a typed %j cancels (existing cancelled text)',
        async (yes) => {
          const h = setup({ appointment: at(60) });
          await h.handle('ya no lo necesito');
          await expect(h.handle(yes, 'wamid.IN2')).resolves.toEqual({
            kind: 'reply',
            text: cancelledText(),
          });
          expect(h.cancelHumanRequest).toHaveBeenCalledTimes(1);
          expect((await h.state.read(SENDER)).appointment).toBeNull();
        },
      );

      it('a typed «no» keeps it: «Perfecto, su cita sigue en pie.»', async () => {
        const h = setup({ appointment: at(60) });
        await h.handle('ya no lo necesito');
        await expect(h.handle('no')).resolves.toEqual({
          kind: 'reply',
          text: appointmentKeptText(),
        });
        expect(h.cancelHumanRequest).not.toHaveBeenCalled();
        const kept = (await h.state.read(SENDER)).appointment;
        expect(kept?.requestId).toBe('req-77');
        expect(kept?.cancelAskedAt).toBeUndefined();
      });

      it('[Sí, cancelarla] cancels; [No, mantenerla] keeps', async () => {
        const yes = setup({ appointment: at(60) });
        await yes.tap('appt_cancel:req-77');
        await expect(yes.tap('appt_cancel_yes:req-77')).resolves.toEqual({
          kind: 'reply',
          text: cancelledText(),
        });
        expect(yes.cancelHumanRequest).toHaveBeenCalledTimes(1);

        const no = setup({ appointment: at(60) });
        await no.tap('appt_cancel:req-77');
        await expect(no.tap('appt_cancel_no:req-77')).resolves.toEqual({
          kind: 'reply',
          text: appointmentKeptText(),
        });
        expect(no.cancelHumanRequest).not.toHaveBeenCalled();
      });

      it('another message after the question drops it: a later «sí» is not a cancel', async () => {
        const h = setup({ appointment: at(60) });
        await h.handle('ya no lo necesito');
        await expect(h.handle('¿tienen croquetas?')).resolves.toBeNull();
        expect(
          (await h.state.read(SENDER)).appointment?.cancelAskedAt,
        ).toBeUndefined();
        await expect(h.handle('sí')).resolves.toBeNull();
        expect(h.cancelHumanRequest).not.toHaveBeenCalled();
      });

      it('a stale question (over 10 min) is not answered by «sí»', async () => {
        const h = setup({ appointment: at(60) });
        await h.ready;
        await h.state.markCancelAsked(
          SENDER,
          'req-77',
          new Date(NOW.getTime() - 11 * MIN).toISOString(),
        );
        await h.handle('sí');
        expect(h.cancelHumanRequest).not.toHaveBeenCalled();
      });
    });

    describe('everything else is unchanged', () => {
      it('a product question while near passes to the agent (null, no registry read)', async () => {
        const h = setup({ appointment: at(10) });
        await expect(
          h.handle('¿tienen croquetas para gato?'),
        ).resolves.toBeNull();
        expect(h.getRequest).not.toHaveBeenCalled();
      });

      it('an explicit «cancelar mi cita» still cancels at once', async () => {
        const h = setup({ appointment: at(30) });
        await expect(h.handle('quiero cancelar mi cita')).resolves.toEqual({
          kind: 'reply',
          text: cancelledText(),
        });
      });

      it('an explicit «cambiar mi cita» still offers the slots', async () => {
        const h = setup({ appointment: at(30) });
        const labels = THREE.map((slot) => label(slot.startsAt));
        await expect(h.handle('quiero cambiar mi cita')).resolves.toEqual({
          kind: 'reply',
          text: rescheduleOfferText(labels),
          list: slotList(labels),
        });
      });

      it('«¿Quiere cambiarla?» answered «sí» while near is still the change', async () => {
        const h = setup({ appointment: at(30) });
        await h.ready;
        await h.state.markChangeAsked(SENDER, 'req-77', NOW.toISOString());
        const labels = THREE.map((slot) => label(slot.startsAt));
        await expect(h.handle('sí')).resolves.toEqual({
          kind: 'reply',
          text: rescheduleOfferText(labels),
          list: slotList(labels),
        });
      });
    });
  });
  // ------------------------------------------- natural-language T3 (S3)
  describe('natural-language T3: change / cancel requested by the model', () => {
    const context = (messageId = 'wamid.M1') => ({
      senderId: SENDER,
      text: 'se me atravesó algo, ¿lo vemos otro día?',
      inboundAt: INBOUND,
      messageId,
    });

    it('requestChange is the same change flow as the typed intent: the approved slot list and a stored reschedule offer', async () => {
      const typed = setup();
      const byText = await typed.handle('quiero cambiar mi cita');
      const h = setup();
      await h.ready;
      const outcome = await h.service.requestChange(
        context(),
        await h.state.read(SENDER),
      );
      expect(outcome).toEqual(byText);
      expect(outcome).toEqual({
        kind: 'reply',
        text: rescheduleOfferText(THREE.map((slot) => label(slot.startsAt))),
        list: slotList(THREE.map((slot) => label(slot.startsAt))),
      });
      expect((await h.state.read(SENDER)).offer).toMatchObject({
        rescheduleRequestId: 'req-77',
      });
    });

    it('requestChange keeps the policy: at the cap it is a pass (nothing approved to say)', async () => {
      const h = setup({ appointment: { ...APPOINTMENT, rescheduleCount: 3 } });
      await h.ready;
      await expect(
        h.service.requestChange(context(), await h.state.read(SENDER)),
      ).resolves.toEqual({ kind: 'pass' });
      expect(h.listSlots).not.toHaveBeenCalled();
    });

    it('requestCancel asks the case-4 confirmation with its buttons and cancels nothing; a typed «sí» then cancels', async () => {
      const h = setup();
      await h.ready;
      const outcome = await h.service.requestCancel(context());
      expect(outcome).toEqual({
        kind: 'reply',
        text: cancelConfirmText(label(BOOKED_AT)),
        buttons: cancelConfirmButtons('req-77'),
      });
      expect(h.cancelHumanRequest).not.toHaveBeenCalled();
      await expect(h.handle('sí', 'wamid.YES')).resolves.toEqual({
        kind: 'reply',
        text: cancelledText(),
      });
      expect(h.cancelHumanRequest).toHaveBeenCalledTimes(1);
    });

    it('requestCancel / requestChange with no appointment anywhere: null', async () => {
      const h = setup({ appointment: null });
      await h.ready;
      await expect(h.service.requestCancel(context())).resolves.toBeNull();
      await expect(
        h.service.requestChange(context(), await h.state.read(SENDER)),
      ).resolves.toBeNull();
      expect(h.cancelHumanRequest).not.toHaveBeenCalled();
    });

    it('requestCancel of an appointment closed in the registry: null (dropped)', async () => {
      const h = setup({ registryStatus: 'CANCELLED' });
      await h.ready;
      await expect(h.service.requestCancel(context())).resolves.toBeNull();
    });

    it('existing behavior: the typed «cancela mi cita» still cancels directly', async () => {
      const h = setup();
      await expect(h.handle('cancela mi cita', 'wamid.C9')).resolves.toEqual({
        kind: 'reply',
        text: cancelledText(),
      });
    });
  });
});
