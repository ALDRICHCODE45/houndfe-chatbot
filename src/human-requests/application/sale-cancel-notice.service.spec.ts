import { Logger } from '@nestjs/common';
import {
  parseFeedItem,
  parseFeedPage,
  type DeliveryOutcomeInput,
  type FeedItem,
  type RecordDeliveryOutcomeResult,
} from '../../chatbot-api/domain/dtos/human-requests.dto';
import type { CustomerStyle } from '../../customer-profile/domain/notice-style';
import { InMemoryHumanRequestFeedStore } from '../infrastructure/in-memory-human-request-feed.store';
import { HumanRequestDeliveryService } from './human-request-delivery.service';
import { SaleCancelNoticeService } from './sale-cancel-notice.service';

/**
 * natural-language T19b (S23; backend sale-cancel contract v2 §5.5, §7.4):
 *  - `sale.canceled_by_staff` (a bot sale cancelled from the POS) tells the
 *    customer «El equipo canceló su pedido *A-…*.» (+ the refund line when
 *    the payload's refund has something pending), ACK PROVIDER_ACCEPTED;
 *    a closed window / no conversation / HUMAN chat → STALE, never deferred.
 *  - `request.cancelled` with `cancelledBy: SYSTEM` (the pending receipt
 *    auto-rejected when the sale was cancelled) is parsed (it used to reject
 *    the whole page: the feed stalled), the registry request is closed and
 *    nothing is sent: ACK STALE.
 */

const SENDER = '5215550001111';
const REF = `wa:${SENDER}`;
const SALE = '8c1d0000-1111-4222-8333-444455556666';
const FOLIO = 'A-2612-000031';
const NOW = new Date('2026-12-10T20:16:00.000Z');
const TU: CustomerStyle = { register: 'tu', emojis: false, tone: 'casual' };

const refund = (pending: number) => ({
  refundId: 'cmw1',
  paidCents: pending,
  deductions: [],
  netCents: pending,
  storeCreditedCents: 0,
  refundPendingCents: pending,
  destination: null,
});

const staffCancelWire = (
  deliveryId: string,
  patch: Record<string, unknown> = {},
  payloadPatch: Record<string, unknown> = {},
) => ({
  cursor: `00000000${deliveryId.padStart(4, '0')}`,
  deliveryId,
  type: 'sale.canceled_by_staff',
  requestId: null,
  saleId: SALE,
  conversationRef: REF,
  notBefore: null,
  expiresAt: null,
  payload: {
    saleId: SALE,
    folio: FOLIO,
    branchName: 'Centro',
    customerFirstName: 'Rosa',
    phoneCountryCode: '52',
    phone: '5550001111',
    conversationRef: REF,
    canceledAt: '2026-12-10T20:15:00.000Z',
    cancelReason: 'OUT_OF_STOCK',
    refund: refund(45900),
    ...payloadPatch,
  },
  ...patch,
});

const systemCancelledWire = (deliveryId: string, requestId = 'req-r1') => ({
  cursor: `00000000${deliveryId.padStart(4, '0')}`,
  deliveryId,
  type: 'request.cancelled',
  requestId,
  conversationRef: REF,
  notBefore: null,
  expiresAt: null,
  payload: { requestId, reason: 'SALE_CANCELED', cancelledBy: 'SYSTEM' },
});

const parsed = (wire: unknown): FeedItem => {
  const item = parseFeedItem(wire);
  if (item === null) throw new Error('item did not parse');
  return item;
};

