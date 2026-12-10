import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { asSchema, generateText, type Tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type {
  BackorderBot,
  BackorderClient,
} from '../../backorders/domain/backorder';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import { FakeShippingQuoteClient } from '../../chatbot-api/infrastructure/fake-shipping-quote.client';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import type { AskTeamOutcome } from '../../human-requests/application/human-request-create.service';
import {
  cancelConfirmButtons,
  cancelConfirmText,
  rescheduleOfferText,
  slotList,
} from '../../scheduling/domain/scheduling-copy';
import {
  isLooseAppointmentQuestion,
  parseAppointmentIntent,
} from '../../scheduling/domain/appointment-intent';
import { isTalkToHumanRequest } from '../../whatsapp/domain/talk-to-human-intent';
import { TALK_TO_HUMAN_IN_HOURS_REPLY } from '../../whatsapp/domain/out-of-hours-policy';
import {
  ACTION_TOOLS_RULE,
  CANCEL_APPOINTMENT_RULE,
  CANCEL_BACKORDER_RULE,
  CHANGE_APPOINTMENT_RULE,
  CONFIRM_BACKORDER_RULE,
  PAY_IN_STORE_POLICY_LEAD,
  PAY_IN_STORE_RULE,
  REPORT_PAYMENT_RULE,
  TALK_TO_HUMAN_RULE,
  payInStoreHeldPolicyLead,
} from '../domain/action-tools';
import { payInStoreDateTime } from '../../pay-in-store/domain/pay-in-store-copy';
import { isBackorderConfirmText } from '../domain/backorder-confirm';
import {
  backorderCancelledReply,
  backorderCancelQuestion,
} from '../domain/backorder-copy';
import { classifyBackorderRequest } from '../domain/backorder-requests';
import {
  DEFAULT_CUSTOMER_STYLE,
  applyCustomerStyle,
} from '../domain/customer-style';
import {
  ConversationActionsRegistry,
  type ConversationActionsPort,
} from '../domain/conversation-actions';
import {
  matchPaymentMethod,
  paymentMethodsFor,
} from '../domain/payment-methods';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import { CostGuardService } from './cost-guard.service';
import { MinimalBackorderConfirmService } from './minimal-backorder-confirm.service';
import { MinimalBackorderManageService } from './minimal-backorder-manage.service';
import { MinimalCartService } from './minimal-cart.service';
import { MinimalCatalogAgentService } from './minimal-catalog-agent.service';
import { MinimalCheckoutService } from './minimal-checkout.service';
import { MinimalOrderService } from './minimal-order.service';
import {
  MINIMAL_PAYMENT_ALREADY_PAID_REPLY,
  MinimalPaymentService,
  minimalHeldReportedPaymentReply,
  minimalReceiptInReviewReply,
  minimalReportedPaymentReply,
} from './minimal-payment.service';
import { MinimalShippingService } from './minimal-shipping.service';
import {
  BO_CROQUETAS,
  BO_ID,
  BO_ID_2,
  BO_NOW,
  BO_SENDER,
  reservedBackorder,
} from './minimal-backorder-checkout.fixtures';
import { offeredTools, unavailableTools } from './offered-tools.fixtures';
import {
  AGENT_PROMPT_CACHE_KEY,
  TOOL_NOT_AVAILABLE_NOW,
  TURN_CONTEXT_HEADER,
} from '../domain/prompt-cache';

/**
 * natural-language T3 (S1, S3): action tools for the model. Each tool calls
 * the SAME server service the deterministic route / button uses (same
 * validations, idempotency, confirmation step and copy); the reply is
 * server-owned (like getMyOrders / askTeam), so the model never invents an
 * outcome. Every it.each phrasing below is one the deterministic routes
 * MISS (asserted), so only the model path can serve it.
 */
const SENDER = BO_SENDER;
const CASHIER = '99999999-9999-4999-8999-999999999999';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const ADDRESS = '33333333-3333-4333-8333-333333333333';
const SALE = '55555555-5555-4555-8555-555555555555';
const KEY = '77777777-7777-4777-8777-777777777777';
const INBOUND_AT = '2026-11-20T15:00:00.000Z';
const EVENT = (messageId: string) => ({
  receivingPhoneNumberId: '123456789012345',
  senderId: SENDER,
  messageId,
});
const APPOINTMENT_CONTEXT =
  '\n\nCita abierta del cliente (datos del servidor): viernes 21 de noviembre a las 11:00 a. m.';
const LOCATION = {
  name: 'Sucursal Centro',
  address: {
    addressLine1: 'Av. Juárez 123',
    addressLine2: null,
    neighborhood: 'Centro',
    municipality: 'Cuauhtémoc',
    state: 'Ciudad de México',
    postalCode: '06000',
    formatted:
      'Av. Juárez 123, Centro, Cuauhtémoc, Ciudad de México, C.P. 06000.',
  },
  hours: {
    timeZone: 'America/Mexico_City',
    days: [],
    summary: 'Lunes a sábado: 09:00–18:00. Domingo: cerrado.',
  },
};
const PICKUP = { pickup: { checkoutKey: KEY, location: LOCATION } };
const HOLD = {
  saleId: SALE,
  folio: 'B-0042',
  paymentIntent: 'IN_STORE',
  holdUntil: '2026-11-21T00:30:00.000Z',
  reminderAt: '2026-11-20T21:30:00.000Z',
};

const waiting = (overrides: Partial<BackorderBot> = {}): BackorderBot =>
  reservedBackorder({
    status: 'WAITING',
    reservedAt: null,
    reservedUntil: null,
    finalPriceCents: null,
    estimatedAt: '2026-11-25T18:00:00.000Z',
    ...overrides,
  });

const step = (content: unknown[], finish = 'tool-calls') => ({
  content,
  finishReason: { unified: finish, raw: undefined },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  warnings: [],
});
const say = (text = 'Listo, ya quedó.') =>
  step([{ type: 'text', text }], 'stop');
const call = (toolName: string, input: object = {}) =>
  step([
    {
      type: 'tool-call',
      toolCallId: `c-${toolName}`,
      toolName,
      input: JSON.stringify(input),
    },
  ]);
/** The model claims the outcome itself after the tool: never sent. */
const INVENTED = 'Listo, ya quedó hecho.';

type Options = {
  backorders?: BackorderBot[];
  actions?: ConversationActionsPort | null;
  appointmentContext?: string;
  placed?: object | null;
  receiptInReview?: boolean;
  withBackorderServices?: boolean;
  withPayment?: boolean;
};

function setup(options: Options = {}) {
  const store = new InMemoryConversationStore();
  const api = {
    searchCatalog: jest.fn(() => Promise.resolve([])),
    getStock: jest.fn(),
    evaluateCart: jest.fn(
      (
        items: Array<{
          productId: string;
          quantity: number;
          unitPriceCents: number;
        }>,
      ) =>
        Promise.resolve({
          items: items.map((item) => ({
            productId: item.productId,
            variantId: null,
            quantity: item.quantity,
            unitPriceCents: item.unitPriceCents,
            originalPriceCents: item.unitPriceCents * item.quantity,
            finalPriceCents: item.unitPriceCents * item.quantity,
            discountAmountCents: 0,
            appliedPromotionTitle: null,
          })),
          promotionEvaluationStatus: 'fully_evaluated',
        }),
    ),
    getCustomerCheckoutContext: jest.fn(() =>
      Promise.resolve({
        status: 'unique',
        customer: { customerId: CUSTOMER, firstName: 'Ana', lastName: null },
        addresses: [
          {
            id: ADDRESS,
            version: '2026-10-01T00:00:00.000Z',
            label: 'Casa',
            street: 'Av. Juárez',
            exteriorNumber: '10',
            interiorNumber: null,
            zipCode: '06000',
            neighborhood: 'Centro',
            municipality: 'Cuauhtémoc',
            city: null,
            state: 'Ciudad de México',
            visualReferences: null,
            carrierPhone: null,
          },
        ],
        nextAfterAddressId: null,
      }),
    ),
    createCheckout: jest.fn(),
    getCheckoutStatus: jest.fn(() =>
      Promise.resolve({ status: 'not_observed', checkout: null }),
    ),
    getPaymentDetails: jest.fn(),
    getOrderHistory: jest.fn((): Promise<unknown> => Promise.resolve([])),
    setPayInStoreIntent: jest.fn(() => Promise.resolve(HOLD)),
    createSale: jest.fn(),
    upsertCustomer: jest.fn(),
  };
  const client = api as unknown as ChatbotApiClient;
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId'
        ? CASHIER
        : { model: 'm', maxSteps: 5, historyTurns: 12 },
  } as unknown as ConfigService;
  let steps: unknown[] = [];
  const seen: Array<{ system?: unknown; tools?: Record<string, unknown> }> = [];
  const outputs: Array<{ toolName: string; output: unknown }> = [];
  const generate: GenerateTextFn = async (input) => {
    seen.push(input);
    const script = steps;
    let index = 0;
    const result = await generateText({
      ...input,
      model: new MockLanguageModelV4({
        doGenerate: async () =>
          (script[index++] ?? say('fin')) as Awaited<
            ReturnType<MockLanguageModelV4['doGenerate']>
          >,
      }),
    });
    for (const s of result.steps)
      for (const r of s.toolResults)
        outputs.push({ toolName: r.toolName, output: r.output });
    return result;
  };
  const team = {
    askTeam: jest.fn(
      (): Promise<AskTeamOutcome> =>
        Promise.resolve({ kind: 'registered', requestId: 'r-1' }),
    ),
  };
  const cart = new MinimalCartService(client, store);
  const checkout = new MinimalCheckoutService(client, store);
  const shipping = new MinimalShippingService(
    store,
    cart,
    checkout,
    new FakeShippingQuoteClient(),
    { register: async () => undefined },
  );
  const order = new MinimalOrderService(
    client,
    store,
    cart,
    checkout,
    config,
    shipping,
  );
  const receipts = {
    hasReceiptInReview: jest.fn(() =>
      Promise.resolve(options.receiptInReview === true),
    ),
  };
  const payment = new MinimalPaymentService(client, store, team, receipts);
  const all = options.backorders ?? [];
  const backorders = {
    createBackorder: jest.fn(),
    getBackorder: jest.fn((id: string) => {
      const found = all.find((item) => item.id === id);
      return found === undefined
        ? Promise.reject(new Error('missing'))
        : Promise.resolve(found);
    }),
    listBackorders: jest.fn((query?: { status?: string }) =>
      Promise.resolve(
        all.filter(
          (item) =>
            query?.status === undefined ||
            query.status.split(',').includes(item.status),
        ),
      ),
    ),
    cancelBackorder: jest.fn((id: string) =>
      Promise.resolve({
        ...all.find((item) => item.id === id)!,
        status: 'CANCELLED' as const,
      }),
    ),
  } satisfies Record<keyof BackorderClient, jest.Mock>;
  const withBackorders = options.withBackorderServices !== false;
  const manage = withBackorders
    ? new MinimalBackorderManageService({ backorders, clock: () => BO_NOW })
    : undefined;
  const confirm = withBackorders
    ? new MinimalBackorderConfirmService({
        backorders,
        chatbotApi: client,
        clock: () => BO_NOW,
      })
    : undefined;
  const registry = new ConversationActionsRegistry();
  if (options.actions !== null && options.actions !== undefined)
    registry.register(options.actions);
  const appointments = {
    contextFor: jest.fn(() =>
      Promise.resolve(options.appointmentContext ?? ''),
    ),
  };
  const sessionStore = new InMemoryMinimalCatalogSessionStore();
  const agent = new MinimalCatalogAgentService(
    client,
    generate,
    new CostGuardService(100000),
    config,
    sessionStore,
    undefined,
    undefined,
    cart,
    checkout,
    order,
    shipping,
    undefined,
    undefined,
    team,
    options.withPayment === false ? undefined : payment,
    undefined,
    manage,
    confirm,
    undefined,
    appointments,
    undefined,
    registry,
  );
  const ready =
    options.placed === null || options.placed === undefined
      ? Promise.resolve()
      : store.create(SENDER, {
          lastMessageAt: new Date().toISOString(),
          data: {
            minimalCart: {
              items: [],
              idempotencyKey: '',
              placedSale: {
                saleId: SALE,
                folio: 'B-0042',
                totalCents: 3000,
                ...options.placed,
              },
            },
          },
        });
  const turn = async (
    text: string,
    script: unknown[] = [say('Modelo')],
    extra: { interactiveReplyId?: string } = {},
  ) => {
    await ready;
    steps = script;
    return agent.tryHandle({
      senderId: SENDER,
      text,
      inboundAt: INBOUND_AT,
      inboundEvent: EVENT('wamid.IN1'),
      ...extra,
    });
  };
  // llm-cost-caching S2(2): the tools the model can call (all declared).
  const toolsOf = (index = 0) => offeredTools(seen[index]);
  const systemOf = (index = 0) => {
    const value = seen[index]?.system;
    if (typeof value !== 'string') throw new Error('no system prompt');
    return value;
  };
  const toolOutputs = (name: string) =>
    outputs.filter((o) => o.toolName === name).map((o) => o.output);
  return {
    api,
    backorders,
    receipts,
    store,
    seen,
    turn,
    toolsOf,
    systemOf,
    toolOutputs,
  };
}

