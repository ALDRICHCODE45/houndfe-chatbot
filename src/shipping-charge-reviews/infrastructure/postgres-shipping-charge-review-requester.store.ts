import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../../database/postgres-pool.provider';
import {
  OPEN_SHIPPING_CHARGE_REVIEW_STATUSES,
  type ShippingChargeReviewPollPolicy,
  type ShippingChargeReviewRequesterPatch,
  type ShippingChargeReviewRequesterRow,
  type ShippingChargeReviewRequesterStatus,
  type ShippingChargeReviewRequesterStore,
} from '../domain/shipping-charge-review-requester';

const TABLE = 'shipping_charge_review_requesters';
/** Row field → column. JSON columns hold the intake, pins and resolution. */
const COLUMNS = {
  sourceRequestId: 'source_request_id',
  senderId: 'sender_id',
  pinsKey: 'pins_key',
  intake: 'intake',
  summary: 'summary',
  pins: 'pins',
  decisionId: 'decision_id',
  requestId: 'request_id',
  folio: 'folio',
  intakeOutcome: 'intake_outcome',
  status: 'status',
  lastPolledAt: 'last_polled_at',
  resolution: 'resolution',
  applyBefore: 'apply_before',
  channel: 'channel',
  attemptId: 'attempt_id',
  attemptedAt: 'attempted_at',
  deliveryOutcome: 'delivery_outcome',
  providerMessageId: 'provider_message_id',
  providerAcceptedObservedAt: 'provider_accepted_observed_at',
  notifiedAt: 'notified_at',
  ackOutcome: 'ack_outcome',
  ackedAt: 'acked_at',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
} as const satisfies Record<keyof ShippingChargeReviewRequesterRow, string>;
type Field = keyof typeof COLUMNS;
const FIELDS = Object.keys(COLUMNS) as Field[];
const JSON_FIELDS = new Set<Field>(['intake', 'pins', 'resolution']);
const TIME_FIELDS = new Set<Field>([
  'lastPolledAt',
  'applyBefore',
  'attemptedAt',
  'providerAcceptedObservedAt',
  'notifiedAt',
  'ackedAt',
  'createdAt',
  'updatedAt',
]);
const SELECT = FIELDS.map((field) => `${COLUMNS[field]} AS "${field}"`).join(
  ', ',
);
const OPEN = OPEN_SHIPPING_CHARGE_REVIEW_STATUSES.map((s) => `'${s}'`).join(
  ', ',
);

type Param = string | number | null;

function toParam(field: Field, value: unknown): Param {
  if (value === null || value === undefined) return null;
  if (JSON_FIELDS.has(field)) return JSON.stringify(value);
  if (typeof value === 'string' || typeof value === 'number') return value;
  throw new TypeError(`Unsupported SHIPPING_CHARGE column value for ${field}`);
}

/** pg returns timestamptz as Date and jsonb parsed; map back to the row shape. */
function toRow(raw: Record<string, unknown>): ShippingChargeReviewRequesterRow {
  const row: Record<string, unknown> = {};
  for (const field of FIELDS) {
    const value = raw[field];
    row[field] =
      value instanceof Date && TIME_FIELDS.has(field)
        ? value.toISOString()
        : (value ?? null);
  }
  // SAFETY: rows are written only by this adapter from typed rows (intake,
  // pins and resolution are normalized before storage) and the table CHECKs
  // pin the status, outcome and channel enums, so every column maps 1:1.
  return row as unknown as ShippingChargeReviewRequesterRow;
}

/**
 * Durable SHIPPING_CHARGE requester table. Each mutation is a single-statement
 * status CAS; partial unique indexes keep one PENDING row per (sender, pins)
 * and one open row per (sender, review). Due selection mirrors
 * `isShippingChargeReviewRequesterDue`.
 */