describe('sale.canceled_by_staff + request.cancelled SYSTEM: parser', () => {
  it('sale.canceled_by_staff parses as a typed sale item with the pending refund', () => {
    expect(parseFeedItem(staffCancelWire('1'))).toEqual({
      type: 'sale.canceled_by_staff',
      cursor: '000000000001',
      deliveryId: '1',
      requestId: null,
      saleId: SALE,
      conversationRef: REF,
      notBefore: null,
      expiresAt: null,
      payload: {
        saleId: SALE,
        folio: FOLIO,
        canceledAt: '2026-12-10T20:15:00.000Z',
        refundPendingCents: 45900,
      },
    });
  });

  it('a null refund (nothing was paid) reads as no pending refund', () => {
    const item = parsed(staffCancelWire('1', {}, { refund: null }));
    expect(item).toMatchObject({ payload: { refundPendingCents: null } });
  });

  it('a malformed sale.canceled_by_staff is unknown (STALE), never a rejected page', () => {
    const page = parseFeedPage({
      items: [staffCancelWire('1', { saleId: 42 })],
      nextCursor: '000000000001',
    });
    expect(page?.items[0]).toMatchObject({
      type: 'unknown',
      rawType: 'sale.canceled_by_staff',
    });
  });

  it('request.cancelled SYSTEM / SALE_CANCELED parses (the page is no longer rejected)', () => {
    const page = parseFeedPage({
      items: [systemCancelledWire('1')],
      nextCursor: '000000000001',
    });
    expect(page).not.toBeNull();
    expect(page?.items[0]).toMatchObject({
      type: 'request.cancelled',
      requestId: 'req-r1',
      payload: {
        requestId: 'req-r1',
        reason: 'SALE_CANCELED',
        cancelledBy: 'SYSTEM',
      },
    });
  });

  it('request.cancelled STAFF keeps today’s parse (reason enum, customerNote)', () => {
    expect(
      parseFeedItem({
        ...systemCancelledWire('1'),
        payload: {
          requestId: 'req-r1',
          reason: 'OTHER',
          cancelledBy: 'STAFF',
          customerNote: 'Lo resolvimos por teléfono.',
        },
      }),
    ).toMatchObject({
      payload: {
        reason: 'OTHER',
        cancelledBy: 'STAFF',
        customerNote: 'Lo resolvimos por teléfono.',
      },
    });
    // A STAFF cancel with an unknown reason is still malformed (today).
    expect(
      parseFeedItem({
        ...systemCancelledWire('1'),
        payload: { requestId: 'r', reason: 'NOPE', cancelledBy: 'STAFF' },
      }),
    ).toBeNull();
  });
});

const harness = (options: { withHandler?: boolean } = {}) => {
  const store = new InMemoryHumanRequestFeedStore();
  const acks: Array<{ deliveryId: string; body: DeliveryOutcomeInput }> = [];
  const texts: Array<{ to: string; text: string }> = [];
  const recorded: Array<[string, string]> = [];
  const state = {
    human: false,
    window: true,
    style: null as CustomerStyle | null,
  };
  let attempt = 0;
  const handler = new SaleCancelNoticeService({
    isWindowOpen: () => Promise.resolve(state.window),
    customerStyle: () => Promise.resolve(state.style),
    recordNotice: (senderId, text) => {
      recorded.push([senderId, text]);
    },
  });
  const service = new HumanRequestDeliveryService(
    {
      store,
      client: {
        recordDeliveryOutcome: (deliveryId, body) => {
          acks.push({ deliveryId, body });
          return Promise.resolve<RecordDeliveryOutcomeResult>({
            kind: 'ok',
            response: {
              deliveryId,
              outcome: body.outcome,
              attemptId: body.attemptId,
              ackReceivedAt: null,
            },
          });
        },
        listPendingDeliveries: () => Promise.resolve({ kind: 'ok', items: [] }),
      },
      sender: {
        sendText: (message) => {
          texts.push(message);
          return Promise.resolve({
            providerMessageId: `wamid.t${texts.length}`,
          });
        },
      },
      handoff: { isHumanMode: () => Promise.resolve(state.human) },
      isWindowOpen: () => Promise.resolve(state.window),
      customerStyle: () => Promise.resolve(state.style),
      ...(options.withHandler === false ? {} : { saleCancel: handler }),
    },
    {
      clock: () => NOW,
      random: () => 1,
      newAttemptId: () => {
        attempt += 1;
        return `00000000-0000-4000-8000-${String(attempt).padStart(12, '0')}`;
      },
    },
  );
  return { store, acks, texts, recorded, state, service };
};