const reply = (decision: unknown) => (decision as { reply: string }).reply;
const interactive = (decision: unknown) =>
  (
    decision as {
      interactive?: {
        type: string;
        buttons?: Array<{ id: string; title: string }>;
        rows?: Array<{ id: string; title: string; description?: string }>;
        buttonText?: string;
      };
    }
  ).interactive;
/** The usted copy, or its tú form for a customer who writes in tú. */
const styled = (text: string): string[] => [
  text,
  applyCustomerStyle(text, { ...DEFAULT_CUSTOMER_STYLE, register: 'tu' }),
];
const messages = (decision: unknown): string[] => [
  ...((decision as { precedingReplies?: readonly string[] }).precedingReplies ??
    []),
  reply(decision),
];

/** A fake of the composition-root actions (talk to human, appointments). */
function fakeActions(over: Partial<ConversationActionsPort> = {}) {
  const talkToHuman = jest.fn(() =>
    Promise.resolve({ text: TALK_TO_HUMAN_IN_HOURS_REPLY }),
  );
  const labels = [
    { day: 'mañana', time: '9:00 a. m.' },
    { day: 'mañana', time: '9:30 a. m.' },
  ];
  const changeAppointment = jest.fn(() =>
    Promise.resolve({
      text: rescheduleOfferText(labels),
      list: slotList(labels),
    }),
  );
  const cancelLabel = { day: 'mañana', time: '11:00 a. m.' };
  const cancelAppointment = jest.fn(() =>
    Promise.resolve({
      text: cancelConfirmText(cancelLabel),
      buttons: cancelConfirmButtons('req-77'),
    }),
  );
  const port: ConversationActionsPort = {
    talkToHuman,
    changeAppointment,
    cancelAppointment,
    ...over,
  };
  return {
    port,
    talkToHuman,
    changeAppointment,
    cancelAppointment,
    labels,
    cancelLabel,
  };
}

