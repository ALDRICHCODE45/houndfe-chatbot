/**
 * Durable SHIPPING_CHARGE review requesters (docs/contracts/
 * shipping-charge-review/fields-s7.md §7, mirroring
 * 3200000000000_delivery_zone_requesters). One row per review the bot
 * tracks: the exact wrapper `detail` and `summary` sent, the cart and
 * destination pins for the checkout resume, the review id to poll
 * (`legacy.id`), the poll status, the resolution and the single notification
 * + ACK evidence. A review may stay PENDING for days, so polling state lives
 * here and survives restarts.
 *
 * At most one PENDING row per (sender, pins): repeated review answers for the
 * same cart + destination reuse it. At most one open row per (sender, review)
 * so a MERGED answer never tracks the same review twice.
 */
const TABLE = 'shipping_charge_review_requesters';
const STATUSES = ['PENDING', 'RESOLVED', 'SEND_STARTED', 'NOTIFIED', 'CLOSED'];
const OPEN = ['PENDING', 'RESOLVED', 'SEND_STARTED', 'NOTIFIED'];
const INTAKE_OUTCOMES = ['CREATED', 'REPLAYED', 'MERGED', 'NO_REQUEST'];
const DELIVERY_OUTCOMES = [
  'PROVIDER_ACCEPTED',
  'PROVIDER_ACCEPTED_LATE',
  'DELIVERY_UNKNOWN',
];
// STALE covers a changed cart that could not resume (§7.3).
const ACK_OUTCOMES = [...DELIVERY_OUTCOMES, 'STALE'];
const list = (values) => values.map((value) => `'${value}'`).join(', ');

exports.up = (pgm) => {
  pgm.createTable(TABLE, {
    source_request_id: { type: 'uuid', primaryKey: true },
    sender_id: { type: 'text', notNull: true, collation: '"C"' },
    pins_key: { type: 'text', notNull: true },
    intake: { type: 'jsonb', notNull: true },
    summary: { type: 'text', notNull: true },
    pins: { type: 'jsonb', notNull: true },
    decision_id: { type: 'uuid', notNull: true },
    request_id: { type: 'text' },
    folio: { type: 'text' },
    intake_outcome: { type: 'text', notNull: true },
    status: { type: 'text', notNull: true },
    last_polled_at: { type: 'timestamptz' },
    resolution: { type: 'jsonb' },
    apply_before: { type: 'timestamptz' },
    channel: { type: 'text' },
    attempt_id: { type: 'uuid' },
    attempted_at: { type: 'timestamptz' },
    delivery_outcome: { type: 'text' },
    provider_message_id: { type: 'text' },
    provider_accepted_observed_at: { type: 'timestamptz' },
    notified_at: { type: 'timestamptz' },
    ack_outcome: { type: 'text' },
    acked_at: { type: 'timestamptz' },
    created_at: { type: 'timestamptz', notNull: true },
    updated_at: { type: 'timestamptz', notNull: true },
  });
  const checks = [
    ['status', `status IN (${list(STATUSES)})`],
    ['intake_outcome', `intake_outcome IN (${list(INTAKE_OUTCOMES)})`],
    ['sender', 'char_length(sender_id) BETWEEN 1 AND 200'],
    ['pins_key', "pins_key ~ '^[0-9a-f]{64}$'"],
    ['summary', 'char_length(summary) BETWEEN 1 AND 140'],
    // The request-less answer (`id: null`) carries no request and no folio.
    [
      'request',
      "(intake_outcome = 'NO_REQUEST') = (request_id IS NULL) AND (request_id IS NOT NULL OR folio IS NULL)",
    ],
    ['channel', "channel IS NULL OR channel IN ('TEXT', 'TEMPLATE')"],
    [
      'delivery_outcome',
      `delivery_outcome IS NULL OR delivery_outcome IN (${list(DELIVERY_OUTCOMES)})`,
    ],
    [
      'ack_outcome',
      `ack_outcome IS NULL OR ack_outcome IN (${list(ACK_OUTCOMES)})`,
    ],
    // A send can only start once the resolution and its window are stored.
    [
      'resolved_evidence',
      `status IN ('PENDING', 'CLOSED')
       OR (resolution IS NOT NULL AND apply_before IS NOT NULL)`,
    ],
    [
      'send_evidence',
      `status NOT IN ('SEND_STARTED', 'NOTIFIED')
       OR (channel IS NOT NULL AND attempt_id IS NOT NULL AND attempted_at IS NOT NULL)`,
    ],
    [
      'notified_evidence',
      `status <> 'NOTIFIED' OR (delivery_outcome IS NOT NULL AND notified_at IS NOT NULL)`,
    ],
  ];
  for (const [name, definition] of checks)
    pgm.addConstraint(TABLE, `${TABLE}_${name}_check`, `CHECK (${definition})`);
  pgm.createIndex(TABLE, ['sender_id', 'pins_key'], {
    name: `${TABLE}_pending_slot_idx`,
    unique: true,
    where: "status = 'PENDING'",
  });
  pgm.createIndex(TABLE, ['sender_id', 'decision_id'], {
    name: `${TABLE}_open_decision_idx`,
    unique: true,
    where: `status IN (${list(OPEN)})`,
  });
  pgm.createIndex(TABLE, ['status', 'last_polled_at'], {
    name: `${TABLE}_due_idx`,
    where: `status IN (${list(OPEN)})`,
  });
};

exports.down = (pgm) => {
  // Same guard as the other human-decision ledgers: never drop live evidence.
  pgm.sql(`LOCK TABLE ${TABLE} IN ACCESS EXCLUSIVE MODE;`);
  pgm.sql(
    `DO $guard$ BEGIN
       IF EXISTS (SELECT 1 FROM ${TABLE}) THEN
         RAISE EXCEPTION 'refusing to roll back ${TABLE}: table is non-empty';
       END IF;
     END $guard$;`,
  );
  pgm.dropTable(TABLE);
};
