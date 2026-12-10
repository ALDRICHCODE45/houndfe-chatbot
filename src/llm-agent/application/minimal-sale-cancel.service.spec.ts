import { Logger } from '@nestjs/common';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import {
  saleCancelIdempotencyKey,
  saleCancelWithdrawKey,
} from '../../chatbot-api/domain/sale-cancel-idempotency';
import { MinimalSaleCancelService } from './minimal-sale-cancel.service';

/**
 * natural-language T19b (S23): cancel a PLACED order from the chat. The
 * service NEVER cancels on the request: it asks «¿Cancelo su pedido *A-…*
 * ($X)?» with [Sí, cancelar] [No]; only a yes (typed while the question is
 * live, or the tapped button) POSTs the cancel, with a per-attempt
 * X-Idempotency-Key. Not cancellable → explains and asks the team.
 */
const SENDER = '5215512349901';
const SALE = '8c1d0000-1111-4222-8333-444455556666';
const SALE2 = '9c1d0000-1111-4222-8333-444455556666';
const T0 = Date.parse('2026-12-10T18:00:00.000Z');
const CASHIER = 'cashier-1';

const order = (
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
      productId: 'p1',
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

const canceled = (patch: Record<string, unknown> = {}) => ({
  outcome: 'CANCELED' as const,
  saleId: SALE,
  folio: 'A-202612-000046',
  status: 'CANCELED' as const,
  canceledAt: '2026-12-10T18:00:05.000Z',
  canceledVia: 'BOT',
  cancelReason: 'CUSTOMER_REQUEST',
  refundedCents: 0,
  restockedItems: [],
  refund: null,
  ...patch,
});

function world(
  history: OrderHistoryResponse[] = [order()],
  options: { transcript?: boolean } = {},
) {
  let now = T0;
  let attempts = 0;
  let wamids = 0;
  const api = {
    getOrderHistory: jest.fn().mockResolvedValue(history),
    cancelSale: jest.fn().mockResolvedValue(canceled()),
    cancelHumanRequest: jest.fn().mockResolvedValue({
      kind: 'ok',
      response: {
        id: 'req-1',
        status: 'CANCELLED',
        reason: 'CUSTOMER_WITHDREW',
        cancelledAt: '2026-12-10T18:01:00.000Z',
      },
    }),
  };
  const team = jest.fn().mockResolvedValue(true);
  // T19d: the newest outbound wamid to the sender (the transcript in prod).
  let lastOutbound: string | null = null;
  const lastOutboundId = jest.fn(() => Promise.resolve(lastOutbound));
  const service = new MinimalSaleCancelService({
    api,
    cashierUserId: CASHIER,
    team,
    clock: () => now,
    newAttemptId: () => {
      attempts += 1;
      return `attempt${attempts}`;
    },
    ...(options.transcript === false ? {} : { lastOutboundId }),
  });
  /** Another message the bot sent to the sender (feed notice, reply…). */
  const sendOther = (): string => {
    wamids += 1;
    lastOutbound = `wamid.other${wamids}`;
    return lastOutbound;
  };
  /** The dispatcher: Meta accepts the turn's reply, then `onSent(ids)`. */
  const deliver = <T>(turn: T): T => {
    if (typeof turn !== 'object' || turn === null || !('reply' in turn))
      return turn;
    wamids += 1;
    lastOutbound = `wamid.reply${wamids}`;
    (turn as { onSent?: (ids?: readonly string[]) => void }).onSent?.([
      lastOutbound,
    ]);
    return turn;
  };
  const ask = async (
    text: string,
    folio: string | null = null,
    botTexts: string[] = [],
  ) =>
    deliver(
      await service.requestCancel({ senderId: SENDER, text, folio, botTexts }),
    );
  const say = async (text: string, interactiveReplyId?: string) =>
    deliver(
      await service.handle({
        senderId: SENDER,
        text,
        ...(interactiveReplyId === undefined ? {} : { interactiveReplyId }),
      }),
    );
  return {
    api,
    team,
    service,
    ask,
    say,
    sendOther,
    lastOutboundId,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const replyOf = (turn: unknown): string =>
  typeof turn === 'object' && turn !== null && 'reply' in turn
    ? String((turn as { reply: string }).reply)
    : `<${JSON.stringify(turn)}>`;

describe('MinimalSaleCancelService (T19b)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('asks once with [Sí, cancelar] [No]; nothing is cancelled on the request', async () => {
    const w = world();
    const turn = await w.ask('cancela mi pedido');
    expect({ ...(turn as object), onSent: undefined }).toEqual({
      kind: 'reply',
      reply: '¿Cancelo su pedido *A-202612-000046* ($459.00)?',
      interactive: {
        type: 'buttons',
        buttons: [
          { id: `sale_cancel:yes:${SALE}:attempt1`, title: 'Sí, cancelar' },
          { id: `sale_cancel:no:${SALE}`, title: 'No' },
        ],
        prompt: '¿Cancelo su pedido A-202612-000046?',
      },
    });
    expect(w.api.getOrderHistory).toHaveBeenCalledWith('5512349901', '52');
    expect(w.api.cancelSale).not.toHaveBeenCalled();
    expect(w.service.hasPendingQuestion(SENDER)).toBe(true);
  });

  it('paid: the question says the refund from paidCents', async () => {
    const w = world([
      order({ paidCents: 45900, debtCents: 0, paymentState: 'PAID' }),
    ]);
    expect(replyOf(await w.ask('ya no quiero el pedido'))).toBe(
      '¿Cancelo su pedido *A-202612-000046* ($459.00)? Le reembolsamos hasta $459.00.',
    );
  });

  it('typed «sí» cancels with phone fields, CUSTOMER_REQUEST and the attempt key', async () => {
    const w = world();
    await w.ask('cancela mi pedido');
    const turn = await w.say('sí');
    expect(replyOf(turn)).toBe('Listo, cancelé su pedido *A-202612-000046*.');
    expect(turn).toMatchObject({ canceledSaleId: SALE });
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
    expect(w.api.cancelSale).toHaveBeenCalledWith(SALE, {
      reason: 'CUSTOMER_REQUEST',
      cashierUserId: CASHIER,
      customer: { phoneCountryCode: '52', phone: '5512349901' },
      idempotencyKey: saleCancelIdempotencyKey({
        saleId: SALE,
        reason: 'CUSTOMER_REQUEST',
        senderId: SENDER,
        attemptId: 'attempt1',
      }),
    });
    expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
  });

  it('paid 200 CANCELED: «El equipo le reembolsa $Y» from refundPendingCents', async () => {
    const w = world([
      order({ paidCents: 45900, debtCents: 0, paymentState: 'PAID' }),
    ]);
    w.api.cancelSale.mockResolvedValue(
      canceled({
        refundedCents: 45900,
        refund: { refundId: 'r', paidCents: 45900, refundPendingCents: 45900 },
      }),
    );
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('sí, cancélalo'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*. El equipo le reembolsa $459.00; le aviso cuando quede.',
    );
  });

  it('the tapped yes cancels even with no live question (restart): the key is the button attempt; a redelivered tap replays the same key', async () => {
    const w = world();
    const tap = `sale_cancel:yes:${SALE}:attemptX9`;
    await w.say('SÍ', tap);
    await w.say('SÍ', tap);
    const keys = w.api.cancelSale.mock.calls.map(
      (call: unknown[]) =>
        (call[1] as { idempotencyKey: string }).idempotencyKey,
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).toBe(
      saleCancelIdempotencyKey({
        saleId: SALE,
        reason: 'CUSTOMER_REQUEST',
        senderId: SENDER,
        attemptId: 'attemptX9',
      }),
    );
  });

  it('a NEW question after an earlier attempt gets a new key (no replay of a rejected request)', async () => {
    const w = world();
    w.api.cancelSale.mockResolvedValueOnce({
      outcome: 'PENDING_APPROVAL',
      saleId: SALE,
      folio: 'A-202612-000046',
      requestId: 'req-1',
      requestFolio: 'S-1',
      requestedAt: null,
      refundPreview: null,
    });
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('sí'))).toBe(
      'Su solicitud de cancelación del pedido *A-202612-000046* quedó en revisión con el equipo (folio S-1); le aviso por aquí.',
    );
    await w.ask('cancela mi pedido');
    await w.say('sí');
    const keys = w.api.cancelSale.mock.calls.map(
      (call: unknown[]) =>
        (call[1] as { idempotencyKey: string }).idempotencyKey,
    );
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('202 PENDING_APPROVAL keeps the sale (no canceledSaleId)', async () => {
    const w = world();
    w.api.cancelSale.mockResolvedValue({
      outcome: 'PENDING_APPROVAL',
      saleId: SALE,
      folio: 'A-202612-000046',
      requestId: 'req-1',
      requestFolio: 'S-1',
      requestedAt: null,
      refundPreview: null,
    });
    await w.ask('cancela mi pedido');
    const turn = await w.say('sí');
    expect(turn).not.toHaveProperty('canceledSaleId');
  });

  it('«No» (typed or tapped) keeps it; nothing is cancelled', async () => {
    const w = world();
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('no'))).toBe(
      'Perfecto, no lo cancelo. Su pedido *A-202612-000046* sigue en curso.',
    );
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('No', `sale_cancel:no:${SALE}`))).toBe(
      'Perfecto, no lo cancelo. Su pedido *A-202612-000046* sigue en curso.',
    );
    expect(w.api.cancelSale).not.toHaveBeenCalled();
  });

  it('another message spends the question; an expired question is not ours', async () => {
    const w = world();
    await w.ask('cancela mi pedido');
    await expect(w.say('¿y si mejor cambio la dirección?')).resolves.toBeNull();
    await expect(w.say('sí')).resolves.toBeNull();
    await w.ask('cancela mi pedido');
    w.advance(5 * 60 * 1000);
    await expect(w.say('sí')).resolves.toBeNull();
    expect(w.api.cancelSale).not.toHaveBeenCalled();
  });

  it('a double yes cancels once', async () => {
    const w = world();
    await w.ask('cancela mi pedido');
    await Promise.all([w.say('sí'), w.say('sí')]);
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
  });

  it('several open orders: asks which (folio buttons); a named folio asks about it', async () => {
    const w = world([
      order(),
      order({ saleId: SALE2, folio: 'A-202612-000047', totalCents: 17800 }),
    ]);
    const which = await w.ask('cancela mi pedido');
    expect(replyOf(which)).toBe(
      '¿Cuál pedido quiere cancelar?\n\n• A-202612-000046 · $459.00\n• A-202612-000047 · $178.00',
    );
    expect(which).toMatchObject({
      interactive: {
        buttons: [
          { id: `sale_cancel:pick:${SALE}`, title: 'A-202612-000046' },
          { id: `sale_cancel:pick:${SALE2}`, title: 'A-202612-000047' },
        ],
      },
    });
    // The typed folio answers the pick.
    expect(replyOf(await w.say('el A-202612-000047'))).toBe(
      '¿Cancelo su pedido *A-202612-000047* ($178.00)?',
    );
    expect(
      replyOf(await w.ask('cancela el A-202612-000046', 'A-202612-000046')),
    ).toBe('¿Cancelo su pedido *A-202612-000046* ($459.00)?');
  });

  it('a tapped pick asks about that order (re-read from the history)', async () => {
    const w = world([
      order(),
      order({ saleId: SALE2, folio: 'A-202612-000047', totalCents: 17800 }),
    ]);
    await w.ask('cancela mi pedido');
    expect(
      replyOf(await w.say('A-202612-000047', `sale_cancel:pick:${SALE2}`)),
    ).toBe('¿Cancelo su pedido *A-202612-000047* ($178.00)?');
  });

  it('«el otro» resolves against the orders the bot just named', async () => {
    const w = world([
      order(),
      order({ saleId: SALE2, folio: 'A-202612-000047', totalCents: 17800 }),
    ]);
    const botTexts = [
      'Su pedido *A-202612-000046*: pendiente de pago.',
      'Tiene 2 pedidos pendientes de pago:\n• A-202612-000046 · …\n• A-202612-000047 · …',
    ];
    expect(replyOf(await w.ask('cancela el otro', null, botTexts))).toBe(
      '¿Cancelo su pedido *A-202612-000047* ($178.00)?',
    );
  });

  it('no open order → none (the caller answers otherwise)', async () => {
    const w = world([
      order({
        deliveryStatus: 'DELIVERED',
        paymentState: 'PAID',
        debtCents: 0,
        paidCents: 45900,
      }),
    ]);
    await expect(w.ask('cancela mi pedido')).resolves.toBe('none');
  });

  it.each([
    [
      'SHIPPED',
      'Su pedido *A-202612-000046* ya va en camino, así que ya no puedo cancelarlo desde aquí. Ya pasé su caso al equipo; le escriben por aquí en cuanto lo revisen.',
    ],
    [
      'SHIPMENT_ACTIVE',
      'Su pedido *A-202612-000046* ya tiene guía de envío, así que ya no puedo cancelarlo desde aquí. Ya pasé su caso al equipo; le escriben por aquí en cuanto lo revisen.',
    ],
  ] as const)(
    'not cancellable (%s): explains and asks the team; never the question',
    async (reason, reply) => {
      const w = world([
        order({
          cancellable: false,
          cancelBlockReason: reason,
          deliveryStatus: reason === 'SHIPPED' ? 'SHIPPED' : 'PENDING',
        }),
      ]);
      expect(replyOf(await w.ask('cancela mi pedido'))).toBe(reply);
      expect(w.team).toHaveBeenCalledWith({
        senderId: SENDER,
        question: 'cancela mi pedido',
        summary: expect.stringContaining('A-202612-000046') as unknown,
      });
      expect(w.api.cancelSale).not.toHaveBeenCalled();
      expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
    },
  );

  it('a delivered order named by folio goes to the team', async () => {
    const w = world([
      order({
        deliveryStatus: 'DELIVERED',
        paymentState: 'PAID',
        paidCents: 45900,
        debtCents: 0,
        cancellable: false,
        cancelBlockReason: 'DELIVERED',
      }),
    ]);
    expect(
      replyOf(await w.ask('cancela el A-202612-000046', 'A-202612-000046')),
    ).toContain('ya fue entregado');
    expect(w.team).toHaveBeenCalledTimes(1);
  });

  it('a failed team request says so', async () => {
    const w = world([
      order({
        cancellable: false,
        cancelBlockReason: 'SHIPPED',
        deliveryStatus: 'SHIPPED',
      }),
    ]);
    w.team.mockResolvedValue(false);
    expect(replyOf(await w.ask('cancela mi pedido'))).toContain(
      'No pude pasarle su caso al equipo',
    );
  });

  it('an open cancel request (T2) answers «ya está en revisión»', async () => {
    const w = world([
      order({
        cancellable: false,
        cancelBlockReason: 'CANCEL_PENDING_APPROVAL',
        pendingCancellation: {
          requestId: 'r',
          folio: 'S-1',
          requestedAt: null,
        },
      }),
    ]);
    expect(replyOf(await w.ask('cancela mi pedido'))).toBe(
      'Su solicitud de cancelación del pedido *A-202612-000046* ya está en revisión con el equipo; le aviso por aquí.',
    );
  });

  it.each([
    [
      404,
      'SALE_NOT_FOUND',
      'No encuentro ese pedido a su nombre. ¿Me dice el folio?',
      0,
    ],
    [
      409,
      'SALE_NOT_CANCELLABLE',
      'Su pedido *A-202612-000046* ya no se puede cancelar desde aquí.',
      0,
    ],
    [409, 'SALE_DELIVERED_CANNOT_CANCEL', 'ya va en camino', 1],
    [409, 'SHIPMENT_ACTIVE', 'ya tiene guía de envío', 1],
    [
      422,
      'REFUND_DESTINATION_REQUIRED',
      'el equipo tiene que revisar el reembolso',
      1,
    ],
    [
      500,
      'INTERNAL',
      'No pude cancelar su pedido en este momento. Intente de nuevo en unos minutos.',
      0,
    ],
  ] as const)(
    'cancel %s %s → safe copy (team: %s)',
    async (status, code, reply, teamCalls) => {
      const w = world();
      w.api.cancelSale.mockRejectedValue(
        new ChatbotApiError('x', status, { error: code }, code),
      );
      await w.ask('cancela mi pedido');
      const turn = await w.say('sí');
      expect(replyOf(turn)).toContain(reply);
      expect(turn).not.toHaveProperty('canceledSaleId');
      expect(w.team).toHaveBeenCalledTimes(teamCalls);
    },
  );

  it('IDEMPOTENCY_KEY_IN_FLIGHT retries once with the same key', async () => {
    const w = world();
    w.api.cancelSale
      .mockRejectedValueOnce(
        new ChatbotApiError(
          'x',
          409,
          { error: 'IDEMPOTENCY_KEY_IN_FLIGHT' },
          'IDEMPOTENCY_KEY_IN_FLIGHT',
        ),
      )
      .mockResolvedValueOnce(canceled());
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('sí'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    const [first, second] = w.api.cancelSale.mock.calls.map(
      (call: unknown[]) =>
        (call[1] as { idempotencyKey: string }).idempotencyKey,
    );
    expect(first).toBe(second);
  });

  // ---------------------------------------------------------------- T19c

  it('T19c (a): «¿cancelar?» / «¿cancelo?» while the question is live is not a yes', async () => {
    const w = world();
    await w.ask('cancela mi pedido');
    await expect(w.say('¿cancelar?')).resolves.toBeNull();
    await w.ask('cancela mi pedido');
    await expect(w.say('cancela?')).resolves.toBeNull();
    expect(w.api.cancelSale).not.toHaveBeenCalled();
  });

  it('T19c (a): a bare «cancélalo» / «cancela» is still a yes', async () => {
    const w = world();
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('cancélalo'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('Cancela!'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    expect(w.api.cancelSale).toHaveBeenCalledTimes(2);
  });

  it('T19c (b): a named folio that is not in the history says so (never the only open order)', async () => {
    const w = world();
    const turn = await w.ask('cancela el S-000017', 'S-000017');
    expect(replyOf(turn)).toBe(
      'No encuentro ese pedido a su nombre. ¿Me dice el folio?',
    );
    expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
    // A typo of the real folio, read from the text.
    expect(replyOf(await w.ask('cancela el A-202612-000064'))).toBe(
      'No encuentro ese pedido a su nombre. ¿Me dice el folio?',
    );
    expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
    // The right folio still asks.
    expect(replyOf(await w.ask('cancela el A-202612-000046'))).toBe(
      '¿Cancelo su pedido *A-202612-000046* ($459.00)?',
    );
  });

  it.each(['POS', 'SYSTEM'])(
    'T19c (c): a 200 replay with canceledVia %s says it is already cancelled (never «Listo, cancelé»)',
    async (via) => {
      const w = world();
      w.api.cancelSale.mockResolvedValue(canceled({ canceledVia: via }));
      await w.ask('cancela mi pedido');
      const turn = await w.say('sí');
      expect(replyOf(turn)).toBe(
        'Su pedido *A-202612-000046* ya está cancelado.',
      );
      expect(turn).toMatchObject({ canceledSaleId: SALE });
    },
  );

  it('T19c (c): canceledVia BOT (or absent) still says «Listo, cancelé»', async () => {
    const w = world();
    w.api.cancelSale.mockResolvedValueOnce(canceled({ canceledVia: null }));
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('sí'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
  });

  it('T19c (d): 422 CASHIER_NOT_FOUND retries once without cashierUserId, same key', async () => {
    const w = world();
    w.api.cancelSale
      .mockRejectedValueOnce(
        new ChatbotApiError(
          'x',
          422,
          { error: 'CASHIER_NOT_FOUND' },
          'CASHIER_NOT_FOUND',
        ),
      )
      .mockResolvedValueOnce(canceled());
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('sí'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    const calls = w.api.cancelSale.mock.calls.map(
      (call: unknown[]) =>
        call[1] as { cashierUserId?: string; idempotencyKey: string },
    );
    expect(calls).toHaveLength(2);
    expect(calls[0].cashierUserId).toBe(CASHIER);
    expect(calls[1]).not.toHaveProperty('cashierUserId');
    expect(calls[1].idempotencyKey).toBe(calls[0].idempotencyKey);
  });

  it.each([
    [
      'shipped',
      order({
        cancellable: false,
        cancelBlockReason: 'SHIPPED',
        deliveryStatus: 'SHIPPED',
      }),
      'ya va en camino',
      1,
    ],
    [
      'in review',
      order({
        cancellable: false,
        cancelBlockReason: 'CANCEL_PENDING_APPROVAL',
        pendingCancellation: {
          requestId: 'r',
          folio: 'S-1',
          requestedAt: null,
        },
      }),
      'ya está en revisión',
      0,
    ],
  ] as const)(
    'T19c (e): a stale yes tap (no open question) on a %s order explains; no POST',
    async (_name, current, reply, teamCalls) => {
      const w = world([current]);
      const turn = await w.say('SÍ', `sale_cancel:yes:${SALE}:attemptX9`);
      expect(replyOf(turn)).toContain(reply);
      expect(w.api.cancelSale).not.toHaveBeenCalled();
      expect(w.team).toHaveBeenCalledTimes(teamCalls);
      expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
    },
  );

  it('T19c (e): a yes tap whose sale left the history (already cancelled) still POSTs and replays', async () => {
    const w = world([]);
    const tap = `sale_cancel:yes:${SALE}:attemptX9`;
    expect(replyOf(await w.say('SÍ', tap))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    w.api.getOrderHistory.mockRejectedValue(new Error('down'));
    expect(replyOf(await w.say('SÍ', tap))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    expect(w.api.cancelSale).toHaveBeenCalledTimes(2);
  });

  it('T19c (e): the yes tap of the live question does not re-read the history', async () => {
    const w = world();
    const asked = await w.ask('cancela mi pedido');
    const yes = (
      asked as unknown as { interactive: { buttons: Array<{ id: string }> } }
    ).interactive.buttons[0].id;
    w.api.getOrderHistory.mockClear();
    await w.say('SÍ', yes);
    expect(w.api.getOrderHistory).not.toHaveBeenCalled();
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
  });

  it('an unreadable history says so; a non-Mexican sender is not handled', async () => {
    const w = world();
    w.api.getOrderHistory.mockRejectedValue(new Error('down'));
    expect(replyOf(await w.ask('cancela mi pedido'))).toBe(
      'No pude revisar sus pedidos por ahora. Intente de nuevo en unos minutos.',
    );
    await expect(
      w.service.requestCancel({
        senderId: 'abc',
        text: 'cancela mi pedido',
        folio: null,
        botTexts: [],
      }),
    ).resolves.toBe('none');
  });
});

/**
 * natural-language T19d (S23, re-verify B2): a TYPED yes answers «¿Cancelo
 * su pedido *A-…*?» only while that question is still the last message the
 * bot sent to the customer (the transcript records every accepted send:
 * feed notices, dispatcher replies, templates, staff). Anything sent after
 * it, an unreadable record, or a question Meta never accepted → the typed
 * reply is not the cancel's (the question is spent, the message routes on).
 * A tap stays bound by sale + attempt.
 */
describe('a typed yes needs the question to be the last outbound (T19d)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('question → another outbound (feed notice) → «sí» is not ours, nothing is cancelled, the question is spent', async () => {
    const w = world();
    await w.ask('cancela mi pedido');
    w.sendOther();
    await expect(w.say('sí')).resolves.toBeNull();
    expect(w.api.cancelSale).not.toHaveBeenCalled();
    expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
    await expect(w.say('sí')).resolves.toBeNull();
    expect(w.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question → another outbound → «cancélalo» / «no» are not ours either', async () => {
    const w = world();
    await w.ask('cancela mi pedido');
    w.sendOther();
    await expect(w.say('cancélalo')).resolves.toBeNull();
    await w.ask('cancela mi pedido');
    w.sendOther();
    await expect(w.say('no')).resolves.toBeNull();
    expect(w.api.cancelSale).not.toHaveBeenCalled();
  });

  it('an unreadable outbound record fails closed (no cancel, question spent)', async () => {
    const w = world();
    await w.ask('cancela mi pedido');
    w.lastOutboundId.mockRejectedValueOnce(new Error('db down'));
    await expect(w.say('sí')).resolves.toBeNull();
    expect(w.api.cancelSale).not.toHaveBeenCalled();
    expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
  });

  it('no outbound record wired fails closed', async () => {
    const w = world([order()], { transcript: false });
    await w.ask('cancela mi pedido');
    await expect(w.say('sí')).resolves.toBeNull();
    expect(w.api.cancelSale).not.toHaveBeenCalled();
  });

  it('a question Meta never accepted (onSent not called) is not answered by a typed yes', async () => {
    const w = world();
    await w.service.requestCancel({
      senderId: SENDER,
      text: 'cancela mi pedido',
      folio: null,
      botTexts: [],
    });
    await expect(w.say('sí')).resolves.toBeNull();
    expect(w.api.cancelSale).not.toHaveBeenCalled();
  });

  it('an empty record (no outbound row) fails closed', async () => {
    const w = world();
    await w.ask('cancela mi pedido');
    w.lastOutboundId.mockResolvedValueOnce(null);
    await expect(w.say('sí')).resolves.toBeNull();
    expect(w.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question still the last outbound → «sí» cancels exactly once', async () => {
    const w = world();
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('sí'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
    expect(w.lastOutboundId).toHaveBeenCalledWith(SENDER);
  });

  it('a long question sent as two messages (text + buttons): the buttons message last still binds', async () => {
    const w = world();
    const asked = await w.service.requestCancel({
      senderId: SENDER,
      text: 'cancela mi pedido',
      folio: null,
      botTexts: [],
    });
    (asked as { onSent?: (ids?: readonly string[]) => void }).onSent?.([
      'wamid.long',
      'wamid.buttons',
    ]);
    w.lastOutboundId.mockResolvedValueOnce('wamid.buttons');
    expect(replyOf(await w.say('sí'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
  });

  it('a late onSent of an older question never arms the newer one', async () => {
    const w = world();
    const first = await w.service.requestCancel({
      senderId: SENDER,
      text: 'cancela mi pedido',
      folio: null,
      botTexts: [],
    });
    await w.ask('cancela mi pedido');
    (first as { onSent?: (ids?: readonly string[]) => void }).onSent?.([
      'wamid.first',
    ]);
    w.lastOutboundId.mockResolvedValueOnce('wamid.first');
    await expect(w.say('sí')).resolves.toBeNull();
    expect(w.api.cancelSale).not.toHaveBeenCalled();
  });

  it('question → another outbound → the [Sí, cancelar] tap still cancels (bound by sale + attempt)', async () => {
    const w = world();
    const asked = await w.ask('cancela mi pedido');
    const yes = (
      asked as unknown as { interactive: { buttons: Array<{ id: string }> } }
    ).interactive.buttons[0].id;
    w.sendOther();
    expect(replyOf(await w.say('SÍ', yes))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
    expect(w.lastOutboundId).not.toHaveBeenCalled();
  });

  it('the pick list follows the same rule (typed folio after another outbound is not ours)', async () => {
    const w = world([
      order(),
      order({ saleId: SALE2, folio: 'A-202612-000047', totalCents: 17800 }),
    ]);
    await w.ask('cancela mi pedido');
    w.sendOther();
    await expect(w.say('el A-202612-000047')).resolves.toBeNull();
  });
});

describe('cancel phase 2: approval, deductions, withdraw (T19e)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const PAID = {
    paidCents: 89800,
    debtCents: 0,
    paymentState: 'PAID' as const,
  };
  const pending202 = (refundPreview: Record<string, unknown> | null) => ({
    outcome: 'PENDING_APPROVAL' as const,
    saleId: SALE,
    folio: 'A-202612-000046',
    requestId: 'req-1',
    requestFolio: 'S-000241',
    requestedAt: '2026-12-10T18:00:05.000Z',
    refundPreview,
  });
  const inReview = (patch: Partial<OrderHistoryResponse> = {}) =>
    order({
      ...PAID,
      cancellable: false,
      cancelBlockReason: 'CANCEL_PENDING_APPROVAL',
      pendingCancellation: {
        requestId: 'req-1',
        folio: 'S-000241',
        requestedAt: '2026-12-10T18:00:05.000Z',
      },
      ...patch,
    });

  it('202 PENDING_APPROVAL: in review with the request folio and the expected net after deductions', async () => {
    const w = world([order(PAID)]);
    w.api.cancelSale.mockResolvedValue(
      pending202({
        paidCents: 89800,
        expectedDeductions: [
          { kind: 'SHIPPING', amountCents: 9900, percent: null },
        ],
        expectedNetCents: 79900,
        destination: null,
      }),
    );
    await w.ask('cancela mi pedido');
    const turn = await w.say('sí');
    expect(replyOf(turn)).toBe(
      'Su solicitud de cancelación del pedido *A-202612-000046* quedó en revisión con el equipo (folio S-000241); le aviso por aquí. Si la aprueban, le reembolsamos $799.00 (se descuenta el envío, $99.00).',
    );
    expect(turn).not.toHaveProperty('canceledSaleId');
  });

  it('202 without deductions: the net is what was paid; a malformed preview drops the refund line', async () => {
    const w = world([order(PAID)]);
    w.api.cancelSale.mockResolvedValueOnce(
      pending202({
        paidCents: 89800,
        expectedDeductions: [],
        expectedNetCents: 89800,
      }),
    );
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('sí'))).toContain(
      '; le aviso por aquí. Si la aprueban, le reembolsamos $898.00.',
    );
    w.api.cancelSale.mockResolvedValueOnce(
      pending202({ expectedNetCents: 'mucho', expectedDeductions: 'x' }),
    );
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('sí'))).toBe(
      'Su solicitud de cancelación del pedido *A-202612-000046* quedó en revisión con el equipo (folio S-000241); le aviso por aquí.',
    );
  });

  it('200 with a deduction: the net and what was deducted (immediate path)', async () => {
    const w = world([order(PAID)]);
    w.api.cancelSale.mockResolvedValue(
      canceled({
        refundedCents: 89800,
        refund: {
          refundId: 'r',
          paidCents: 89800,
          deductions: [{ kind: 'SHIPPING', amountCents: 9900, percent: null }],
          netCents: 79900,
          refundPendingCents: 79900,
        },
      }),
    );
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('sí'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*. El equipo le reembolsa $799.00 (se descontó el envío, $99.00); le aviso cuando quede.',
    );
  });

  it('a new cancel request while one is in review: «ya está en revisión», no question, no POST', async () => {
    const w = world([inReview()]);
    const turn = await w.ask(
      'cancela mi pedido A-202612-000046',
      'A-202612-000046',
    );
    expect(replyOf(turn)).toBe(
      'Su solicitud de cancelación del pedido *A-202612-000046* ya está en revisión con el equipo; le aviso por aquí.',
    );
    expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
    expect(w.api.cancelSale).not.toHaveBeenCalled();
  });

  const withdraw = (
    w: ReturnType<typeof world>,
    text = 'ya no quiero cancelarlo',
    folio: string | null = null,
  ) =>
    w.service.withdraw({
      senderId: SENDER,
      text,
      folio,
      triggerWaMessageId: 'wamid.in1',
    });

  it('withdraw: cancels the open request with CUSTOMER_WITHDREW and a per-request key', async () => {
    const w = world([inReview()]);
    const turn = await withdraw(w);
    expect(replyOf(turn)).toBe(
      'Listo, retiré su solicitud; su pedido *A-202612-000046* sigue en curso.',
    );
    expect(w.api.cancelHumanRequest).toHaveBeenCalledWith(
      'req-1',
      { reason: 'CUSTOMER_WITHDREW', triggerWaMessageId: 'wamid.in1' },
      saleCancelWithdrawKey({ requestId: 'req-1', senderId: SENDER }),
    );
    expect(w.api.cancelSale).not.toHaveBeenCalled();
  });

  it('withdraw with nothing in review → none (the turn routes on); nothing is called', async () => {
    const w = world([order(PAID)]);
    await expect(withdraw(w)).resolves.toBe('none');
    expect(w.api.cancelHumanRequest).not.toHaveBeenCalled();
  });

  it('withdraw: several in review → which; a named folio picks it', async () => {
    const other = inReview({
      saleId: SALE2,
      folio: 'A-202612-000047',
      pendingCancellation: {
        requestId: 'req-2',
        folio: 'S-2',
        requestedAt: null,
      },
    });
    const w = world([inReview(), other]);
    expect(replyOf(await withdraw(w))).toBe(
      'Tiene varias solicitudes de cancelación en revisión: A-202612-000046, A-202612-000047. ¿Cuál retiro?',
    );
    expect(w.api.cancelHumanRequest).not.toHaveBeenCalled();
    await withdraw(
      w,
      'ya no quiero cancelar el A-202612-000047',
      'A-202612-000047',
    );
    expect(w.api.cancelHumanRequest).toHaveBeenCalledWith(
      'req-2',
      expect.anything(),
      expect.any(String),
    );
  });

  it('withdraw: the team already decided (409 ALREADY_RESOLVED) → that decision', async () => {
    const w = world([inReview()]);
    w.api.cancelHumanRequest.mockResolvedValueOnce({
      kind: 'ALREADY_RESOLVED',
      resolution: { action: 'APPROVE_CANCELLATION' },
    });
    expect(replyOf(await withdraw(w))).toBe(
      'El equipo ya había aprobado la cancelación de su pedido *A-202612-000046*, así que ya está cancelado.',
    );
    w.api.cancelHumanRequest.mockResolvedValueOnce({
      kind: 'ALREADY_RESOLVED',
      resolution: { action: 'REJECT_CANCELLATION' },
    });
    expect(replyOf(await withdraw(w))).toBe(
      'El equipo ya había revisado su solicitud: su pedido *A-202612-000046* sigue en curso.',
    );
  });

  it('withdraw: a closed request re-reads the history (already withdrawn → withdrawn copy; gone → cancelled)', async () => {
    const w = world([inReview()]);
    w.api.cancelHumanRequest.mockResolvedValueOnce({ kind: 'REQUEST_CLOSED' });
    w.api.getOrderHistory
      .mockResolvedValueOnce([inReview()])
      .mockResolvedValueOnce([order(PAID)]);
    expect(replyOf(await withdraw(w))).toBe(
      'Listo, retiré su solicitud; su pedido *A-202612-000046* sigue en curso.',
    );
    w.api.cancelHumanRequest.mockResolvedValueOnce({ kind: 'REQUEST_CLOSED' });
    w.api.getOrderHistory
      .mockResolvedValueOnce([inReview()])
      .mockResolvedValueOnce([]);
    expect(replyOf(await withdraw(w))).toBe(
      'Su pedido *A-202612-000046* ya está cancelado.',
    );
  });

  it('withdraw: a failure says so (never «retiré»)', async () => {
    const w = world([inReview()]);
    w.api.cancelHumanRequest.mockRejectedValueOnce(new Error('boom'));
    expect(replyOf(await withdraw(w))).toBe(
      'No pude retirar su solicitud en este momento. Intente de nuevo en unos minutos.',
    );
    w.api.cancelHumanRequest.mockResolvedValueOnce({ kind: 'NOT_FOUND' });
    expect(replyOf(await withdraw(w))).toBe(
      'No pude retirar su solicitud en este momento. Intente de nuevo en unos minutos.',
    );
  });

  it('withdraw spends an open cancel question (a later «sí» cancels nothing)', async () => {
    const w = world([order(PAID), inReview({ saleId: SALE2, folio: 'A-2' })]);
    await w.ask('cancela mi pedido A-202612-000046', 'A-202612-000046');
    expect(w.service.hasPendingQuestion(SENDER)).toBe(true);
    await withdraw(w, 'ya no quiero cancelar el A-2', 'A-2');
    expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
  });
});
