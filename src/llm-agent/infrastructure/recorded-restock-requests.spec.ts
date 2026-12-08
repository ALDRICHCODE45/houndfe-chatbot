import { RecordedRestockRequests } from './recorded-restock-requests';

/**
 * natural-language T2 (S2): open RESTOCK requests are the sender's ACTIVE,
 * RECEIPT_RECORDED reservations (closed after the answer's ACK); only the
 * product name and requested quantity leave the adapter.
 */
const SENDER = '5215550001111';
const KEY_A = '11111111-1111-4111-8111-111111111111';
const KEY_B = '22222222-2222-4222-8222-222222222222';

const recorded = (productName: string, requestedQuantity: number | null) => ({
  action: 'recorded' as const,
  context: {
    reservation: { intake: { productName, requestedQuantity } },
  },
});

describe('RecordedRestockRequests', () => {
  it('maps every recorded key to its product and quantity; held or missing rows are skipped', async () => {
    const store = {
      listRecordedRequestKeys: jest.fn().mockResolvedValue([KEY_A, KEY_B]),
      readRecordedForSender: jest.fn(
        (_sender: string, scope: { requestKey: string }) =>
          Promise.resolve(
            scope.requestKey === KEY_A
              ? recorded('Arena para gato 10 kg', 2)
              : { action: 'hold' as const },
          ),
      ),
    };
    const reader = new RecordedRestockRequests(store as never);
    await expect(reader.openFor(SENDER)).resolves.toEqual([
      { productName: 'Arena para gato 10 kg', requestedQuantity: 2 },
    ]);
    expect(store.listRecordedRequestKeys).toHaveBeenCalledWith(SENDER);
    expect(store.readRecordedForSender).toHaveBeenCalledWith(SENDER, {
      requestKey: KEY_A,
    });
  });

  it('reads at most 5 requests', async () => {
    const keys = Array.from(
      { length: 8 },
      (_, i) => `${i}1111111-1111-4111-8111-111111111111`,
    );
    const store = {
      listRecordedRequestKeys: jest.fn().mockResolvedValue(keys),
      readRecordedForSender: jest.fn().mockResolvedValue(recorded('X', null)),
    };
    const reader = new RecordedRestockRequests(store);
    expect(await reader.openFor(SENDER)).toHaveLength(5);
    expect(store.readRecordedForSender).toHaveBeenCalledTimes(5);
  });

  it('a failing list rejects (the state reader turns it into an unknown part)', async () => {
    const store = {
      listRecordedRequestKeys: jest.fn().mockRejectedValue(new Error('db')),
      readRecordedForSender: jest.fn(),
    };
    await expect(
      new RecordedRestockRequests(store as never).openFor(SENDER),
    ).rejects.toThrow('db');
  });
});
