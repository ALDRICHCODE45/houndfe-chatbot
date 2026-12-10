import { Logger } from '@nestjs/common';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import { saleCancelIdempotencyKey } from '../../chatbot-api/domain/sale-cancel-idempotency';
import { applyCustomerStyle } from '../domain/customer-style';
import { MinimalSaleCancelService } from './minimal-sale-cancel.service';

/**
 * natural-language T19i (S23; owner decisions L40-L41; backend contract T4):
 * the refund destination of a paid cancel is the customer's choice —
 * «¿Cómo prefiere su reembolso de $X? [Transferencia] [Saldo a favor]» —
 * asked when the backend answers 422 REFUND_DESTINATION_REQUIRED. Saldo a
 * favor → the same attempt POSTs `{type: STORE_CREDIT}` (instant); Transferencia
 * → the T19f CLABE flow; STORE_CREDIT_NOT_AVAILABLE (older backend) → the
 * CLABE flow. A sale paid partly with credit says which part returns to the
 * balance and which part is refunded in money.
 */
const SENDER = '5215512349901';
const SALE = '8c1d0000-1111-4222-8333-444455556666';
const T0 = Date.parse('2026-12-10T18:00:00.000Z');
const CASHIER = 'cashier-1';
const CLABE = '012180000000001234';
const FOLIO = 'A-202612-000046';

const order = (
  patch: Partial<OrderHistoryResponse> = {},
): OrderHistoryResponse => ({
  saleId: SALE,
  folio: FOLIO,
  confirmedAt: '2026-12-10T17:00:00.000Z',
  channel: 'ONLINE',
  deliveryStatus: 'PENDING',
  paymentStatus: 'PAID',
  totalCents: 45900,
  paidCents: 45900,
  debtCents: 0,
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
  payments: [{ method: 'TRANSFER', amountCents: 45900, reference: null }],
  shippingAddress: null,
  paymentState: 'PAID',
  cancellable: true,
  cancelBlockReason: null,
  pendingCancellation: null,
  ...patch,
});

const canceled = (refund: Record<string, unknown> | null) => ({
  outcome: 'CANCELED' as const,
  saleId: SALE,
  folio: FOLIO,
  status: 'CANCELED' as const,
  canceledAt: '2026-12-10T18:00:05.000Z',
  canceledVia: 'BOT',
  cancelReason: 'CUSTOMER_REQUEST',
  refundedCents: 45900,
  restockedItems: [],
  refund,
});

const apiError = (code: string, status = 422) =>
  new ChatbotApiError('x', status, { error: code }, code);

function world(history: OrderHistoryResponse[] = [order()]) {
  let wamids = 0;
  let attempts = 0;
  let lastOutbound: string | null = null;
  const api = {
    getOrderHistory: jest.fn().mockResolvedValue(history),
    cancelSale: jest.fn(),
  };
  const team = jest.fn().mockResolvedValue(true);
  const service = new MinimalSaleCancelService({
    api,
    cashierUserId: CASHIER,
    team,
    clock: () => T0,
    newAttemptId: () => {
      attempts += 1;
      return `attempt${attempts}`;
    },
    newReadBackId: () => 'rb1',
    lastOutboundId: () => Promise.resolve(lastOutbound),
    schedule: () => () => undefined,
  });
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
  const say = async (text: string, interactiveReplyId?: string) =>
    deliver(
      await service.handle({
        senderId: SENDER,
        text,
        ...(interactiveReplyId === undefined ? {} : { interactiveReplyId }),
      }),
    );
  const ask = async (text: string) =>
    deliver(
      await service.requestCancel({
        senderId: SENDER,
        text,
        folio: null,
        botTexts: [],
      }),
    );
  return {
    api,
    team,
    service,
    say,
    ask,
    sendOther: () => {
      wamids += 1;
      lastOutbound = `wamid.other${wamids}`;
    },
  };
}

const replyOf = (turn: unknown): string =>
  typeof turn === 'object' && turn !== null && 'reply' in turn
    ? String((turn as { reply: string }).reply)
    : `<${JSON.stringify(turn)}>`;
const dtoOf = (w: ReturnType<typeof world>, n: number): unknown =>
  (w.api.cancelSale.mock.calls as unknown[][])[n][1];

const KEY = saleCancelIdempotencyKey({
  saleId: SALE,
  reason: 'CUSTOMER_REQUEST',
  senderId: SENDER,
  attemptId: 'attempt1',
});
const CHOICE = '¿Cómo prefiere su reembolso de $459.00?';
const ACCOUNT_ASK =
  'Para el reembolso necesito una cuenta: mándeme la CLABE (18 dígitos) y el nombre del titular.';
