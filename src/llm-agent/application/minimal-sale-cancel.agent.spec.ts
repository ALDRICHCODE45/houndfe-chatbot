import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { AxiosHeaders } from 'axios';
import { of } from 'rxjs';
import { generateText } from 'ai';
import {
  BACKORDER_CONFIRM_QUESTION,
  backorderConfirmButtons,
} from '../../backorders/domain/backorder-notices';
import { TranscriptRecorder } from '../../conversation-transcript/application/transcript-recorder';
import { InMemoryTranscriptStore } from '../../conversation-transcript/infrastructure/in-memory-transcript.store';
import { MetaWhatsappSender } from '../../whatsapp/infrastructure/meta-whatsapp.sender';
import { MinimalBackorderConfirmService } from './minimal-backorder-confirm.service';
import { MockLanguageModelV4 } from 'ai/test';
import type {
  BackorderBot,
  BackorderClient,
} from '../../backorders/domain/backorder';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import { CustomerProfileService } from '../../customer-profile/application/customer-profile.service';
import { InMemoryCustomerProfileStore } from '../../customer-profile/infrastructure/in-memory-customer-profile.store';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import type { AskTeamOutcome } from '../../human-requests/application/human-request-create.service';
import type { CustomerState } from '../domain/customer-state';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import { CostGuardService } from './cost-guard.service';
import { MinimalBackorderManageService } from './minimal-backorder-manage.service';
import { MinimalCartService } from './minimal-cart.service';
import { MinimalCatalogAgentService } from './minimal-catalog-agent.service';
import { MinimalPaymentService } from './minimal-payment.service';
import {
  MinimalSaleCancelService,
  lastOutboundFirst,
  newestOutboundId,
} from './minimal-sale-cancel.service';
import { InMemoryLastOutboundRegistry } from '../../whatsapp/infrastructure/in-memory-last-outbound.registry';
import { Logger } from '@nestjs/common';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import { offeredTools } from './offered-tools.fixtures';
import { CANCEL_ORDER_RULE } from '../domain/sale-cancel-copy';

/**
 * natural-language T19b (S23) through the real customer turn: with
 * CHATBOT_API_CANCEL_V2 on, «cancela mi pedido A-…» / the cancelMyOrder tool
 * ask «¿Cancelo su pedido *A-…* ($X)?» with buttons and only the yes POSTs
 * the cancel; the placed sale is forgotten. With the flag off nothing of it
 * exists (no tool, no route): today's behaviour. Backorder cancel unchanged.
 */
const SENDER = '5215550001111';
const SALE = '55555555-5555-4555-8555-555555555555';
const BACKORDER_ID = '8c1d0000-1111-4222-8333-444455556666';
const PRODUCT = '11111111-1111-4111-8111-111111111111';

const placedOrder = (
  patch: Partial<OrderHistoryResponse> = {},
): OrderHistoryResponse => ({
  saleId: SALE,
  folio: 'A-202612-000046',
  confirmedAt: '2026-12-10T17:00:00.000Z',
  channel: 'ONLINE',
  deliveryStatus: 'PENDING',
  paymentStatus: 'CREDIT',
  totalCents: 45900,
  paidCents: 0,
  debtCents: 45900,
  items: [
    {
      productId: PRODUCT,
      variantId: null,
      productName: 'Croquetas Adulto Pollo 4 kg (sim)',
      variantName: null,
      quantity: 1,
      unitPriceCents: 45900,
    },
  ],
  payments: [],
  shippingAddress: null,
  paymentState: 'PENDING',
  cancellable: true,
  cancelBlockReason: null,
  pendingCancellation: null,
  ...patch,
});

const backorder = (): BackorderBot => ({
  id: BACKORDER_ID,
  folio: 'BO-000012',
  status: 'WAITING',
  productId: PRODUCT,
  productName: 'Croquetas Adulto 18 kg',
  variantId: null,
  variantName: null,
  quantity: 2,
  referencePriceCents: 114900,
  currentPriceCents: null,
  finalPriceCents: null,
  scheduledAt: '2026-12-01T12:00:00.000Z',
  estimatedAt: '2026-12-27T15:00:00.000Z',
  estimatedArrivalDays: 7,
  reservedAt: null,
  reservedUntil: null,
  reminderAt: null,
  queuePosition: 1,
  saleId: null,
  cancelledByKind: null,
  cancelReason: null,
  branchName: 'Centro',
  customerFirstName: 'Rosa',
});

const step = (content: unknown[], finish = 'tool-calls') => ({
  content,
  finishReason: { unified: finish, raw: undefined },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  warnings: [],
});
const call = (name: string, input: unknown = {}) =>
  step([
    {
      type: 'tool-call',
      toolCallId: `${name}-${Math.random()}`,
      toolName: name,
      input: JSON.stringify(input),
    },
  ]);
const say = (text = 'Listo.') => step([{ type: 'text', text }], 'stop');

