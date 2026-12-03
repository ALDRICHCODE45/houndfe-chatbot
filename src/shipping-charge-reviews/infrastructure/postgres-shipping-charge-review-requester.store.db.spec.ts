import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { Pool } from 'pg';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  DEFAULT_SHIPPING_CHARGE_REVIEW_POLL_POLICY,
  type ShippingChargeReviewRequesterRow,
} from '../domain/shipping-charge-review-requester';
import { PostgresShippingChargeReviewRequesterStore } from './postgres-shipping-charge-review-requester.store';

const ddescribe =
  process.env.RUN_DOCKER_TESTS === '1' ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
const SENDER = '5215512345678';
const CREATED = '2026-12-03T17:30:00.000Z';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const ADDRESS = '33333333-3333-4333-8333-333333333333';
const PINS = 'a'.repeat(64);
const decisions = [
  'a1b2c3d4-1111-4222-8333-444455556666',
  'b1b2c3d4-1111-4222-8333-444455556666',
  'c1b2c3d4-1111-4222-8333-444455556666',
];
const ids = [
  '6f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b',
  '7f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b',
  '8f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b',
];

function row(
  sourceRequestId: string,
  patch: Partial<ShippingChargeReviewRequesterRow> = {},
): ShippingChargeReviewRequesterRow {
  return {
    sourceRequestId,
    senderId: SENDER,
    pinsKey: PINS,
    intake: {
      sourceRequestId,
      type: 'SHIPPING_CHARGE',
      phoneCountryCode: '52',
      phone: '5512345678',
      conversationRef: `wa:${SENDER}`,
      lastCustomerMessageAt: CREATED,
      items: [{ productId: PRODUCT, quantity: 2 }],
      destination: { shippingAddressId: ADDRESS },
      expectedTotalCents: 120000,
    },
    summary: '2 productos · CP 06700, Roma Norte',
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
    decisionId: decisions[0],
    requestId: 'S-request-1',
    folio: 'S-000123',
    intakeOutcome: 'CREATED',
    status: 'PENDING',
    lastPolledAt: CREATED,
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

const rejected = {
  source: 'REVIEW' as const,
  outcome: 'REJECTED' as const,
  resolvedAt: '2026-12-03T18:00:00.000Z',
};

ddescribe('shipping charge review requester store (real PostgreSQL)', () => {
  jest.setTimeout(180_000);
  let container: StartedPostgreSqlContainer | undefined;
  let pool: Pool;
  let store: PostgresShippingChargeReviewRequesterStore;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    execFileSync(
      process.execPath,
      [
        join(ROOT, 'node_modules/node-pg-migrate/bin/node-pg-migrate.js'),
        '-f',
        'package.json',
        '--config-value',
        'pg-migrate',
        'up',
      ],
      {
        cwd: ROOT,
        env: { DATABASE_URL: container.getConnectionUri() },
        stdio: 'pipe',
        timeout: 60_000,
      },
    );
    pool = new Pool({ connectionString: container.getConnectionUri(), max: 2 });
    store = new PostgresShippingChargeReviewRequesterStore(pool);
  });
  afterAll(async () => {
    try {
      await pool?.end();
    } finally {
      await container?.stop();
    }
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM shipping_charge_review_requesters');
  });

  it('round-trips a row exactly, including intake and pins JSON', async () => {
    const created = await store.insertOrGet(row(ids[0]));
    expect(created).toEqual(row(ids[0]));
    expect(await store.findPending(SENDER, PINS)).toEqual(row(ids[0]));
  });

  it('keeps one PENDING requester per sender+pins and returns it on conflict', async () => {
    await store.insertOrGet(row(ids[0]));
    const second = await store.insertOrGet(
      row(ids[1], { decisionId: decisions[1] }),
    );
    expect(second.sourceRequestId).toBe(ids[0]);
    const { rows } = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM shipping_charge_review_requesters',
    );
    expect(rows[0].n).toBe(1);
  });

  it('a resolved requester does not hold the pins slot', async () => {
    await store.insertOrGet(
      row(ids[0], {
        status: 'RESOLVED',
        resolution: rejected,
        applyBefore: '2026-12-04T18:00:00.000Z',
      }),
    );
    expect(await store.findPending(SENDER, PINS)).toBeNull();
    const next = await store.insertOrGet(
      row(ids[1], { decisionId: decisions[1] }),
    );
    expect(next.sourceRequestId).toBe(ids[1]);
  });

  it('a second row tracking the same open review returns the first (MERGED replay)', async () => {
    await store.insertOrGet(row(ids[0]));
    const merged = await store.insertOrGet(
      row(ids[1], { pinsKey: 'b'.repeat(64), intakeOutcome: 'MERGED' }),
    );
    expect(merged.sourceRequestId).toBe(ids[0]);
  });

  it('transition is a status CAS and persists the JSON resolution', async () => {
    await store.insertOrGet(row(ids[0]));
    const resolved = await store.transition(ids[0], 'PENDING', {
      status: 'RESOLVED',
      resolution: rejected,
      applyBefore: '2026-12-04T18:00:00.000Z',
    });
    expect(resolved).toMatchObject({
      status: 'RESOLVED',
      resolution: rejected,
    });
    expect(
      await store.transition(ids[0], 'PENDING', { status: 'CLOSED' }),
    ).toBeNull();
  });

  it('rejects RESOLVED without resolution and a send without evidence (CHECK)', async () => {
    await store.insertOrGet(row(ids[0]));
    await expect(
      store.transition(ids[0], 'PENDING', { status: 'RESOLVED' }),
    ).rejects.toThrow();
    await store.transition(ids[0], 'PENDING', {
      status: 'RESOLVED',
      resolution: rejected,
      applyBefore: '2026-12-04T18:00:00.000Z',
    });
    await expect(
      store.transition(ids[0], 'RESOLVED', { status: 'SEND_STARTED' }),
    ).rejects.toThrow();
  });

  it('accepts STALE as the ACK outcome (changed cart) and closes a PENDING row', async () => {
    await store.insertOrGet(
      row(ids[0], {
        status: 'RESOLVED',
        resolution: rejected,
        applyBefore: '2026-12-04T18:00:00.000Z',
      }),
    );
    expect(
      await store.transition(ids[0], 'RESOLVED', {
        status: 'CLOSED',
        ackOutcome: 'STALE',
        ackedAt: '2026-12-03T18:01:00.000Z',
      }),
    ).toMatchObject({ status: 'CLOSED', ackOutcome: 'STALE' });
    await store.insertOrGet(row(ids[1], { decisionId: decisions[1] }));
    expect(
      await store.transition(ids[1], 'PENDING', { status: 'CLOSED' }),
    ).toMatchObject({ status: 'CLOSED' });
  });

  it('rejects a summary over 140 chars and a malformed pins key (CHECK)', async () => {
    await expect(
      store.insertOrGet(row(ids[0], { summary: 'x'.repeat(141) })),
    ).rejects.toThrow();
    await expect(
      store.insertOrGet(row(ids[0], { pinsKey: 'nope' })),
    ).rejects.toThrow();
  });

  it('listDue applies the backoff and ordering', async () => {
    const at = (ms: number) => new Date(Date.parse(CREATED) + ms).toISOString();
    await store.insertOrGet(row(ids[0], { lastPolledAt: at(0) }));
    await store.insertOrGet(
      row(ids[1], {
        pinsKey: 'b'.repeat(64),
        decisionId: decisions[1],
        lastPolledAt: at(2 * 3_600_000),
      }),
    );
    await store.insertOrGet(
      row(ids[2], {
        pinsKey: 'c'.repeat(64),
        decisionId: decisions[2],
        lastPolledAt: null,
      }),
    );
    const policy = DEFAULT_SHIPPING_CHARGE_REVIEW_POLL_POLICY;
    // 2h + 1min: young row 0 is due, never-polled row 2 first, row 1 backs off.
    const due = await store.listDue(at(2 * 3_600_000 + 60_000), 10, policy);
    expect(due.map((r) => r.sourceRequestId)).toEqual([ids[2], ids[0]]);
    const later = await store.listDue(at(2 * 3_600_000 + 300_000), 1, policy);
    expect(later.map((r) => r.sourceRequestId)).toEqual([ids[2]]);
  });
});
