import { Logger } from '@nestjs/common';
import type { AgentRunner } from '../../llm-agent/application/agent-runner.service';
import type { MinimalCatalogAgentService } from '../../llm-agent/application/minimal-catalog-agent.service';
import type { ConversationStore } from '../../conversation/domain/conversation-store';
import type { HumanHandoffService } from '../../human-handoff/application/human-handoff.service';
import type { ReceiptIngressService } from '../../receipt-media/application/receipt-ingress.service';
import type {
  AskPlan,
  OutOfHoursPolicy,
  ReplyOutcome,
} from '../domain/out-of-hours-policy';
import type { WebhookEventDto } from '../presentation/dto/webhook-event.dto';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import { AppointmentIntentService } from '../../scheduling/application/appointment-intent.service';
import { SchedulingOutOfHoursPolicy } from '../../scheduling/application/scheduling-out-of-hours.policy';
import { SchedulingStateService } from '../../scheduling/application/scheduling-state.service';
import {
  nearAckText,
  waitingText,
  whatTimeText,
} from '../../scheduling/domain/scheduling-copy';
import { slotLabel } from '../../scheduling/domain/slot-time';
import { WebhookDispatcherService } from './webhook-dispatcher.service';

/**
 * Unit 14 T3 at the dispatcher: the scheduling policy answers a clear ask
 * (offer) and the customer's next message (slot choice) BEFORE the LLM turn,
 * the reply is styled and mode-checked like every talk-to-human reply.
 */
const SENDER = '5215550001111';
const OPS = '5215500000000';

const event = (messages: unknown[]): WebhookEventDto =>
  ({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ value: { messages } }] }],
  }) as WebhookEventDto;

const text = (id: string, body: string) => ({
  id,
  from: SENDER,
  timestamp: '1731427200',
  type: 'text',
  text: { body },
});

const LIST = {
  buttonText: 'Ver horarios',
  rows: [
    { id: 'slot_pick:1', title: 'Mañana', description: '9:00 a. m.' },
    { id: 'slot_pick:2', title: 'Mañana', description: '9:30 a. m.' },
  ],
};

const slotTap = (id: string, rowId: string, title = 'Mañana') => ({
  id,
  from: SENDER,
  timestamp: '1731427200',
  type: 'interactive',
  interactive: {
    type: 'list_reply',
    list_reply: { id: rowId, title, description: '9:30 a. m.' },
  },
});

const OFFER =
  'En este momento nuestro equipo ya no está disponible (abrimos mañana a las 9:00 a. m.), pero con gusto le agendo para que una persona le atienda. ¿Qué horario le queda mejor?\n1. mañana a las 9:00 a. m.\nPuede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.';

