import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { EvalFakeApi } from '../../../scripts/eval/fixtures/fake-api';
import type { BackorderBot } from '../../backorders/domain/backorder';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import {
  CUSTOMER_STATE_RULE,
  MY_ORDERS_FAILED_REPLY,
  MY_ORDERS_NONE_REPLY,
} from '../domain/customer-state';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { CostGuardService } from './cost-guard.service';
import { CustomerStateReader } from './customer-state.reader';
import { MinimalBackorderManageService } from './minimal-backorder-manage.service';
import { MinimalCartService } from './minimal-cart.service';
import { MinimalCatalogAgentService } from './minimal-catalog-agent.service';

/**
 * natural-language T2 (S1, S2): a model turn knows the customer's open
 * state (snapshot in the system prompt) and answers order questions through
 * getMyOrders with the deterministic status copy, whatever the phrasing.
 */
const SENDER = '5215550001111';
// A phrasing no deterministic route matches (the L43 phrase itself is now
// matched by the backorder status classifier, natural-language T1).
const LIVE_TEXT =
  'Buenas tardes, oiga y lo de los peces que les dije, ¿ya tienen fecha?';
const NOW = new Date('2026-12-08T18:00:00.000Z');
// natural-language T11 (S12): updated deliberately — the status of ONE
// order carries its item block (and, for a sale, the total).
const CANONICAL_USTED = [
  'Su pedido *BO-000002* sigue en espera; llega aprox. el 11 de diciembre.',
  '• [PRUEBA] Alimento para Peces Tropicales 100 g',
  '   3 × $89.00 = *$267.00*',
  'Le aviso en cuanto llegue.',
].join('\n');
const arenaDetail = (folio: string) =>
  [
    `Su pedido *${folio}*: pendiente de pago; pendiente de entrega.`,
    '• Arena para gato 10 kg',
    '   1 × $178.00 = *$178.00*',
    'Total: *$178.00*',
  ].join('\n');
const OLD_REORDER_TAIL =
  'si no hay ninguno, dígalo y ofrezca ayudarle a armar su compra.';

const BACKORDER = {
  id: 'bo-2',
  folio: 'BO-000002',
  status: 'WAITING',
  productId: 'p-1',
  productName: '[PRUEBA] Alimento para Peces Tropicales 100 g',
  variantId: null,
  variantName: null,
  quantity: 3,
  referencePriceCents: 8900,
  currentPriceCents: null,
  finalPriceCents: null,
  scheduledAt: '2026-12-08T17:00:00.000Z',
  estimatedAt: '2026-12-11T18:00:00.000Z',
  estimatedArrivalDays: 3,
  reservedAt: null,
  reservedUntil: null,
  reminderAt: null,
  queuePosition: 1,
  saleId: null,
  cancelledByKind: null,
  cancelReason: null,
  branchName: null,
  customerFirstName: 'Ana',
} as BackorderBot;

const ORDER = {
  saleId: 's-1',
  folio: 'V-000123',
  confirmedAt: '2026-12-07T17:00:00.000Z',
  channel: 'ONLINE',
  deliveryStatus: 'SHIPPED',
  paymentStatus: 'PAID',
  totalCents: 26700,
  paidCents: 26700,
  debtCents: 0,
  items: [],
  payments: [],
  shippingAddress: null,
  paymentState: 'PAID',
} as OrderHistoryResponse;

const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
const say = (text: string) => ({
  content: [{ type: 'text', text }],
  finishReason: { unified: 'stop', raw: undefined },
  usage,
  warnings: [],
});
const callMyOrders = () => ({
  content: [
    {
      type: 'tool-call',
      toolCallId: 'c1',
      toolName: 'getMyOrders',
      input: '{}',
    },
  ],
  finishReason: { unified: 'tool-calls', raw: undefined },
  usage,
  warnings: [],
});

type Seen = {
  system?: unknown;
  tools?: Record<string, unknown>;
};

interface Fakes {
  listBackorders: jest.Mock;
  getOrderHistory: jest.Mock;
  openFor: jest.Mock;
}