describe('natural-language T3: action tools for the model', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: BO_NOW,
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'performance',
        'hrtime',
      ],
    });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // ------------------------------------------------------ backorder cancel
  describe('cancelMyBackorder', () => {
    const PHRASES = [
      'Oiga, lo de los peces que les encargué mejor ya no, gracias',
      'fíjate que siempre no voy a querer lo que me iban a apartar',
      'ya no me interesa lo que estaba esperando, me lo pueden quitar?',
      'buenas tardes, me arrepentí de lo que encargué, ya no lo ocupo',
      'hola, ya lo consegui en otro lado, ya no me lo guarden',
      'mejor dejalo asi, ya no quiero esperar a que llegue',
      'no pues ya no, quítenme de la lista de espera porfa',
      'disculpe, ¿se puede anular lo que pedí por encargo?',
    ];

    it('exists with the backorder manage service and asks the existing confirmation with buttons, never cancels directly; the model text is not sent', async () => {
      const bo = waiting();
      const h = setup({ backorders: [bo] });
      const decision = await h.turn(PHRASES[0], [
        call('cancelMyBackorder', { folio: null }),
        say(INVENTED),
      ]);
      expect(h.toolsOf()).toContain('cancelMyBackorder');
      expect(reply(decision)).toBe(backorderCancelQuestion(bo));
      expect(interactive(decision)?.buttons?.map((b) => b.id)).toEqual([
        `backorder_cancel:yes:${BO_ID}`,
        `backorder_cancel:no:${BO_ID}`,
      ]);
      expect(h.backorders.cancelBackorder).not.toHaveBeenCalled();
      // The confirmation step is the real one: a typed «sí» now cancels.
      const yes = await h.turn('sí');
      expect(h.backorders.cancelBackorder).toHaveBeenCalledWith(BO_ID);
      expect(reply(yes)).toBe(backorderCancelledReply(bo));
    });

    it('with several active backorders asks which (the same pick), and a named folio asks about that one', async () => {
      const first = waiting();
      const second = waiting({ id: BO_ID_2, folio: 'BO-000013' });
      const h = setup({ backorders: [first, second] });
      const pick = await h.turn(PHRASES[1], [
        call('cancelMyBackorder', { folio: null }),
        say(INVENTED),
      ]);
      expect(reply(pick)).toMatch(/¿Cuál (?:desea|quieres) cancelar\?/);
      expect(interactive(pick)?.buttons?.map((b) => b.id)).toEqual([
        `backorder_cancel:pick:${BO_ID}`,
        `backorder_cancel:pick:${BO_ID_2}`,
      ]);
      const named = await h.turn('el BO-000013 ya no lo quiero, gracias', [
        call('cancelMyBackorder', { folio: 'BO-000013' }),
        say(INVENTED),
      ]);
      expect(styled(backorderCancelQuestion(second))).toContain(reply(named));
      expect(h.backorders.cancelBackorder).not.toHaveBeenCalled();
    });

    it('with no active backorder the tool says so and the model answers (nothing claimed by the server)', async () => {
      const h = setup({ backorders: [] });
      const decision = await h.turn(PHRASES[2], [
        call('cancelMyBackorder', { folio: null }),
        say('No veo pedidos apartados a su nombre.'),
      ]);
      expect(reply(decision)).toBe('No veo pedidos apartados a su nombre.');
      expect(h.backorders.cancelBackorder).not.toHaveBeenCalled();
    });

    it('does not exist without the backorder services', async () => {
      const h = setup({ withBackorderServices: false });
      await h.turn('hola');
      expect(h.toolsOf()).not.toContain('cancelMyBackorder');
      expect(h.systemOf()).not.toContain(CANCEL_BACKORDER_RULE);
    });

    it.each(PHRASES)(
      'missed by the deterministic route, served by the model: %j',
      async (text) => {
        expect(classifyBackorderRequest(text)).toBeNull();
        const bo = waiting();
        const h = setup({ backorders: [bo] });
        const decision = await h.turn(text, [
          call('cancelMyBackorder', { folio: null }),
          say(INVENTED),
        ]);
        expect(h.seen).toHaveLength(1);
        expect(styled(backorderCancelQuestion(bo))).toContain(reply(decision));
        expect(h.backorders.cancelBackorder).not.toHaveBeenCalled();
      },
    );

    it('existing behavior: the explicit «cancela mi pedido apartado» is still asked by the deterministic route, without the model', async () => {
      const bo = waiting();
      const h = setup({ backorders: [bo] });
      const decision = await h.turn('cancela mi pedido apartado');
      expect(h.seen).toHaveLength(0);
      expect(reply(decision)).toBe(backorderCancelQuestion(bo));
    });
  });

  // ----------------------------------------------------- backorder confirm
  describe('confirmMyBackorder', () => {
    const PHRASES = [
      'Buenísimo, sí me lo quedo',
      'órale, sí lo sigo queriendo, ¿cómo le hago?',
      'ah va, entonces me quedo con las croquetas que me guardaron',
      'buenas, entonces sí, lo quiero todavía',
      'claro que sí lo quiero todavía, procedan',
      'va, me lo llevo, mándenme lo que me tienen guardado',
      'me interesa seguir con el que ya llegó',
      'perfecto, entonces adelante con lo que me guardaron',
    ];

    it('exists with the confirm service and follows the SAME path as the [Confirmar pedido] tap (cart line + T25 fulfilment question)', async () => {
      const tapped = setup({ backorders: [reservedBackorder()] });
      const byTap = await tapped.turn('Confirmo mi pedido apartado', [], {
        interactiveReplyId: `backorder_confirm:${BO_ID}`,
      });
      const h = setup({ backorders: [reservedBackorder()] });
      const decision = await h.turn(PHRASES[0], [
        call('confirmMyBackorder', { folio: null }),
        say(INVENTED),
      ]);
      expect(h.toolsOf()).toContain('confirmMyBackorder');
      expect(messages(decision)).toEqual(messages(byTap));
      expect(interactive(decision)?.buttons?.map((b) => b.title)).toEqual([
        'Envío a domicilio',
        'Recoger en tienda',
      ]);
      const slot = (await h.store.get(SENDER))?.data.minimalCart as {
        items: Array<{ productId: string }>;
      };
      expect(slot.items.map((item) => item.productId)).toEqual([BO_CROQUETAS]);
    });

    // natural-language T6 (S7): a wish that points at the arrived backorder
    // («ya llegó…») is now the deterministic confirm route (no model run),
    // with the SAME result as the tool.
    it.each([
      'Qué bueno que ya llegó, sí me lo quedo',
      'buenas, ya vi que llegó lo mío, lo quiero',
    ])(
      'T6: %j now confirms without the model (same path as the tap)',
      async (text) => {
        const h = setup({ backorders: [reservedBackorder()] });
        const decision = await h.turn(text, [say(INVENTED)]);
        expect(h.seen).toHaveLength(0);
        expect(reply(decision)).toBe(
          '¿Se lo enviamos a su dirección o prefiere recogerlo en tienda?',
        );
      },
    );

    it('T6: with a WAITING backorder those words are not a confirmation (no cart write)', async () => {
      const h = setup({ backorders: [waiting()] });
      await h.turn('Qué bueno que ya llegó, sí me lo quedo', [say('Modelo')]);
      expect((await h.store.get(SENDER))?.data.minimalCart).toBeUndefined();
    });

    it('a WAITING backorder is not confirmable: the tool says so (no cart write)', async () => {
      const h = setup({ backorders: [waiting()] });
      const decision = await h.turn(PHRASES[1], [
        call('confirmMyBackorder', { folio: null }),
        say('Todavía no llega; le aviso en cuanto llegue.'),
      ]);
      expect(reply(decision)).toBe(
        'Todavía no llega; le aviso en cuanto llegue.',
      );
      expect((await h.store.get(SENDER))?.data.minimalCart).toBeUndefined();
    });

    it('does not exist without the backorder services', async () => {
      const h = setup({ withBackorderServices: false });
      await h.turn('hola');
      expect(h.toolsOf()).not.toContain('confirmMyBackorder');
      expect(h.systemOf()).not.toContain(CONFIRM_BACKORDER_RULE);
    });

    it.each(PHRASES)(
      'missed by the deterministic route, served by the model: %j',
      async (text) => {
        expect(isBackorderConfirmText(text)).toBe(false);
        expect(classifyBackorderRequest(text)).toBeNull();
        const h = setup({ backorders: [reservedBackorder()] });
        const decision = await h.turn(text, [
          call('confirmMyBackorder', { folio: null }),
          say(INVENTED),
        ]);
        expect(h.seen).toHaveLength(1);
        expect(reply(decision)).toBe(
          '¿Se lo enviamos a su dirección o prefiere recogerlo en tienda?',
        );
      },
    );
  });

  // ---------------------------------------------------------- talk to human
  describe('talkToHuman', () => {
    const PHRASES = [
      'Ya me cansé de escribirle a una máquina, ¿hay alguien ahí que me ayude?',
      'oiga, ¿me puede contestar alguien de carne y hueso?',
      'prefiero que me marque alguien de la tienda para explicarle',
      'no le entiendo, ¿hay forma de que me atienda alguien de ustedes?',
      'esto es muy complicado por aquí, quiero que alguien me llame',
      'Buenas tardes, ¿con quién puedo ver un problema con mi pedido?',
      'necesito que una persona revise mi caso, el bot no me entiende',
      'ey, pásale mi mensaje a alguien del equipo para que me escriba',
    ];

    it('exists when the actions are wired, delegates to the deterministic talk-to-human path and sends its copy', async () => {
      const a = fakeActions();
      const h = setup({ actions: a.port });
      const decision = await h.turn(PHRASES[0], [
        call('talkToHuman'),
        say(INVENTED),
      ]);
      expect(h.toolsOf()).toContain('talkToHuman');
      expect(a.talkToHuman).toHaveBeenCalledWith({
        senderId: SENDER,
        text: PHRASES[0],
        inboundAt: INBOUND_AT,
        triggerWaMessageId: 'wamid.IN1',
      });
      expect(reply(decision)).toBe(TALK_TO_HUMAN_IN_HOURS_REPLY);
    });

    it('out of hours with slots: the policy slot list is sent as a WhatsApp list', async () => {
      const labels = [{ day: 'mañana', time: '9:00 a. m.' }];
      const a = fakeActions({
        talkToHuman: jest.fn(() =>
          Promise.resolve({ text: 'Elija un horario', list: slotList(labels) }),
        ),
      });
      const h = setup({ actions: a.port });
      const decision = await h.turn(PHRASES[1], [
        call('talkToHuman'),
        say(INVENTED),
      ]);
      expect(reply(decision)).toBe('Elija un horario');
      expect(interactive(decision)).toMatchObject({
        type: 'list',
        rows: [{ id: 'slot_pick:1' }],
      });
    });

    it('a create that promised nothing (null) leaves the model reply, never a claim from the server', async () => {
      const a = fakeActions({
        talkToHuman: jest.fn(() => Promise.resolve(null)),
      });
      const h = setup({ actions: a.port });
      const decision = await h.turn(PHRASES[2], [
        call('talkToHuman'),
        say('No pude registrar su solicitud ahorita; ¿lo intento de nuevo?'),
      ]);
      expect(reply(decision)).toBe(
        'No pude registrar su solicitud ahorita; ¿lo intento de nuevo?',
      );
    });

    it('does not exist without the actions (nothing registered) or without the talk-to-human hook', async () => {
      const unwired = setup({ actions: null });
      await unwired.turn('hola');
      expect(unwired.toolsOf()).not.toContain('talkToHuman');
      expect(unwired.systemOf()).not.toContain(TALK_TO_HUMAN_RULE);
      const partial = setup({ actions: {} });
      await partial.turn('hola');
      expect(partial.toolsOf()).not.toContain('talkToHuman');
    });

    it.each(PHRASES)(
      'missed by the deterministic route, served by the model: %j',
      async (text) => {
        expect(isTalkToHumanRequest(text)).toBe(false);
        const a = fakeActions();
        const h = setup({ actions: a.port });
        const decision = await h.turn(text, [
          call('talkToHuman'),
          say(INVENTED),
        ]);
        expect(h.seen).toHaveLength(1);
        expect(a.talkToHuman).toHaveBeenCalledTimes(1);
        expect(reply(decision)).toBe(TALK_TO_HUMAN_IN_HOURS_REPLY);
      },
    );
  });

  // ------------------------------------------------------------ appointment
  describe('changeAppointment / cancelAppointment', () => {
    const CHANGE = [
      'Oiga, lo de mañana a las 11 ¿lo podemos mover para la tarde?',
      'se me atravesó algo, ¿me reprograma lo de la llamada?',
      'no voy a estar a esa hora, ¿hay otro horario?',
      '¿se puede recorrer lo del viernes a otra hora?',
      'surgió un pendiente, ¿lo vemos otro día?',
      'ando en el trabajo a esa hora, cámbiamelo si se puede',
      'oye y si mejor lo dejamos para el lunes?',
      'a esa hora tengo junta, ¿me la pasan más tarde?',
    ];
    const CANCEL = [
      'ya no va a ser necesaria la llamada, gracias',
      'ya resolví lo que necesitaba, quítenme lo de mañana',
      'ya no ocupo que me marquen, muchas gracias',
      'anúlenme lo que agendé por favor',
      'ya me ayudaron por otro lado, ya no hace falta que me escriban mañana',
      'ya no quiero la llamada que quedamos',
      'desagéndame por favor, ya no la necesito',
      'quítame lo del viernes, ya no va',
    ];

    it('changeAppointment exists with an open appointment, delegates to the scheduling policy and sends its slot list', async () => {
      const a = fakeActions();
      const h = setup({
        actions: a.port,
        appointmentContext: APPOINTMENT_CONTEXT,
      });
      const decision = await h.turn(CHANGE[0], [
        call('changeAppointment'),
        say(INVENTED),
      ]);
      expect(h.toolsOf()).toEqual(
        expect.arrayContaining(['changeAppointment', 'cancelAppointment']),
      );
      expect(a.changeAppointment).toHaveBeenCalledWith({
        senderId: SENDER,
        text: CHANGE[0],
        inboundAt: INBOUND_AT,
        messageId: 'wamid.IN1',
      });
      expect(reply(decision)).toBe(rescheduleOfferText(a.labels));
      expect(interactive(decision)).toMatchObject({
        type: 'list',
        buttonText: slotList(a.labels).buttonText,
        rows: slotList(a.labels).rows.map((row) => ({ id: row.id })),
      });
    });

    it('cancelAppointment asks the policy confirmation with its buttons (never cancels by itself)', async () => {
      const a = fakeActions();
      const h = setup({
        actions: a.port,
        appointmentContext: APPOINTMENT_CONTEXT,
      });
      const decision = await h.turn(CANCEL[0], [
        call('cancelAppointment'),
        say(INVENTED),
      ]);
      expect(a.cancelAppointment).toHaveBeenCalledTimes(1);
      expect(reply(decision)).toBe(cancelConfirmText(a.cancelLabel));
      expect(interactive(decision)?.buttons?.map((b) => b.id)).toEqual(
        cancelConfirmButtons('req-77').buttons.map((b) => b.id),
      );
    });

    it('nothing approved to say (null): the model reply stands, nothing claimed', async () => {
      const a = fakeActions({
        changeAppointment: jest.fn(() => Promise.resolve(null)),
      });
      const h = setup({
        actions: a.port,
        appointmentContext: APPOINTMENT_CONTEXT,
      });
      const decision = await h.turn(CHANGE[1], [
        call('changeAppointment'),
        say('Ahorita no pude ver otros horarios.'),
      ]);
      expect(reply(decision)).toBe('Ahorita no pude ver otros horarios.');
    });

    it('do not exist without an open appointment or without the hooks', async () => {
      const a = fakeActions();
      const noAppointment = setup({ actions: a.port });
      await noAppointment.turn('hola');
      expect(noAppointment.toolsOf()).not.toContain('changeAppointment');
      expect(noAppointment.toolsOf()).not.toContain('cancelAppointment');
      expect(noAppointment.systemOf()).not.toContain(CHANGE_APPOINTMENT_RULE);
      const noHooks = setup({
        actions: { talkToHuman: a.talkToHuman },
        appointmentContext: APPOINTMENT_CONTEXT,
      });
      await noHooks.turn('hola');
      expect(noHooks.toolsOf()).not.toContain('changeAppointment');
      expect(noHooks.systemOf()).not.toContain(CANCEL_APPOINTMENT_RULE);
    });

    it.each(CHANGE)(
      'change missed by the deterministic route, served by the model: %j',
      async (text) => {
        expect(parseAppointmentIntent(text)).toBeNull();
        expect(isLooseAppointmentQuestion(text)).toBe(false);
        const a = fakeActions();
        const h = setup({
          actions: a.port,
          appointmentContext: APPOINTMENT_CONTEXT,
        });
        const decision = await h.turn(text, [
          call('changeAppointment'),
          say(INVENTED),
        ]);
        expect(h.seen).toHaveLength(1);
        expect(styled(rescheduleOfferText(a.labels))).toContain(
          reply(decision),
        );
      },
    );

    it.each(CANCEL)(
      'cancel missed by the deterministic route, served by the model: %j',
      async (text) => {
        expect(parseAppointmentIntent(text)).toBeNull();
        expect(isLooseAppointmentQuestion(text)).toBe(false);
        const a = fakeActions();
        const h = setup({
          actions: a.port,
          appointmentContext: APPOINTMENT_CONTEXT,
        });
        const decision = await h.turn(text, [
          call('cancelAppointment'),
          say(INVENTED),
        ]);
        expect(h.seen).toHaveLength(1);
        expect(styled(cancelConfirmText(a.cancelLabel))).toContain(
          reply(decision),
        );
      },
    );
  });

  // ----------------------------------------------------------- pay in store
  describe('choosePayInStore', () => {
    const PHRASES = [
      'mejor le pago cuando pase por él',
      'lo liquido allá en la sucursal, ¿va?',
      'prefiero darles el dinero en mano cuando vaya',
      'ahí le pago en efectivo al recogerlo',
      'no tengo para transferir, ¿puedo pagar cuando lo recoja?',
      'llego y les pago directo en caja',
      'oiga, ¿y si se lo pago al ir por mi pedido?',
      'lo pago personalmente en el local mañana',
    ];

    it('exists for an unpaid pickup order and follows the SAME path as the [Pagar en tienda] button', async () => {
      const tapped = setup({ placed: PICKUP });
      const byTap = await tapped.turn('Pagar en tienda', [], {
        interactiveReplyId: `pay:in_store:${SALE}`,
      });
      const h = setup({ placed: PICKUP });
      const decision = await h.turn(PHRASES[0], [
        call('choosePayInStore'),
        say(INVENTED),
      ]);
      expect(h.toolsOf()).toContain('choosePayInStore');
      expect(h.api.setPayInStoreIntent).toHaveBeenCalledWith(SALE);
      expect(reply(decision)).toBe(reply(byTap));
      expect(reply(decision)).toContain('B-0042');
    });

    it('a receipt in review keeps priority (no PATCH, the in-review text)', async () => {
      const h = setup({ placed: PICKUP, receiptInReview: true });
      const decision = await h.turn(PHRASES[1], [
        call('choosePayInStore'),
        say(INVENTED),
      ]);
      expect(h.api.setPayInStoreIntent).not.toHaveBeenCalled();
      expect(reply(decision)).toBe(minimalReceiptInReviewReply('B-0042'));
    });

    it('an unreadable payment offer fails closed: no tool, the turn still runs', async () => {
      const h = setup({ placed: PICKUP });
      jest
        .spyOn(MinimalPaymentService.prototype, 'offeredMethods')
        .mockRejectedValue(new Error('store down'));
      const decision = await h.turn('hola', [say('Hola, ¿en qué le ayudo?')]);
      expect(h.toolsOf()).not.toContain('choosePayInStore');
      expect(reply(decision)).toBe('Hola, ¿en qué le ayudo?');
    });

    it('does not exist for a delivery order, a paid order or without a placed order', async () => {
      for (const placed of [{}, { ...PICKUP, paid: true }, null]) {
        const h = setup({ placed });
        await h.turn('hola');
        expect(h.toolsOf()).not.toContain('choosePayInStore');
        expect(h.systemOf()).not.toContain(PAY_IN_STORE_RULE);
      }
    });

    it.each(PHRASES)(
      'missed by the deterministic route, served by the model: %j',
      async (text) => {
        expect(
          matchPaymentMethod(text, paymentMethodsFor({ payInStore: true })),
        ).toBeNull();
        const h = setup({ placed: PICKUP });
        const decision = await h.turn(text, [
          call('choosePayInStore'),
          say(INVENTED),
        ]);
        expect(h.seen).toHaveLength(1);
        expect(h.api.setPayInStoreIntent).toHaveBeenCalledTimes(1);
        expect(reply(decision)).toContain('B-0042');
        expect(reply(decision)).not.toBe(INVENTED);
      },
    );
  });

  // ------------------------------------------------------------- ya pagué
  describe('reportPayment', () => {
    const PHRASES = [
      'ya quedó la transferencia',
      'listo, ya les deposité',
      'ya hice el pago hace rato',
      'ya les mandé el dinero, ¿les llegó?',
      'ya está pagado, lo hice por la app del banco',
      'oiga ya transferí lo del pedido',
      'acabo de pagar, chequen porfa',
      'ya pagué jeje',
    ];

    it('unpaid with no receipt: asks for the receipt image the way the payment step does', async () => {
      const h = setup({ placed: {} });
      const decision = await h.turn(PHRASES[0], [
        call('reportPayment'),
        say(INVENTED),
      ]);
      expect(h.toolsOf()).toContain('reportPayment');
      expect(reply(decision)).toBe(minimalReportedPaymentReply('B-0042'));
      expect(reply(decision)).toContain('envíe aquí la foto de su comprobante');
    });

    it('a receipt in review: the in-review text', async () => {
      const h = setup({ placed: {}, receiptInReview: true });
      const decision = await h.turn(PHRASES[1], [
        call('reportPayment'),
        say(INVENTED),
      ]);
      expect(reply(decision)).toBe(minimalReceiptInReviewReply('B-0042'));
    });

    it('a paid order: «Su pedido ya está pagado.»', async () => {
      const h = setup({ placed: { paid: true } });
      const decision = await h.turn(PHRASES[2], [
        call('reportPayment'),
        say(INVENTED),
      ]);
      expect(reply(decision)).toBe(MINIMAL_PAYMENT_ALREADY_PAID_REPLY);
    });

    it('an order held to pay in store: the store copy plus the receipt option', async () => {
      const h = setup({
        placed: { pickup: { ...PICKUP.pickup, held: true } },
      });
      const decision = await h.turn(PHRASES[3], [
        call('reportPayment'),
        say(INVENTED),
      ]);
      expect(reply(decision)).toBe(minimalHeldReportedPaymentReply('B-0042'));
    });

    it('a tú customer gets the same facts in tú', async () => {
      const h = setup({ placed: {} });
      const decision = await h.turn('oye ya te pagué, revisa porfa', [
        call('reportPayment'),
        say(INVENTED),
      ]);
      expect(reply(decision)).toBe(
        'Gracias. Para confirmar tu pago del pedido B-0042, envía aquí la foto de tu comprobante de transferencia.',
      );
    });

    it('does not exist without a placed order or without the payment service', async () => {
      const none = setup({ placed: null });
      await none.turn('hola');
      expect(none.toolsOf()).not.toContain('reportPayment');
      expect(none.systemOf()).not.toContain(REPORT_PAYMENT_RULE);
      const noPayment = setup({ placed: {}, withPayment: false });
      await noPayment.turn('hola');
      expect(noPayment.toolsOf()).not.toContain('reportPayment');
    });

    it.each(PHRASES)('served by the model from state: %j', async (text) => {
      const h = setup({ placed: {} });
      const decision = await h.turn(text, [
        call('reportPayment'),
        say(INVENTED),
      ]);
      expect(h.seen).toHaveLength(1);
      expect(reply(decision)).toBe(minimalReportedPaymentReply('B-0042'));
    });
  });

  // ---------------------------------------------------------- prompt rules
  describe('prompt rules', () => {
    it('every wired tool brings its rule plus the never-claim rule', async () => {
      const a = fakeActions();
      const h = setup({
        backorders: [waiting()],
        actions: a.port,
        appointmentContext: APPOINTMENT_CONTEXT,
        placed: PICKUP,
      });
      await h.turn('hola');
      const system = h.systemOf();
      for (const rule of [
        ACTION_TOOLS_RULE,
        CANCEL_BACKORDER_RULE,
        CONFIRM_BACKORDER_RULE,
        TALK_TO_HUMAN_RULE,
        CHANGE_APPOINTMENT_RULE,
        CANCEL_APPOINTMENT_RULE,
        PAY_IN_STORE_RULE,
        REPORT_PAYMENT_RULE,
      ])
        expect(system).toContain(rule);
    });

    it('the never-claim rule forbids stating an action without the tool result', () => {
      expect(ACTION_TOOLS_RULE).toMatch(/nunca diga que .*sin el resultado/i);
    });

    it('the cancel rules say the application asks the confirmation', () => {
      expect(CANCEL_BACKORDER_RULE).toMatch(/confirm/i);
      expect(CANCEL_APPOINTMENT_RULE).toMatch(/confirm/i);
    });

    it('without any action tool there is no action rule at all', async () => {
      const h = setup({ withBackorderServices: false, withPayment: false });
      await h.turn('hola');
      expect(h.systemOf()).not.toContain(ACTION_TOOLS_RULE);
    });

    it('one action per turn: a second action tool call is refused', async () => {
      const a = fakeActions();
      const h = setup({ actions: a.port, placed: {} });
      const decision = await h.turn('ya pagué y quiero hablar con alguien', [
        step([
          {
            type: 'tool-call',
            toolCallId: 'c1',
            toolName: 'reportPayment',
            input: '{}',
          },
          {
            type: 'tool-call',
            toolCallId: 'c2',
            toolName: 'talkToHuman',
            input: '{}',
          },
        ]),
        say(INVENTED),
      ]);
      expect(reply(decision)).toBe(minimalReportedPaymentReply('B-0042'));
      expect(a.talkToHuman).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------- T6 (S7) server-side guards
  describe('T6: server-side guards of the effectful tools', () => {
    it('the checkout prompt treats a cart closing as a purchase (not getMyOrders) and says the cart is kept', async () => {
      const h = setup({});
      await h.turn('hola');
      const system = h.systemOf();
      expect(system).toContain(
        'es querer comprar: llame lookupCheckoutCustomer, no getMyOrders',
      );
      expect(system).toContain(
        'El carrito se queda guardado en esta conversación',
      );
    });

    it('«pago alla»: reportPayment is refused (not a payment made) WITHOUT consuming the action, so choosePayInStore still runs', async () => {
      const h = setup({ placed: PICKUP });
      const decision = await h.turn('pago alla', [
        call('reportPayment'),
        call('choosePayInStore'),
        say(INVENTED),
      ]);
      expect(h.api.setPayInStoreIntent).toHaveBeenCalledTimes(1);
      expect(reply(decision)).toContain('B-0042');
      expect(reply(decision)).not.toBe(minimalReportedPaymentReply('B-0042'));
    });

    it.each(['voy a pagar mañana', 'En la tarde te transfiero'])(
      '%j: reportPayment refused, the model answers',
      async (text) => {
        const h = setup({ placed: {} });
        const decision = await h.turn(text, [
          call('reportPayment'),
          say('Claro, aquí espero su comprobante cuando pague.'),
        ]);
        expect(reply(decision)).toBe(
          'Claro, aquí espero su comprobante cuando pague.',
        );
      },
    );

    it('«¿cuánto tiempo me guardan el pedido si lo pago en tienda?»: no hold; the policy with the payment buttons', async () => {
      const h = setup({ placed: PICKUP });
      const decision = await h.turn(
        '¿Cuánto tiempo me guardan el pedido si lo pago en tienda?',
        [call('choosePayInStore'), say(INVENTED)],
      );
      expect(h.api.setPayInStoreIntent).not.toHaveBeenCalled();
      expect(reply(decision)).toContain(PAY_IN_STORE_POLICY_LEAD);
      expect(interactive(decision)?.buttons?.map((b) => b.id)).toContain(
        `pay:in_store:${SALE}`,
      );
      // The buttons stay bound to the sale: a typed «en tienda» now holds it.
      const chosen = await h.turn('en tienda');
      expect(h.api.setPayInStoreIntent).toHaveBeenCalledTimes(1);
      expect(reply(chosen)).toContain('B-0042');
    });

    it('«mi esposo quiere hablar con su veterinario antes de comprar»: no handoff, the model answers', async () => {
      const a = fakeActions();
      const h = setup({ actions: a.port });
      const decision = await h.turn(
        'mi esposo quiere hablar con su veterinario antes de comprar',
        [call('talkToHuman'), say('Claro, aquí estoy cuando lo decidan.')],
      );
      expect(a.talkToHuman).not.toHaveBeenCalled();
      expect(reply(decision)).toBe('Claro, aquí estoy cuando lo decidan.');
    });

    // llm-cost-caching T3 (S3): live eval 2026-12-10 (gpt-4.1-mini).
    it.each([
      ['Oiga, ¿ya les llegó mi pago?', { receiptInReview: true }, 'review'],
      ['ya vieron mi comprobante?', { receiptInReview: true }, 'review'],
      ['¿Cómo va la revisión de mi pago?', { receiptInReview: true }, 'review'],
      ['¿Quedó registrado mi pago?', { placed: { paid: true } }, 'paid'],
      ['¿Ya aparece mi pago?', {}, 'ask'],
    ] as const)(
      '%j: a payment-state question runs reportPayment (the real state, never «not paid yet»)',
      async (text, extra, kind) => {
        const h = setup({ placed: {}, ...extra });
        const decision = await h.turn(text, [
          call('reportPayment'),
          say('Aún no hemos recibido su comprobante.'),
        ]);
        expect(reply(decision)).toBe(
          kind === 'review'
            ? minimalReceiptInReviewReply('B-0042')
            : kind === 'paid'
              ? MINIMAL_PAYMENT_ALREADY_PAID_REPLY
              : minimalReportedPaymentReply('B-0042'),
        );
      },
    );

    it('a refused action tells the model to answer the message, never «esa función aún no está disponible»', async () => {
      const a = fakeActions();
      const h = setup({ actions: a.port });
      await h.turn(
        'mi hija quiere hablar con su veterinario antes de cambiarle el alimento',
        [call('talkToHuman'), say('Claro.')],
      );
      expect(a.talkToHuman).not.toHaveBeenCalled();
      const [output] = h.toolOutputs('talkToHuman') as Array<{
        guarded?: boolean;
        instruction?: string;
      }>;
      expect(output.guarded).toBe(true);
      expect(output.instruction).toMatch(/responda/i);
      expect(output.instruction).toContain(
        'esa función aún no está disponible',
      );
      expect(output.instruction).toMatch(/nunca/i);
    });

    it('«mejor lo pago por transferencia y paso por él»: choosePayInStore refused without consuming the action (no hold, no «¿cómo desea pagar?» again)', async () => {
      const h = setup({ placed: PICKUP });
      const decision = await h.turn(
        'mejor lo pago por transferencia y paso por él',
        [call('choosePayInStore'), say('Claro, le paso los datos.')],
      );
      expect(h.api.setPayInStoreIntent).not.toHaveBeenCalled();
      const [output] = h.toolOutputs('choosePayInStore') as Array<{
        guarded?: boolean;
        error?: string;
      }>;
      expect(output.guarded).toBe(true);
      expect(output.error).toContain('getPaymentDetails');
      expect(reply(decision)).not.toContain(PAY_IN_STORE_POLICY_LEAD);
    });

    // llm-cost-caching T4 (S3): the policy states how long the order is
    // held when the backend's live hold is known (the deadline is set per
    // sale by the backend: before the hold there is no duration to state).
    describe('T4: the policy states the hold deadline when it is known', () => {
      // Future: a past deadline is never stated.
      const EXPIRES = '2099-11-21T18:00:00.000Z';
      const QUESTION =
        '¿Cuánto tiempo me guardan el pedido si lo pago en tienda?';
      const liveHold = (hold: unknown) => ({
        status: 'succeeded',
        checkout: null,
        hold,
      });

      it('a held order: «apartado hasta el …» from the live hold, with the buttons', async () => {
        const h = setup({
          placed: { pickup: { ...PICKUP.pickup, held: true } },
        });
        h.api.getCheckoutStatus.mockImplementation(() =>
          Promise.resolve(
            liveHold({
              paymentIntent: 'IN_STORE',
              expiresAt: EXPIRES,
              reminderAt: null,
              stage: 0,
              version: 1,
            }) as never,
          ),
        );
        const decision = await h.turn(QUESTION, [
          call('choosePayInStore'),
          say(INVENTED),
        ]);
        expect(h.api.setPayInStoreIntent).not.toHaveBeenCalled();
        expect(h.api.getCheckoutStatus).toHaveBeenCalledWith(KEY);
        expect(reply(decision)).toContain(
          payInStoreHeldPolicyLead(payInStoreDateTime(EXPIRES)),
        );
        expect(reply(decision)).not.toContain(PAY_IN_STORE_POLICY_LEAD);
        expect(interactive(decision)?.buttons?.map((b) => b.id)).toContain(
          `pay:in_store:${SALE}`,
        );
      });

      it.each([
        ['not held yet (no live read)', {}, null],
        ['held, the read fails', { held: true }, 'reject'],
        ['held, no hold in the status', { held: true }, null],
        [
          'held, an expired hold (stage 2)',
          { held: true },
          {
            paymentIntent: 'IN_STORE',
            expiresAt: EXPIRES,
            reminderAt: null,
            stage: 2,
            version: 3,
          },
        ],
        [
          'held, no deadline',
          { held: true },
          {
            paymentIntent: 'IN_STORE',
            expiresAt: null,
            reminderAt: null,
            stage: 0,
            version: 1,
          },
        ],
      ])('%s: today’s policy copy', async (_label, extra, hold) => {
        const h = setup({ placed: { pickup: { ...PICKUP.pickup, ...extra } } });
        h.api.getCheckoutStatus.mockImplementation(() =>
          hold === 'reject'
            ? Promise.reject(new Error('down'))
            : Promise.resolve(liveHold(hold) as never),
        );
        const decision = await h.turn(QUESTION, [
          call('choosePayInStore'),
          say(INVENTED),
        ]);
        expect(reply(decision)).toContain(PAY_IN_STORE_POLICY_LEAD);
        if (!('held' in extra))
          expect(h.api.getCheckoutStatus).not.toHaveBeenCalled();
      });
    });

    it('«¿Puedo pagar con transferencia y recoger en tienda?» keeps the policy answer with the buttons', async () => {
      const h = setup({ placed: PICKUP });
      const decision = await h.turn(
        '¿Puedo pagar con transferencia y recoger en tienda?',
        [call('choosePayInStore'), say(INVENTED)],
      );
      expect(h.api.setPayInStoreIntent).not.toHaveBeenCalled();
      expect(reply(decision)).toContain(PAY_IN_STORE_POLICY_LEAD);
    });

    it('an invented folio is dropped: with two backorders the customer is asked which', async () => {
      const first = waiting();
      const second = waiting({ id: BO_ID_2, folio: 'BO-000013' });
      const h = setup({ backorders: [first, second] });
      const decision = await h.turn(
        'Oiga, lo de los peces que les encargué mejor ya no, gracias',
        [call('cancelMyBackorder', { folio: 'BO-000013' }), say(INVENTED)],
      );
      expect(reply(decision)).toMatch(/¿Cuál (?:desea|quieres) cancelar\?/);
      expect(h.backorders.cancelBackorder).not.toHaveBeenCalled();
    });

    it.each([
      '¿si cancelo lo que aparté me cobran algo?',
      'Anulen la factura, no la necesito',
    ])('%j: cancelMyBackorder refused, the model answers', async (text) => {
      const h = setup({ backorders: [waiting()] });
      const decision = await h.turn(text, [
        call('cancelMyBackorder', { folio: null }),
        say('No tiene costo cancelar.'),
      ]);
      expect(reply(decision)).toBe('No tiene costo cancelar.');
    });

    it('«no, no lo cancelen» with a RESERVED backorder: confirmMyBackorder refused (no cart line)', async () => {
      const h = setup({ backorders: [reservedBackorder()] });
      await h.turn('no, no lo cancelen', [
        call('confirmMyBackorder', { folio: null }),
        say('Entendido, lo dejamos como está.'),
      ]);
      expect((await h.store.get(SENDER))?.data.minimalCart).toBeUndefined();
    });
  });
});

/**
 * llm-cost-caching S2 (T1): the request prefix OpenAI caches (tools, then
 * the system prompt) is byte-identical whatever the customer's state; only
 * the final turn-context block and the callable subset change.
 */
describe('llm-cost-caching S2: stable prompt prefix across customer states', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: BO_NOW,
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'performance',
        'hrtime',
      ],
    });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const TEXT = 'oigan, ¿qué croquetas manejan para perro adulto?';
  type Seen = { system?: unknown; tools?: Record<string, unknown> };
  const states = (): Array<[string, Options]> => [
    ['nothing open', { actions: fakeActions().port }],
    [
      'open appointment',
      { actions: fakeActions().port, appointmentContext: APPOINTMENT_CONTEXT },
    ],
    ['placed unpaid order', { actions: fakeActions().port, placed: {} }],
    [
      'waiting backorder',
      { actions: fakeActions().port, backorders: [waiting()] },
    ],
    [
      'reserved backorder',
      { actions: fakeActions().port, backorders: [reservedBackorder()] },
    ],
  ];
  const firstCall = async (options: Options): Promise<Seen> => {
    const h = setup(options);
    await h.turn(TEXT, [say('Tenemos varias.')]);
    expect(h.seen).toHaveLength(1);
    return h.seen[0];
  };
  const systemText = (seen: Seen): string => {
    if (typeof seen.system !== 'string') throw new Error('no system prompt');
    return seen.system;
  };
  const staticPrefix = (seen: Seen): string => {
    const system = systemText(seen);
    const at = system.indexOf(TURN_CONTEXT_HEADER);
    expect(at).toBeGreaterThan(0);
    return system.slice(0, at);
  };
  /** What the provider receives for each tool, in order. */
  const declared = async (seen: Seen) =>
    Promise.all(
      Object.entries(seen.tools ?? {}).map(async ([name, definition]) => {
        const t = definition as Tool;
        return {
          name,
          description: t.description,
          strict: t.strict,
          schema: await asSchema(t.inputSchema).jsonSchema,
        };
      }),
    );

  it('the static system prefix and the declared tools (names, order, descriptions, schemas) are byte-identical across states', async () => {
    const seen: Seen[] = [];
    for (const [, options] of states()) seen.push(await firstCall(options));
    const prefixes = seen.map(staticPrefix);
    for (const prefix of prefixes) expect(prefix).toBe(prefixes[0]);
    const tools = await Promise.all(seen.map(declared));
    for (const shape of tools)
      expect(JSON.stringify(shape)).toBe(JSON.stringify(tools[0]));
    // Every state-gated action of this harness is declared every time.
    expect(tools[0].map((t) => t.name)).toEqual(
      expect.arrayContaining([
        'getPaymentDetails',
        'confirmMyBackorder',
        'changeAppointment',
        'cancelAppointment',
        'choosePayInStore',
        'reportPayment',
      ]),
    );
    // What changes: the callable subset and the turn context.
    expect(offeredTools(seen[0])).not.toContain('changeAppointment');
    expect(offeredTools(seen[1])).toContain('changeAppointment');
    expect(offeredTools(seen[0])).not.toContain('reportPayment');
    expect(offeredTools(seen[2])).toContain('reportPayment');
    expect(systemText(seen[1]).slice(prefixes[1].length)).toContain(
      APPOINTMENT_CONTEXT,
    );
    expect(prefixes[0]).not.toContain(APPOINTMENT_CONTEXT);
    for (const s of seen)
      expect(
        (s as { providerOptions?: { openai?: { promptCacheKey?: string } } })
          .providerOptions?.openai?.promptCacheKey,
      ).toBe(AGENT_PROMPT_CACHE_KEY);
    // The style directive (per customer) is the last datum.
    expect(systemText(seen[0])).toMatch(/Estilo del cliente: [^\n]*$/);
  });

  it('a tool that does not apply is declared but not callable, named in the turn context, and refused server-side without running', async () => {
    const actions = fakeActions();
    const h = setup({ actions: actions.port });
    await h.turn(TEXT, [say('Tenemos varias.')]);
    const seen = h.seen[0];
    expect(unavailableTools(seen)).toEqual(
      expect.arrayContaining(['changeAppointment', 'cancelAppointment']),
    );
    expect(systemText(seen)).toMatch(
      /Herramientas no disponibles en este turno[^\n]*changeAppointment/,
    );
    // The model cannot call it (allowed_tools); a call anyway is refused.
    const change = seen.tools!.changeAppointment as Tool;
    await expect(
      change.execute!({}, {
        toolCallId: 'c1',
        messages: [],
        context: {},
      } as never),
    ).resolves.toEqual({
      ok: false,
      error: TOOL_NOT_AVAILABLE_NOW,
      guarded: true,
    });
    expect(actions.changeAppointment).not.toHaveBeenCalled();
  });
});