describe('sale.canceled_by_staff: customer notice (T19b)', () => {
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
  afterEach(() => jest.restoreAllMocks());

  const expectLogsSafe = () => {
    for (const line of logged) {
      expect(line).not.toContain(SENDER);
      expect(line).not.toContain('5550001111');
    }
  };

  it('paid: «El equipo canceló su pedido *A-…*.» + the refund line, recorded, ACK PROVIDER_ACCEPTED once', async () => {
    const h = harness();
    await h.service.accept(parsed(staffCancelWire('1')));
    const text =
      'El equipo canceló su pedido *A-2612-000031*. El equipo le reembolsa $459.00; le aviso cuando quede.';
    expect(h.texts).toEqual([{ to: SENDER, text }]);
    expect(h.recorded).toEqual([[SENDER, text]]);
    expect(h.acks).toEqual([
      {
        deliveryId: '1',
        body: expect.objectContaining({
          outcome: 'PROVIDER_ACCEPTED',
          providerMessageId: 'wamid.t1',
        }) as unknown,
      },
    ]);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'SENT',
      decision: 'CANCEL_NOTICE',
      ackState: 'ACKED',
      requestId: null,
    });
    // Redelivered: never sent or ACKed twice.
    await h.service.accept(parsed(staffCancelWire('1')));
    expect(h.texts).toHaveLength(1);
    expect(h.acks).toHaveLength(1);
    expectLogsSafe();
  });

  it('unpaid (refund null or nothing pending): only the cancel line', async () => {
    const h = harness();
    await h.service.accept(parsed(staffCancelWire('1', {}, { refund: null })));
    await h.service.accept(
      parsed(staffCancelWire('2', {}, { refund: refund(0) })),
    );
    expect(h.texts.map((m) => m.text)).toEqual([
      'El equipo canceló su pedido *A-2612-000031*.',
      'El equipo canceló su pedido *A-2612-000031*.',
    ]);
  });

  it('tú customer: the tú pair', async () => {
    const h = harness();
    h.state.style = TU;
    await h.service.accept(parsed(staffCancelWire('1')));
    expect(h.texts[0].text).toBe(
      'El equipo canceló tu pedido *A-2612-000031*. El equipo te reembolsa $459.00; te aviso cuando quede.',
    );
  });

  it('a null folio says «su pedido» without a folio', async () => {
    const h = harness();
    await h.service.accept(
      parsed(staffCancelWire('1', {}, { folio: null, refund: null })),
    );
    expect(h.texts[0].text).toBe('El equipo canceló su pedido.');
  });

  it('closed window: STALE (WINDOW_CLOSED), nothing sent (no template)', async () => {
    const h = harness();
    h.state.window = false;
    await h.service.accept(parsed(staffCancelWire('1')));
    expect(h.texts).toEqual([]);
    expect(h.acks.map((a) => a.body.outcome)).toEqual(['STALE']);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'STALE',
      decision: 'WINDOW_CLOSED',
    });
  });

  it('no conversation: STALE (NO_CONVERSATION)', async () => {
    const h = harness();
    await h.service.accept(
      parsed(
        staffCancelWire(
          '1',
          { conversationRef: null },
          { conversationRef: null },
        ),
      ),
    );
    expect(h.texts).toEqual([]);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'STALE',
      decision: 'NO_CONVERSATION',
    });
  });

  it('a HUMAN chat: STALE right away (HUMAN_SESSION), never deferred', async () => {
    const h = harness();
    h.state.human = true;
    await h.service.accept(parsed(staffCancelWire('1')));
    expect(h.texts).toEqual([]);
    expect(h.acks.map((a) => a.body.outcome)).toEqual(['STALE']);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'STALE',
      decision: 'HUMAN_SESSION',
    });
  });

  it('without a handler wired: STALE (UNKNOWN_TYPE), nothing sent (as T19a)', async () => {
    const h = harness({ withHandler: false });
    await h.service.accept(parsed(staffCancelWire('1')));
    expect(h.texts).toEqual([]);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'STALE',
      decision: 'UNKNOWN_TYPE',
    });
  });
});

