import { Logger } from '@nestjs/common';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import { saleCancelIdempotencyKey } from '../../chatbot-api/domain/sale-cancel-idempotency';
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

function world(history: OrderHistoryResponse[] = [order()]) {
  let now = T0;
  let attempts = 0;
  const api = {
    getOrderHistory: jest.fn().mockResolvedValue(history),
    cancelSale: jest.fn().mockResolvedValue(canceled()),
  };
  const team = jest.fn().mockResolvedValue(true);
  const service = new MinimalSaleCancelService({
    api,
    cashierUserId: CASHIER,
    team,
    clock: () => now,
    newAttemptId: () => {
      attempts += 1;
      return `attempt${attempts}`;
    },
  });
  const ask = (
    text: string,
    folio: string | null = null,
    botTexts: string[] = [],
  ) => service.requestCancel({ senderId: SENDER, text, folio, botTexts });
  const say = (text: string, interactiveReplyId?: string) =>
    service.handle({
      senderId: SENDER,
      text,
      ...(interactiveReplyId === undefined ? {} : { interactiveReplyId }),
    });
  return {
    api,
    team,
    service,
    ask,
    say,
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
    expect(turn).toEqual({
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
      '¿Cancelo su pedido *A-202612-000046* ($459.00)? Le reembolsamos $459.00.',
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
      'Su solicitud de cancelación quedó en revisión con el equipo; le aviso por aquí.',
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
      'necesito que el equipo revise el reembolso',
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