function setup(
  options: {
    human?: boolean;
    plan?: AskPlan | Error;
    reply?: ReplyOutcome | Error;
    withHandleReply?: boolean;
    noTeam?: boolean;
    style?: { register: 'tu' | 'usted'; emojis: boolean; tone: string };
    interactiveFails?: boolean;
    /** A real policy instead of the stubbed one. */
    policy?: OutOfHoursPolicy;
  } = {},
) {
  const sender = {
    sendText: jest.fn(() =>
      Promise.resolve({ providerMessageId: 'wamid.out' }),
    ),
    sendTemplate: jest.fn(),
    sendImage: jest.fn(),
    sendInteractive: jest.fn(() =>
      options.interactiveFails === true
        ? Promise.reject(new Error('meta 500'))
        : Promise.resolve({
            providerMessageId: 'wamid.list',
            providerMessageIds: ['wamid.list'],
          }),
    ),
  };
  const recentOutbound = { remember: jest.fn(), isKnown: () => false };
  const agent = {
    prepareCustomer: jest.fn(() => Promise.resolve()),
    customerStyle: jest.fn(
      () =>
        options.style ?? { register: 'usted', emojis: false, tone: 'neutral' },
    ),
    tryHandle: jest.fn(() =>
      Promise.resolve({ kind: 'handled', reply: 'respuesta del agente' }),
    ),
  };
  const dedup = {
    claim: jest.fn(() => Promise.resolve<string | null>('claim-token')),
    release: jest.fn(() => Promise.resolve()),
    purgeBefore: jest.fn(() => Promise.resolve(0)),
    markSeen: jest.fn(() => Promise.resolve()),
  };
  const handoff = {
    isOpsSender: (id: string) => id === OPS,
    resolveReply: jest.fn(),
  };
  const store = {
    get: jest.fn(() =>
      Promise.resolve({
        senderId: SENDER,
        lastMessageAt: '2026-01-01T00:00:00.000Z',
        data: {},
      }),
    ),
  };
  const handoffMode = {
    isHumanMode: jest.fn(() => Promise.resolve(options.human === true)),
  };
  const requestTalkToHuman = jest.fn(() =>
    Promise.resolve({
      kind: 'registered' as const,
      requestId: 'r-1',
      merged: false,
      businessHours: null,
    }),
  );
  const planAsk = jest.fn(() =>
    options.plan instanceof Error
      ? Promise.reject(options.plan)
      : Promise.resolve<AskPlan>(options.plan ?? { kind: 'default' }),
  );
  const handleReply = jest.fn(() =>
    options.reply instanceof Error
      ? Promise.reject(options.reply)
      : Promise.resolve<ReplyOutcome>(options.reply ?? { kind: 'pass' }),
  );
  const policy: OutOfHoursPolicy = {
    outOfHoursReply: () => Promise.resolve('texto fijo'),
    planAsk,
    ...(options.withHandleReply === false ? {} : { handleReply }),
  };
  const service = new WebhookDispatcherService(
    { handle: jest.fn() } as unknown as AgentRunner,
    sender,
    dedup,
    recentOutbound,
    handoff as unknown as HumanHandoffService,
    store as unknown as ConversationStore,
    { admit: jest.fn() } as unknown as ReceiptIngressService,
    agent as unknown as MinimalCatalogAgentService,
    undefined,
    undefined,
    undefined,
    handoffMode,
    { onCustomerInbound: jest.fn(() => Promise.resolve()) },
    options.noTeam === true ? undefined : { requestTalkToHuman },
    options.policy ?? policy,
  );
  return {
    service,
    sender,
    agent,
    dedup,
    handoffMode,
    requestTalkToHuman,
    planAsk,
    handleReply,
    recentOutbound,
  };
}