const CREDITED =
  'Listo, cancelé su pedido *A-202612-000046*. Le abonamos $459.00 como saldo a favor; lo puede usar en su próxima compra.';
const BANK_ID = `sale_cancel:dest_bank:${SALE}:attempt1`;
const CREDIT_ID = `sale_cancel:dest_credit:${SALE}:attempt1`;

/** Paid order → «sí» → 422 → the destination choice. */
async function toChoice(history?: OrderHistoryResponse[]) {
  const w = world(history);
  w.api.cancelSale.mockRejectedValueOnce(
    apiError('REFUND_DESTINATION_REQUIRED'),
  );
  await w.ask('cancela mi pedido');
  const choice = await w.say('sí');
  return { w, choice };
}

const storeCreditRefund = (patch: Record<string, unknown> = {}) => ({
  refundId: 'r1',
  paidCents: 45900,
  deductions: [],
  netCents: 45900,
  storeCreditedCents: 45900,
  refundPendingCents: 0,
  destination: { type: 'STORE_CREDIT' },
  ...patch,
});

describe('refund destination choice (T19i)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('422 REFUND_DESTINATION_REQUIRED asks «¿Cómo prefiere su reembolso de $X?» with [Transferencia] [Saldo a favor] bound to sale + attempt; nothing is cancelled', async () => {
    const { w, choice } = await toChoice();
    expect(replyOf(choice)).toBe(CHOICE);
    expect(choice).toMatchObject({
      interactive: {
        type: 'buttons',
        buttons: [
          { id: BANK_ID, title: 'Transferencia' },
          { id: CREDIT_ID, title: 'Saldo a favor' },
        ],
      },
    });
    expect(choice).not.toHaveProperty('canceledSaleId');
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
    expect(w.team).not.toHaveBeenCalled();
    expect(w.service.hasPendingQuestion(SENDER)).toBe(true);
    // Its replies (a CLABE included) are read by the refund step first.
    expect(w.service.hasRefundStep(SENDER)).toBe(true);
  });

  it('[Saldo a favor] POSTs STORE_CREDIT with the same attempt key → «Le abonamos $X como saldo a favor…»', async () => {
    const { w } = await toChoice();
    w.api.cancelSale.mockResolvedValueOnce(canceled(storeCreditRefund()));
    const done = await w.say('Saldo a favor', CREDIT_ID);
    expect(replyOf(done)).toBe(CREDITED);
    expect(done).toMatchObject({ canceledSaleId: SALE });
    expect(w.api.cancelSale).toHaveBeenCalledTimes(2);
    expect(w.api.cancelSale).toHaveBeenLastCalledWith(SALE, {
      reason: 'CUSTOMER_REQUEST',
      cashierUserId: CASHIER,
      customer: { phoneCountryCode: '52', phone: '5512349901' },
      idempotencyKey: KEY,
      refundDestination: { type: 'STORE_CREDIT' },
    });
    expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
  });

  it('[Transferencia] continues with the T19f CLABE flow (unchanged): account question → read-back → BANK_TRANSFER', async () => {
    const { w } = await toChoice();
    const asked = await w.say('Transferencia', BANK_ID);
    expect(replyOf(asked)).toBe(ACCOUNT_ASK);
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
    const readBack = await w.say(`${CLABE} Juan Pérez`);
    expect(readBack).toMatchObject({
      interactive: {
        buttons: [
          { id: `sale_cancel:account_ok:${SALE}:attempt1:rb1` },
          { id: `sale_cancel:account_fix:${SALE}:attempt1:rb1` },
        ],
      },
    });
    w.api.cancelSale.mockResolvedValueOnce(
      canceled({
        refundId: 'r1',
        paidCents: 45900,
        deductions: [],
        netCents: 45900,
        storeCreditedCents: 0,
        refundPendingCents: 45900,
        destination: {
          type: 'BANK_TRANSFER',
          holderName: 'Juan Pérez',
          bankName: 'BBVA MEXICO',
          clabeLast4: '1234',
        },
      }),
    );
    const done = await w.say(
      'Sí',
      `sale_cancel:account_ok:${SALE}:attempt1:rb1`,
    );
    expect(replyOf(done)).toBe(
      'Listo, cancelé su pedido *A-202612-000046*. El equipo le reembolsa $459.00 a la cuenta terminación 1234; le aviso cuando quede.',
    );
    expect(dtoOf(w, 1)).toMatchObject({
      idempotencyKey: KEY,
      refundDestination: {
        type: 'BANK_TRANSFER',
        clabe: CLABE,
        holderName: 'Juan Pérez',
      },
    });
  });

  it.each([
    ['saldo a favor'],
    ['Mejor como saldo a favor, porfa'],
    ['que quede de saldo para la próxima compra'],
  ])(
    'typed «%s» (the choice is the last message) → STORE_CREDIT',
    async (text) => {
      const { w } = await toChoice();
      w.api.cancelSale.mockResolvedValueOnce(canceled(storeCreditRefund()));
      expect(replyOf(await w.say(text))).toBe(CREDITED);
      expect(dtoOf(w, 1)).toMatchObject({
        refundDestination: { type: 'STORE_CREDIT' },
      });
    },
  );

  it.each([
    ['transferencia'],
    ['a mi cuenta por favor'],
    ['que me lo depositen'],
  ])('typed «%s» → the CLABE question', async (text) => {
    const { w } = await toChoice();
    expect(replyOf(await w.say(text))).toBe(ACCOUNT_ASK);
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
  });

  it('the CLABE typed at the choice is read as «Transferencia» with the account', async () => {
    const { w } = await toChoice();
    const turn = await w.say(`${CLABE} Juan Pérez`);
    expect(turn).toMatchObject({
      interactive: {
        buttons: [
          { id: `sale_cancel:account_ok:${SALE}:attempt1:rb1` },
          { id: `sale_cancel:account_fix:${SALE}:attempt1:rb1` },
        ],
      },
    });
    expect(replyOf(turn)).not.toContain(CLABE);
  });

  it('T19d rule: a typed choice after another outbound message sends nothing and spends the question', async () => {
    const { w } = await toChoice();
    w.sendOther();
    expect(await w.say('saldo a favor')).toBeNull();
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
    expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
  });

  it('an unrelated message spends the choice (nothing cancelled)', async () => {
    const { w } = await toChoice();
    expect(await w.say('¿a qué hora abren?')).toBeNull();
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
    expect(w.service.hasPendingQuestion(SENDER)).toBe(false);
  });

  it.each([['mejor no'], ['no, ya no lo cancele']])(
    '«%s» at the choice keeps the order',
    async (text) => {
      const { w } = await toChoice();
      expect(replyOf(await w.say(text))).toBe(
        'Perfecto, no lo cancelo. Su pedido *A-202612-000046* sigue en curso.',
      );
      expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
    },
  );

  it('«cancélalo» at the choice is not a «no» (nothing kept, nothing posted)', async () => {
    const { w } = await toChoice();
    expect(await w.say('cancélalo')).toBeNull();
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
  });

  it('[Saldo a favor] tapped after a restart (no live choice): the history is re-read and the same attempt POSTs STORE_CREDIT', async () => {
    const { w } = await toChoice();
    w.service.dismiss(SENDER);
    w.api.cancelSale.mockResolvedValueOnce(canceled(storeCreditRefund()));
    expect(replyOf(await w.say('Saldo a favor', CREDIT_ID))).toBe(CREDITED);
    expect(w.api.getOrderHistory).toHaveBeenCalledTimes(2);
    expect(dtoOf(w, 1)).toMatchObject({
      idempotencyKey: KEY,
      refundDestination: { type: 'STORE_CREDIT' },
    });
  });

  it('[Saldo a favor] tapped after the order shipped: the explanation, never the POST', async () => {
    const { w } = await toChoice();
    w.service.dismiss(SENDER);
    w.api.getOrderHistory.mockResolvedValueOnce([
      order({ cancellable: false, cancelBlockReason: 'SHIPPED' }),
    ]);
    const turn = await w.say('Saldo a favor', CREDIT_ID);
    expect(replyOf(turn)).toContain('ya va en camino');
    expect(w.api.cancelSale).toHaveBeenCalledTimes(1);
  });

  it('STORE_CREDIT_NOT_AVAILABLE (older backend) falls back to the CLABE flow with the same attempt', async () => {
    const { w } = await toChoice();
    w.api.cancelSale.mockRejectedValueOnce(
      apiError('STORE_CREDIT_NOT_AVAILABLE'),
    );
    const turn = await w.say('Saldo a favor', CREDIT_ID);
    expect(replyOf(turn)).toBe(
      `Por ahora no puedo abonarlo como saldo a favor. ${ACCOUNT_ASK}`,
    );
    expect(w.team).not.toHaveBeenCalled();
    expect(w.service.hasRefundStep(SENDER)).toBe(true);
    const readBack = await w.say(`${CLABE} Juan Pérez`);
    expect(readBack).toMatchObject({
      interactive: {
        buttons: [
          { id: `sale_cancel:account_ok:${SALE}:attempt1:rb1` },
          { id: `sale_cancel:account_fix:${SALE}:attempt1:rb1` },
        ],
      },
    });
  });

  it('REFUND_DESTINATION_REQUIRED after STORE_CREDIT was sent goes to the team (no loop)', async () => {
    const { w } = await toChoice();
    w.api.cancelSale.mockRejectedValueOnce(
      apiError('REFUND_DESTINATION_REQUIRED'),
    );
    const turn = await w.say('Saldo a favor', CREDIT_ID);
    expect(replyOf(turn)).toContain('el equipo tiene que revisar el reembolso');
    expect(w.team).toHaveBeenCalledTimes(1);
  });

  it('the amount in the choice excludes what was paid with store credit (it always returns to the balance)', async () => {
    const { choice } = await toChoice([
      order({
        totalCents: 89800,
        paidCents: 89800,
        payments: [
          { method: 'STORE_CREDIT', amountCents: 70000, reference: null },
          { method: 'TRANSFER', amountCents: 19800, reference: null },
        ],
      }),
    ]);
    expect(replyOf(choice)).toBe('¿Cómo prefiere su reembolso de $198.00?');
  });

  it('202 with a STORE_CREDIT destination: «Si la aprueban, le abonamos $X como saldo a favor.»', async () => {
    const { w } = await toChoice();
    w.api.cancelSale.mockResolvedValueOnce({
      outcome: 'PENDING_APPROVAL',
      saleId: SALE,
      folio: FOLIO,
      requestId: 'req-1',
      requestFolio: 'S-000241',
      requestedAt: '2026-12-10T18:02:11.000Z',
      refundPreview: {
        paidCents: 45900,
        expectedDeductions: [],
        expectedNetCents: 45900,
        destination: { type: 'STORE_CREDIT' },
      },
    });
    expect(replyOf(await w.say('Saldo a favor', CREDIT_ID))).toBe(
      'Su solicitud de cancelación del pedido *A-202612-000046* quedó en revisión con el equipo (folio S-000241); le aviso por aquí. Si la aprueban, le abonamos $459.00 como saldo a favor.',
    );
  });
});