describe('request.cancelled SYSTEM (receipt auto-rejected by a sale cancel, T19b)', () => {
  beforeEach(() => {
    for (const method of ['log', 'warn', 'error'] as const)
      jest.spyOn(Logger.prototype, method).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('closes the registry request, sends nothing, ACK STALE (REQUEST_CLOSED)', async () => {
    const h = harness();
    await h.store.recordOpenRequest({
      requestId: 'req-r1',
      conversationRef: REF,
      subtype: 'TRANSFER_RECEIPT',
    });
    await h.service.accept(parsed(systemCancelledWire('1')));
    expect(h.texts).toEqual([]);
    expect(h.acks.map((a) => a.body.outcome)).toEqual(['STALE']);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'STALE',
      decision: 'REQUEST_CLOSED',
    });
    await expect(h.store.getRequest('req-r1')).resolves.toMatchObject({
      status: 'CANCELLED',
    });
  });

  it('a STAFF cancel still sends today’s notice', async () => {
    const h = harness();
    await h.service.accept(
      parsed({
        ...systemCancelledWire('1'),
        payload: { requestId: 'req-r1', reason: 'OTHER', cancelledBy: 'STAFF' },
      }),
    );
    expect(h.texts).toEqual([
      {
        to: SENDER,
        text: 'El equipo cerró su consulta. Si necesita algo más, escríbame por aquí.',
      },
    ]);
  });
});

// ------------------------------------------------------------ T19e (S23)

const decisionWire = (
  deliveryId: string,
  type:
    | 'sale.cancel_approved'
    | 'sale.cancel_rejected'
    | 'sale.cancel_still_pending',
  payloadPatch: Record<string, unknown> = {},
  patch: Record<string, unknown> = {},
) => ({
  cursor: `00000000${deliveryId.padStart(4, '0')}`,
  deliveryId,
  type,
  requestId: null,
  saleId: SALE,
  conversationRef: REF,
  notBefore: null,
  expiresAt: null,
  payload: {
    saleId: SALE,
    folio: FOLIO,
    branchName: 'Centro',
    customerFirstName: 'Rosa',
    phoneCountryCode: '52',
    phone: '5550001111',
    conversationRef: REF,
    requestId: '11111111-1111-4111-8111-111111111111',
    requestFolio: 'S-000241',
    ...(type === 'sale.cancel_approved'
      ? {
          canceledAt: '2026-12-10T20:15:00.000Z',
          cancelReason: 'CUSTOMER_REQUEST',
          refund: refund(89800),
        }
      : type === 'sale.cancel_rejected'
        ? {
            rejectedAt: '2026-12-10T20:15:00.000Z',
            customerReason: 'Tu pedido ya está en ruta; te llega hoy.',
          }
        : { requestedAt: '2026-12-10T18:02:11.000Z' }),
    ...payloadPatch,
  },
  ...patch,
});

