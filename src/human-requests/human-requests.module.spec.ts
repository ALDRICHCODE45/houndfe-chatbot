import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import {
  CHATBOT_API_CLIENT,
  HUMAN_REQUESTS_CLIENT,
} from '../chatbot-api/domain/chatbot-api.client';
import { CONVERSATION_STORE } from '../conversation/domain/conversation-store';
import { PG_POOL } from '../database/postgres-pool.provider';
import { WHATSAPP_SENDER } from '../whatsapp/domain/whatsapp-sender.port';
import type { BackendOutboxEntry } from '../backend-outbox/domain/backend-outbox';
import {
  OUTBOX_DRAIN_WAKER,
  type OutboxDrainWaker,
} from '../backend-outbox/domain/backend-outbox';
import { RoutingBackendOutboxDelivery } from '../backend-outbox/infrastructure/routing-backend-outbox.delivery';
import {
  LIVE_RECONCILE_REF,
  type LiveReconcileRef,
} from '../conversation/domain/live-reconcile-ref';
import configuration from '../config/configuration';
import { BackorderFeedNoticeService } from '../backorders/application/backorder-feed.handler';
import { BackorderFeedRecovery } from '../backorders/application/backorder-feed-recovery';
import { BACKORDER_FEED_HANDLER } from './domain/backorder-feed';
import { LiveConversationReconcileWorker } from './application/live-conversation-reconcile.worker';
import { HumanRequestCreateService } from './application/human-request-create.service';
import { HumanRequestDeliveryService } from './application/human-request-delivery.service';
import { LiveConversationService } from './application/live-conversation.service';
import { HUMAN_REQUEST_FEED_STORE } from './domain/human-request-feed';
import {
  HumanRequestFeedLifecycle,
  HumanRequestsModule,
  HumanRequestsServicesModule,
} from './human-requests.module';
import { PostgresHumanRequestFeedStore } from './infrastructure/postgres-human-request-feed.store';
import { SCHEDULED_APPOINTMENT_READER } from './application/scheduled-conversation.service';
import { SalePickupNoticeService } from './application/sale-pickup-notice.service';
import { SalePaymentReminderService } from './application/sale-payment-reminder.service';
import { SchedulingStateService } from '../scheduling/application/scheduling-state.service';
import { StoredAppointmentReader } from '../scheduling/application/stored-appointment.reader';

const fakePool = () => {
  const client = {
    query: jest.fn(() => Promise.resolve({ rows: [{ locked: false }] })),
    on: jest.fn(),
    off: jest.fn(),
    removeAllListeners: jest.fn(),
    release: jest.fn(),
  };
  return {
    client,
    pool: {
      end: jest.fn(() => Promise.resolve()),
      query: jest.fn(() => Promise.resolve({ rows: [], rowCount: 0 })),
      connect: jest.fn(() => Promise.resolve(client)),
    },
  };
};

const createHumanRequest = jest.fn(() =>
  Promise.resolve({ kind: 'NOT_FOUND' as const }),
);

const compile = (
  pool: ReturnType<typeof fakePool>['pool'],
  feature: typeof HumanRequestsModule = HumanRequestsModule,
  extraConfig: Record<string, unknown> = {},
) =>
  Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [() => ({ meta: { phoneNumberId: 'phone-1' }, ...extraConfig })],
      }),
      feature,
    ],
  })
    .overrideProvider(PG_POOL)
    .useValue(pool)
    .overrideProvider(CONVERSATION_STORE)
    .useValue({ get: jest.fn(), getHandoff: jest.fn() })
    .overrideProvider(CHATBOT_API_CLIENT)
    .useValue({})
    .overrideProvider(HUMAN_REQUESTS_CLIENT)
    .useValue({
      readFeed: jest.fn(() => new Promise(() => undefined)),
      recordDeliveryOutcome: jest.fn(),
      listPendingDeliveries: jest.fn(),
      createHumanRequest,
      cancelHumanRequest: jest.fn(),
    })
    .overrideProvider(WHATSAPP_SENDER)
    .useValue({ sendText: jest.fn() })
    .compile();

