import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import type { ChatbotApiClient } from '../chatbot-api/domain/chatbot-api.client';
import { RestockApplicationRuntime } from './restock-application.runtime';
import { RestockApplicationCoordinator } from './application/restock-application-coordinator';
import { RestockApplicationPoller } from './application/restock-application-poller';
import { RestockApplicationCandidateService } from './application/restock-application-candidate.service';
import { PostgresRestockApplicationContextStore } from './infrastructure/postgres-restock-application-context.store';
import { PostgresRestockApplicationPreparationStore } from './infrastructure/postgres-restock-application-preparation.store';
import { PostgresRestockApplicationClaimStore } from './infrastructure/postgres-restock-application-claim.store';
import { PostgresRestockApplicationLedgerStore } from './infrastructure/postgres-restock-application-ledger.store';
import { PostgresRestockApplicationCompletionStore } from './infrastructure/postgres-restock-application-completion.store';
import type { HandoffModeService } from '../conversation/application/handoff-mode.service';
import type { RestockCandidateResult } from './application/restock-application-candidate.service';
import { BackorderOfferRegistry } from '../backorders/domain/backorder-offer';

const source = 'ABCDEF12-1234-4234-8234-123456789ABC';
const senderId = 'synthetic-sender';
const branch = ' opaque branch ';
const phone = ' opaque phone ';
const HOLD = { action: 'hold' as const };
const RECORDED = {
  action: 'recorded' as const,
  context: { reservation: { requestKey: source } },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture(
  identity = { branch, phone },
  isHumanMode: (senderId: string) => Promise<boolean> = () =>
    Promise.resolve(false),
) {
  const values: Record<string, unknown> = {
    'chatbotApi.branchId': identity.branch,
    'meta.phoneNumberId': identity.phone,
  };
  const config = { get: jest.fn((key: string) => values[key]) };
  const pool = { query: jest.fn(), connect: jest.fn(), end: jest.fn() };
  const client = {
    getRestockDecision: jest.fn(),
    recordRestockApplicationOutcome: jest.fn(),
  };
  const sender = { sendText: jest.fn(), sendTemplate: jest.fn() };
  const handoff = { isHumanMode: jest.fn(isHumanMode) };
  const runtime = new RestockApplicationRuntime(
    config as unknown as ConfigService,
    pool as unknown as Pool,
    client as unknown as ChatbotApiClient,
    sender,
    handoff as unknown as HandoffModeService,
  );
  // `timers`: after bootstrap the only timer is the delayed boot recovery
  // (S29a (4)); it is cleared by shutdown.
  const inert = (timers = 0) => {
    for (const mock of [
      ...Object.values(pool),
      ...Object.values(client),
      ...Object.values(sender),
    ])
      expect(mock).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(timers);
  };
  return { runtime, pool, client, sender, handoff, inert };
}

/** A ready candidate that passes the coordinator's identity checks. */
const readyCandidate = (): RestockCandidateResult =>
  ({
    action: 'candidate',
    context: {
      reservation: { senderId, requestKey: source },
      backendDecisionId: 'decision',
    },
    decision: {
      id: 'decision',
      sourceRequestId: source,
      snapshot: { branchId: branch, productName: 'Café', sku: null },
      resolution: {
        action: 'PROVIDE_RESTOCK_ESTIMATE',
        restockDays: 3,
        resolvedAt: '2026-06-01T10:00:00.000Z',
      },
      applyBefore: '2026-06-02T10:00:00.000Z',
    },
    classification: {
      action: 'ready',
      attemptId: 'attempt',
      decisionId: 'decision',
    },
    checkedAt: '2026-06-01T10:00:00.000Z',
  }) as unknown as RestockCandidateResult;

// Unit composition/lifecycle proof only: no Nest graph or durable I/O.
describe('RestockApplicationRuntime in isolation', () => {
  let recent: jest.SpyInstance;
  beforeEach(() => {
    jest.useFakeTimers();
    // S29a (4): boot recovery lists nothing unless a test says otherwise.
    recent = jest
      .spyOn(
        PostgresRestockApplicationContextStore.prototype,
        'listRecentUnfinished',
      )
      .mockResolvedValue([]);
  });
  afterEach(() => {
    expect(jest.getTimerCount()).toBe(0);
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it.each([
    { branch: '', phone },
    { branch, phone: ' ' },
  ])('rejects invalid identity %s', (identity) => {
    const f = fixture(identity);
    expect(() => f.runtime.onApplicationBootstrap()).toThrow();
    expect(f.runtime.enqueue(senderId, source)).toBe(false);
    f.inert();
  });

  it('stays idle, delays synchronous admission, drains fully and never rearms', async () => {
    const f = fixture();
    let finish!: (value: typeof HOLD) => void;
    const apply = jest
      .spyOn(RestockApplicationCoordinator.prototype, 'applyOnce')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    const start = jest.spyOn(RestockApplicationPoller.prototype, 'start');
    expect(f.runtime.enqueue(senderId, source)).toBe(false);
    f.runtime.onApplicationBootstrap();
    f.runtime.onApplicationBootstrap();
    expect(start).toHaveBeenCalledTimes(1);
    f.inert(1);
    expect(f.runtime.enqueue(senderId, source)).toBe(true);
    expect(jest.getTimerCount()).toBe(2);
    expect(apply).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(5000);
    expect(apply).toHaveBeenCalledWith(senderId, source);
    let drained = false;
    const stopping = f.runtime.onModuleDestroy();
    expect(f.runtime.onModuleDestroy()).toBe(stopping);
    void stopping.then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    expect(f.runtime.enqueue('another', source)).toBe(false);
    f.runtime.onApplicationBootstrap();
    finish(HOLD); // Simulated final coordinator operation, not real ACK SQL.
    await stopping;
    expect(drained).toBe(true);
    await jest.advanceTimersByTimeAsync(10000);
    expect(start).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    f.inert();
  });

  it('drops waiting work on stop without invoking the coordinator', async () => {
    const f = fixture();
    const apply = jest.spyOn(
      RestockApplicationCoordinator.prototype,
      'applyOnce',
    );
    f.runtime.onApplicationBootstrap();
    expect(f.runtime.enqueue(senderId, source)).toBe(true);
    expect(jest.getTimerCount()).toBe(2);
    await f.runtime.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
    expect(recent).not.toHaveBeenCalled();
    f.runtime.onApplicationBootstrap();
    expect(f.runtime.enqueue(senderId, source)).toBe(false);
    await jest.advanceTimersByTimeAsync(5000);
    expect(apply).not.toHaveBeenCalled();
    f.inert();
  });

  it('latches shutdown before bootstrap', async () => {
    const f = fixture();
    const start = jest.spyOn(RestockApplicationPoller.prototype, 'start');
    await f.runtime.onModuleDestroy();
    f.runtime.onApplicationBootstrap();
    expect(f.runtime.enqueue(senderId, source)).toBe(false);
    expect(start).not.toHaveBeenCalled();
    f.inert();
  });

  describe('expired-only on-demand reconciliation', () => {
    // S5: a sender may hold several open topics; the runtime lists their
    // recorded request keys and the coordinator re-reads each one scoped.
    const read = (keys: string[] = [RECORDED.context.reservation.requestKey]) =>
      jest
        .spyOn(
          PostgresRestockApplicationContextStore.prototype,
          'listRecordedRequestKeys',
        )
        .mockResolvedValue(keys);
    const reconcile = () =>
      jest
        .spyOn(RestockApplicationCoordinator.prototype, 'reconcileExpiredOnce')
        .mockResolvedValue({ action: 'ack_recorded' });

    it('is inert before bootstrap and after shutdown', async () => {
      const f = fixture();
      await expect(f.runtime.reconcileExpired(senderId)).resolves.toBe(false);
      f.runtime.onApplicationBootstrap();
      await f.runtime.onModuleDestroy();
      await expect(f.runtime.reconcileExpired(senderId)).resolves.toBe(false);
      f.inert();
    });

    it('passes only the ORIGINAL recorded request key to the coordinator', async () => {
      const f = fixture();
      const readMock = read();
      const reconcileMock = reconcile();
      f.runtime.onApplicationBootstrap();
      await expect(f.runtime.reconcileExpired(senderId)).resolves.toBe(true);
      expect(readMock).toHaveBeenCalledWith(senderId);
      expect(reconcileMock).toHaveBeenCalledWith(senderId, source);
      f.inert(1);
      await f.runtime.onModuleDestroy();
    });

    it('does not apply without a recorded request', async () => {
      const f = fixture();
      read([]);
      const reconcileMock = reconcile();
      f.runtime.onApplicationBootstrap();
      await expect(f.runtime.reconcileExpired(senderId)).resolves.toBe(false);
      expect(reconcileMock).not.toHaveBeenCalled();
      f.inert(1);
      await f.runtime.onModuleDestroy();
    });

    it('tries each open topic once and reports a close of any of them', async () => {
      const f = fixture();
      const other = 'aaaaaaaa-0000-4000-8000-000000000001';
      read([source, other]);
      const reconcileMock = jest
        .spyOn(RestockApplicationCoordinator.prototype, 'reconcileExpiredOnce')
        .mockResolvedValueOnce({ action: 'hold' } as never)
        .mockResolvedValueOnce({ action: 'ack_recorded' });
      f.runtime.onApplicationBootstrap();
      await expect(f.runtime.reconcileExpired(senderId)).resolves.toBe(true);
      expect(reconcileMock.mock.calls).toEqual([
        [senderId, source],
        [senderId, other],
      ]);
      f.inert(1);
      await f.runtime.onModuleDestroy();
    });

    it('reports false when no open topic was closed', async () => {
      const f = fixture();
      read([source]);
      jest
        .spyOn(RestockApplicationCoordinator.prototype, 'reconcileExpiredOnce')
        .mockResolvedValue({ action: 'hold' } as never);
      f.runtime.onApplicationBootstrap();
      await expect(f.runtime.reconcileExpired(senderId)).resolves.toBe(false);
      f.inert(1);
      await f.runtime.onModuleDestroy();
    });

    it('awaits an in-flight recovery before shutdown resolves', async () => {
      const f = fixture();
      read();
      const gate = deferred<{ action: 'ack_recorded' }>();
      const reconcileMock = jest
        .spyOn(RestockApplicationCoordinator.prototype, 'reconcileExpiredOnce')
        .mockReturnValue(gate.promise);
      f.runtime.onApplicationBootstrap();
      const recovered = f.runtime.reconcileExpired(senderId);
      let drained = false;
      const stopping = f.runtime.onModuleDestroy().then(() => {
        drained = true;
      });
      await Promise.resolve();
      expect(drained).toBe(false);
      gate.resolve({ action: 'ack_recorded' });
      await expect(recovered).resolves.toBe(true);
      await stopping;
      expect(drained).toBe(true);
      expect(reconcileMock).toHaveBeenCalledTimes(1);
      f.inert();
    });
  });

  it('composes real adapters on one pool with bound receivers and exact identities', async () => {
    const f = fixture();
    const candidate = jest
      .spyOn(RestockApplicationCandidateService.prototype, 'pollForSender')
      .mockResolvedValue(HOLD);
    const prepare = jest
      .spyOn(
        PostgresRestockApplicationPreparationStore.prototype,
        'preparePending',
      )
      .mockResolvedValue(HOLD);
    const claim = jest
      .spyOn(PostgresRestockApplicationClaimStore.prototype, 'claimPending')
      .mockResolvedValue(HOLD);
    const acceptance = jest
      .spyOn(
        PostgresRestockApplicationLedgerStore.prototype,
        'recordAcceptance',
      )
      .mockResolvedValue(HOLD);
    const ack = jest
      .spyOn(
        PostgresRestockApplicationLedgerStore.prototype,
        'recordOutcomeAck',
      )
      .mockResolvedValue(HOLD);
    const close = jest
      .spyOn(
        PostgresRestockApplicationCompletionStore.prototype,
        'closeAcknowledged',
      )
      .mockResolvedValue(HOLD);
    // Test-only access to private ports; invoke wrappers without real transactions.
    type Internals = {
      ports: Record<string, (...args: unknown[]) => unknown>;
      branchId: string;
      receivingPhoneNumberId: string;
      clock: () => Date;
    };
    let coordinator!: Internals;
    jest
      .spyOn(RestockApplicationCoordinator.prototype, 'applyOnce')
      .mockImplementation(function (this: RestockApplicationCoordinator) {
        coordinator = this as unknown as Internals;
        return Promise.resolve(HOLD);
      });
    f.runtime.onApplicationBootstrap();
    f.runtime.enqueue(senderId, source);
    await jest.advanceTimersByTimeAsync(5000);
    expect(coordinator.branchId).toBe(branch);
    expect(coordinator.receivingPhoneNumberId).toBe(phone);
    expect(coordinator.clock()).toEqual(new Date());
    const args = [senderId, source];
    for (const name of [
      'pollForSender',
      'preparePending',
      'claimPending',
      'recordAcceptance',
      'recordOutcomeAck',
      'readByDecision',
      'closeAcknowledged',
      'recordRestockApplicationOutcome',
      'sendText',
    ])
      await coordinator.ports[name](...args);
    const candidateInstance = candidate.mock.contexts[0] as unknown as {
      reader: unknown;
      backend: unknown;
      branchId: string;
      clock: () => Date;
    };
    expect(candidateInstance.reader).toBeInstanceOf(
      PostgresRestockApplicationContextStore,
    );
    expect((candidateInstance.reader as { pool: unknown }).pool).toBe(f.pool);
    expect(candidateInstance.backend).toBe(f.client);
    for (const spy of [candidate, prepare, claim]) {
      expect(spy.mock.contexts[0]).toMatchObject({
        branchId: branch,
        clock: coordinator.clock,
      });
      expect(spy).toHaveBeenCalledWith(...args);
    }
    for (const spy of [prepare, claim, acceptance, ack, close])
      expect((spy.mock.contexts[0] as unknown as { pool: unknown }).pool).toBe(
        f.pool,
      );
    expect(claim.mock.contexts[0]).toMatchObject({
      receivingPhoneNumberId: phone,
    });
    expect(prepare.mock.contexts[0]).toBeInstanceOf(
      PostgresRestockApplicationPreparationStore,
    );
    expect(claim.mock.contexts[0]).toBeInstanceOf(
      PostgresRestockApplicationClaimStore,
    );
    expect(acceptance.mock.contexts[0]).toBeInstanceOf(
      PostgresRestockApplicationLedgerStore,
    );
    expect(acceptance.mock.contexts[0]).toBe(ack.mock.contexts[0]);
    expect(close.mock.contexts[0]).toBeInstanceOf(
      PostgresRestockApplicationCompletionStore,
    );
    expect(close.mock.contexts[0]).toMatchObject({ branchId: branch });
    expect(close).toHaveBeenCalledWith(...args);
    expect(f.client.recordRestockApplicationOutcome.mock.contexts[0]).toBe(
      f.client,
    );
    expect(f.sender.sendText.mock.contexts[0]).toBe(f.sender);
    expect(f.pool.query).not.toHaveBeenCalled();
    expect(f.pool.connect).not.toHaveBeenCalled();
    await f.runtime.onModuleDestroy();
  });

  describe('restock backorder S1 wiring (offer buttons and capability)', () => {
    type Ports = {
      sendInteractive?: (...args: unknown[]) => unknown;
      backorderOffer?: () => unknown;
    };
    const boot = (
      sender: Record<string, jest.Mock>,
      offers?: BackorderOfferRegistry,
    ) => {
      const f = fixture();
      const runtime = new RestockApplicationRuntime(
        {
          get: jest.fn((key: string) =>
            key.includes('branch') ? branch : phone,
          ),
        } as unknown as ConfigService,
        f.pool as unknown as Pool,
        f.client as unknown as ChatbotApiClient,
        sender as never,
        f.handoff as unknown as HandoffModeService,
        undefined,
        offers,
      );
      let ports!: Ports;
      jest
        .spyOn(RestockApplicationCoordinator.prototype, 'applyOnce')
        .mockImplementation(function (this: RestockApplicationCoordinator) {
          ports = (this as unknown as { ports: Ports }).ports;
          return Promise.resolve(HOLD);
        });
      runtime.onApplicationBootstrap();
      runtime.enqueue(senderId, source);
      return {
        runtime,
        ports: async () => {
          await jest.advanceTimersByTimeAsync(5000);
          return ports;
        },
      };
    };

    it('passes the sender sendInteractive through, bound to the sender', async () => {
      const sender = {
        sendText: jest.fn(),
        sendTemplate: jest.fn(),
        sendInteractive: jest.fn(),
      };
      const b = boot(sender);
      const ports = await b.ports();
      ports.sendInteractive?.({ to: senderId });
      expect(sender.sendInteractive).toHaveBeenCalledTimes(1);
      expect(sender.sendInteractive.mock.contexts[0]).toBe(sender);
      await b.runtime.onModuleDestroy();
    });

    it('leaves sendInteractive undefined when the sender cannot send buttons (text fallback)', async () => {
      const b = boot({ sendText: jest.fn(), sendTemplate: jest.fn() });
      expect((await b.ports()).sendInteractive).toBeUndefined();
      await b.runtime.onModuleDestroy();
    });

    it('resolves the offer capability at call time from the registry', async () => {
      const registry = new BackorderOfferRegistry();
      const b = boot(
        { sendText: jest.fn(), sendTemplate: jest.fn() },
        registry,
      );
      const ports = await b.ports();
      expect(ports.backorderOffer?.()).toBeNull();
      const capability = { statedQuantity: jest.fn(), arm: jest.fn() };
      registry.register(capability);
      expect(ports.backorderOffer?.()).toBe(capability);
      await b.runtime.onModuleDestroy();
    });

    it('works without a registry (no capability)', async () => {
      const b = boot({ sendText: jest.fn(), sendTemplate: jest.fn() });
      expect((await b.ports()).backorderOffer?.()).toBeNull();
      await b.runtime.onModuleDestroy();
    });
  });

  describe('S7 handoff hold (wired from HandoffModeService)', () => {
    const run = async (isHumanMode: (id: string) => Promise<boolean>) => {
      const f = fixture({ branch, phone }, isHumanMode);
      jest
        .spyOn(RestockApplicationCandidateService.prototype, 'pollForSender')
        .mockResolvedValue(readyCandidate());
      const prepare = jest
        .spyOn(
          PostgresRestockApplicationPreparationStore.prototype,
          'preparePending',
        )
        .mockResolvedValue(HOLD);
      const apply = jest.spyOn(
        RestockApplicationCoordinator.prototype,
        'applyOnce',
      );
      f.runtime.onApplicationBootstrap();
      f.runtime.enqueue(senderId, source);
      await jest.advanceTimersByTimeAsync(5000);
      expect(apply).toHaveBeenCalledTimes(1);
      const result: unknown = await (apply.mock.results[0].value as ReturnType<
        RestockApplicationCoordinator['applyOnce']
      >);
      await f.runtime.onModuleDestroy();
      return { f, prepare, result };
    };

    it.each([
      ['HUMAN', () => Promise.resolve(true)],
      ['an unreadable mode', () => Promise.reject(new Error('db down'))],
    ])(
      '%s: a ready notice stays pending before any durable step',
      async (_label, mode) => {
        const { f, prepare, result } = await run(mode);
        expect(f.handoff.isHumanMode).toHaveBeenCalledWith(senderId);
        expect(result).toMatchObject({ action: 'pending' });
        expect(prepare).not.toHaveBeenCalled();
        expect(f.sender.sendText).not.toHaveBeenCalled();
      },
    );

    it('BOT: the ready notice goes on to preparation', async () => {
      const { f, prepare } = await run(() => Promise.resolve(false));
      expect(f.handoff.isHumanMode).toHaveBeenCalledWith(senderId);
      expect(prepare).toHaveBeenCalledTimes(1);
    });
  });

  describe('S29a (4) boot recovery', () => {
    it('re-enqueues recent unfinished reservations at bootstrap', async () => {
      const f = fixture();
      const other = 'aaaaaaaa-0000-4000-8000-000000000001';
      recent.mockResolvedValue([
        { senderId, requestKey: source },
        { senderId: 'second-sender', requestKey: other },
      ]);
      const apply = jest
        .spyOn(RestockApplicationCoordinator.prototype, 'applyOnce')
        .mockResolvedValue(HOLD);
      f.runtime.onApplicationBootstrap();
      // Off the init path: nothing is read until one poll interval later.
      await jest.advanceTimersByTimeAsync(4_999);
      expect(recent).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      const [since, limit] = recent.mock.calls[0] as [string, number];
      expect(Date.now() - Date.parse(since)).toBe(86_400_000);
      expect(limit).toBe(100);
      // Already queued: a live hint for the same request is a duplicate.
      expect(f.runtime.enqueue(senderId, source)).toBe(false);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(apply.mock.calls).toEqual([
        [senderId, source],
        ['second-sender', other],
      ]);
      await f.runtime.onModuleDestroy();
    });

    it('a failed recovery listing never blocks the runtime', async () => {
      const f = fixture();
      recent.mockRejectedValue(new Error('db down'));
      f.runtime.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(5_000);
      expect(recent).toHaveBeenCalledTimes(1);
      expect(f.runtime.enqueue(senderId, source)).toBe(true);
      await f.runtime.onModuleDestroy();
    });

    it('shutdown awaits an in-flight recovery listing', async () => {
      const f = fixture();
      const gate = deferred<{ senderId: string; requestKey: string }[]>();
      recent.mockReturnValue(gate.promise);
      f.runtime.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(5_000);
      expect(recent).toHaveBeenCalledTimes(1);
      let drained = false;
      const stopping = f.runtime.onModuleDestroy().then(() => {
        drained = true;
      });
      await Promise.resolve();
      expect(drained).toBe(false);
      gate.resolve([{ senderId, requestKey: source }]);
      await stopping;
      expect(drained).toBe(true);
      expect(f.runtime.enqueue(senderId, source)).toBe(false);
    });
  });
});