describe('sale.cancel_approved / _rejected / _still_pending: parser (T19e)', () => {
  it('each parses as a typed sale item (never a rejected page)', () => {
    expect(parseFeedItem(decisionWire('1', 'sale.cancel_approved'))).toEqual({
      type: 'sale.cancel_approved',
      cursor: '000000000001',
      deliveryId: '1',
      requestId: null,
      saleId: SALE,
      conversationRef: REF,
      notBefore: null,
      expiresAt: null,
      payload: {
        saleId: SALE,
        folio: FOLIO,
        requestId: '11111111-1111-4111-8111-111111111111',
        requestFolio: 'S-000241',
        refundPendingCents: 89800,
        deductions: [],
        customerReason: null,
        clabeLast4: null,
      },
    });
    expect(
      parseFeedItem(decisionWire('2', 'sale.cancel_rejected')),
    ).toMatchObject({
      type: 'sale.cancel_rejected',
      payload: {
        customerReason: 'Tu pedido ya está en ruta; te llega hoy.',
        refundPendingCents: null,
      },
    });
    expect(
      parseFeedItem(decisionWire('3', 'sale.cancel_still_pending')),
    ).toMatchObject({ type: 'sale.cancel_still_pending' });
  });

  it('applied deductions are kept (kind, amount, percent)', () => {
    const item = parsed(
      decisionWire('1', 'sale.cancel_approved', {
        refund: {
          ...refund(79900),
          paidCents: 89800,
          deductions: [{ kind: 'SHIPPING', amountCents: 9900, percent: null }],
        },
      }),
    );
    expect(item).toMatchObject({
      payload: {
        refundPendingCents: 79900,
        deductions: [{ kind: 'SHIPPING', amountCents: 9900, percent: null }],
      },
    });
  });

  it('a malformed item is unknown (STALE)', () => {
    expect(
      parseFeedItem(
        decisionWire('1', 'sale.cancel_rejected', {}, { saleId: 7 }),
      ),
    ).toMatchObject({ type: 'unknown', rawType: 'sale.cancel_rejected' });
  });
});

const decisionHarness = (
  options: { stillPending?: () => Promise<boolean> } = {},
) => {
  const store = new InMemoryHumanRequestFeedStore();
  const acks: Array<{ deliveryId: string; body: DeliveryOutcomeInput }> = [];
  const texts: Array<{ to: string; text: string }> = [];
  const recorded: Array<[string, string]> = [];
  const state = {
    human: false,
    window: true,
    style: null as CustomerStyle | null,
  };
  let attempt = 0;
  const stillPending = jest.fn(
    options.stillPending ?? (() => Promise.resolve(true)),
  );
  const handler = new SaleCancelNoticeService({
    isWindowOpen: () => Promise.resolve(state.window),
    customerStyle: () => Promise.resolve(state.style),
    recordNotice: (senderId, text) => {
      recorded.push([senderId, text]);
    },
    cancellationStillPending: stillPending,
  });
  const service = new HumanRequestDeliveryService(
    {
      store,
      client: {
        recordDeliveryOutcome: (deliveryId, body) => {
          acks.push({ deliveryId, body });
          return Promise.resolve<RecordDeliveryOutcomeResult>({
            kind: 'ok',
            response: {
              deliveryId,
              outcome: body.outcome,
              attemptId: body.attemptId,
              ackReceivedAt: null,
            },
          });
        },
        listPendingDeliveries: () => Promise.resolve({ kind: 'ok', items: [] }),
      },
      sender: {
        sendText: (message) => {
          texts.push(message);
          return Promise.resolve({
            providerMessageId: `wamid.t${texts.length}`,
          });
        },
      },
      handoff: { isHumanMode: () => Promise.resolve(state.human) },
      isWindowOpen: () => Promise.resolve(state.window),
      customerStyle: () => Promise.resolve(state.style),
      saleCancel: handler,
    },
    {
      clock: () => NOW,
      random: () => 1,
      newAttemptId: () => {
        attempt += 1;
        return `00000000-0000-4000-8000-${String(attempt).padStart(12, '0')}`;
      },
    },
  );
  return { store, acks, texts, recorded, state, service, stillPending };
};

