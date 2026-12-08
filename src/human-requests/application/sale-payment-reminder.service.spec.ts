import { Logger } from '@nestjs/common';
import type {
  DeliveryOutcomeInput,
  FeedItem,
  RecordDeliveryOutcomeResult,
} from '../../chatbot-api/domain/dtos/human-requests.dto';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import type { CustomerStyle } from '../../customer-profile/domain/notice-style';
import type { PaymentResumeStep } from '../../llm-agent/application/payment-resume-step';
import { InMemoryHumanRequestFeedStore } from '../infrastructure/in-memory-human-request-feed.store';
import { HumanRequestDeliveryService } from './human-request-delivery.service';
import type { PayInStoreSaleRecord } from './sale-pickup-notice.service';
import { SalePaymentReminderService } from './sale-payment-reminder.service';

/**
 * Audit S25a (odd/tasks/audit-fixes.md; backend contract v0.3, L30): the
 * `sale.payment_reminder` feed items. AFTER_ORDER only inside the 24 h window
 * (and not once the customer wrote after the order); BEFORE_DUE as free text
 * with «Vence …» inside the window, as the `pedido_pago_pendiente` template
 * outside it. Re-checked live (order history `paymentState`) before any send:
 * anything but PENDING is STALE. Never deferred (like the pickup notices).
 */

const SENDER = '5215550001111';
const REF = `wa:${SENDER}`;
const SALE = '8c1d0000-1111-4222-8333-444455556666';
const KEY = '7b1d0000-1111-4222-8333-444455556666';
const FOLIO = 'A-202612-000003';
// The order: 10:00 a. m. in Mexico City (UTC-6).
const CONFIRMED_AT = '2026-12-08T16:00:00.000Z';
// Due: Thursday 10 December, 12:30 p. m. local.
const DUE_AT = '2026-12-10T18:30:00.000Z';
const NOW = new Date('2026-12-08T19:00:00.000Z');
const TU: CustomerStyle = { register: 'tu', emojis: false, tone: 'casual' };

const AFTER_ORDER =
  '¡Hola! Su pedido A-202612-000003 por $719.00 sigue pendiente de pago. Cuando quiera le paso los datos para la transferencia.';
const AFTER_ORDER_TU =
  '¡Hola! Tu pedido A-202612-000003 por $719.00 sigue pendiente de pago. Cuando quieras te paso los datos para la transferencia.';
const BEFORE_DUE = `${AFTER_ORDER} Vence el jueves 10 de diciembre a las 12:30 p. m.`;
const TRANSFER_BUTTON = { id: `pay:transfer:${SALE}`, title: 'Transferencia' };
const IN_STORE_BUTTON = {
  id: `pay:in_store:${SALE}`,
  title: 'Pagar en tienda',
};

type Kind = 'AFTER_ORDER' | 'BEFORE_DUE';

const reminder = (
  deliveryId: string,
  kind: Kind,
  patch: { conversationRef?: string | null; folio?: string | null } = {},
): FeedItem => {
  const conversationRef =
    patch.conversationRef === undefined ? REF : patch.conversationRef;
  return {
    type: 'sale.payment_reminder',
    cursor: `00000000${deliveryId.padStart(4, '0')}`,
    deliveryId,
    requestId: null,
    saleId: SALE,
    conversationRef,
    notBefore: null,
    expiresAt: null,
    payload: {
      saleId: SALE,
      folio: patch.folio === undefined ? FOLIO : patch.folio,
      totalCents: 71900,
      dueAt: DUE_AT,
      kind,
    },
  };
};

const historyRow = (
  patch: Partial<OrderHistoryResponse> = {},
): OrderHistoryResponse => ({
  saleId: SALE,
  folio: FOLIO,
  confirmedAt: CONFIRMED_AT,
  channel: 'ONLINE',
  deliveryStatus: 'PENDING',
  paymentStatus: 'CREDIT',
  totalCents: 71900,
  paidCents: 0,
  debtCents: 71900,
  items: [],
  payments: [],
  shippingAddress: null,
  paymentDueAt: DUE_AT,
  paymentState: 'PENDING',
  ...patch,
});

interface SentInteractive {
  to: string;
  body: string;
  interactive: {
    type: 'buttons';
    buttons: Array<{ id: string; title: string }>;
  };
  shortBody?: string;
}
interface SentTemplate {
  to: string;
  templateName: string;
  languageCode: string;
  bodyParameters: string[];
}