@Injectable()
export class PostgresShippingChargeReviewRequesterStore implements ShippingChargeReviewRequesterStore {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async findPending(
    senderId: string,
    pinsKey: string,
  ): Promise<ShippingChargeReviewRequesterRow | null> {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT ${SELECT} FROM ${TABLE}
       WHERE sender_id = $1 AND pins_key = $2 AND status = 'PENDING'`,
      [senderId, pinsKey],
    );
    return result.rows[0] ? toRow(result.rows[0]) : null;
  }

  async insertOrGet(
    row: ShippingChargeReviewRequesterRow,
  ): Promise<ShippingChargeReviewRequesterRow> {
    const result = await this.pool.query<Record<string, unknown>>(
      `INSERT INTO ${TABLE} (${FIELDS.map((f) => COLUMNS[f]).join(', ')})
       VALUES (${FIELDS.map((_, i) => `$${i + 1}`).join(', ')})
       ON CONFLICT DO NOTHING
       RETURNING ${SELECT}`,
      FIELDS.map((field) => toParam(field, row[field])),
    );
    if (result.rows[0]) return toRow(result.rows[0]);
    const holder = await this.pool.query<Record<string, unknown>>(
      `SELECT ${SELECT} FROM ${TABLE}
       WHERE source_request_id = $1
          OR (sender_id = $2 AND pins_key = $3 AND status = 'PENDING')
          OR (sender_id = $2 AND decision_id = $4 AND status IN (${OPEN}))
       ORDER BY (source_request_id = $1) DESC, created_at ASC
       LIMIT 1`,
      [row.sourceRequestId, row.senderId, row.pinsKey, row.decisionId],
    );
    if (holder.rows[0]) return toRow(holder.rows[0]);
    throw new Error(
      'SHIPPING_CHARGE requester insert conflicted without a row',
    );
  }

  async transition(
    sourceRequestId: string,
    from: ShippingChargeReviewRequesterStatus,
    patch: ShippingChargeReviewRequesterPatch,
  ): Promise<ShippingChargeReviewRequesterRow | null> {
    const fields = (Object.keys(patch) as Field[]).filter(
      (field) =>
        field in COLUMNS && patch[field as keyof typeof patch] !== undefined,
    );
    const sets = fields.map(
      (field, index) =>
        `${COLUMNS[field]} = $${index + 3}${JSON_FIELDS.has(field) ? '::jsonb' : ''}`,
    );
    if (sets.length === 0) sets.push('status = status');
    const result = await this.pool.query<Record<string, unknown>>(
      `UPDATE ${TABLE} SET ${sets.join(', ')}
       WHERE source_request_id = $1 AND status = $2
       RETURNING ${SELECT}`,
      [
        sourceRequestId,
        from,
        ...fields.map((field) =>
          toParam(field, patch[field as keyof typeof patch]),
        ),
      ],
    );
    return result.rows[0] ? toRow(result.rows[0]) : null;
  }

  async listDue(
    now: string,
    limit: number,
    policy: ShippingChargeReviewPollPolicy,
  ): Promise<ShippingChargeReviewRequesterRow[]> {
    const result = await this.pool.query<Record<string, unknown>>(
      `SELECT ${SELECT} FROM ${TABLE}
       WHERE status IN ('RESOLVED', 'SEND_STARTED', 'NOTIFIED')
          OR (status = 'PENDING' AND (
                last_polled_at IS NULL
             OR $1::timestamptz - last_polled_at >=
                CASE WHEN $1::timestamptz - created_at >= $3 * interval '1 millisecond'
                     THEN $4 * interval '1 millisecond'
                     ELSE $5 * interval '1 millisecond' END))
       ORDER BY last_polled_at ASC NULLS FIRST, created_at ASC
       LIMIT $2`,
      [
        now,
        limit,
        policy.slowAfterMs,
        policy.slowIntervalMs,
        policy.intervalMs,
      ],
    );
    return result.rows.map(toRow);
  }
}