describe('cancel decision notices (T19e)', () => {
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
  afterEach(() => jest.restoreAllMocks());

  it('approved: «El equipo aprobó la cancelación…» + refund line, recorded, ACK PROVIDER_ACCEPTED once', async () => {
    const h = decisionHarness();
    await h.service.accept(parsed(decisionWire('1', 'sale.cancel_approved')));
    const text =
      'El equipo aprobó la cancelación de su pedido *A-2612-000031*. El equipo le reembolsa $898.00; le aviso cuando quede.';
    expect(h.texts).toEqual([{ to: SENDER, text }]);
    expect(h.recorded).toEqual([[SENDER, text]]);
    expect(h.acks.map((a) => [a.deliveryId, a.body.outcome])).toEqual([
      ['1', 'PROVIDER_ACCEPTED'],
    ]);
    await h.service.accept(parsed(decisionWire('1', 'sale.cancel_approved')));
    expect(h.texts).toHaveLength(1);
    expect(h.acks).toHaveLength(1);
    for (const line of logged) {
      expect(line).not.toContain(SENDER);
      expect(line).not.toContain('5550001111');
      expect(line).not.toContain('en ruta');
    }
  });

  it('approved with a deduction and with nothing paid', async () => {
    const h = decisionHarness();
    await h.service.accept(
      parsed(
        decisionWire('1', 'sale.cancel_approved', {
          refund: {
            ...refund(79900),
            paidCents: 89800,
            deductions: [
              { kind: 'SHIPPING', amountCents: 9900, percent: null },
            ],
          },
        }),
      ),
    );
    await h.service.accept(
      parsed(decisionWire('2', 'sale.cancel_approved', { refund: null })),
    );
    expect(h.texts.map((m) => m.text)).toEqual([
      'El equipo aprobó la cancelación de su pedido *A-2612-000031*. El equipo le reembolsa $799.00 (se descontó el envío, $99.00); le aviso cuando quede.',
      'El equipo aprobó la cancelación de su pedido *A-2612-000031*.',
    ]);
  });

  it('rejected: the staff reason verbatim (never restyled), the order goes on', async () => {
    const h = decisionHarness();
    h.state.style = TU;
    await h.service.accept(
      parsed(
        decisionWire('1', 'sale.cancel_rejected', {
          customerReason: 'Su pedido ya salió con el repartidor.',
        }),
      ),
    );
    expect(h.texts[0].text).toBe(
      'El equipo no aprobó la cancelación de tu pedido *A-2612-000031*: Su pedido ya salió con el repartidor. Tu pedido sigue en curso.',
    );
    expect(h.recorded).toHaveLength(1);
  });

  it('rejected, usted', async () => {
    const h = decisionHarness();
    await h.service.accept(parsed(decisionWire('1', 'sale.cancel_rejected')));
    expect(h.texts[0].text).toBe(
      'El equipo no aprobó la cancelación de su pedido *A-2612-000031*: Tu pedido ya está en ruta; te llega hoy. Su pedido sigue en curso.',
    );
  });

  it('still pending: sent only while the history still shows the request open', async () => {
    const h = decisionHarness();
    await h.service.accept(
      parsed(decisionWire('1', 'sale.cancel_still_pending')),
    );
    expect(h.texts.map((m) => m.text)).toEqual([
      'Su solicitud de cancelación del pedido *A-2612-000031* sigue en revisión; le aviso en cuanto el equipo responda.',
    ]);
    expect(h.stillPending).toHaveBeenCalledWith(SENDER, SALE);
    expect(h.recorded).toHaveLength(1);
  });

  it('still pending but already decided or withdrawn: STALE (REQUEST_CLOSED), nothing sent', async () => {
    const h = decisionHarness({ stillPending: () => Promise.resolve(false) });
    await h.service.accept(
      parsed(decisionWire('1', 'sale.cancel_still_pending')),
    );
    expect(h.texts).toEqual([]);
    expect(h.acks.map((a) => a.body.outcome)).toEqual(['STALE']);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'STALE',
      decision: 'REQUEST_CLOSED',
    });
  });

  it('still pending with an unreadable history: STALE, nothing sent (never a wrong «sigue en revisión»)', async () => {
    const h = decisionHarness({
      stillPending: () => Promise.reject(new Error('down')),
    });
    await h.service.accept(
      parsed(decisionWire('1', 'sale.cancel_still_pending')),
    );
    expect(h.texts).toEqual([]);
    expect(h.acks.map((a) => a.body.outcome)).toEqual(['STALE']);
  });

  it('closed window / HUMAN chat / no conversation: STALE, never deferred', async () => {
    const h = decisionHarness();
    h.state.window = false;
    await h.service.accept(parsed(decisionWire('1', 'sale.cancel_approved')));
    h.state.window = true;
    h.state.human = true;
    await h.service.accept(parsed(decisionWire('2', 'sale.cancel_rejected')));
    h.state.human = false;
    await h.service.accept(
      parsed(
        decisionWire(
          '3',
          'sale.cancel_still_pending',
          { conversationRef: null },
          { conversationRef: null },
        ),
      ),
    );
    expect(h.texts).toEqual([]);
    expect(h.acks.map((a) => a.body.outcome)).toEqual([
      'STALE',
      'STALE',
      'STALE',
    ]);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      decision: 'WINDOW_CLOSED',
    });
    await expect(h.store.getDelivery('2')).resolves.toMatchObject({
      decision: 'HUMAN_SESSION',
    });
    await expect(h.store.getDelivery('3')).resolves.toMatchObject({
      decision: 'NO_CONVERSATION',
    });
  });

  it('without a handler (flag off): STALE (UNKNOWN_TYPE), nothing sent', async () => {
    const h = harness({ withHandler: false });
    await h.service.accept(parsed(decisionWire('1', 'sale.cancel_approved')));
    expect(h.texts).toEqual([]);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'STALE',
      decision: 'UNKNOWN_TYPE',
    });
  });
});