const harness = () => {
  const store = new InMemoryHumanRequestFeedStore();
  const acks: Array<{ deliveryId: string; body: DeliveryOutcomeInput }> = [];
  const texts: Array<{ to: string; text: string }> = [];
  const interactive: SentInteractive[] = [];
  const templates: SentTemplate[] = [];
  const recorded: Array<{
    senderId: string;
    text: string;
    step: PaymentResumeStep;
  }> = [];
  const historyReads: Array<[string, string]> = [];
  const state = {
    human: false,
    window: true,
    style: null as CustomerStyle | null,
    record: {
      saleId: SALE,
      paid: false,
      checkoutKey: null,
      pickupLocation: null,
    } as PayInStoreSaleRecord | null,
    history: [historyRow()] as OrderHistoryResponse[],
    historyFails: false,
    // The customer's last message: the «sí» that placed the order.
    lastInbound: new Date('2026-12-08T15:59:40.000Z') as Date | null,
  };
  let attempt = 0;
  const handler = new SalePaymentReminderService({
    placedSale: (senderId) => {
      expect(senderId).toBe(SENDER);
      return Promise.resolve(state.record);
    },
    api: {
      getOrderHistory: (phone: string, cc: string) => {
        historyReads.push([phone, cc]);
        return state.historyFails
          ? Promise.reject(new Error('backend down'))
          : Promise.resolve(state.history);
      },
    },
    isWindowOpen: () => Promise.resolve(state.window),
    lastCustomerMessageAt: () => Promise.resolve(state.lastInbound),
    customerStyle: () => Promise.resolve(state.style),
    paymentResume: {
      recordPaymentResume: (senderId, text, step) => {
        recorded.push({ senderId, text, step });
      },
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
        sendInteractive: (message) => {
          interactive.push(message as SentInteractive);
          const id = `wamid.i${interactive.length}`;
          return Promise.resolve({
            providerMessageId: id,
            providerMessageIds: [id],
          });
        },
        sendTemplate: (message: SentTemplate) => {
          templates.push(message);
          return Promise.resolve({
            providerMessageId: `wamid.tpl${templates.length}`,
          });
        },
      },
      handoff: { isHumanMode: () => Promise.resolve(state.human) },
      isWindowOpen: () => Promise.resolve(state.window),
      customerStyle: () => Promise.resolve(state.style),
      salePaymentReminder: handler,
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
  return {
    store,
    acks,
    texts,
    interactive,
    templates,
    recorded,
    historyReads,
    state,
    service,
  };
};

describe('sale.payment_reminder (audit S25a)', () => {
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
    for (const line of logged) expect(line).not.toContain(SENDER);
  };

  const expectStale = async (
    h: ReturnType<typeof harness>,
    decision: string,
  ) => {
    expect(h.texts).toEqual([]);
    expect(h.interactive).toEqual([]);
    expect(h.templates).toEqual([]);
    expect(h.recorded).toEqual([]);
    expect(h.acks.map((a) => a.body.outcome)).toEqual(['STALE']);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'STALE',
      decision,
      ackState: 'ACKED',
    });
    expectLogsSafe();
  };

  it('AFTER_ORDER inside the window: exact text + [Transferencia], recorded with the payment offer, ACK PROVIDER_ACCEPTED once', async () => {
    const h = harness();
    await h.service.accept(reminder('1', 'AFTER_ORDER'));
    expect(h.interactive).toEqual([
      {
        to: SENDER,
        body: AFTER_ORDER,
        interactive: { type: 'buttons', buttons: [TRANSFER_BUTTON] },
        shortBody: '¿Cómo desea pagar?',
      },
    ]);
    expect(h.texts).toEqual([]);
    expect(h.historyReads).toEqual([['5550001111', '52']]);
    expect(h.recorded).toEqual([
      {
        senderId: SENDER,
        text: AFTER_ORDER,
        step: expect.objectContaining({
          paymentOffer: { saleId: SALE },
          buttons: [TRANSFER_BUTTON],
        }) as unknown,
      },
    ]);
    expect(h.acks).toEqual([
      {
        deliveryId: '1',
        body: expect.objectContaining({
          outcome: 'PROVIDER_ACCEPTED',
          providerMessageId: 'wamid.i1',
        }) as unknown,
      },
    ]);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'SENT',
      decision: 'PAYMENT_REMINDER',
      ackState: 'ACKED',
      requestId: null,
      conversationRef: REF,
    });
    // Redelivered: never sent or ACKed twice.
    await h.service.accept(reminder('1', 'AFTER_ORDER'));
    expect(h.interactive).toHaveLength(1);
    expect(h.acks).toHaveLength(1);
    expectLogsSafe();
  });

  it('AFTER_ORDER in tú for a tú customer', async () => {
    const h = harness();
    h.state.style = TU;
    await h.service.accept(reminder('1', 'AFTER_ORDER'));
    expect(h.interactive[0].body).toBe(AFTER_ORDER_TU);
    expect(h.interactive[0].shortBody).toBe('¿Cómo deseas pagar?');
  });

  it('a pickup order also offers [Pagar en tienda] (the payment buttons of the order)', async () => {
    const h = harness();
    h.state.record = { ...h.state.record!, checkoutKey: KEY };
    await h.service.accept(reminder('1', 'AFTER_ORDER'));
    expect(h.interactive[0].interactive.buttons).toEqual([
      TRANSFER_BUTTON,
      IN_STORE_BUTTON,
    ]);
  });

  it('a null folio says «Su pedido por …»', async () => {
    const h = harness();
    await h.service.accept(reminder('1', 'AFTER_ORDER', { folio: null }));
    expect(h.interactive[0].body).toBe(
      '¡Hola! Su pedido por $719.00 sigue pendiente de pago. Cuando quiera le paso los datos para la transferencia.',
    );
  });

  it('AFTER_ORDER outside the window is not sent: STALE (WINDOW_CLOSED), no template', async () => {
    const h = harness();
    h.state.window = false;
    await h.service.accept(reminder('1', 'AFTER_ORDER'));
    await expectStale(h, 'WINDOW_CLOSED');
  });

  it('AFTER_ORDER once the customer wrote after the order: skipped, STALE (CUSTOMER_REPLIED)', async () => {
    const h = harness();
    h.state.lastInbound = new Date('2026-12-08T17:10:00.000Z');
    await h.service.accept(reminder('1', 'AFTER_ORDER'));
    await expectStale(h, 'CUSTOMER_REPLIED');
  });

  it('BEFORE_DUE inside the window: the same text plus «Vence …», with the buttons (a later message does not skip it)', async () => {
    const h = harness();
    h.state.lastInbound = new Date('2026-12-09T20:00:00.000Z');
    await h.service.accept(reminder('1', 'BEFORE_DUE'));
    expect(h.interactive).toEqual([
      {
        to: SENDER,
        body: BEFORE_DUE,
        interactive: { type: 'buttons', buttons: [TRANSFER_BUTTON] },
        shortBody: '¿Cómo desea pagar?',
      },
    ]);
    expect(h.recorded).toHaveLength(1);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'SENT',
      decision: 'PAYMENT_REMINDER',
    });
  });

  it('BEFORE_DUE in tú', async () => {
    const h = harness();
    h.state.style = TU;
    await h.service.accept(reminder('1', 'BEFORE_DUE'));
    expect(h.interactive[0].body).toBe(
      `${AFTER_ORDER_TU} Vence el jueves 10 de diciembre a las 12:30 p. m.`,
    );
  });

  it('BEFORE_DUE outside the window: template pedido_pago_pendiente (es_MX) with folio, total, due date', async () => {
    const h = harness();
    h.state.window = false;
    await h.service.accept(reminder('1', 'BEFORE_DUE'));
    expect(h.templates).toEqual([
      {
        to: SENDER,
        templateName: 'pedido_pago_pendiente',
        languageCode: 'es_MX',
        bodyParameters: [
          FOLIO,
          '$719.00',
          'el jueves 10 de diciembre a las 12:30 p. m.',
        ],
      },
    ]);
    expect(h.interactive).toEqual([]);
    expect(h.texts).toEqual([]);
    expect(h.acks.map((a) => a.body.outcome)).toEqual(['PROVIDER_ACCEPTED']);
    await expect(h.store.getDelivery('1')).resolves.toMatchObject({
      localState: 'SENT',
      decision: 'PAYMENT_REMINDER',
    });
    // The template is recorded with the offer, so a typed reply answers it.
    expect(h.recorded).toEqual([
      expect.objectContaining({
        senderId: SENDER,
        step: expect.objectContaining({
          paymentOffer: { saleId: SALE },
        }) as unknown,
      }),
    ]);
  });

  it('the due date of the live order wins over the item', async () => {
    const h = harness();
    h.state.window = false;
    h.state.history = [
      historyRow({ paymentDueAt: '2026-12-11T19:00:00.000Z' }),
    ];
    await h.service.accept(reminder('1', 'BEFORE_DUE'));
    expect(h.templates[0].bodyParameters[2]).toBe(
      'el viernes 11 de diciembre a la 1:00 p. m.',
    );
  });

  it('BEFORE_DUE outside the window without a folio: STALE (WINDOW_CLOSED)', async () => {
    const h = harness();
    h.state.window = false;
    await h.service.accept(reminder('1', 'BEFORE_DUE', { folio: null }));
    await expectStale(h, 'WINDOW_CLOSED');
  });

  it.each<[string, Kind, string]>([
    ['PAID', 'AFTER_ORDER', 'SALE_CLOSED'],
    ['CANCELED', 'AFTER_ORDER', 'SALE_CLOSED'],
    ['RECEIPT_PENDING', 'AFTER_ORDER', 'PAYMENT_NOT_PENDING'],
    ['PARTIALLY_PAID', 'AFTER_ORDER', 'PAYMENT_NOT_PENDING'],
    ['PAID', 'BEFORE_DUE', 'SALE_CLOSED'],
    ['CANCELED', 'BEFORE_DUE', 'SALE_CLOSED'],
    ['RECEIPT_PENDING', 'BEFORE_DUE', 'PAYMENT_NOT_PENDING'],
  ])(
    'paymentState %s (%s): STALE (%s), nothing sent',
    async (paymentState, kind, decision) => {
      const h = harness();
      h.state.history = [
        historyRow({
          paymentState: paymentState as OrderHistoryResponse['paymentState'],
        }),
      ];
      await h.service.accept(reminder('1', kind));
      await expectStale(h, decision);
    },
  );

  it('paymentState PAID outside the window: no template either', async () => {
    const h = harness();
    h.state.window = false;
    h.state.history = [historyRow({ paymentState: 'PAID' })];
    await h.service.accept(reminder('1', 'BEFORE_DUE'));
    await expectStale(h, 'SALE_CLOSED');
  });

  it('a history without paymentState (older backend) is not PENDING: STALE (PAYMENT_NOT_PENDING)', async () => {
    const h = harness();
    const row: Partial<OrderHistoryResponse> = historyRow();
    delete row.paymentState;
    h.state.history = [row as OrderHistoryResponse];
    await h.service.accept(reminder('1', 'AFTER_ORDER'));
    await expectStale(h, 'PAYMENT_NOT_PENDING');
  });

  it.each(['AFTER_ORDER', 'BEFORE_DUE'] as const)(
    'PENDING but the live paymentDueAt is null (switched to pay in store): STALE (PAYMENT_NOT_PENDING), nothing sent (%s)',
    async (kind) => {
      const h = harness();
      h.state.history = [historyRow({ paymentDueAt: null })];
      await h.service.accept(reminder('1', kind));
      await expectStale(h, 'PAYMENT_NOT_PENDING');
    },
  );

  it('PENDING without the live paymentDueAt field (older backend): STALE (PAYMENT_NOT_PENDING)', async () => {
    const h = harness();
    const row: Partial<OrderHistoryResponse> = historyRow();
    delete row.paymentDueAt;
    h.state.history = [row as OrderHistoryResponse];
    await h.service.accept(reminder('1', 'AFTER_ORDER'));
    await expectStale(h, 'PAYMENT_NOT_PENDING');
  });

  it('a sale missing from the order history: STALE (SALE_UNKNOWN)', async () => {
    const h = harness();
    h.state.history = [historyRow({ saleId: KEY })];
    await h.service.accept(reminder('1', 'AFTER_ORDER'));
    await expectStale(h, 'SALE_UNKNOWN');
  });

  it('locally paid: STALE (SALE_CLOSED) without reading the backend', async () => {
    const h = harness();
    h.state.record = { ...h.state.record!, paid: true };
    await h.service.accept(reminder('1', 'AFTER_ORDER'));
    await expectStale(h, 'SALE_CLOSED');
    expect(h.historyReads).toEqual([]);
  });

  it('not the conversation placed order: STALE (SALE_UNKNOWN)', async () => {
    const h = harness();
    h.state.record = { ...h.state.record!, saleId: KEY };
    await h.service.accept(reminder('1', 'AFTER_ORDER'));
    await expectStale(h, 'SALE_UNKNOWN');
  });

  it('a null conversationRef is not deliverable: STALE (NO_CONVERSATION)', async () => {
    const h = harness();
    await h.service.accept(
      reminder('1', 'AFTER_ORDER', { conversationRef: null }),
    );
    await expectStale(h, 'NO_CONVERSATION');
    expect(h.historyReads).toEqual([]);
  });

  it.each<Kind>(['AFTER_ORDER', 'BEFORE_DUE'])(
    '%s in a HUMAN session is held like the pickup notices: STALE (HUMAN_SESSION), never DEFERRED',
    async (kind) => {
      const h = harness();
      h.state.human = true;
      await h.service.accept(reminder('1', kind));
      await expectStale(h, 'HUMAN_SESSION');
    },
  );

  it('a failed order history read rejects (the feed retries); nothing sent or ACKed', async () => {
    const h = harness();
    h.state.historyFails = true;
    await expect(
      h.service.accept(reminder('1', 'AFTER_ORDER')),
    ).rejects.toThrow();
    expect(h.interactive).toEqual([]);
    expect(h.acks).toEqual([]);
  });
});
