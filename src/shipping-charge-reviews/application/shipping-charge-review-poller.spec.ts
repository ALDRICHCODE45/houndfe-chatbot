import { FakeShippingChargeClient } from '../../chatbot-api/infrastructure/fake-shipping-charge.client';
import type { ShippingChargeReviewRequesterRow } from '../domain/shipping-charge-review-requester';
import { InMemoryShippingChargeReviewRequesterStore } from '../infrastructure/in-memory-shipping-charge-review-requester.store';
import {
  ShippingChargeReviewNotifier,
  type ShippingChargeReviewNotifierPorts,
} from './shipping-charge-review-notifier';
import { ShippingChargeReviewPoller } from './shipping-charge-review-poller';

const CREATED = '2026-12-03T17:30:00.000Z';
const at = (offsetMs: number) =>
  new Date(Date.parse(CREATED) + offsetMs).toISOString();
const MIN = 60_000;
const processFn = () =>
  jest
    .fn<Promise<void>, [ShippingChargeReviewRequesterRow]>()
    .mockResolvedValue(undefined);

function row(
  id: string,
  patch: Partial<ShippingChargeReviewRequesterRow> = {},
): ShippingChargeReviewRequesterRow {
  return {
    sourceRequestId: id,
    senderId: '5215512345678',
    pinsKey: 'a'.repeat(64),
    intake: {} as ShippingChargeReviewRequesterRow['intake'],
    summary: '2 productos · CP 06700',
    pins: {} as ShippingChargeReviewRequesterRow['pins'],
    decisionId: `d-${id}`,
    requestId: 'request-1',
    folio: 'S-1',
    intakeOutcome: 'CREATED',
    status: 'PENDING',
    lastPolledAt: null,
    resolution: null,
    applyBefore: null,
    channel: null,
    attemptId: null,
    attemptedAt: null,
    deliveryOutcome: null,
    providerMessageId: null,
    providerAcceptedObservedAt: null,
    notifiedAt: null,
    ackOutcome: null,
    ackedAt: null,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...patch,
  };
}

