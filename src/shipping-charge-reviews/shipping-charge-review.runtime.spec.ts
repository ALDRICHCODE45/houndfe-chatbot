import type { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import type {
  ChatbotApiClient,
  ShippingChargeDecisionsClient,
} from '../chatbot-api/domain/chatbot-api.client';
import type { HandoffModeService } from '../conversation/application/handoff-mode.service';
import { PostgresCustomerInboundObservationStore } from '../human-decisions/infrastructure/postgres-customer-inbound-observation.store';
import type { WhatsappSenderPort } from '../whatsapp/domain/whatsapp-sender.port';
import type { ShippingChargeReviewNotifier } from './application/shipping-charge-review-notifier';
import { ShippingChargeReviewPoller } from './application/shipping-charge-review-poller';
import type { ShippingChargeReviewRequesterRow } from './domain/shipping-charge-review-requester';
import { ShippingChargeReviewResumeRegistry } from './domain/shipping-charge-review-resume';
import { InMemoryShippingChargeReviewRequesterStore } from './infrastructure/in-memory-shipping-charge-review-requester.store';
import { ShippingChargeReviewRuntime } from './shipping-charge-review.runtime';

const SOURCE = '6f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b';
const DECISION = 'a1b2c3d4-1111-4222-8333-444455556666';
const SENDER = '5215512345678';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const ADDRESS = '33333333-3333-4333-8333-333333333333';

function build(
  phone: unknown = '123456789',
  overrides: {
    store?: InMemoryShippingChargeReviewRequesterStore;
    sender?: WhatsappSenderPort;
    decisions?: ShippingChargeDecisionsClient;
    resume?: ShippingChargeReviewResumeRegistry;
  } = {},
) {
  const config = { get: () => phone } as unknown as ConfigService;
  return new ShippingChargeReviewRuntime(
    config,
    {} as Pool,
    overrides.store ?? new InMemoryShippingChargeReviewRequesterStore(),
    overrides.decisions ?? {
      getShippingChargeDecision: jest.fn(),
    },
    {
      recordRestockApplicationOutcome: jest.fn().mockResolvedValue({}),
    } as unknown as ChatbotApiClient,
    overrides.sender ?? ({} as WhatsappSenderPort),
    {},
    {
      isHumanMode: () => Promise.resolve(false),
    } as unknown as HandoffModeService,
    undefined,
    overrides.resume,
  );
}

const resolvedRow = (): ShippingChargeReviewRequesterRow => ({
  sourceRequestId: SOURCE,
  senderId: SENDER,
  pinsKey: 'a'.repeat(64),
  intake: {
    sourceRequestId: SOURCE,
    type: 'SHIPPING_CHARGE',
    phoneCountryCode: '52',
    phone: '5512345678',
    conversationRef: `wa:${SENDER}`,
    lastCustomerMessageAt: '2026-12-03T17:30:00.000Z',
    items: [{ productId: PRODUCT, quantity: 2 }],
    destination: { shippingAddressId: ADDRESS },
    expectedTotalCents: 120000,
  },
  summary: '2 productos · CP 06700',
  pins: {
    cartLines: [
      {
        productId: PRODUCT,
        quantity: 2,
        unitPriceCents: 60000,
        finalPriceCents: 120000,
      },
    ],
    destination: {
      kind: 'saved',
      addressId: ADDRESS,
      version: '2026-06-22T00:00:00.000Z',
    },
  },
  decisionId: DECISION,
  requestId: 'request-1',
  folio: 'S-1',
  intakeOutcome: 'CREATED',
  status: 'RESOLVED',
  lastPolledAt: null,
  resolution: {
    source: 'REVIEW',
    outcome: 'APPROVED',
    resolvedAt: new Date(Date.now() - 60_000).toISOString(),
    zoneStatus: 'FREE',
    quoteId: 'shq_1',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    costCents: 0,
    creditCents: 0,
    customerChargeCents: 0,
    currency: 'MXN',
    option: null,
    eta: { days: 2, reason: null },
    support: null,
  },
  applyBefore: new Date(Date.now() + 86_340_000).toISOString(),
  channel: null,
  attemptId: null,
  attemptedAt: null,
  deliveryOutcome: null,
  providerMessageId: null,
  providerAcceptedObservedAt: null,
  notifiedAt: null,
  ackOutcome: null,
  ackedAt: null,
  createdAt: '2026-12-03T17:30:00.000Z',
  updatedAt: '2026-12-03T17:30:00.000Z',
});

describe('ShippingChargeReviewRuntime (phase 2 S4)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('starts the poller once on boot and drains it on shutdown', async () => {
    const start = jest
      .spyOn(ShippingChargeReviewPoller.prototype, 'start')
      .mockImplementation();
    const stop = jest
      .spyOn(ShippingChargeReviewPoller.prototype, 'stop')
      .mockResolvedValue();
    const runtime = build();
    runtime.onApplicationBootstrap();
    runtime.onApplicationBootstrap();
    expect(start).toHaveBeenCalledTimes(1);
    await runtime.onModuleDestroy();
    runtime.onApplicationBootstrap();
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('fails startup without the Meta receiving phone identity', () => {
    expect(() => build('  ').onApplicationBootstrap()).toThrow(
      'SHIPPING_CHARGE runtime requires the Meta receiving phone identity',
    );
  });

  describe('wiring', () => {
    const run = async (
      registry: ShippingChargeReviewResumeRegistry | undefined,
      row: ShippingChargeReviewRequesterRow = resolvedRow(),
      decisions?: ShippingChargeDecisionsClient,
    ) => {
      let notifier!: Pick<ShippingChargeReviewNotifier, 'process'>;
      jest
        .spyOn(ShippingChargeReviewPoller.prototype, 'start')
        .mockImplementation(function (this: ShippingChargeReviewPoller) {
          notifier = (this as unknown as { notifier: typeof notifier })
            .notifier;
        });
      jest
        .spyOn(ShippingChargeReviewPoller.prototype, 'stop')
        .mockResolvedValue();
      jest
        .spyOn(PostgresCustomerInboundObservationStore.prototype, 'readLatest')
        .mockResolvedValue({
          kind: 'found',
          observation: {
            senderId: SENDER,
            receivingPhoneNumberId: '123456789',
            messageId: 'wamid.in',
            providerTimestampSeconds: String(
              Math.floor(Date.now() / 1000) - 60,
            ),
            observedAt: new Date().toISOString(),
          },
        });
      const store = new InMemoryShippingChargeReviewRequesterStore();
      store.rows.set(SOURCE, row);
      const sender = {
        sendText: jest.fn().mockResolvedValue({ providerMessageId: 'w.t' }),
        sendTemplate: jest
          .fn()
          .mockResolvedValue({ providerMessageId: 'w.tpl' }),
        sendInteractive: jest.fn().mockResolvedValue({
          providerMessageId: 'w.i',
          providerMessageIds: ['w.i'],
        }),
      };
      const runtime = build('123456789', {
        store,
        sender: sender as unknown as WhatsappSenderPort,
        ...(registry === undefined ? {} : { resume: registry }),
        ...(decisions === undefined ? {} : { decisions }),
      });
      runtime.onApplicationBootstrap();
      await notifier.process(row);
      await runtime.onModuleDestroy();
      return { sender, store };
    };

    it('polls through the SHIPPING_CHARGE decisions port by review id', async () => {
      const getShippingChargeDecision = jest
        .fn()
        .mockRejectedValue(new Error('down'));
      const { store } = await run(
        undefined,
        {
          ...resolvedRow(),
          status: 'PENDING',
          resolution: null,
          applyBefore: null,
        },
        { getShippingChargeDecision },
      );
      expect(getShippingChargeDecision).toHaveBeenCalledWith(DECISION);
      expect(store.rows.get(SOURCE)?.status).toBe('PENDING');
    });

    it('resolves the registered resumer at call time and sends the summary with buttons', async () => {
      const registry = new ShippingChargeReviewResumeRegistry();
      const arm = jest.fn();
      const prepare = jest.fn().mockResolvedValue({
        kind: 'resumed',
        resume: {
          summary: {
            text: 'Resumen de su pedido:',
            buttons: [{ id: 'order_confirm:r', title: '✅ Confirmar pedido' }],
            prompt: '¿Confirma su pedido?',
          },
          arm,
          discard: jest.fn(),
        },
      });
      registry.register({ prepare });
      const { sender } = await run(registry);
      expect(prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          senderId: SENDER,
          sourceRequestId: SOURCE,
          receivingPhoneNumberId: '123456789',
        }),
      );
      expect(sender.sendText).toHaveBeenCalledWith({
        to: SENDER,
        text: '¡Listo! Nuestro equipo revisó el costo de envío de su pedido.',
      });
      expect(sender.sendInteractive).toHaveBeenCalledTimes(1);
      expect(arm).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['no registry', undefined],
      ['no registered resumer', new ShippingChargeReviewResumeRegistry()],
    ] as const)(
      '%s: the «pídame de nuevo» notice, no summary',
      async (_label, registry) => {
        const { sender } = await run(registry);
        expect(sender.sendText).toHaveBeenCalledWith({
          to: SENDER,
          text: '¡Listo! Nuestro equipo revisó el costo de envío de su pedido. Pídame de nuevo el envío y le muestro el costo.',
        });
        expect(sender.sendInteractive).not.toHaveBeenCalled();
      },
    );
  });
});
