import type { ConversationState } from '../../conversation/domain/conversation-store';
import { expectedPaymentCents, readPlacedOrder } from './placed-order';

const SALE = '55555555-5555-4555-8555-555555555555';
const state = (placedSale: unknown): ConversationState =>
  ({
    data: { minimalCart: { items: [], idempotencyKey: '', placedSale } },
  }) as unknown as ConversationState;

describe('readPlacedOrder (S7 compatibility)', () => {
  it('reads a placedSale written before the payment-pending marker', () => {
    expect(
      readPlacedOrder(
        state({ saleId: SALE, folio: 'B-0042', totalCents: 3000 }),
      ),
    ).toEqual({ saleId: SALE, folio: 'B-0042', totalCents: 3000 });
  });

  it('follow-ups S7: flags a pay-in-store hold (the tap recorded pickup.held)', () => {
    const base = { saleId: SALE, folio: 'B-0042', totalCents: 3000 };
    const pickup = {
      checkoutKey: '66666666-6666-4666-8666-666666666666',
      location: null,
    };
    expect(
      readPlacedOrder(state({ ...base, pickup: { ...pickup, held: true } })),
    ).toEqual({ ...base, payInStoreHold: true });
    // A pickup order the customer never held, or a malformed flag: no hold.
    expect(readPlacedOrder(state({ ...base, pickup }))).toEqual(base);
    expect(
      readPlacedOrder(state({ ...base, pickup: { ...pickup, held: 'yes' } })),
    ).toEqual(base);
  });

  it('is unaffected by the payment-pending marker', () => {
    expect(
      readPlacedOrder(
        state({
          saleId: SALE,
          folio: 'B-0042',
          totalCents: 3000,
          paymentPending: true,
        }),
      ),
    ).toEqual({ saleId: SALE, folio: 'B-0042', totalCents: 3000 });
  });

  it('T19k W-c: store credit → the amount due (backend debt, else total − credit; unknown → null)', () => {
    const base = { saleId: SALE, folio: 'B-0042', totalCents: 3000 };
    const credit = readPlacedOrder(state({ ...base, storeCreditCents: 1000 }));
    expect(credit).toEqual({ ...base, amountDueCents: 2000 });
    expect(expectedPaymentCents(credit)).toBe(2000);
    const debt = readPlacedOrder(
      state({ ...base, storeCreditCents: 1000, amountDueCents: 1800 }),
    );
    expect(expectedPaymentCents(debt)).toBe(1800);
    const unknown = readPlacedOrder(state({ ...base, amountDueUnknown: true }));
    expect(unknown).toEqual({ ...base, amountDueCents: null });
    expect(expectedPaymentCents(unknown)).toBeNull();
  });

  it('T19k W-c still holds: no credit → no amountDueCents, the expected amount is the total', () => {
    const order = readPlacedOrder(
      state({ saleId: SALE, folio: 'B-0042', totalCents: 3000 }),
    );
    expect(order).not.toHaveProperty('amountDueCents');
    expect(expectedPaymentCents(order)).toBe(3000);
    expect(expectedPaymentCents(null)).toBeNull();
  });
});