const MASKED = {
  type: 'BANK_TRANSFER',
  holderName: 'Juan Pérez López',
  bankName: 'BBVA MEXICO',
  clabeLast4: '1234',
};

const settledWire = (
  deliveryId: string,
  payloadPatch: Record<string, unknown> = {},
  patch: Record<string, unknown> = {},
) => ({
  cursor: `00000000${deliveryId.padStart(4, '0')}`,
  deliveryId,
  type: 'refund.settled',
  requestId: null,
  saleId: SALE,
  conversationRef: REF,
  notBefore: null,
  expiresAt: null,
  payload: {
    saleId: SALE,
    folio: FOLIO,
    branchName: 'Centro',
    customerFirstName: 'Rosa',
    phoneCountryCode: '52',
    phone: '5550001111',
    conversationRef: REF,
    refundId: 'cmw1',
    amountCents: 79900,
    method: 'BANK_TRANSFER',
    reference: 'SPEI 0012345678',
    settledAt: '2026-12-11T16:30:00.000Z',
    destination: MASKED,
    settlements: [
      {
        amountCents: 79900,
        method: 'BANK_TRANSFER',
        reference: 'SPEI 0012345678',
        settledAt: '2026-12-11T16:30:00.000Z',
      },
    ],
    ...payloadPatch,
  },
  ...patch,
});