function fakes(
  over: Partial<{
    backorders: () => Promise<BackorderBot[]>;
    orders: () => Promise<OrderHistoryResponse[]>;
    restock: () => Promise<unknown[]>;
  }> = {},
): Fakes {
  return {
    listBackorders: jest.fn(
      () => over.backorders?.() ?? Promise.resolve([BACKORDER]),
    ),
    getOrderHistory: jest.fn(() => over.orders?.() ?? Promise.resolve([])),
    openFor: jest.fn(() => over.restock?.() ?? Promise.resolve([])),
  };
}

function harness(
  script: unknown[],
  ports: Fakes | null,
  team?: { askTeam: jest.Mock },
) {
  const api = new EvalFakeApi({ kind: 'new' });
  const store = new InMemoryConversationStore();
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId'
        ? ''
        : { model: 'm', maxSteps: 6, historyTurns: 12 },
  } as unknown as ConfigService;
  const seen: Seen[] = [];
  const generate: GenerateTextFn = async (input) => {
    seen.push(input);
    return generateText({
      ...input,
      model: new MockLanguageModelV4({ doGenerate: [...script] } as never),
    });
  };
  const cart = new MinimalCartService(api, store);
  const backorderManage =
    ports === null
      ? undefined
      : new MinimalBackorderManageService({
          backorders: { listBackorders: ports.listBackorders } as never,
          clock: () => NOW.getTime(),
        });
  const reader =
    ports === null
      ? undefined
      : new CustomerStateReader({
          backorders: { listBackorders: ports.listBackorders },
          orders: { getOrderHistory: ports.getOrderHistory },
          restockRequests: { openFor: ports.openFor },
          clock: () => NOW,
        });
  const agent = new MinimalCatalogAgentService(
    api,
    generate,
    new CostGuardService(100000),
    config,
    new InMemoryMinimalCatalogSessionStore(),
    undefined,
    undefined,
    cart,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    team,
    undefined,
    undefined,
    backorderManage,
    undefined,
    undefined,
    undefined,
    reader,
  );
  return { agent, seen };
}

const systemOf = (seen: Seen[]): string => {
  const value = seen.at(0)?.system;
  if (typeof value !== 'string') throw new Error('no system prompt');
  return value;
};

const replyOf = (decision: unknown): string =>
  (decision as { reply: string }).reply;

