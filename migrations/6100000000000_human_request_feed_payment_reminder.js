/**
 * Human request feed: payment reminders (odd/tasks/audit-fixes.md S25a;
 * backend contract v0.3, docs/human-request-feed.md "Payment reminders").
 * The feed adds `sale.payment_reminder` (requestId null, a saleId).
 *
 *   - decisions: PAYMENT_REMINDER (sent: free text with the payment buttons
 *     or the `pedido_pago_pendiente` template), PAYMENT_NOT_PENDING and
 *     CUSTOMER_REPLIED (STALE). Every value of 5600's list stays
 *     (SALE_CLOSED, SALE_UNKNOWN, WINDOW_CLOSED, NO_CONVERSATION,
 *     HUMAN_SESSION and UNKNOWN_TYPE are reused). Outcomes, the nullable
 *     request_id and ack_reason already cover these items.
 *
 * Additive. `down` locks the ledger and refuses while a row uses a new
 * decision (the old CHECK would reject it).
 */
const DELIVERIES = 'human_request_deliveries';
const DECISION_CHECK = `${DELIVERIES}_decision_check`;
const OLD_DECISIONS = [
  'LEGACY_PATH_DELIVERS',
  'DUPLICATE',
  'WINDOW_CLOSED',
  'CANCEL_NOTICE',
  'CLARIFICATION',
  'UNKNOWN_TYPE',
  'UNKNOWN_KIND',
  'NO_CONVERSATION',
  'LOCAL_FAILURE',
  'OVERDUE_NOTICE',
  'HUMAN_SESSION',
  'REQUEST_CLOSED',
  'SESSION_STARTED',
  'SESSION_REVERTED',
  'SESSION_ENDED',
  'FAREWELL',
  'RESUME_NOTICE',
  'REASSIGNED_NOTICE',
  'STAFF_MESSAGE',
  'TEMPLATE_SENT',
  'STALE_EPOCH',
  'SESSION_NOT_ACTIVE',
  'MEDIA_NOT_FOUND',
  'SEND_REFUSED',
  'REMINDER_SENT',
  'RESCHEDULE_NOTICE',
  'STALE_SCHEDULE',
  'PICKUP_REMINDER',
  'PICKUP_EXPIRED_NOTICE',
  'PICKUP_EXTENDED_NOTICE',
  'HOLD_SUPERSEDED',
  'SALE_CLOSED',
  'SALE_UNKNOWN',
  'PICKUP_EXPIRED_REVIEW_NOTICE',
  'BACKORDER_RESERVED_NOTICE',
  'BACKORDER_REMINDER_NOTICE',
  'BACKORDER_EXPIRED_NOTICE',
  'BACKORDER_LOST_NOTICE',
  'BACKORDER_CANCELLED_NOTICE',
  'BACKORDER_ETA_PENDING',
  'BACKORDER_PAYLOAD_INVALID',
  'BACKORDER_OVERTAKEN',
  'TEMPLATE_NOT_APPROVED',
];
const NEW_DECISIONS = [
  'PAYMENT_REMINDER',
  'PAYMENT_NOT_PENDING',
  'CUSTOMER_REPLIED',
];
const quoted = (values) => values.map((v) => `'${v}'`).join(', ');
const decisionCheck = (values) =>
  `CHECK (decision IS NULL OR decision IN (${quoted(values)}))`;

exports.up = (pgm) => {
  pgm.dropConstraint(DELIVERIES, DECISION_CHECK);
  pgm.addConstraint(
    DELIVERIES,
    DECISION_CHECK,
    decisionCheck([...OLD_DECISIONS, ...NEW_DECISIONS]),
  );
};

exports.down = (pgm) => {
  pgm.sql(`LOCK TABLE ${DELIVERIES} IN ACCESS EXCLUSIVE MODE;`);
  pgm.sql(
    `DO $guard$ BEGIN
       IF EXISTS (
         SELECT 1 FROM ${DELIVERIES}
          WHERE decision IN (${quoted(NEW_DECISIONS)})
       ) THEN
         RAISE EXCEPTION 'refusing to roll back ${DELIVERIES} payment reminders: rows with a payment reminder decision exist';
       END IF;
     END $guard$;`,
  );
  pgm.dropConstraint(DELIVERIES, DECISION_CHECK);
  pgm.addConstraint(DELIVERIES, DECISION_CHECK, decisionCheck(OLD_DECISIONS));
};
