import { saleCancelIdempotencyKey } from './sale-cancel-idempotency';

/**
 * T19a (S23): `X-Idempotency-Key` for `POST /chatbot-api/sales/:saleId/cancel`
 * v2 — deterministic per sale + reason + sender, a lowercase UUID (the backend
 * reuses a UUID key as the CANCELLATION request's sourceRequestId).
 */
describe('saleCancelIdempotencyKey', () => {
  const SALE = '8c1d0000-1111-4222-8333-444455556666';
  const base = {
    saleId: SALE,
    reason: 'CUSTOMER_REQUEST',
    senderId: '5215512349901',
    attemptId: 'attempt-1',
  } as const;

  it('is a lowercase UUIDv5 within the backend 1-128 printable bound', () => {
    const key = saleCancelIdempotencyKey(base);
    expect(key).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('is stable for the same sale + reason + sender + attempt (a retry replays)', () => {
    expect(saleCancelIdempotencyKey(base)).toBe(
      saleCancelIdempotencyKey({ ...base }),
    );
  });

  it('changes when the sale, the reason or the sender changes', () => {
    const key = saleCancelIdempotencyKey(base);
    expect(
      saleCancelIdempotencyKey({
        ...base,
        saleId: '8c1d0000-1111-4222-8333-444455556667',
      }),
    ).not.toBe(key);
    expect(saleCancelIdempotencyKey({ ...base, reason: 'OTHER' })).not.toBe(
      key,
    );
    expect(
      saleCancelIdempotencyKey({ ...base, senderId: '5215512349902' }),
    ).not.toBe(key);
  });

  it('T19b: a new attempt gets a new key (no replay of a rejected attempt), the same attempt replays', () => {
    const key = saleCancelIdempotencyKey(base);
    expect(
      saleCancelIdempotencyKey({ ...base, attemptId: 'attempt-2' }),
    ).not.toBe(key);
    expect(saleCancelIdempotencyKey({ ...base, attemptId: 'attempt-1' })).toBe(
      key,
    );
  });

  it('never embeds the phone in clear text', () => {
    expect(saleCancelIdempotencyKey(base)).not.toContain('5512349901');
  });
});