describe('natural-language T2: customer state in the model turn', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('S1: the live phrasing (no deterministic match) reaches the model with the snapshot and the rule, and getMyOrders answers the canonical status', async () => {
    const ports = fakes();
    const h = harness(
      [callMyOrders(), say('¿Me dice el nombre de su mascota?')],
      ports,
    );
    const decision = await h.agent.tryHandle({
      senderId: SENDER,
      text: LIVE_TEXT,
    });
    // The model path ran: the deterministic status route did not match.
    expect(h.seen).toHaveLength(1);
    const system = systemOf(h.seen);
    expect(system).toContain('Estado actual del cliente');
    expect(system).toContain(
      '- Pedido apartado BO-000002: 3 × "[PRUEBA] Alimento para Peces Tropicales 100 g"; en espera, llega aprox. el 11 de diciembre.',
    );
    expect(system).toContain(CUSTOMER_STATE_RULE);
    expect(h.seen[0].tools).toHaveProperty('getMyOrders');
    // The tool hands the model the same live answer it sends.
    const getMyOrders = h.seen[0].tools!.getMyOrders as {
      execute: (input: object, options: object) => Promise<unknown>;
    };
    await expect(
      getMyOrders.execute({}, { toolCallId: 'x', messages: [] }),
    ).resolves.toEqual({
      ok: true,
      presentedByApplication: true,
      answer: CANONICAL_USTED,
    });
    // The server-owned status copy, never the model's pet-name question.
    expect(replyOf(decision)).toBe(CANONICAL_USTED);
    expect(replyOf(decision)).not.toMatch(/mascota/i);
    // One read per turn, shared by the snapshot and the tool.
    expect(ports.listBackorders).toHaveBeenCalledTimes(1);
    expect(ports.getOrderHistory).toHaveBeenCalledTimes(1);
  });

  it('getMyOrders answers a placed order with its payment and delivery state', async () => {
    const ports = fakes({
      backorders: () => Promise.resolve([]),
      orders: () => Promise.resolve([ORDER]),
    });
    const h = harness([callMyOrders(), say('x')], ports);
    const decision = await h.agent.tryHandle({
      senderId: SENDER,
      text: 'oigan y mi compra ya la mandaron o que onda',
    });
    expect(systemOf(h.seen)).toContain(
      '- Pedido V-000123: total $267.00; pago: pagado; entrega: va en camino.',
    );
    expect(replyOf(decision)).toBe(
      'Su pedido *V-000123*: ya está pagado; va en camino.\nTotal: *$267.00*',
    );
  });

  it('nothing open: the snapshot says so and getMyOrders says so plainly with an offer of help', async () => {
    const ports = fakes({ backorders: () => Promise.resolve([]) });
    const h = harness([callMyOrders(), say('x')], ports);
    const decision = await h.agent.tryHandle({
      senderId: SENDER,
      text: 'Buenas tardes, ¿tengo algún pedido pendiente?',
    });
    expect(systemOf(h.seen)).toContain(
      'Sin pedidos apartados, pedidos en curso ni consultas de reposición abiertas.',
    );
    expect(replyOf(decision)).toBe(MY_ORDERS_NONE_REPLY);
  });

  it('every state read failing never breaks the turn: no snapshot, and getMyOrders never claims there is nothing', async () => {
    const ports = fakes({
      backorders: () => Promise.reject(new Error('down')),
      orders: () => Promise.reject(new Error('down')),
      restock: () => Promise.reject(new Error('down')),
    });
    const h = harness([callMyOrders(), say('x')], ports);
    const decision = await h.agent.tryHandle({
      senderId: SENDER,
      text: LIVE_TEXT,
    });
    expect(decision).toMatchObject({ kind: 'handled' });
    expect(systemOf(h.seen)).not.toContain(
      'Estado actual del cliente (datos del servidor',
    );
    expect(replyOf(decision)).toBe(MY_ORDERS_FAILED_REPLY);
  });

  it('a model that answers in text (no tool) keeps its reply: the snapshot only informs it', async () => {
    const h = harness([say('Su pedido BO-000002 sigue en espera.')], fakes());
    const decision = await h.agent.tryHandle({
      senderId: SENDER,
      text: LIVE_TEXT,
    });
    expect(replyOf(decision)).toBe('Su pedido BO-000002 sigue en espera.');
  });

  it('the prompt now sends order status to getMyOrders (reorder and askTeam texts adjusted)', async () => {
    const team = { askTeam: jest.fn() };
    const h = harness([say('hola')], fakes(), team);
    await h.agent.tryHandle({ senderId: SENDER, text: 'hola' });
    const system = systemOf(h.seen);
    expect(system).not.toContain(OLD_REORDER_TAIL);
    expect(system).toContain(
      'para el estado de sus pedidos, apartados, pagos o entregas llame getMyOrders.',
    );
    expect(system).toContain(
      'el estado de sus pedidos, apartados y pagos lo responde getMyOrders',
    );
  });

  it('existing behavior: without the state reader there is no snapshot, no getMyOrders and the old prompt texts stay', async () => {
    const team = { askTeam: jest.fn() };
    const h = harness([say('hola')], null, team);
    await h.agent.tryHandle({ senderId: SENDER, text: 'hola' });
    const system = systemOf(h.seen);
    expect(system).not.toContain('Estado actual del cliente');
    expect(system).not.toContain('getMyOrders');
    expect(system).not.toContain(CUSTOMER_STATE_RULE);
    expect(system).toContain(OLD_REORDER_TAIL);
    expect(system).toContain(
      'reposición, caducidad, carrito, envío, pedidos ni pagos (cómo pagar, datos de transferencia, CLABE, cuenta o banco).',
    );
    expect(h.seen[0].tools).not.toHaveProperty('getMyOrders');
  });

  it('existing behavior: the canonical «¿Cómo va mi pedido apartado?» is still answered by the deterministic route, without the model', async () => {
    const ports = fakes();
    const h = harness([say('no debería')], ports);
    const decision = await h.agent.tryHandle({
      senderId: SENDER,
      text: '¿Cómo va mi pedido apartado?',
    });
    expect(h.seen).toHaveLength(0);
    expect(replyOf(decision)).toBe(CANONICAL_USTED);
  });
});