describe('cancel of a sale paid with store credit (T19i, contract T4-3)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('part to the balance + part refunded in money (with the deduction and the account)', async () => {
    const { w } = await toChoice([
      order({
        totalCents: 89800,
        paidCents: 89800,
        payments: [
          { method: 'STORE_CREDIT', amountCents: 70000, reference: null },
          { method: 'TRANSFER', amountCents: 19800, reference: null },
        ],
      }),
    ]);
    await w.say('Transferencia', BANK_ID);
    await w.say(`${CLABE} Juan Pérez`);
    w.api.cancelSale.mockResolvedValueOnce(
      canceled({
        refundId: 'r1',
        paidCents: 89800,
        deductions: [{ kind: 'SHIPPING', amountCents: 9900, percent: null }],
        netCents: 79900,
        storeCreditedCents: 70000,
        refundPendingCents: 9900,
        destination: {
          type: 'BANK_TRANSFER',
          holderName: 'Juan Pérez',
          bankName: 'BBVA MEXICO',
          clabeLast4: '1234',
        },
      }),
    );
    const done = await w.say(
      'Sí',
      `sale_cancel:account_ok:${SALE}:attempt1:rb1`,
    );
    expect(replyOf(done)).toBe(
      'Listo, cancelé su pedido *A-202612-000046*. Le regresamos $700.00 a su saldo a favor y el equipo le reembolsa $99.00 (se descontó el envío, $99.00) a la cuenta terminación 1234; le aviso cuando quede.',
    );
  });

  it('a sale paid entirely with store credit is cancelled without a destination: all back to the balance', async () => {
    const w = world([
      order({
        payments: [
          { method: 'STORE_CREDIT', amountCents: 45900, reference: null },
        ],
      }),
    ]);
    w.api.cancelSale.mockResolvedValueOnce(
      canceled(storeCreditRefund({ destination: null })),
    );
    await w.ask('cancela mi pedido');
    const done = await w.say('sí');
    expect(replyOf(done)).toBe(CREDITED);
    expect(dtoOf(w, 0)).not.toHaveProperty('refundDestination');
  });

  it('an unpaid cancel keeps today’s copy (no refund, no balance words)', async () => {
    const w = world([order({ paidCents: 0, paymentState: 'PENDING' })]);
    w.api.cancelSale.mockResolvedValueOnce({
      ...canceled(null),
      refundedCents: 0,
    });
    await w.ask('cancela mi pedido');
    expect(replyOf(await w.say('sí'))).toBe(
      'Listo, cancelé su pedido *A-202612-000046*.',
    );
  });
});