describe('refund.settled (T19f; contract §7.5)', () => {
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
  afterEach(() => jest.restoreAllMocks());

  it('parses as a typed sale item: amount and the masked account only (no holder, no phone kept)', () => {
    expect(parseFeedItem(settledWire('1'))).toEqual({
      type: 'refund.settled',
      cursor: '000000000001',
      deliveryId: '1',
      requestId: null,
      saleId: SALE,
      conversationRef: REF,
      notBefore: null,
      expiresAt: null,
      payload: {
        saleId: SALE,
        folio: FOLIO,
        refundId: 'cmw1',
        amountCents: 79900,
        clabeLast4: '1234',
        // T19j (W3): the parts from settlements[] (amounts only).
        parts: {
          bankCents: 79900,
          transferCents: 0,
          creditCents: 0,
          otherCents: 0,
        },
      },
    });
  });

  it('a null or non-bank destination has no account; a malformed item is unknown (STALE)', () => {
    expect(
      parseFeedItem(settledWire('1', { destination: null })),
    ).toMatchObject({ payload: { clabeLast4: null } });
    expect(
      parseFeedItem(
        settledWire('2', { destination: { type: 'STORE_CREDIT' } }),
      ),
    ).toMatchObject({ payload: { clabeLast4: null } });
    expect(
      parseFeedItem(settledWire('3', { amountCents: 'mucho' })),
    ).toMatchObject({ type: 'unknown', rawType: 'refund.settled' });
    expect(parseFeedItem(settledWire('4', {}, { saleId: 7 }))).toMatchObject({
      type: 'unknown',
    });
  });

  it('«Listo, el equipo ya le reembolsó $X de su pedido *A-…* a la cuenta terminación 1234.», recorded, ACK PROVIDER_ACCEPTED once', async () => {
    const h = decisionHarness();
    await h.service.accept(parsed(settledWire('1')));
    const text =
      'Listo, el equipo ya le reembolsó $799.00 de su pedido *A-2612-000031* a la cuenta terminación 1234.';
    expect(h.texts).toEqual([{ to: SENDER, text }]);
    expect(h.recorded).toEqual([[SENDER, text]]);
    expect(h.acks.map((a) => [a.deliveryId, a.body.outcome])).toEqual([
      ['1', 'PROVIDER_ACCEPTED'],
    ]);
    await h.service.accept(parsed(settledWire('1')));
    expect(h.texts).toHaveLength(1);
    expect(h.acks).toHaveLength(1);
    for (const line of logged) {
      expect(line).not.toContain(SENDER);
      expect(line).not.toContain('5550001111');
      expect(line).not.toContain('Juan Pérez');
    }
  });

  it('tú pair; without an account (staff cancel without destination) only the amount', async () => {
    const h = decisionHarness();
    h.state.style = TU;
    await h.service.accept(parsed(settledWire('1')));
    h.state.style = null;
    await h.service.accept(parsed(settledWire('2', { destination: null })));
    expect(h.texts.map((m) => m.text)).toEqual([
      'Listo, el equipo ya te reembolsó $799.00 de tu pedido *A-2612-000031* a la cuenta terminación 1234.',
      'Listo, el equipo ya le reembolsó $799.00 de su pedido *A-2612-000031*.',
    ]);
  });

  it('closed window / HUMAN chat / no conversation: STALE, never deferred', async () => {
    const h = decisionHarness();
    h.state.window = false;
    await h.service.accept(parsed(settledWire('1')));
    h.state.window = true;
    h.state.human = true;
    await h.service.accept(parsed(settledWire('2')));
    h.state.human = false;
    await h.service.accept(
      parsed(
        settledWire('3', { conversationRef: null }, { conversationRef: null }),
      ),
    );
    expect(h.texts).toEqual([]);
    expect(h.acks.map((a) => a.body.outcome)).toEqual([
      'STALE',
      'STALE',
      'STALE',
    ]);
  });

  it('without a handler (flag off): STALE (UNKNOWN_TYPE), nothing sent', async () => {
    const h = harness({ withHandler: false });
    await h.service.accept(parsed(settledWire('1')));
    expect(h.texts).toEqual([]);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'STALE',
      decision: 'UNKNOWN_TYPE',
    });
  });
});

describe('approved notice with the masked account (T19f)', () => {
  beforeEach(() => {
    for (const method of ['log', 'warn'] as const)
      jest.spyOn(Logger.prototype, method).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('sale.cancel_approved with a BANK_TRANSFER destination names «la cuenta terminación 1234»', async () => {
    const h = decisionHarness();
    await h.service.accept(
      parsed(
        decisionWire('1', 'sale.cancel_approved', {
          refund: { ...refund(89800), destination: MASKED },
        }),
      ),
    );
    expect(h.texts[0].text).toBe(
      'El equipo aprobó la cancelación de su pedido *A-2612-000031*. El equipo le reembolsa $898.00 a la cuenta terminación 1234; le aviso cuando quede.',
    );
  });
});