describe('WebhookDispatcherService scheduling (unit 14 T3)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('the ask', () => {
    it('an offer plan is sent as the reply; no create, no LLM', async () => {
      const h = setup({ plan: { kind: 'reply', text: OFFER } });
      await h.service.dispatch(
        event([text('wamid.a1', 'quiero hablar con una persona')]),
      );
      expect(h.planAsk).toHaveBeenCalledWith({
        senderId: SENDER,
        inboundAt: '2024-11-12T16:00:00.000Z',
        triggerWaMessageId: 'wamid.a1',
      });
      expect(h.requestTalkToHuman).not.toHaveBeenCalled();
      expect(h.agent.tryHandle).not.toHaveBeenCalled();
      expect(h.sender.sendText).toHaveBeenCalledWith({
        to: SENDER,
        text: OFFER,
      });
      expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.a1');
    });

    it('a tú customer gets the offer in tú (day/time pieces untouched)', async () => {
      const h = setup({
        plan: { kind: 'reply', text: OFFER },
        style: { register: 'tu', emojis: false, tone: 'casual' },
      });
      await h.service.dispatch(event([text('wamid.a2', 'quiero un asesor')]));
      const sent = h.sender.sendText.mock.calls[0] as unknown as [
        { text: string },
      ];
      expect(sent[0].text).toContain(
        'pero con gusto te agendo para que una persona te atienda. ¿Qué horario te queda mejor?',
      );
      expect(sent[0].text).toContain(
        'Puedes tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefieres.',
      );
      expect(sent[0].text).toContain('1. mañana a las 9:00 a. m.');
    });

    it('HUMAN mid-turn after the offer was stored: the send is dropped, message marked seen', async () => {
      const h = setup({ plan: { kind: 'reply', text: OFFER } });
      h.handoffMode.isHumanMode
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      await h.service.dispatch(event([text('wamid.a3', 'un asesor')]));
      expect(h.sender.sendText).not.toHaveBeenCalled();
      expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.a3');
    });
  });

  describe('the answer to an offer', () => {
    it('is asked BEFORE the LLM turn and its reply is sent (styled), without the agent', async () => {
      const h = setup({
        reply: {
          kind: 'reply',
          text: '¡Listo! Quedó agendado para mañana a las 9:00 a. m. A esa hora una persona de nuestro equipo le escribe por aquí. ¡Le esperamos!',
        },
        style: { register: 'tu', emojis: false, tone: 'casual' },
      });
      await h.service.dispatch(event([text('wamid.r1', '1')]));
      expect(h.handleReply).toHaveBeenCalledWith({
        senderId: SENDER,
        text: '1',
        inboundAt: '2024-11-12T16:00:00.000Z',
        messageId: 'wamid.r1',
      });
      expect(h.agent.tryHandle).not.toHaveBeenCalled();
      const sent = h.sender.sendText.mock.calls[0] as unknown as [
        { text: string },
      ];
      expect(sent[0].text).toContain('te escribe por aquí');
      expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.r1');
    });

    it('pass: the normal agent turn runs', async () => {
      const h = setup({ reply: { kind: 'pass' } });
      await h.service.dispatch(
        event([text('wamid.r2', 'hola, ¿tienen croquetas?')]),
      );
      expect(h.handleReply).toHaveBeenCalledTimes(1);
      expect(h.agent.tryHandle).toHaveBeenCalledTimes(1);
    });

    it('a throwing policy never blocks the message: the agent turn runs', async () => {
      const h = setup({ reply: new Error(`boom ${SENDER}`) });
      await h.service.dispatch(event([text('wamid.r3', 'hola')]));
      expect(h.agent.tryHandle).toHaveBeenCalledTimes(1);
    });

    it('works without the team service (the policy is independent)', async () => {
      const h = setup({
        noTeam: true,
        reply: { kind: 'reply', text: 'Listo.' },
      });
      await h.service.dispatch(event([text('wamid.r4', '2')]));
      expect(h.sender.sendText).toHaveBeenCalledWith({
        to: SENDER,
        text: 'Listo.',
      });
    });

    it('a clear talk-to-human ask is handled as an ask, not as an answer', async () => {
      const h = setup({ plan: { kind: 'reply', text: OFFER } });
      await h.service.dispatch(
        event([text('wamid.r5', 'quiero hablar con una persona')]),
      );
      expect(h.handleReply).not.toHaveBeenCalled();
    });

    it('T4: the appointment replies (time, reschedule, cancel) are styled in tú and mode-checked before the send', async () => {
      const texts = [
        [
          'Su cita quedó para mañana a las 9:00 a. m. A esa hora una persona de nuestro equipo le escribe por aquí. ¡Le esperamos!',
          'Tu cita quedó para mañana a las 9:00 a. m. A esa hora una persona de nuestro equipo te escribe por aquí. ¡Te esperamos!',
        ],
        [
          '¡Listo! Cambié su cita para mañana a las 9:30 a. m. ¡Le esperamos!',
          '¡Listo! Cambié tu cita para mañana a las 9:30 a. m. ¡Te esperamos!',
        ],
        [
          'Listo, cancelé su cita. Si necesita algo más, aquí estoy para ayudarle.',
          'Listo, cancelé tu cita. Si necesitas algo más, aquí estoy para ayudarte.',
        ],
        [
          'Ya tiene una cita para mañana a las 9:00 a. m. ¿Quiere cambiarla?',
          'Ya tienes una cita para mañana a las 9:00 a. m. ¿Quieres cambiarla?',
        ],
      ];
      for (const [usted, tu] of texts) {
        const h = setup({
          reply: { kind: 'reply', text: usted },
          style: { register: 'tu', emojis: false, tone: 'casual' },
        });
        await h.service.dispatch(
          event([text('wamid.t4', '¿a qué hora quedé?')]),
        );
        expect(h.sender.sendText).toHaveBeenCalledWith({
          to: SENDER,
          text: tu,
        });
      }
      const human = setup({
        reply: { kind: 'reply', text: 'Listo, cancelé su cita.' },
      });
      human.handoffMode.isHumanMode
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      await human.service.dispatch(
        event([text('wamid.t5', 'cancela mi cita')]),
      );
      expect(human.sender.sendText).not.toHaveBeenCalled();
    });

    it('HUMAN mode: the policy is not even asked (nothing is booked or sent)', async () => {
      const h = setup({ human: true, reply: { kind: 'reply', text: 'x' } });
      await h.service.dispatch(event([text('wamid.r6', '1')]));
      expect(h.handleReply).not.toHaveBeenCalled();
      expect(h.planAsk).not.toHaveBeenCalled();
      expect(h.sender.sendText).not.toHaveBeenCalled();
      expect(h.agent.tryHandle).not.toHaveBeenCalled();
      expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.r6');
    });

    it('the mode is re-checked before the reply: HUMAN after the booking drops the text', async () => {
      const h = setup({ reply: { kind: 'reply', text: 'Listo, agendado.' } });
      h.handoffMode.isHumanMode
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      await h.service.dispatch(event([text('wamid.r7', '1')]));
      expect(h.handleReply).toHaveBeenCalledTimes(1);
      expect(h.sender.sendText).not.toHaveBeenCalled();
      expect(h.agent.tryHandle).not.toHaveBeenCalled();
      expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.r7');
    });

    it('only plain customer text reaches the policy (media / interactive do not)', async () => {
      const h = setup({ reply: { kind: 'reply', text: 'x' } });
      await h.service.dispatch(
        event([
          {
            id: 'wamid.i1',
            from: SENDER,
            timestamp: '1731427200',
            type: 'interactive',
            interactive: {
              type: 'button_reply',
              button_reply: { id: 'opt-1', title: '1' },
            },
          },
          {
            id: 'wamid.m1',
            from: SENDER,
            timestamp: '1731427200',
            type: 'image',
            image: { id: 'media-1', mime_type: 'image/jpeg' },
          },
        ]),
      );
      expect(h.handleReply).not.toHaveBeenCalled();
    });

    it('a policy without handleReply (older provider) changes nothing', async () => {
      const h = setup({ withHandleReply: false });
      await h.service.dispatch(event([text('wamid.r8', 'hola')]));
      expect(h.agent.tryHandle).toHaveBeenCalledTimes(1);
    });
  });
  describe('S12a: a natural question about the booked appointment (live N4)', () => {
    const N4 =
      'Hola buenas tardes, a que hora teníamos agendada la atención con un humano?';
    const NOW = new Date('2026-11-12T20:00:00.000Z');
    const BOOKED_AT = '2026-11-13T17:00:00.000Z';

    /** The real policy + appointment intents over an in-memory store. */
    async function realPolicy(booked: boolean) {
      const store = new InMemoryConversationStore();
      const clock = () => NOW;
      const getConversationState = jest.fn(() =>
        Promise.resolve({
          kind: 'ok' as const,
          mode: 'BOT' as const,
          handoffEpoch: 0,
          sessionState: null,
          requestId: null,
          assigneeFirstName: null,
          scheduledRequest: null,
        }),
      );
      const state = new SchedulingStateService(
        { store, live: { getConversationState } },
        { clock },
      );
      if (booked)
        await state.bookAppointment(SENDER, {
          requestId: 'req-77',
          subtype: 'TALK_TO_HUMAN',
          scheduledFor: BOOKED_AT,
          scheduleVersion: 1,
          timeZone: 'America/Mexico_City',
          rescheduleCount: 0,
        });
      const listSlots = jest.fn();
      const createHumanRequest = jest.fn();
      const appointments = new AppointmentIntentService(
        {
          scheduling: { listSlots, rescheduleRequest: jest.fn() },
          requests: { cancelHumanRequest: jest.fn() },
          state,
          registry: { closeRequest: jest.fn() },
        },
        { clock },
      );
      const policy = new SchedulingOutOfHoursPolicy(
        {
          scheduling: { listSlots },
          requests: { createHumanRequest },
          state,
          team: { requestTalkToHuman: jest.fn() },
          registry: { recordOpenRequest: jest.fn(), getRequest: jest.fn() },
          appointments,
        },
        { clock },
      );
      return { policy, listSlots, createHumanRequest };
    }

    it('with a booked appointment it is answered by the scheduling path: no talk-to-human request, no agent turn', async () => {
      const real = await realPolicy(true);
      const h = setup({ policy: real.policy });
      await h.service.dispatch(event([text('wamid.n4', N4)]));
      expect(h.requestTalkToHuman).not.toHaveBeenCalled();
      expect(real.createHumanRequest).not.toHaveBeenCalled();
      expect(h.agent.tryHandle).not.toHaveBeenCalled();
      expect(h.sender.sendText).toHaveBeenCalledTimes(1);
      expect(h.sender.sendText).toHaveBeenCalledWith({
        to: SENDER,
        text: whatTimeText(slotLabel(BOOKED_AT, 'America/Mexico_City', NOW)),
      });
      const sent = JSON.stringify(h.sender.sendText.mock.calls);
      expect(sent).not.toContain('no está disponible');
    });

    it('without an appointment it is not a talk-to-human request either: the normal agent turn runs', async () => {
      const real = await realPolicy(false);
      const h = setup({ policy: real.policy });
      await h.service.dispatch(event([text('wamid.n4b', N4)]));
      expect(h.requestTalkToHuman).not.toHaveBeenCalled();
      expect(h.agent.tryHandle).toHaveBeenCalledTimes(1);
    });
  });

  describe('S9a: the slot offer as an interactive LIST', () => {
    it('an offer plan with a list is sent as ONE list message (body, «Ver horarios», one row per slot)', async () => {
      const h = setup({ plan: { kind: 'reply', text: OFFER, list: LIST } });
      await h.service.dispatch(
        event([text('wamid.l1', 'quiero hablar con una persona')]),
      );
      expect(h.sender.sendInteractive).toHaveBeenCalledTimes(1);
      expect(h.sender.sendInteractive).toHaveBeenCalledWith({
        to: SENDER,
        body: OFFER,
        interactive: {
          type: 'list',
          buttonText: 'Ver horarios',
          rows: LIST.rows,
        },
      });
      expect(h.sender.sendText).not.toHaveBeenCalled();
      expect(h.recentOutbound.remember).toHaveBeenCalledWith('wamid.list');
      expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.l1');
      expect(h.requestTalkToHuman).not.toHaveBeenCalled();
      expect(h.agent.tryHandle).not.toHaveBeenCalled();
    });

    it('a tú customer gets the body and the rows styled in tú (day/time untouched)', async () => {
      const h = setup({
        plan: { kind: 'reply', text: OFFER, list: LIST },
        style: { register: 'tu', emojis: false, tone: 'casual' },
      });
      await h.service.dispatch(event([text('wamid.l2', 'quiero un asesor')]));
      const [[sent]] = h.sender.sendInteractive.mock.calls as unknown as [
        [
          {
            body: string;
            interactive: { buttonText: string; rows: typeof LIST.rows };
          },
        ],
      ];
      expect(sent.body).toContain(
        'pero con gusto te agendo para que una persona te atienda. ¿Qué horario te queda mejor?',
      );
      expect(sent.body).toContain(
        'Puedes tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefieres.',
      );
      expect(sent.body).toContain('1. mañana a las 9:00 a. m.');
      expect(sent.interactive.buttonText).toBe('Ver horarios');
      expect(sent.interactive.rows).toEqual(LIST.rows);
    });

    it('a scheduling reply with a list (slot taken / no entendí) is sent as a list too', async () => {
      const h = setup({
        reply: {
          kind: 'reply',
          text: 'Perdón, no entendí qué horario prefiere. Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora.',
          list: LIST,
        },
      });
      await h.service.dispatch(event([text('wamid.l3', 'mmm')]));
      expect(h.sender.sendInteractive).toHaveBeenCalledWith({
        to: SENDER,
        body: 'Perdón, no entendí qué horario prefiere. Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora.',
        interactive: {
          type: 'list',
          buttonText: 'Ver horarios',
          rows: LIST.rows,
        },
      });
      expect(h.sender.sendText).not.toHaveBeenCalled();
    });

    it('a failed list send falls back to the same text (never lost)', async () => {
      const h = setup({
        plan: { kind: 'reply', text: OFFER, list: LIST },
        interactiveFails: true,
      });
      await h.service.dispatch(event([text('wamid.l4', 'un asesor')]));
      expect(h.sender.sendText).toHaveBeenCalledWith({
        to: SENDER,
        text: OFFER,
      });
      expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.l4');
    });

    it('HUMAN mid-turn: the list is dropped too, message marked seen', async () => {
      const h = setup({ plan: { kind: 'reply', text: OFFER, list: LIST } });
      h.handoffMode.isHumanMode
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      await h.service.dispatch(event([text('wamid.l5', 'un asesor')]));
      expect(h.sender.sendInteractive).not.toHaveBeenCalled();
      expect(h.sender.sendText).not.toHaveBeenCalled();
      expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.l5');
    });

    it('a reply without a list is still plain text', async () => {
      const h = setup({ reply: { kind: 'reply', text: 'Listo.' } });
      await h.service.dispatch(event([text('wamid.l6', '2')]));
      expect(h.sender.sendInteractive).not.toHaveBeenCalled();
      expect(h.sender.sendText).toHaveBeenCalledWith({
        to: SENDER,
        text: 'Listo.',
      });
    });
  });

  describe('S9a: a tapped slot row reaches the policy as the typed number', () => {
    it('slot_pick:2 is handled like typing «2» (BEFORE the LLM turn)', async () => {
      const h = setup({
        reply: {
          kind: 'reply',
          text: '¡Listo! Quedó agendado para mañana a las 9:30 a. m. A esa hora una persona de nuestro equipo le escribe por aquí. ¡Le esperamos!',
        },
      });
      await h.service.dispatch(event([slotTap('wamid.s1', 'slot_pick:2')]));
      expect(h.handleReply).toHaveBeenCalledWith({
        senderId: SENDER,
        text: '2',
        inboundAt: '2024-11-12T16:00:00.000Z',
        messageId: 'wamid.s1',
      });
      expect(h.agent.tryHandle).not.toHaveBeenCalled();
      expect(h.sender.sendText).toHaveBeenCalledTimes(1);
      expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.s1');
    });

    it('a slot tap the policy passes on (no active offer) never books and never reaches the LLM turn as a bare «2»: fixed stale-list reply', async () => {
      const h = setup({ reply: { kind: 'pass' } });
      await h.service.dispatch(event([slotTap('wamid.s2', 'slot_pick:2')]));
      expect(h.handleReply).toHaveBeenCalledTimes(1);
      expect(h.requestTalkToHuman).not.toHaveBeenCalled();
      expect(h.agent.tryHandle).not.toHaveBeenCalled();
      expect(h.sender.sendText).toHaveBeenCalledTimes(1);
      expect(h.sender.sendText).toHaveBeenCalledWith({
        to: SENDER,
        text: 'Esos horarios ya no están disponibles. Si quiere que una persona de nuestro equipo le atienda, dígame y con gusto le muestro los horarios de nuevo.',
      });
      expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.s2');
    });

    it('other interactive ids (and malformed slot ids) still never reach the policy', async () => {
      const h = setup({ reply: { kind: 'reply', text: 'x' } });
      await h.service.dispatch(
        event([
          slotTap('wamid.s3', 'slot_pick:0'),
          slotTap('wamid.s4', 'pick_product:abc'),
        ]),
      );
      expect(h.handleReply).not.toHaveBeenCalled();
    });

    it('HUMAN mode: a slot tap is not even shown to the policy', async () => {
      const h = setup({ human: true, reply: { kind: 'reply', text: 'x' } });
      await h.service.dispatch(event([slotTap('wamid.s5', 'slot_pick:1')]));
      expect(h.handleReply).not.toHaveBeenCalled();
      expect(h.sender.sendText).not.toHaveBeenCalled();
    });
  });

  describe('S15a: near-appointment replies and their buttons', () => {
    const BUTTONS = {
      buttons: [
        { id: 'appt_change:req-77', title: 'Cambiar horario' },
        { id: 'appt_cancel:req-77', title: 'Cancelar cita' },
      ],
    };
    const HINT = '¿Quiere que cambiemos su cita a otro horario?';
    const buttonTap = (id: string, buttonId: string, title = 'x') => ({
      id,
      from: SENDER,
      timestamp: '1731427200',
      type: 'interactive',
      interactive: {
        type: 'button_reply',
        button_reply: { id: buttonId, title },
      },
    });

    it('a reply with buttons is sent as ONE reply-buttons message', async () => {
      const h = setup({
        reply: { kind: 'reply', text: HINT, buttons: BUTTONS },
      });
      await h.service.dispatch(event([text('wamid.b1', 'se me complicó')]));
      expect(h.sender.sendInteractive).toHaveBeenCalledTimes(1);
      expect(h.sender.sendInteractive).toHaveBeenCalledWith({
        to: SENDER,
        body: HINT,
        interactive: { type: 'buttons', buttons: BUTTONS.buttons },
      });
      expect(h.sender.sendText).not.toHaveBeenCalled();
      expect(h.recentOutbound.remember).toHaveBeenCalledWith('wamid.list');
      expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.b1');
      expect(h.agent.tryHandle).not.toHaveBeenCalled();
    });

    it('a tú customer gets the body in tú (no usted leak), titles unchanged', async () => {
      const h = setup({
        reply: { kind: 'reply', text: HINT, buttons: BUTTONS },
        style: { register: 'tu', emojis: false, tone: 'casual' },
      });
      await h.service.dispatch(event([text('wamid.b2', 'se me complicó')]));
      expect(h.sender.sendInteractive).toHaveBeenCalledWith({
        to: SENDER,
        body: '¿Quieres que cambiemos tu cita a otro horario?',
        interactive: { type: 'buttons', buttons: BUTTONS.buttons },
      });
    });

    it('a failed buttons send falls back to the same text', async () => {
      const h = setup({
        reply: { kind: 'reply', text: HINT, buttons: BUTTONS },
        interactiveFails: true,
      });
      await h.service.dispatch(event([text('wamid.b3', 'se me complicó')]));
      expect(h.sender.sendText).toHaveBeenCalledWith({
        to: SENDER,
        text: HINT,
      });
    });

    it.each([
      ['appt_change:req-77', 'Cambiar horario'],
      ['appt_cancel:req-77', 'Cancelar cita'],
      ['appt_cancel_yes:req-77', 'Sí, cancelarla'],
      ['appt_cancel_no:req-77', 'No, mantenerla'],
    ])(
      'a tapped %s reaches the policy with its id (BEFORE the LLM turn)',
      async (buttonId, textOfTap) => {
        const h = setup({ reply: { kind: 'reply', text: 'ok' } });
        await h.service.dispatch(event([buttonTap('wamid.b4', buttonId)]));
        expect(h.handleReply).toHaveBeenCalledWith({
          senderId: SENDER,
          text: textOfTap,
          inboundAt: '2024-11-12T16:00:00.000Z',
          messageId: 'wamid.b4',
          replyId: buttonId,
        });
        expect(h.agent.tryHandle).not.toHaveBeenCalled();
        expect(h.sender.sendText).toHaveBeenCalledWith({
          to: SENDER,
          text: 'ok',
        });
      },
    );

    it('an appointment tap the policy passes on never reaches the LLM turn (fixed stale reply)', async () => {
      const h = setup({ reply: { kind: 'pass' } });
      await h.service.dispatch(
        event([buttonTap('wamid.b5', 'appt_cancel_yes:req-OLD')]),
      );
      expect(h.agent.tryHandle).not.toHaveBeenCalled();
      expect(h.sender.sendText).toHaveBeenCalledTimes(1);
    });

    it('HUMAN mode: an appointment tap is not even shown to the policy', async () => {
      const h = setup({ human: true, reply: { kind: 'reply', text: 'x' } });
      await h.service.dispatch(
        event([buttonTap('wamid.b6', 'appt_cancel:req-77')]),
      );
      expect(h.handleReply).not.toHaveBeenCalled();
    });

    describe('with the real policy (live S15)', () => {
      const NOW = new Date('2026-11-12T20:00:00.000Z');
      const ZONE = 'America/Mexico_City';

      async function realPolicy(scheduledFor: string) {
        const store = new InMemoryConversationStore();
        const clock = () => NOW;
        const state = new SchedulingStateService(
          {
            store,
            live: {
              getConversationState: jest.fn(() =>
                Promise.resolve({
                  kind: 'ok' as const,
                  mode: 'BOT' as const,
                  handoffEpoch: 0,
                  sessionState: null,
                  requestId: null,
                  assigneeFirstName: null,
                  scheduledRequest: null,
                }),
              ),
            },
          },
          { clock },
        );
        await state.bookAppointment(SENDER, {
          requestId: 'req-77',
          subtype: 'TALK_TO_HUMAN',
          scheduledFor,
          scheduleVersion: 1,
          timeZone: ZONE,
          rescheduleCount: 0,
          noticeAt: NOW.toISOString(), // R3-001: right after the reminder
        });
        const listSlots = jest.fn();
        const appointments = new AppointmentIntentService(
          {
            scheduling: { listSlots, rescheduleRequest: jest.fn() },
            requests: { cancelHumanRequest: jest.fn() },
            state,
            registry: {
              closeRequest: jest.fn(),
              getRequest: jest.fn(() => Promise.resolve(null)),
            },
          },
          { clock },
        );
        return new SchedulingOutOfHoursPolicy(
          {
            scheduling: { listSlots },
            requests: { createHumanRequest: jest.fn() },
            state,
            team: { requestTalkToHuman: jest.fn() },
            registry: {
              recordOpenRequest: jest.fn(),
              getRequest: jest.fn(() => Promise.resolve(null)),
            },
            appointments,
          },
          { clock },
        );
      }

      it('«Buenos dias, si, gracias, estoy al pendiente.» before the time: the short confirmation in tú, no agent', async () => {
        const at = '2026-11-12T20:30:00.000Z';
        const h = setup({
          policy: await realPolicy(at),
          style: { register: 'tu', emojis: false, tone: 'neutral' },
        });
        await h.service.dispatch(
          event([
            text('wamid.r1', 'Buenos dias, si, gracias, estoy al pendiente.'),
          ]),
        );
        expect(h.agent.tryHandle).not.toHaveBeenCalled();
        expect(h.sender.sendText).toHaveBeenCalledWith({
          to: SENDER,
          text: '¡Perfecto! A las 2:30 p. m. una persona de nuestro equipo te escribe por aquí. ¡Te esperamos!',
        });
        expect(nearAckText(slotLabel(at, ZONE, NOW).time)).toContain(
          '2:30 p. m.',
        );
      });

      it('«¿ya me van a atender?» after the time: the apology, no talk-to-human request, no agent', async () => {
        const h = setup({
          policy: await realPolicy('2026-11-12T19:30:00.000Z'),
        });
        await h.service.dispatch(
          event([text('wamid.r2', '¿ya me van a atender?')]),
        );
        expect(h.requestTalkToHuman).not.toHaveBeenCalled();
        expect(h.agent.tryHandle).not.toHaveBeenCalled();
        expect(h.sender.sendText).toHaveBeenCalledWith({
          to: SENDER,
          text: waitingText(),
        });
      });

      it.each([
        ['sigo esperando', 'waiting'],
        ['nadie me ha escrito', 'waiting'],
        ['¿hay alguien ahí?', 'waiting'],
        ['¿hola?', 'waiting'],
        ['¿a qué hora me atienden?', 'waiting'],
        ['¿me pueden escribir a las 10?', 'buttons'],
        ['se me complicó', 'buttons'],
        ['ya no lo necesito', 'buttons'],
      ])(
        '%j after the time is answered by the scheduling path (never a talk-to-human ask, never the agent)',
        async (message, kind) => {
          const h = setup({
            policy: await realPolicy('2026-11-12T19:30:00.000Z'),
          });
          await h.service.dispatch(event([text('wamid.r4', message)]));
          expect(h.requestTalkToHuman).not.toHaveBeenCalled();
          expect(h.agent.tryHandle).not.toHaveBeenCalled();
          if (kind === 'waiting')
            expect(h.sender.sendText).toHaveBeenCalledWith({
              to: SENDER,
              text: waitingText(),
            });
          else expect(h.sender.sendInteractive).toHaveBeenCalledTimes(1);
        },
      );

      it('a product question while near runs the normal agent turn', async () => {
        const h = setup({
          policy: await realPolicy('2026-11-12T20:30:00.000Z'),
        });
        await h.service.dispatch(
          event([text('wamid.r3', '¿tienen croquetas para gato?')]),
        );
        expect(h.agent.tryHandle).toHaveBeenCalledTimes(1);
      });
    });
  });
});