describe('202 of a sale paid partly with store credit (T19j W4; contract T4.1)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const SPLIT_ORDER = order({
    totalCents: 89800,
    paidCents: 89800,
    payments: [
      { method: 'STORE_CREDIT', amountCents: 70000, reference: null },
      { method: 'TRANSFER', amountCents: 19800, reference: null },
    ],
  });
  const LEAD =
    'Su solicitud de cancelación del pedido *A-202612-000046* quedó en revisión con el equipo (folio S-000241); le aviso por aquí.';
  const MASKED = {
    type: 'BANK_TRANSFER',
    holderName: 'Juan Pérez',
    bankName: 'BBVA MEXICO',
    clabeLast4: '1234',
  };
  const pending = (preview: Record<string, unknown>) => ({
    outcome: 'PENDING_APPROVAL',
    saleId: SALE,
    folio: FOLIO,
    requestId: 'req-1',
    requestFolio: 'S-000241',
    requestedAt: '2026-12-10T18:02:11.000Z',
    refundPreview: {
      paidCents: 89800,
      expectedDeductions: [
        { kind: 'SHIPPING', amountCents: 9900, percent: null },
      ],
      expectedNetCents: 79900,
      destination: MASKED,
      ...preview,
    },
  });

  /** Paid order → choice → Transferencia → CLABE → [Sí, es correcta] → 202. */
  async function toPending(
    history: OrderHistoryResponse[],
    preview: Record<string, unknown>,
  ) {
    const { w } = await toChoice(history);
    await w.say('Transferencia', BANK_ID);
    await w.say(`${CLABE} Juan Pérez`);
    w.api.cancelSale.mockResolvedValueOnce(pending(preview));
    return w.say('Sí', `sale_cancel:account_ok:${SALE}:attempt1:rb1`);
  }

  it('with the preview split: the balance part and the money part to the account', async () => {
    const done = await toPending([SPLIT_ORDER], {
      expectedStoreCreditedCents: 70000,
      expectedRefundPendingCents: 9900,
    });
    expect(replyOf(done)).toBe(
      `${LEAD} Si la aprueban, le regresamos $700.00 a su saldo a favor y le reembolsamos $99.00 (se descuenta el envío, $99.00) a la cuenta terminación 1234.`,
    );
  });

  it('without the split (an older 202 replayed) and credit paid: neutral, never the whole net to the account', async () => {
    const done = await toPending([SPLIT_ORDER], {});
    expect(replyOf(done)).toBe(
      `${LEAD} Si la aprueban, lo que pagó con saldo a favor vuelve a su saldo y le reembolsamos el resto (se descuenta el envío, $99.00) a la cuenta terminación 1234.`,
    );
    expect(replyOf(done)).not.toContain('$799.00');
  });

  it('still holds: no credit paid and no split → today’s copy with the expected net', async () => {
    const done = await toPending([order()], {
      paidCents: 45900,
      expectedDeductions: [],
      expectedNetCents: 45900,
    });
    expect(replyOf(done)).toBe(
      `${LEAD} Si la aprueban, le reembolsamos $459.00 a la cuenta terminación 1234.`,
    );
  });

  it('a split with nothing to the balance → today’s copy with the money part', async () => {
    const done = await toPending([order()], {
      paidCents: 45900,
      expectedDeductions: [],
      expectedNetCents: 45900,
      expectedStoreCreditedCents: 0,
      expectedRefundPendingCents: 45900,
    });
    expect(replyOf(done)).toBe(
      `${LEAD} Si la aprueban, le reembolsamos $459.00 a la cuenta terminación 1234.`,
    );
  });

  it('tú pairs of the split and neutral copies', async () => {
    const tu = {
      register: 'tu' as const,
      emojis: false,
      tone: 'casual' as const,
    };
    const split = await toPending([SPLIT_ORDER], {
      expectedStoreCreditedCents: 70000,
      expectedRefundPendingCents: 9900,
    });
    expect(applyCustomerStyle(replyOf(split), tu)).toContain(
      'Si la aprueban, te regresamos $700.00 a tu saldo a favor y te reembolsamos $99.00',
    );
    const neutral = await toPending([SPLIT_ORDER], {});
    expect(applyCustomerStyle(replyOf(neutral), tu)).toContain(
      'Si la aprueban, lo que pagaste con saldo a favor vuelve a tu saldo y te reembolsamos el resto',
    );
  });
});