function setup(
  options: {
    flag?: boolean;
    history?: OrderHistoryResponse[];
    backorders?: BackorderBot[];
    /** T19c: the forget-data route (S4a) is on. */
    profiles?: boolean;
    /** T19d: the RESERVED backorder confirm route is on. */
    backorderConfirm?: boolean;
    /** T19e hardening: the in-process last-outbound registry. `wired`: the
     *  sender writes it and the check reads it first; `empty`: the check
     *  reads an empty one (a restart) and falls back to the transcript. */
    registry?: 'wired' | 'empty';
    /** T19i: the by-phone store credit balance (`absent`: older backend). */
    balance?: number | 'absent' | 'error';
  } = {},
) {
  const store = new InMemoryConversationStore();
  // T19d: the real sender records every accepted send in the transcript
  // (the record the typed yes is checked against).
  const transcript = new InMemoryTranscriptStore();
  let wamids = 0;
  const http = new HttpService();
  jest.spyOn(http, 'post').mockImplementation(() => {
    wamids += 1;
    return of({
      data: { messages: [{ id: `wamid.out${wamids}` }] },
      status: 200,
      statusText: '',
      headers: {},
      config: { headers: new AxiosHeaders() },
    });
  });
  const registry = new InMemoryLastOutboundRegistry();
  const sender = new MetaWhatsappSender(
    http,
    new ConfigService({
      meta: {
        accessToken: 't',
        phoneNumberId: '1',
        graphApiBaseUrl: 'https://graph.facebook.com/v23.0',
      },
    }),
    new TranscriptRecorder(transcript),
    ...(options.registry === 'wired' ? [registry] : []),
  );
  const lastOutboundId = jest.fn(
    options.registry === undefined
      ? newestOutboundId(transcript)
      : lastOutboundFirst(registry, newestOutboundId(transcript)),
  );
  const history = options.history ?? [placedOrder()];
  const api = {
    searchCatalog: jest.fn(() => Promise.resolve([])),
    // T19i: the store credit balance (by phone).
    getCustomerByPhone: jest.fn(() =>
      options.balance === 'error'
        ? Promise.reject(new ChatbotApiError('x', 503, {}, null))
        : Promise.resolve({
            found: true,
            customer: {
              customerId: 'c1',
              firstName: 'Rosa',
              lastName: null,
              phoneCountryCode: '52',
              phone: '5550001111',
              preferredPaymentMethod: null,
              address: null,
              ...(options.balance === 'absent'
                ? {}
                : { storeCreditBalanceCents: options.balance ?? 0 }),
            },
          }),
    ),
    getOrderHistory: jest.fn(() => Promise.resolve(history)),
    cancelSale: jest.fn(() =>
      Promise.resolve({
        outcome: 'CANCELED',
        saleId: SALE,
        folio: 'A-202612-000046',
        status: 'CANCELED',
        canceledAt: '2026-12-10T18:00:05.000Z',
        canceledVia: 'BOT',
        refundedCents: 0,
        restockedItems: [],
        refund: null,
      }),
    ),
    getCheckoutStatus: jest.fn(() =>
      Promise.resolve({ status: 'not_observed', checkout: null }),
    ),
    // T19e: withdraw an open cancel request (CUSTOMER_WITHDREW).
    cancelHumanRequest: jest.fn(() =>
      Promise.resolve({
        kind: 'ok',
        response: {
          id: 'req-1',
          status: 'CANCELLED',
          reason: 'CUSTOMER_WITHDREW',
          cancelledAt: '2026-12-10T18:01:00.000Z',
        },
      }),
    ),
  };
  const client = api as unknown as ChatbotApiClient;
  const config = {
    get: (key: string) =>
      key === 'CHATBOT_API_CANCEL_V2'
        ? (options.flag ?? true)
        : key === 'chatbotApi.cashierUserId'
          ? 'cashier'
          : { model: 'm', maxSteps: 5, historyTurns: 12 },
  } as unknown as ConfigService;
  let steps: unknown[] = [];
  const seen: Array<{ tools?: Record<string, unknown>; system?: unknown }> = [];
  const generate: GenerateTextFn = async (input) => {
    seen.push(input);
    const script = steps;
    let index = 0;
    return generateText({
      ...input,
      model: new MockLanguageModelV4({
        doGenerate: async () =>
          script[index++] as Awaited<
            ReturnType<MockLanguageModelV4['doGenerate']>
          >,
      }),
    });
  };
  const team = {
    askTeam: jest.fn<Promise<AskTeamOutcome>, [unknown]>(() =>
      Promise.resolve({ kind: 'registered', requestId: 'r-1' }),
    ),
  };
  const cart = new MinimalCartService(client, store);
  const payment = new MinimalPaymentService(client, store, team);
  const backorders = {
    createBackorder: jest.fn(),
    getBackorder: jest.fn(),
    listBackorders: jest.fn().mockResolvedValue(options.backorders ?? []),
    cancelBackorder: jest.fn().mockResolvedValue(backorder()),
  } satisfies Record<keyof BackorderClient, jest.Mock>;
  const manage = new MinimalBackorderManageService({ backorders });
  const customerState = {
    read: jest.fn(
      (): Promise<CustomerState> =>
        Promise.resolve({
          readAt: new Date('2026-12-10T18:00:00.000Z'),
          backorders: options.backorders ?? [],
          orders: history,
          restockRequests: [],
        }),
    ),
  };
  const saleCancel = new MinimalSaleCancelService({
    api: client,
    cashierUserId: 'cashier',
    team: async (input) => (await team.askTeam(input)).kind !== 'failed',
    lastOutboundId,
  });
  const backorderConfirm =
    options.backorderConfirm === true
      ? new MinimalBackorderConfirmService({
          backorders,
          chatbotApi: {
            getCustomerCheckoutContext: jest.fn(() =>
              Promise.reject(new Error('not needed')),
            ),
          },
        })
      : undefined;
  const confirmHandle =
    backorderConfirm === undefined
      ? undefined
      : jest.spyOn(backorderConfirm, 'handle');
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
    undefined,
    undefined,
    undefined,
    options.profiles === true
      ? new CustomerProfileService(
          new InMemoryCustomerProfileStore(),
          () => new Date('2026-12-10T18:00:00.000Z'),
        )
      : undefined,
    undefined,
    team,
    payment,
    undefined,
    manage,
    backorderConfirm,
    undefined,
    undefined,
    customerState,
    undefined,
    saleCancel,
  );
  let inbound = 0;
  /** Like the dispatcher: the inbound is recorded, the turn runs, its reply
   *  goes out through the sender, then `onSent(ids)`. */
  const turn = async (
    text: string,
    script: unknown[] = [say('Inventado')],
    interactiveReplyId?: string,
  ) => {
    steps = script;
    inbound += 1;
    await transcript.append({
      senderId: SENDER,
      waMessageId: `wamid.in${inbound}`,
      direction: 'IN',
      author: 'CUSTOMER',
      type: interactiveReplyId === undefined ? 'text' : 'interactive',
      text,
      observedAt: new Date(),
    });
    const decision = await agent.tryHandle({
      senderId: SENDER,
      text,
      inboundAt: '2026-12-10T18:00:00.000Z',
      ...(interactiveReplyId === undefined ? {} : { interactiveReplyId }),
    });
    if (decision.kind === 'handled' && decision.silent !== true) {
      let ids: string[];
      if (decision.interactive !== undefined) {
        const { prompt, textFallback, ...controls } = decision.interactive;
        void textFallback;
        ids = (
          await sender.sendInteractive({
            to: SENDER,
            body: decision.reply,
            interactive: controls,
            ...(prompt === undefined ? {} : { shortBody: prompt }),
          })
        ).providerMessageIds;
      } else {
        ids = [
          (await sender.sendText({ to: SENDER, text: decision.reply }))
            .providerMessageId,
        ];
      }
      decision.onSent?.(ids);
    }
    return decision;
  };
  const seedPlacedSale = () =>
    store.create(SENDER, {
      lastMessageAt: new Date().toISOString(),
      data: {
        minimalCart: {
          items: [],
          idempotencyKey: '',
          placedSale: {
            saleId: SALE,
            folio: 'A-202612-000046',
            totalCents: 45900,
          },
        },
      },
    });
  return {
    agent,
    api,
    store,
    team,
    seen,
    turn,
    payment,
    backorders,
    seedPlacedSale,
    sender,
    transcript,
    lastOutboundId,
    confirmHandle,
    sessionStore,
  };
}