describe('ShippingChargeReviewPoller (phase 2 S4)', () => {
  afterEach(() => jest.useRealTimers());

  it('processes due rows on a tick, bounded by the batch size', async () => {
    const store = new InMemoryShippingChargeReviewRequesterStore();
    for (const id of ['a', 'b', 'c']) store.rows.set(id, row(id));
    const process = processFn();
    await new ShippingChargeReviewPoller(
      store,
      { process },
      { batchSize: 2 },
      () => new Date(at(0)),
    ).tick();
    expect(process).toHaveBeenCalledTimes(2);
  });

  it('polls a PENDING row at most once per 60 s by default', async () => {
    const store = new InMemoryShippingChargeReviewRequesterStore();
    store.rows.set('a', row('a', { lastPolledAt: at(0) }));
    const early = processFn();
    await new ShippingChargeReviewPoller(
      store,
      { process: early },
      {},
      () => new Date(at(59_999)),
    ).tick();
    expect(early).not.toHaveBeenCalled();
    const due = processFn();
    await new ShippingChargeReviewPoller(
      store,
      { process: due },
      {},
      () => new Date(at(MIN)),
    ).tick();
    expect(due).toHaveBeenCalledTimes(1);
  });

  it('a fresh poller over the same durable store resumes open requesters (restart)', async () => {
    const store = new InMemoryShippingChargeReviewRequesterStore();
    store.rows.set('a', row('a', { lastPolledAt: at(0) }));
    store.rows.set('b', row('b', { status: 'SEND_STARTED' }));
    store.rows.set('c', row('c', { status: 'CLOSED' }));
    const first = processFn();
    await new ShippingChargeReviewPoller(
      store,
      { process: first },
      {},
      () => new Date(at(30_000)),
    ).tick();
    expect(first.mock.calls.map(([r]) => r.sourceRequestId)).toEqual(['b']);
    const second = processFn();
    await new ShippingChargeReviewPoller(
      store,
      { process: second },
      {},
      () => new Date(at(2 * MIN)),
    ).tick();
    expect(second.mock.calls.map(([r]) => r.sourceRequestId).sort()).toEqual([
      'a',
      'b',
    ]);
  });

  it('runs on boot and then every intervalMs until stopped', async () => {
    jest.useFakeTimers();
    const store = new InMemoryShippingChargeReviewRequesterStore();
    store.rows.set('a', row('a', { status: 'RESOLVED' }));
    const process = processFn();
    const poller = new ShippingChargeReviewPoller(
      store,
      { process },
      { intervalMs: 1_000 },
    );
    poller.start();
    await jest.advanceTimersByTimeAsync(0);
    expect(process).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(process).toHaveBeenCalledTimes(2);
    await poller.stop();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(process).toHaveBeenCalledTimes(2);
  });

  it('a failing row or a failing read never stops the loop', async () => {
    const store = new InMemoryShippingChargeReviewRequesterStore();
    store.rows.set('a', row('a'));
    store.rows.set('b', row('b'));
    const process = processFn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(undefined);
    await new ShippingChargeReviewPoller(
      store,
      { process },
      {},
      () => new Date(at(0)),
    ).tick();
    expect(process).toHaveBeenCalledTimes(2);
    const broken = {
      listDue: () => Promise.reject(new Error('db down')),
    };
    await expect(
      new ShippingChargeReviewPoller(broken, { process }).tick(),
    ).resolves.toBeUndefined();
  });

  it('rejects a non-positive interval', () => {
    expect(
      () =>
        new ShippingChargeReviewPoller(
          new InMemoryShippingChargeReviewRequesterStore(),
          { process: jest.fn() },
          { intervalMs: 0 },
        ),
    ).toThrow(RangeError);
  });

  it('CAS: two pollers (two workers) over the same table send the notice once', async () => {
    const store = new InMemoryShippingChargeReviewRequesterStore();
    store.rows.set(
      'a',
      row('a', {
        senderId: '5215512345678',
        status: 'RESOLVED',
        resolution: {
          source: 'REVIEW',
          outcome: 'REJECTED',
          resolvedAt: '2026-12-03T18:00:00.000Z',
        },
        applyBefore: '2026-12-04T18:00:00.000Z',
      }),
    );
    const client = new FakeShippingChargeClient();
    client.enqueueAck({
      id: 'd-a',
      version: 2,
      attemptId: '00000000-0000-4000-8000-000000000001',
      outcome: 'PROVIDER_ACCEPTED',
      ackReceivedAt: '2026-12-03T18:05:00.000Z',
    });
    const sendText = jest.fn().mockResolvedValue({ providerMessageId: 'w.1' });
    const ports = {
      getShippingChargeDecision: (id: string) =>
        client.getShippingChargeDecision(id),
      recordRestockApplicationOutcome: (
        id: string,
        request: Parameters<
          ShippingChargeReviewNotifierPorts['recordRestockApplicationOutcome']
        >[1],
      ) => client.recordRestockApplicationOutcome(id, request),
      sendText,
      sendTemplate: jest.fn(),
      readLatest: () =>
        Promise.resolve({
          kind: 'found',
          observation: {
            senderId: '5215512345678',
            receivingPhoneNumberId: 'p',
            messageId: 'wamid.in',
            providerTimestampSeconds: String(
              Math.floor(Date.parse('2026-12-03T18:00:00.000Z') / 1000),
            ),
            observedAt: '2026-12-03T18:00:00.000Z',
          },
        }),
    } as unknown as ShippingChargeReviewNotifierPorts;
    const clock = () => new Date('2026-12-03T18:05:00.000Z');
    let attempt = 0;
    const ids = () =>
      `00000000-0000-4000-8000-${String(++attempt).padStart(12, '0')}`;
    const pollers = [0, 1].map(
      () =>
        new ShippingChargeReviewPoller(
          store,
          new ShippingChargeReviewNotifier(store, ports, 'p', clock, ids),
          {},
          clock,
        ),
    );
    await Promise.all(pollers.map((poller) => poller.tick()));
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(client.ackCalls).toHaveLength(1);
    expect(store.rows.get('a')?.status).toBe('CLOSED');
  });
});
