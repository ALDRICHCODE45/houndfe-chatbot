import { UUID_NAMESPACE_URL, uuidV5 } from './uuid-v5';

/** Stable app namespace for sale-cancel idempotency keys (never change it:
 *  a changed namespace turns every retry into a new cancel attempt). */
export const SALE_CANCEL_IDEMPOTENCY_NAMESPACE = uuidV5(
  'houndfe-chatbot:sale-cancel-idempotency',
  UUID_NAMESPACE_URL,
);

/**
 * T19a (S23): `X-Idempotency-Key` for `POST /chatbot-api/sales/:saleId/cancel`
 * v2 (sent only with `CHATBOT_API_CANCEL_V2`). Lowercase UUIDv5 of
 * `saleId` + `reason` + the sender's raw wa_id, so a retry of the same cancel
 * by the same customer replays the backend's stored answer (200 or 202) and
 * never cancels twice. A UUID also becomes the backend CANCELLATION request's
 * `sourceRequestId`. The phone never appears in clear text in the key.
 *
 * T19b: scoped to one ATTEMPT (`attemptId`): the same attempt retried (a
 * redelivered confirmation tap, a retried tool call) replays the backend's
 * stored answer; a new attempt (a new confirmation question after the team
 * rejected a cancel request) gets a new key, so it never replays the old 202.
 */
export function saleCancelIdempotencyKey(input: {
  saleId: string;
  reason: string;
  senderId: string;
  /** The attempt: the confirmation question's id, or the tool call id. */
  attemptId: string;
}): string {
  return uuidV5(
    [
      'sale-cancel',
      input.saleId,
      input.reason,
      input.senderId,
      input.attemptId,
    ].join('\n'),
    SALE_CANCEL_IDEMPOTENCY_NAMESPACE,
  );
}