const reply = (decision: unknown) => (decision as { reply: string }).reply;
const buttons = (decision: unknown) =>
  (
    decision as {
      interactive?: { buttons?: Array<{ id: string; title: string }> };
    }
  ).interactive?.buttons ?? [];
const QUESTION = '¿Cancelo su pedido *A-202612-000046* ($459.00)?';

describe('cancel a placed order through the customer turn (T19b)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('flag on: «cancela mi pedido A-…» asks (no model, no cancel); the tap cancels and forgets the placed sale', async () => {
    const h = setup();
    await h.seedPlacedSale();
    const asked = await h.turn('cancela mi pedido A-202612-000046');
    expect(reply(asked)).toBe(QUESTION);
    expect(buttons(asked).map((b) => b.title)).toEqual(['Sí, cancelar', 'No']);
    expect(h.seen).toHaveLength(0);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
    const yes = buttons(asked)[0].id;
    const done = await h.turn('SÍ', [say('Inventado')], yes);
    expect(reply(done)).toBe('Listo, cancelé su pedido *A-202612-000046*.');
    expect(h.api.cancelSale).toHaveBeenCalledTimes(1);
    expect(h.api.cancelSale).toHaveBeenCalledWith(
      SALE,
      expect.objectContaining({
        reason: 'CUSTOMER_REQUEST',
        customer: { phoneCountryCode: '52', phone: '5550001111' },
      }),
    );
    await expect(h.payment.placedSale(SENDER)).resolves.toBeNull();
  });

  it('flag on: a typed «sí» answers the live question; tú customer gets the tú pair', async () => {
    const h = setup();
    expect(reply(await h.turn('oye, cancela mi pedido porfa'))).toBe(
      '¿Cancelo tu pedido *A-202612-000046* ($459.00)?',
    );
    expect(reply(await h.turn('sí'))).toBe(
      'Listo, cancelé tu pedido *A-202612-000046*.',
    );
  });

  it('flag on: «¿si cancelo mi pedido me cobran algo?» never asks or cancels (model answers; the tool guard refuses)', async () => {
    const h = setup();
    const decision = await h.turn('¿si cancelo mi pedido me cobran algo?', [
      call('cancelMyOrder', { folio: null }),
      say('Si no lo ha pagado, no se le cobra nada.'),
    ]);
    expect(reply(decision)).toContain('no se le cobra nada');
    expect(h.api.cancelSale).not.toHaveBeenCalled();
    expect(reply(decision)).not.toContain('¿Cancelo');
  });

  it('flag on: the model’s cancelMyOrder asks the same question (rule + tool offered)', async () => {
    const h = setup();
    const decision = await h.turn(
      'Buenas, me equivoqué, ya no lo voy a querer, mejor anúlenlo',
      [call('cancelMyOrder', { folio: null }), say('Inventado')],
    );
    expect(reply(decision)).toBe(QUESTION);
    expect(offeredTools(h.seen[0])).toContain('cancelMyOrder');
    expect(String(h.seen[0].system)).toContain('cancelMyOrder:');
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('flag on: a shipped order is explained and goes to the team, never asked', async () => {
    const h = setup({
      history: [
        placedOrder({
          deliveryStatus: 'SHIPPED',
          cancellable: false,
          cancelBlockReason: 'SHIPPED',
        }),
      ],
    });
    const decision = await h.turn('cancela mi pedido A-202612-000046');
    expect(reply(decision)).toContain('ya va en camino');
    expect(reply(decision)).toContain('Ya pasé su caso al equipo');
    expect(h.team.askTeam).toHaveBeenCalledTimes(1);
    expect(buttons(decision)).toEqual([]);
  });

  it('flag on: generic «ya no quiero el pedido» with an active backorder is not the deterministic sale route', async () => {
    const h = setup({ backorders: [backorder()] });
    await h.turn('ya no quiero el pedido', [say('¿Cuál de sus pedidos?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
    expect(h.seen).toHaveLength(1);
  });

  it('flag on: backorder wording keeps the backorder cancel flow (unchanged)', async () => {
    const h = setup({ backorders: [backorder()] });
    const decision = await h.turn('cancela el BO-000012');
    expect(reply(decision)).toBe(
      '¿Cancelo su pedido BO-000012 de 2 × Croquetas Adulto 18 kg?',
    );
    expect(buttons(decision)[0].id).toBe(
      `backorder_cancel:yes:${BACKORDER_ID}`,
    );
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('flag off: no cancelMyOrder tool, no deterministic route; a stale sale_cancel tap cancels nothing', async () => {
    const h = setup({ flag: false });
    await h.turn('cancela mi pedido A-202612-000046', [say('Inventado')]);
    expect(h.seen).toHaveLength(1);
    expect(offeredTools(h.seen[0])).not.toContain('cancelMyOrder');
    expect(String(h.seen[0].system)).not.toContain('cancelMyOrder');
    await h.turn('SÍ', [say('Inventado')], `sale_cancel:yes:${SALE}:abcdef12`);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
    expect(h.api.getOrderHistory).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ cancel: true }),
    );
  });
});

describe('the cancel question never outlives the turn that asked it (T19c B1)', () => {
  afterEach(() => jest.restoreAllMocks());

  const ask = async (h: ReturnType<typeof setup>) => {
    expect(reply(await h.turn('cancela mi pedido A-202612-000046'))).toBe(
      QUESTION,
    );
  };

  it('question → a tap of another flow’s button (answered later) → «sí» never cancels', async () => {
    const h = setup();
    await ask(h);
    await h.turn('Pagar', [say('Inventado')], `order_pay:${SALE}`);
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question → a tap answered by an earlier route (cart) → «sí» never cancels', async () => {
    const h = setup();
    await ask(h);
    await h.turn('No', [say('Inventado')], 'cart_clear:no');
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question → the forget-data route answers → «sí» never cancels (nor deletes)', async () => {
    const h = setup({ profiles: true });
    await ask(h);
    const forget = await h.turn('borra mis datos');
    expect(reply(forget)).toContain('¿Seguro que quiere que borre');
    expect(reply(await h.turn('no'))).toContain('no borré nada');
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question → the cart route answers («vacía mi carrito», already empty) → «sí» never cancels', async () => {
    const h = setup();
    await ask(h);
    const before = h.seen.length;
    await h.turn('vacía mi carrito');
    expect(h.seen).toHaveLength(before);
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question → the model answers another question → «sí» never cancels', async () => {
    const h = setup();
    await ask(h);
    await h.turn('¿y a qué hora abren mañana?', [say('Abrimos a las 9.')]);
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question → a 📍 location pin → «sí» never cancels', async () => {
    const h = setup();
    await ask(h);
    await h.agent.answerLocationPin({
      senderId: SENDER,
      latitude: 19.4,
      longitude: -99.1,
    });
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question → «sí» still cancels exactly once', async () => {
    const h = setup();
    await ask(h);
    expect(reply(await h.turn('sí'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).toHaveBeenCalledTimes(1);
  });

  it('a redelivered [Sí, cancelar] tap replays the same key (the second POST replays)', async () => {
    const h = setup();
    const asked = await h.turn('cancela mi pedido A-202612-000046');
    const yes = buttons(asked)[0].id;
    await h.turn('SÍ', [say('Inventado')], yes);
    await h.turn('SÍ', [say('Inventado')], yes);
    const keys = (h.api.cancelSale.mock.calls as unknown[][]).map(
      (call) => (call[1] as { idempotencyKey: string }).idempotencyKey,
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });
});

describe('cancelMyOrder is offered only with something to cancel (T19b)', () => {
  it('flag on, no placed order and an empty history: not callable, no rule', async () => {
    const h = setup({ history: [] });
    await h.turn('hola, ¿qué croquetas tienen?', [say('Tenemos varias.')]);
    expect(offeredTools(h.seen[0])).not.toContain('cancelMyOrder');
    // llm-cost-caching S2(2): declared on every turn (stable prefix), named
    // as unavailable in the turn context, without its action rule.
    expect(h.seen[0].tools).toHaveProperty('cancelMyOrder');
    const system = String(h.seen[0].system);
    expect(system).not.toContain(CANCEL_ORDER_RULE);
    expect(system).toMatch(
      /Herramientas no disponibles en este turno[^\n]*cancelMyOrder/,
    );
  });
});

/**
 * natural-language T19d (S23, re-verify B2): messages the customer gets
 * WITHOUT a customer turn (feed notices that ask their own question,
 * assistant notices, dispatcher replies) must spend «¿Cancelo su pedido
 * *A-…*?». A typed yes answers it only while it is still the last message
 * the bot sent (the transcript the real sender writes on every accepted
 * send); a tap stays bound by sale + attempt.
 */
describe('a typed yes cancels only while the question is the last outbound (T19d B2)', () => {
  afterEach(() => jest.restoreAllMocks());

  const reservedBackorder = (): BackorderBot => ({
    ...backorder(),
    status: 'RESERVED',
    reservedAt: '2026-12-10T12:00:00.000Z',
    reservedUntil: '2099-12-12T23:59:00.000Z',
    finalPriceCents: 114900,
    currentPriceCents: 114900,
  });

  const ask = async (h: ReturnType<typeof setup>) => {
    expect(reply(await h.turn('cancela mi pedido A-202612-000046'))).toBe(
      QUESTION,
    );
  };

  it('question → backorder arrival notice («¿Lo confirmamos?») sent → «sí» never cancels and reaches the backorder confirm route', async () => {
    const h = setup({
      backorders: [reservedBackorder()],
      backorderConfirm: true,
    });
    await ask(h);
    // The feed delivery sends the notice through the sender port (no turn).
    await h.sender.sendInteractive({
      to: SENDER,
      body: 'Llegó su pedido BO-000012: 2 × Croquetas Adulto 18 kg. Se lo guardamos hasta el 12 de diciembre.',
      interactive: {
        type: 'buttons',
        buttons: backorderConfirmButtons(BACKORDER_ID),
      },
      shortBody: BACKORDER_CONFIRM_QUESTION,
    });
    await h.turn('sí', [say('¿Confirmo su pedido BO-000012?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
    expect(h.confirmHandle).toHaveBeenCalledWith(
      expect.objectContaining({ senderId: SENDER, text: 'sí' }),
    );
  });

  it('question → an assistant notice (recordAssistantNotice: staff cancel, handoff farewell, payment resume) → «sí» never cancels', async () => {
    const h = setup();
    await ask(h);
    h.agent.recordAssistantNotice(
      SENDER,
      'El equipo de la tienda canceló su pedido *A-202612-000047*. ¿Le ayudo con algo más?',
    );
    await h.turn('sí', [say('¿En qué le ayudo?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question → a dispatcher talk-to-human reply (sent outside the turn) → «sí» never cancels', async () => {
    const h = setup();
    await ask(h);
    await h.sender.sendText({
      to: SENDER,
      text: 'Con gusto, ya le pedí a una persona del equipo que le atienda. ¿Le ayudo con algo más mientras?',
    });
    await h.turn('sí', [say('¿En qué le ayudo?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question → a dispatcher scheduling reply → «sí» never cancels', async () => {
    const h = setup();
    await ask(h);
    await h.sender.sendText({
      to: SENDER,
      text: '¿Le queda bien mañana a las 10:00?',
    });
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question → a template notice (window closed) → «sí» never cancels', async () => {
    const h = setup();
    await ask(h);
    await h.sender.sendTemplate({
      to: SENDER,
      templateName: 'backorder_reserved',
      languageCode: 'es_MX',
      bodyParameters: ['Rosa'],
      origin: 'TEMPLATE',
    });
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('the transcript cannot be read → «sí» never cancels (fail closed)', async () => {
    const h = setup();
    await ask(h);
    h.lastOutboundId.mockRejectedValueOnce(new Error('db down'));
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question still the last outbound → «sí» cancels exactly once', async () => {
    const h = setup();
    await ask(h);
    expect(reply(await h.turn('sí'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).toHaveBeenCalledTimes(1);
  });

  it('question → another outbound → the [Sí, cancelar] tap still cancels', async () => {
    const h = setup();
    const asked = await h.turn('cancela mi pedido A-202612-000046');
    const yes = buttons(asked)[0].id;
    await h.sender.sendText({ to: SENDER, text: '¿Seguimos con su pedido?' });
    expect(reply(await h.turn('SÍ', [say('Inventado')], yes))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    expect(h.api.cancelSale).toHaveBeenCalledTimes(1);
  });
});

describe('cancel phase 2 through the customer turn (T19e)', () => {
  afterEach(() => jest.restoreAllMocks());

  const inReview = (): OrderHistoryResponse =>
    placedOrder({
      paidCents: 45900,
      debtCents: 0,
      paymentState: 'PAID',
      cancellable: false,
      cancelBlockReason: 'CANCEL_PENDING_APPROVAL',
      pendingCancellation: {
        requestId: 'req-1',
        folio: 'S-000241',
        requestedAt: '2026-12-10T18:00:05.000Z',
      },
    });

  it('flag on: yes → 202 → «quedó en revisión (folio S-…)» + the expected net; the placed sale is kept', async () => {
    const h = setup({
      history: [
        placedOrder({ paidCents: 45900, debtCents: 0, paymentState: 'PAID' }),
      ],
    });
    await h.seedPlacedSale();
    h.api.cancelSale.mockResolvedValueOnce({
      outcome: 'PENDING_APPROVAL',
      saleId: SALE,
      folio: 'A-202612-000046',
      requestId: 'req-1',
      requestFolio: 'S-000241',
      requestedAt: '2026-12-10T18:00:05.000Z',
      refundPreview: {
        paidCents: 45900,
        expectedDeductions: [],
        expectedNetCents: 45900,
        destination: null,
      },
    } as never);
    expect(reply(await h.turn('cancela mi pedido A-202612-000046'))).toBe(
      '¿Cancelo su pedido *A-202612-000046* ($459.00)? Le reembolsamos hasta $459.00.',
    );
    expect(reply(await h.turn('sí'))).toBe(
      'Su solicitud de cancelación del pedido *A-202612-000046* quedó en revisión con el equipo (folio S-000241); le aviso por aquí. Si la aprueban, le reembolsamos $459.00.',
    );
    await expect(h.payment.placedSale(SENDER)).resolves.not.toBeNull();
  });

  it('flag on: «cancela mi pedido» while one is in review → «ya está en revisión», no question, no POST', async () => {
    const h = setup({ history: [inReview()] });
    const decision = await h.turn('cancela mi pedido A-202612-000046');
    expect(reply(decision)).toBe(
      'Su solicitud de cancelación del pedido *A-202612-000046* ya está en revisión con el equipo; le aviso por aquí.',
    );
    expect(buttons(decision)).toEqual([]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('flag on: «ya no quiero cancelarlo» withdraws the request (no model)', async () => {
    const h = setup({ history: [inReview()] });
    const decision = await h.turn(
      'ya no quiero cancelarlo, mejor sí lo quiero',
    );
    expect(reply(decision)).toBe(
      'Listo, retiré su solicitud; su pedido *A-202612-000046* sigue en curso.',
    );
    expect(h.api.cancelHumanRequest).toHaveBeenCalledWith(
      'req-1',
      expect.objectContaining({ reason: 'CUSTOMER_WITHDREW' }),
      expect.any(String),
    );
    expect(h.seen).toHaveLength(0);
  });

  it('flag on: «déjalo así» with nothing in review is not a withdraw (routes on as before)', async () => {
    const h = setup();
    await h.turn('déjalo así', [say('Perfecto.')]);
    expect(h.api.cancelHumanRequest).not.toHaveBeenCalled();
    expect(h.seen).toHaveLength(1);
  });

  it('flag on: the model sees the cancellation in review and can withdraw it (withdrawMyCancelRequest)', async () => {
    const h = setup({ history: [inReview()] });
    const decision = await h.turn(
      'oigan, mi esposo dice que siempre sí nos quedamos el pedido',
      [call('withdrawMyCancelRequest', { folio: null }), say('Inventado')],
    );
    expect(String(h.seen[0].system)).toContain(
      'cancelación solicitada, en revisión con el equipo (solicitud S-000241)',
    );
    expect(offeredTools(h.seen[0])).toContain('withdrawMyCancelRequest');
    expect(reply(decision)).toBe(
      'Listo, retiré su solicitud; su pedido *A-202612-000046* sigue en curso.',
    );
  });

  it('flag on: no cancellation in review → no withdraw tool', async () => {
    const h = setup();
    await h.turn('¿cómo va mi pedido?', [say('Bien.')]);
    expect(offeredTools(h.seen[0])).not.toContain('withdrawMyCancelRequest');
  });

  it('flag off: «ya no quiero cancelarlo» never calls the requests cancel route; no withdraw tool', async () => {
    const h = setup({ flag: false, history: [inReview()] });
    await h.turn('ya no quiero cancelarlo', [say('Entendido.')]);
    expect(h.api.cancelHumanRequest).not.toHaveBeenCalled();
    expect(offeredTools(h.seen[0])).not.toContain('withdrawMyCancelRequest');
  });

  it('an open cancel question is spent by a feed notice recorded in the session (recordAssistantNotice)', async () => {
    const h = setup();
    expect(reply(await h.turn('cancela mi pedido A-202612-000046'))).toBe(
      QUESTION,
    );
    h.agent.recordAssistantNotice(
      SENDER,
      'El equipo no aprobó la cancelación de su pedido *A-202612-000047*: ya salió. Su pedido sigue en curso.',
    );
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });
});

describe('last outbound: in-process registry first, transcript after a restart (T19e hardening)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('question → a notice whose transcript write fails → «sí» never cancels', async () => {
    const h = setup({ registry: 'wired' });
    expect(reply(await h.turn('cancela mi pedido A-202612-000046'))).toBe(
      QUESTION,
    );
    const append = jest
      .spyOn(h.transcript, 'append')
      .mockRejectedValueOnce(new Error('db down'));
    await h.sender.sendText({
      to: SENDER,
      text: 'Llegó su pedido BO-000012. ¿Lo confirmamos?',
    });
    expect(append).toHaveBeenCalled();
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question still the last outbound with the registry wired → «sí» cancels once', async () => {
    const h = setup({ registry: 'wired' });
    await h.turn('cancela mi pedido A-202612-000046');
    expect(reply(await h.turn('sí'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    expect(h.api.cancelSale).toHaveBeenCalledTimes(1);
  });

  it('empty registry (restart) → the transcript decides: the question is newest → «sí» cancels', async () => {
    const h = setup({ registry: 'empty' });
    await h.turn('cancela mi pedido A-202612-000046');
    expect(reply(await h.turn('sí'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
  });

  it('empty registry (restart) → the transcript decides: a newer recorded notice → «sí» never cancels', async () => {
    const h = setup({ registry: 'empty' });
    await h.turn('cancela mi pedido A-202612-000046');
    await h.sender.sendText({ to: SENDER, text: '¿Seguimos con su pedido?' });
    await h.turn('sí', [say('¿Sí qué?')]);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });
});

describe('withdrawMyCancelRequest guard (T19e)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('a clear cancel request is never withdrawn by the model tool', async () => {
    const h = setup({
      backorders: [backorder()],
      history: [
        placedOrder({
          paidCents: 45900,
          debtCents: 0,
          paymentState: 'PAID',
          cancellable: false,
          cancelBlockReason: 'CANCEL_PENDING_APPROVAL',
          pendingCancellation: {
            requestId: 'req-1',
            folio: 'S-000241',
            requestedAt: null,
          },
        }),
      ],
    });
    // Generic wording with an active backorder skips the deterministic
    // sale route, so the model (and the tool guard) sees it.
    await h.turn('ya no quiero el pedido, cancélenlo', [
      call('withdrawMyCancelRequest', { folio: null }),
      say('Ya está en revisión.'),
    ]);
    expect(h.seen).toHaveLength(1);
    expect(h.api.cancelHumanRequest).not.toHaveBeenCalled();
  });
});

describe('refund account through the customer turn (T19f)', () => {
  /** Synthetic CLABE (bank 012, zeros + 1234) with a valid check digit. */
  const CLABE = '012180000000001234';
  let logs: string[];
  beforeEach(() => {
    logs = [];
    const capture = (...args: unknown[]) => {
      logs.push(args.map((a) => String(a)).join(' '));
    };
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const)
      jest.spyOn(Logger.prototype, level).mockImplementation(capture);
  });
  afterEach(() => jest.restoreAllMocks());

  const PAID = {
    paidCents: 45900,
    debtCents: 0,
    paymentState: 'PAID' as const,
  };
  async function toAccountQuestion(options: { flag?: boolean } = {}) {
    const h = setup({ history: [placedOrder(PAID)], ...options });
    h.api.cancelSale.mockImplementationOnce(() =>
      Promise.reject(
        new ChatbotApiError(
          'x',
          422,
          { error: 'REFUND_DESTINATION_REQUIRED' },
          'REFUND_DESTINATION_REQUIRED',
        ),
      ),
    );
    const asked = await h.turn('cancela mi pedido A-202612-000046');
    // T19i: «¿Cómo prefiere su reembolso de $X?» → [Transferencia].
    const choice = await h.turn('SÍ', [say('Inventado')], buttons(asked)[0].id);
    const accountAsk = await h.turn(
      'Transferencia',
      [say('Inventado')],
      buttons(choice)[0].id,
    );
    return { h, accountAsk };
  }

  const everythingOf = (h: ReturnType<typeof setup>): string =>
    JSON.stringify({
      model: h.seen,
      session: h.sessionStore.read(SENDER),
      logs,
    });

  it('paid: yes → account question; CLABE + holder → masked read-back; the tap cancels with BANK_TRANSFER; the CLABE never reaches the model, the session or a log', async () => {
    const { h, accountAsk } = await toAccountQuestion();
    expect(reply(accountAsk)).toBe(
      'Para el reembolso necesito una cuenta: mándeme la CLABE (18 dígitos) y el nombre del titular.',
    );
    const readBack = await h.turn(
      `mi clabe es ${CLABE} a nombre de Juan Pérez`,
    );
    expect(reply(readBack)).toBe(
      'La cuenta para su reembolso es la CLABE con terminación 1234, a nombre de Juan Pérez. ¿Es correcta?',
    );
    expect(buttons(readBack).map((b) => b.title)).toEqual([
      'Sí, es correcta',
      'Corregir',
    ]);
    (h.api.cancelSale as jest.Mock).mockImplementationOnce(() =>
      Promise.resolve({
        outcome: 'CANCELED',
        saleId: SALE,
        folio: 'A-202612-000046',
        status: 'CANCELED',
        canceledAt: '2026-12-10T18:00:05.000Z',
        canceledVia: 'BOT',
        refundedCents: 45900,
        restockedItems: [],
        refund: {
          refundId: 'r',
          paidCents: 45900,
          deductions: [],
          netCents: 45900,
          refundPendingCents: 45900,
          destination: {
            type: 'BANK_TRANSFER',
            holderName: 'Juan Pérez',
            bankName: 'BBVA MEXICO',
            clabeLast4: '1234',
          },
        },
      }),
    );
    const done = await h.turn(
      'SÍ',
      [say('Inventado')],
      buttons(readBack)[0].id,
    );
    expect(reply(done)).toBe(
      'Listo, cancelé su pedido *A-202612-000046*. El equipo le reembolsa $459.00 a la cuenta terminación 1234; le aviso cuando quede.',
    );
    expect(h.api.cancelSale).toHaveBeenLastCalledWith(
      SALE,
      expect.objectContaining({
        refundDestination: {
          type: 'BANK_TRANSFER',
          clabe: CLABE,
          holderName: 'Juan Pérez',
        },
      }),
    );
    expect(h.seen).toHaveLength(0);
    const session = JSON.stringify(h.sessionStore.read(SENDER));
    expect(session).toContain('[CLABE capturada]');
    expect(everythingOf(h)).not.toContain(CLABE);
  });

  it('tú customer: the account copy in tú', async () => {
    const h = setup({ history: [placedOrder(PAID)] });
    h.api.cancelSale.mockImplementationOnce(() =>
      Promise.reject(
        new ChatbotApiError(
          'x',
          422,
          { error: 'REFUND_DESTINATION_REQUIRED' },
          'REFUND_DESTINATION_REQUIRED',
        ),
      ),
    );
    await h.turn('oye, cancela mi pedido porfa');
    // T19i: the destination choice, typed in tú.
    expect(reply(await h.turn('sí'))).toBe(
      '¿Cómo prefieres tu reembolso de $459.00?',
    );
    expect(reply(await h.turn('por transferencia'))).toBe(
      'Para el reembolso necesito una cuenta: mándame la CLABE (18 dígitos) y el nombre del titular.',
    );
    expect(reply(await h.turn(`${CLABE} Juan Pérez`))).toBe(
      'La cuenta para tu reembolso es la CLABE con terminación 1234, a nombre de Juan Pérez. ¿Es correcta?',
    );
  });

  it('a later model turn never sees the CLABE (the earlier message is a placeholder)', async () => {
    const { h } = await toAccountQuestion();
    await h.turn(`${CLABE} Juan Pérez`);
    await h.turn('¿a qué hora abren mañana?', [say('Abrimos a las 9.')]);
    expect(h.seen).toHaveLength(1);
    expect(JSON.stringify(h.seen)).toContain('[CLABE capturada]');
    expect(everythingOf(h)).not.toContain(CLABE);
    expect(h.api.cancelSale).toHaveBeenCalledTimes(1);
  });

  it('an account number with no account question open: not kept, not sent to the model', async () => {
    const h = setup();
    const decision = await h.turn(`te paso mi clabe ${CLABE} Juan Pérez`, [
      say('Inventado'),
    ]);
    expect(reply(decision)).toBe(
      'Por seguridad no guardé ese número de cuenta. Si quiere cancelar un pedido pagado, dígame cuál y ahí le pido la cuenta.',
    );
    expect(h.seen).toHaveLength(0);
    expect(everythingOf(h)).not.toContain(CLABE);
    expect(h.api.cancelSale).not.toHaveBeenCalled();
  });

  it('a long number that is not a refund account (payment reference): the turn routes on, the model sees «[número omitido]» only', async () => {
    const h = setup();
    const REF = '0012 3456 7890 1234 567';
    await h.turn(`ya pagué, referencia ${REF}`, [
      say('Gracias, lo revisamos.'),
    ]);
    expect(h.seen).toHaveLength(1);
    const model = JSON.stringify(h.seen);
    expect(model).toContain('ya pagué, referencia [número omitido]');
    expect(model.replace(/\D/g, '')).not.toContain('00123456789012');
    expect(JSON.stringify(h.sessionStore.read(SENDER))).not.toContain(REF);
  });

  it('flag off: an account number reaches the model as before (no capture, no redaction)', async () => {
    const h = setup({ flag: false });
    await h.turn(`te paso mi clabe ${CLABE}`, [say('Gracias.')]);
    expect(h.seen).toHaveLength(1);
    expect(JSON.stringify(h.sessionStore.read(SENDER))).not.toContain(
      '[CLABE capturada]',
    );
  });

  it('unpaid order through the turn is unchanged (no account question)', async () => {
    const h = setup();
    const asked = await h.turn('cancela mi pedido A-202612-000046');
    const done = await h.turn('SÍ', [say('Inventado')], buttons(asked)[0].id);
    expect(reply(done)).toBe('Listo, cancelé su pedido *A-202612-000046*.');
    expect(h.api.cancelSale).toHaveBeenCalledTimes(1);
  });
});

/**
 * natural-language T19g (S23, verify of 081f49d6): separators, the cap,
 * false positives and the bad-length path through the real customer turn.
 */
describe('refund account hardening through the customer turn (T19g)', () => {
  const CLABE = '012180000000001234';
  let logs: string[];
  beforeEach(() => {
    logs = [];
    const capture = (...args: unknown[]) => {
      logs.push(args.map((a) => String(a)).join(' '));
    };
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const)
      jest.spyOn(Logger.prototype, level).mockImplementation(capture);
  });
  afterEach(() => jest.restoreAllMocks());

  const PAID = {
    paidCents: 45900,
    debtCents: 0,
    paymentState: 'PAID' as const,
  };
  async function toAccountQuestion() {
    const h = setup({ history: [placedOrder(PAID)] });
    h.api.cancelSale.mockImplementationOnce(() =>
      Promise.reject(
        new ChatbotApiError(
          'x',
          422,
          { error: 'REFUND_DESTINATION_REQUIRED' },
          'REFUND_DESTINATION_REQUIRED',
        ),
      ),
    );
    const asked = await h.turn('cancela mi pedido A-202612-000046');
    // T19i: the destination choice first; [Transferencia] → the account.
    const choice = await h.turn('SÍ', [say('Inventado')], buttons(asked)[0].id);
    await h.turn('Transferencia', [say('Inventado')], buttons(choice)[0].id);
    return h;
  }
  const everythingOf = (h: ReturnType<typeof setup>): string =>
    JSON.stringify({
      model: h.seen,
      session: h.sessionStore.read(SENDER),
      logs,
    });
  const digitsOf = (text: string) => text.replace(/\D/g, '');

  it.each([
    ['double spaces', '0121  8000  0000  0012  34'],
    ['newline', '0121\n8000\n0000\n0012\n34'],
    ['spaced dash', '0121 - 8000 - 0000 - 0012 - 34'],
    ['NBSP', '0121\u00A08000\u00A00000\u00A00012\u00A034'],
    ['slash', '0121/8000/0000/0012/34'],
  ])(
    'regression: a CLABE typed with %s is read back and never reaches the model or the session',
    async (_label, number) => {
      const h = await toAccountQuestion();
      const readBack = await h.turn(`${number} Juan Pérez`);
      expect(reply(readBack)).toBe(
        'La cuenta para su reembolso es la CLABE con terminación 1234, a nombre de Juan Pérez. ¿Es correcta?',
      );
      expect(h.seen).toHaveLength(0);
      expect(everythingOf(h)).not.toContain(number);
      expect(digitsOf(everythingOf(h))).not.toContain('0121800000000');
    },
  );

  it('T19h W2: a comma-separated CLABE in the refund step is read back and never reaches the model or the session', async () => {
    const h = await toAccountQuestion();
    const number = '012,180,000,000,001,234';
    const readBack = await h.turn(`${number} Juan Pérez`);
    expect(reply(readBack)).toBe(
      'La cuenta para su reembolso es la CLABE con terminación 1234, a nombre de Juan Pérez. ¿Es correcta?',
    );
    expect(h.seen).toHaveLength(0);
    expect(everythingOf(h)).not.toContain(number);
    expect(digitsOf(everythingOf(h))).not.toContain('0121800000000');
  });

  it('T19h W2: digits split by an unknown separator in the refund step (10+ digits in total) never reach the model or the session; the step asks again', async () => {
    const h = await toAccountQuestion();
    const number = '012;180;000;000;001;234';
    const turn = await h.turn(number);
    expect(reply(turn)).toBe(
      'La CLABE tiene 18 dígitos (no es el número de tarjeta ni de cuenta). Revísela y mándemela otra vez.',
    );
    expect(h.seen).toHaveLength(0);
    expect(everythingOf(h)).not.toContain(number);
    expect(digitsOf(everythingOf(h))).not.toContain('012180000');
  });

  it('regression: a wrong-length number in the refund step is never recorded raw in the session', async () => {
    const h = await toAccountQuestion();
    const turn = await h.turn('mi clabe es 123456789012');
    expect(reply(turn)).toBe(
      'La CLABE tiene 18 dígitos (no es el número de tarjeta ni de cuenta). Revísela y mándemela otra vez.',
    );
    expect(h.seen).toHaveLength(0);
    expect(everythingOf(h)).not.toContain('123456789012');
  });

  it('regression: the account number is redacted BEFORE the 1000-char cap (a CLABE cut by the cap never leaks its digits)', async () => {
    const h = setup();
    // 987 chars, then the CLABE: the cap keeps its first 13 digits.
    const text = `${'hola '.repeat(197)}y ${CLABE}`;
    await h.turn(text, [say('Inventado')]);
    expect(digitsOf(everythingOf(h))).not.toContain('0121800000000');
  });

  it.each([
    [
      'payment reference passing the check digit',
      'ya pagué, referencia 001234567890123450',
      'ya pagué, referencia [número omitido]',
    ],
    [
      'operation folio',
      'folio de operación 123456789012345',
      'folio de operación [número omitido]',
    ],
    [
      'tracking number (22)',
      'mi guía es 1234567890123456789012, ¿ya salió?',
      'mi guía es [número omitido], ¿ya salió?',
    ],
    [
      '«deposito» is not an account cue',
      'le deposito a 4152313123456789 mañana',
      'le deposito a [número omitido] mañana',
    ],
    [
      'two phones',
      'mis teléfonos son 5512345678 5587654321',
      'mis teléfonos son 5512345678 5587654321',
    ],
    [
      'two bare folios',
      'tengo los pedidos 202612000046 202612000047',
      'tengo los pedidos 202612000046 202612000047',
    ],
  ])(
    'false positive (%s): the normal route runs (model), never «no guardé ese número»',
    async (_label, text, modelSees) => {
      const h = setup();
      const decision = await h.turn(text, [say('Gracias, lo reviso.')]);
      expect(reply(decision)).toBe('Gracias, lo reviso.');
      expect(h.seen).toHaveLength(1);
      expect(JSON.stringify(h.seen)).toContain(
        JSON.stringify(modelSees).slice(1, -1),
      );
      expect(h.api.cancelSale).not.toHaveBeenCalled();
    },
  );
});

/**
 * natural-language T19i (S23): «¿tengo saldo a favor?» / «¿cuánto saldo
 * tengo?» answered from the by-phone balance without the model (flag on).
 */
describe('store credit balance through the customer turn (T19i)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('a balance: «Tiene $X de saldo a favor.» (no model)', async () => {
    const h = setup({ balance: 45900 });
    expect(reply(await h.turn('¿tengo saldo a favor?'))).toBe(
      'Tiene $459.00 de saldo a favor.',
    );
    expect(h.seen).toHaveLength(0);
    expect(h.api.getCustomerByPhone).toHaveBeenCalledWith('52', '5550001111');
  });

  it('no balance: «No tiene saldo a favor por ahora.»; tú customer in tú', async () => {
    const h = setup({ balance: 0 });
    expect(reply(await h.turn('¿cuánto saldo tengo?'))).toBe(
      'No tiene saldo a favor por ahora.',
    );
    const t = setup({ balance: 45900 });
    expect(reply(await t.turn('oye, ¿tengo saldo a favor? porfa'))).toBe(
      'Tienes $459.00 de saldo a favor.',
    );
  });

  it('older backend (no balance key): the model keeps the turn', async () => {
    const h = setup({ balance: 'absent' });
    await h.turn('¿tengo saldo a favor?', [say('Déjeme revisar.')]);
    expect(h.seen).toHaveLength(1);
  });

  it('a failed read says so (no invented balance, no model)', async () => {
    const h = setup({ balance: 'error' });
    expect(reply(await h.turn('¿tengo saldo a favor?'))).toBe(
      'No pude revisar su saldo a favor por ahora. Intente de nuevo en unos minutos.',
    );
    expect(h.seen).toHaveLength(0);
  });

  it('flag off: no balance route (the model keeps the turn, by-phone not read)', async () => {
    const h = setup({ flag: false, balance: 45900 });
    await h.turn('¿tengo saldo a favor?', [say('Déjeme revisar.')]);
    expect(h.seen).toHaveLength(1);
    expect(h.api.getCustomerByPhone).not.toHaveBeenCalled();
  });

  it('«¿tengo saldo pendiente?» is not the balance (owed orders stay as before)', async () => {
    const h = setup({ balance: 45900 });
    const decision = await h.turn('¿tengo saldo pendiente?', [
      say('Déjeme revisar.'),
    ]);
    expect(reply(decision)).not.toContain('saldo a favor');
  });
});