describe('HumanRequestsModule', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('wires the Postgres store and exports the delivery service', async () => {
    const { pool } = fakePool();
    const moduleRef = await compile(pool);
    expect(moduleRef.get(HUMAN_REQUEST_FEED_STORE)).toBeInstanceOf(
      PostgresHumanRequestFeedStore,
    );
    expect(moduleRef.get(HumanRequestDeliveryService)).toBeInstanceOf(
      HumanRequestDeliveryService,
    );
    expect(moduleRef.get(HumanRequestCreateService)).toBeInstanceOf(
      HumanRequestCreateService,
    );
    expect(moduleRef.get(HumanRequestFeedLifecycle)).toBeDefined();
    await moduleRef.close();
  });

  it('wires the live conversation handler into the delivery service (T4)', async () => {
    const { pool } = fakePool();
    const moduleRef = await compile(pool, HumanRequestsServicesModule);
    const delivery = moduleRef.get(HumanRequestDeliveryService);
    const ports = (delivery as unknown as { ports: { live: unknown } }).ports;
    expect(ports.live).toBeInstanceOf(LiveConversationService);
    await moduleRef.close();
  });

  // odd/tasks/env-cleanup.md S1/S2/S6: pay in store and its templates are
  // always on; the removed flags (even "false") change nothing.
  describe('pay in store S3 wiring (always on)', () => {
    const salePickupOf = (delivery: HumanRequestDeliveryService) =>
      (delivery as unknown as { ports: { salePickup?: unknown } }).ports
        .salePickup;

    it.each([
      ['no config', {}],
      [
        'leftover flags false',
        { payInStore: { enabled: false, templatesEnabled: false } },
      ],
    ])(
      '%s: the sale notice handler is wired, with no templates switch',
      async (_name, config) => {
        const { pool } = fakePool();
        const moduleRef = await compile(
          pool,
          HumanRequestsServicesModule,
          config,
        );
        const handler = salePickupOf(
          moduleRef.get(HumanRequestDeliveryService),
        );
        expect(handler).toBeInstanceOf(SalePickupNoticeService);
        expect((handler as { ports: object }).ports).not.toHaveProperty(
          'templatesEnabled',
        );
        await moduleRef.close();
      },
    );

    it('the removed env flags set to false still wire the handler', async () => {
      const FLAGS = ['PAY_IN_STORE_ENABLED', 'PAY_IN_STORE_TEMPLATES_ENABLED'];
      const saved = FLAGS.map((f) => process.env[f]);
      for (const f of FLAGS) process.env[f] = 'false';
      try {
        const { pool } = fakePool();
        const moduleRef = await compile(pool, HumanRequestsServicesModule, {
          ...configuration(),
          meta: { phoneNumberId: 'phone-1' },
        });
        expect(
          salePickupOf(moduleRef.get(HumanRequestDeliveryService)),
        ).toBeInstanceOf(SalePickupNoticeService);
        await moduleRef.close();
      } finally {
        FLAGS.forEach((f, i) => {
          if (saved[i] === undefined) delete process.env[f];
          else process.env[f] = saved[i];
        });
      }
    });
  });

  describe('audit S25a wiring', () => {
    it('the sale.payment_reminder handler is wired with the window, last-message and payment-offer ports', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool, HumanRequestsServicesModule);
      const handler = (
        moduleRef.get<unknown>(HumanRequestDeliveryService) as {
          ports: { salePaymentReminder?: { ports: Record<string, unknown> } };
        }
      ).ports.salePaymentReminder;
      expect(handler).toBeInstanceOf(SalePaymentReminderService);
      expect(handler?.ports).toEqual(
        expect.objectContaining({
          placedSale: expect.any(Function) as unknown,
          isWindowOpen: expect.any(Function) as unknown,
          lastCustomerMessageAt: expect.any(Function) as unknown,
          paymentResume: expect.objectContaining({
            recordPaymentResume: expect.any(Function) as unknown,
          }) as unknown,
        }),
      );
      await moduleRef.close();
    });
  });

  describe('restock backorder T5a wiring', () => {
    const backorderOf = (moduleRef: Awaited<ReturnType<typeof compile>>) =>
      (
        moduleRef.get<unknown>(HumanRequestDeliveryService) as {
          ports: { backorder?: { ports: Record<string, unknown> } };
        }
      ).ports.backorder;

    it('BackordersModule provides the real handler for BACKORDER_FEED_HANDLER and the delivery service gets it', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool, HumanRequestsServicesModule);
      const handler = backorderOf(moduleRef);
      expect(handler).toBeInstanceOf(BackorderFeedNoticeService);
      expect(moduleRef.get(BACKORDER_FEED_HANDLER, { strict: false })).toBe(
        handler,
      );
      await moduleRef.close();
    });

    it.each([
      ['no config', {}],
      ['a leftover templatesEnabled false', { templatesEnabled: false }],
    ])(
      '%s: the handler has no templates switch (always attempted)',
      async (_name, backorder) => {
        const { pool } = fakePool();
        const moduleRef = await compile(pool, HumanRequestsServicesModule, {
          backorder,
        });
        expect(backorderOf(moduleRef)?.ports).not.toHaveProperty(
          'templatesEnabled',
        );
        await moduleRef.close();
      },
    );

    it('the configured template names reach the handler', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool, HumanRequestsServicesModule, {
        backorder: { templateNames: { reserved: 'mi_llego' } },
      });
      expect(backorderOf(moduleRef)?.ports.templateNames).toEqual({
        reserved: 'mi_llego',
      });
      await moduleRef.close();
    });

    it('the feed consumer gets the backorder recovery position on bootstrap', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool);
      await moduleRef.init();
      const lifecycle = moduleRef.get<unknown>(HumanRequestFeedLifecycle) as {
        consumer: { ports: { backorders?: unknown } };
      };
      expect(lifecycle.consumer.ports.backorders).toBeInstanceOf(
        BackorderFeedRecovery,
      );
      await moduleRef.close();
    });
  });

  describe('unit 14 T4 wiring (scheduling state ports)', () => {
    it('provides SCHEDULED_APPOINTMENT_READER backed by the scheduling state and hands it to the scheduled handler', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool, HumanRequestsServicesModule);
      const reader = moduleRef.get<unknown>(SCHEDULED_APPOINTMENT_READER);
      expect(reader).toBeInstanceOf(StoredAppointmentReader);
      const delivery = moduleRef.get(HumanRequestDeliveryService);
      const scheduled = (
        delivery as unknown as {
          ports: {
            scheduled: {
              ports: { appointments: unknown; appointmentWriter: unknown };
            };
          };
        }
      ).ports.scheduled;
      expect(scheduled.ports.appointments).toBe(reader);
      expect(scheduled.ports.appointmentWriter).toBe(
        moduleRef.get(SchedulingStateService),
      );
      await moduleRef.close();
    });

    it('gives the live handler and the delivery service the scheduling state (offer / appointment clears)', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool, HumanRequestsServicesModule);
      const state = moduleRef.get(SchedulingStateService);
      const delivery = moduleRef.get(HumanRequestDeliveryService);
      const ports = (
        delivery as unknown as {
          ports: {
            schedule: unknown;
            live: { ports: { scheduling: unknown } };
          };
        }
      ).ports;
      expect(ports.schedule).toBe(state);
      expect(ports.live.ports.scheduling).toBe(state);
      await moduleRef.close();
    });

    it('SchedulingModule and the human requests share ONE scheduling state service', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool, HumanRequestsServicesModule);
      expect(moduleRef.get(SchedulingStateService)).toBeInstanceOf(
        SchedulingStateService,
      );
      await moduleRef.close();
    });
  });

  it('gives the live conversation handler the WhatsApp sender for staff relays (T5)', async () => {
    const { pool } = fakePool();
    const moduleRef = await compile(pool, HumanRequestsServicesModule);
    const delivery = moduleRef.get(HumanRequestDeliveryService);
    const live = (
      delivery as unknown as {
        ports: { live: { ports: { sender: unknown } } };
      }
    ).ports.live;
    expect(live.ports.sender).toBe(moduleRef.get(WHATSAPP_SENDER));
    await moduleRef.close();
  });

  it('the services-only module never runs the feed consumer', async () => {
    const { pool } = fakePool();
    const moduleRef = await compile(pool, HumanRequestsServicesModule);
    expect(moduleRef.get(HumanRequestCreateService)).toBeInstanceOf(
      HumanRequestCreateService,
    );
    expect(moduleRef.get(HumanRequestDeliveryService)).toBeInstanceOf(
      HumanRequestDeliveryService,
    );
    expect(() => moduleRef.get(HumanRequestFeedLifecycle)).toThrow();
    await moduleRef.init();
    await new Promise((resolve) => setImmediate(resolve));
    expect(pool.connect).not.toHaveBeenCalled();
    await moduleRef.close();
  });

  it('registers REQUEST_CREATE / REQUEST_CANCEL on the outbox router at init', async () => {
    const { pool } = fakePool();
    const moduleRef = await compile(pool);
    await moduleRef.init();
    const router = moduleRef.get(RoutingBackendOutboxDelivery);
    const entry = (kind: BackendOutboxEntry['kind']): BackendOutboxEntry => ({
      id: '1',
      conversationRef: 'wa:5215550001111',
      seq: 9,
      kind,
      idempotencyKey: 'k',
      payload: { subtype: 'NOPE' },
      status: 'IN_FLIGHT',
      attempts: 0,
      nextAttemptAt: new Date(),
      leaseOwner: 'o',
      leaseExpiresAt: new Date(),
      lastError: null,
      createdAt: new Date(),
      doneAt: null,
    });
    // Routed to the create adapter: a malformed envelope is PERMANENT.
    await expect(router.deliver(entry('REQUEST_CREATE'))).resolves.toEqual({
      outcome: 'PERMANENT',
      error: 'invalid payload',
    });
    await expect(router.deliver(entry('REQUEST_CANCEL'))).resolves.toEqual({
      outcome: 'PERMANENT',
      error: 'invalid payload',
    });
    // Other kinds keep the not-wired retry.
    await expect(
      router.deliver(entry('MESSAGE_MIRROR')),
    ).resolves.toMatchObject({ outcome: 'RETRY' });
    await moduleRef.close();
  });

  it('starts the consumer on bootstrap and stops it before the pool closes', async () => {
    const { pool } = fakePool();
    const moduleRef = await compile(pool);
    await moduleRef.init();
    // The consumer tried the advisory lock on a dedicated connection.
    for (let i = 0; i < 20 && pool.connect.mock.calls.length === 0; i++)
      await new Promise((resolve) => setImmediate(resolve));
    expect(pool.connect).toHaveBeenCalled();
    await moduleRef.close();
    expect(pool.end).toHaveBeenCalled();
  });

  describe('outbox drain waker (ordering of bot live notices)', () => {
    const wakerOf = (moduleRef: Awaited<ReturnType<typeof compile>>) =>
      moduleRef.get<OutboxDrainWaker & { target?: OutboxDrainWaker }>(
        OUTBOX_DRAIN_WAKER,
        { strict: false },
      );

    it('the waker is provided and injected into the live conversation service', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool, HumanRequestsServicesModule);
      const waker = wakerOf(moduleRef);
      const target = { wake: jest.fn() };
      waker.target = target; // what the drain lifecycle does on bootstrap
      const delivery: unknown = moduleRef.get(HumanRequestDeliveryService);
      const live = (
        delivery as {
          ports: { live: { ports: { wakeOutbox?: () => void } } };
        }
      ).ports.live;
      expect(typeof live.ports.wakeOutbox).toBe('function');
      live.ports.wakeOutbox!();
      expect(target.wake).toHaveBeenCalledTimes(1);
      await moduleRef.close();
    });

    it('the feed lifecycle (safety notice) receives the same waker', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool);
      const lifecycle = moduleRef.get(HumanRequestFeedLifecycle);
      expect(Reflect.get(lifecycle, 'waker')).toBe(wakerOf(moduleRef));
      await moduleRef.close();
    });

    it('without a worker bound the injected waker is a harmless no-op', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool, HumanRequestsServicesModule);
      expect(() => wakerOf(moduleRef).wake()).not.toThrow();
      await moduleRef.close();
    });
  });

  describe('live conversation reconcile wiring (T6/T7)', () => {
    const liveOf = (moduleRef: Awaited<ReturnType<typeof compile>>) => {
      const delivery: unknown = moduleRef.get(HumanRequestDeliveryService);
      return (
        delivery as {
          ports: { live: { ports: { onAckRefused: (ref: string) => void } } };
        }
      ).ports.live;
    };
    const holderOf = (moduleRef: Awaited<ReturnType<typeof compile>>) =>
      moduleRef.get<LiveReconcileRef>(LIVE_RECONCILE_REF, { strict: false });

    it('binds the reconcile worker into the shared holder on bootstrap and releases it on shutdown', async () => {
      const start = jest.spyOn(
        LiveConversationReconcileWorker.prototype,
        'start',
      );
      const stop = jest.spyOn(
        LiveConversationReconcileWorker.prototype,
        'stop',
      );
      const { pool } = fakePool();
      const moduleRef = await compile(pool);
      expect(holderOf(moduleRef).current).toBeUndefined();
      await moduleRef.init();
      const holder = holderOf(moduleRef);
      expect(holder.current).toBeInstanceOf(LiveConversationReconcileWorker);
      expect(start).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
      await moduleRef.close();
      expect(stop).toHaveBeenCalledTimes(1);
      expect(holder.current).toBeUndefined();
    });

    it('binds the reconcile worker on bootstrap (unit 11)', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool);
      await moduleRef.init();
      expect(holderOf(moduleRef).current).toBeInstanceOf(
        LiveConversationReconcileWorker,
      );
      await moduleRef.close();
    });

    it('a refused session-ack asks the bound worker to reconcile that conversation', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool);
      await moduleRef.init();
      const worker = holderOf(moduleRef)
        .current as LiveConversationReconcileWorker;
      const reconcileOne = jest
        .spyOn(worker, 'reconcileOne')
        .mockResolvedValue({ kind: 'in_sync' });
      const live = liveOf(moduleRef);
      live.ports.onAckRefused('wa:5215550001111');
      expect(reconcileOne).toHaveBeenCalledWith('wa:5215550001111');
      await moduleRef.close();
      // After shutdown the signal is a no-op, never an error.
      expect(() => live.ports.onAckRefused('wa:5215550001111')).not.toThrow();
      expect(reconcileOne).toHaveBeenCalledTimes(1);
    });

    it('the services-only module never builds the worker', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool, HumanRequestsServicesModule);
      await moduleRef.init();
      expect(holderOf(moduleRef).current).toBeUndefined();
      await moduleRef.close();
    });

    it('a signal before the worker exists is a no-op', async () => {
      const { pool } = fakePool();
      const moduleRef = await compile(pool, HumanRequestsServicesModule);
      const live = liveOf(moduleRef);
      expect(() => live.ports.onAckRefused('wa:5215550001111')).not.toThrow();
      await moduleRef.close();
    });
  });
});