/** T10 (S11): five open A-… sales next to BO-000002, as in the live dump. */
const openSale = (n: number, over: Partial<OrderHistoryResponse> = {}) =>
  ({
    ...ORDER,
    saleId: `s-${n}`,
    folio: `A-202612-00000${n}`,
    confirmedAt: `2026-12-08T18:0${n}:00.000Z`,
    deliveryStatus: 'PENDING',
    paymentState: 'PENDING',
    paymentStatus: 'CREDIT',
    paidCents: 0,
    debtCents: 17800,
    totalCents: 17800,
    items: [
      {
        productId: 'p-9',
        variantId: null,
        productName: 'Arena para gato 10 kg',
        variantName: null,
        quantity: 1,
        unitPriceCents: 17800,
      },
    ],
    ...over,
  }) as OrderHistoryResponse;

const callMyOrdersWith = (input: object) => ({
  ...callMyOrders(),
  content: [
    {
      type: 'tool-call',
      toolCallId: 'c1',
      toolName: 'getMyOrders',
      input: JSON.stringify(input),
    },
  ],
});

describe('natural-language T10 (S11): getMyOrders answers only what was asked', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const many = () =>
    fakes({
      orders: () => Promise.resolve([1, 2, 3, 4, 5].map((n) => openSale(n))),
    });

  it('S11 live: «lo de los peces» with six open orders → the model passes product, the server answers only BO-000002', async () => {
    const h = harness(
      [callMyOrdersWith({ product: 'peces' }), say('x')],
      many(),
    );
    const decision = await h.agent.tryHandle({
      senderId: SENDER,
      text: LIVE_TEXT,
    });
    expect(replyOf(decision)).toBe(CANONICAL_USTED);
    expect(replyOf(decision)).not.toContain('A-202612');
  });

  it('the tool offers optional folio / product / kind and its description asks for them', () => {
    const h = harness([say('x')], many());
    return h.agent.tryHandle({ senderId: SENDER, text: 'hola' }).then(() => {
      const tool = h.seen[0].tools!.getMyOrders as {
        description: string;
        inputSchema: { jsonSchema?: unknown };
      };
      expect(tool.description).toContain('folio');
      expect(tool.description).toContain('product');
      expect(tool.description).toContain('kind');
      expect(tool.description).not.toContain('No acepta argumentos');
    });
  });

  it.each([
    [{ folio: 'A-202612-000003' }, arenaDetail('A-202612-000003')],
    [{ kind: 'latest' }, arenaDetail('A-202612-000005')],
    [{ kind: 'backorder' }, CANONICAL_USTED],
    [
      { product: 'arnés' },
      'No encontré un pedido con «arnés». ¿Me dice el folio o qué compró?',
    ],
  ])('focus %j → the filtered server reply', async (focus, expected) => {
    const h = harness([callMyOrdersWith(focus), say('x')], many());
    const decision = await h.agent.tryHandle({
      senderId: SENDER,
      text: 'oiga y lo de mi pedido?',
    });
    expect(replyOf(decision)).toBe(expected);
  });

  it('no focus → the compact summary (≤ 3 bullets + «Y N más»)', async () => {
    const h = harness([callMyOrders(), say('x')], many());
    const decision = await h.agent.tryHandle({
      senderId: SENDER,
      text: 'oiga, ¿cómo van mis pedidos?',
    });
    const reply = replyOf(decision);
    expect(reply.split('\n').filter((l) => l.startsWith('• '))).toHaveLength(3);
    expect(reply).toContain('\n\nY 3 más. ¿De cuál quiere saber?');
    expect(
      reply.startsWith('Le resumo sus pedidos abiertos:\n\n• BO-000002'),
    ).toBe(true);
  });

  it('a later focused call replaces an earlier unfocused one in the same run', async () => {
    const h = harness(
      [callMyOrders(), callMyOrdersWith({ product: 'peces' }), say('x')],
      many(),
    );
    const decision = await h.agent.tryHandle({
      senderId: SENDER,
      text: LIVE_TEXT,
    });
    expect(replyOf(decision)).toBe(CANONICAL_USTED);
  });
});
