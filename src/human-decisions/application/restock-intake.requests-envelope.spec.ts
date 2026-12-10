import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import type {
  RestockIntakeInput,
  RestockIntakeReceipt,
} from '../../chatbot-api/domain/dtos/human-decisions.dto';
import type { RestockPostLedgerPort } from '../domain/restock-post-ledger';
import type { SharedReservationPort } from '../domain/shared-reservation';
import { RestockIntakeService } from './restock-intake.service';

/**
 * NL T5 / audit S28: the RESTOCK intake goes through `POST /chatbot-api/requests`
 * (wrapped subtype) carrying the customer link (customer, conversationRef,
 * lastCustomerMessageAt), a readable `needs` line and `context`, so the POS no
 * longer shows «Cliente sin vincular» / «El bot no dejó más detalles». The
 * reservation, ledger and single-POST rules are unchanged.
 */
const SENDER = '5215585876245';
const SOURCE = '11111111-1111-4111-8111-111111111111';
const PRODUCT = '22222222-2222-4222-8222-222222222222';
const VARIANT = '33333333-3333-4333-8333-333333333333';
const DECISION = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-12-08T18:00:00.000Z');

const intake = (o: Partial<RestockIntakeInput> = {}): RestockIntakeInput => ({
  sourceRequestId: SOURCE,
  type: 'RESTOCK',
  productId: PRODUCT,
  productName: 'Alimento para Peces Tropicales 100 g',
  variantId: null,
  sku: null,
  requestedQuantity: 3,
  observedStockAtRequest: 0,
  stockObservedAt: '2026-12-08T17:59:00.000Z',
  supersedesDecisionId: null,
  ...o,
});
const receiptFor = (i: RestockIntakeInput): RestockIntakeReceipt => ({
  id: DECISION,
  sourceRequestId: i.sourceRequestId,
  type: 'RESTOCK',
  status: 'PENDING',
  version: 1,
  createdAt: NOW.toISOString(),
  snapshot: {
    branchId: '55555555-5555-4555-8555-555555555555',
    branchName: null,
    productId: i.productId,
    productName: i.productName,
    variantId: i.variantId,
    sku: i.sku,
    requestedQuantity: i.requestedQuantity,
    observedStockAtRequest: i.observedStockAtRequest,
    stockObservedAt: i.stockObservedAt,
  },
  supersedesDecisionId: i.supersedesDecisionId,
  resolution: null,
  applyBefore: null,
});

const build = (i: RestockIntakeInput) => {
  const reservations = {
    reserve: jest
      .fn()
      .mockResolvedValue({ action: 'claim', reason: 'single_sender_vacant' }),
  } as unknown as jest.Mocked<SharedReservationPort>;
  const ledger = {
    beginPost: jest.fn().mockResolvedValue({ action: 'authorize_post' }),
    recordReceipt: jest.fn().mockResolvedValue({
      action: 'record_receipt',
      backendDecisionId: DECISION,
    }),
    markUnknown: jest.fn().mockResolvedValue({ action: 'mark_unknown' }),
  } as unknown as jest.Mocked<RestockPostLedgerPort>;
  const client = {
    createRestockRequest: jest.fn().mockResolvedValue(receiptFor(i)),
  } as unknown as jest.Mocked<
    Required<Pick<ChatbotApiClient, 'createRestockRequest'>>
  >;
  const service = new RestockIntakeService(
    reservations,
    ledger,
    client,
    undefined,
    () => NOW,
  );
  return { service, reservations, ledger, client };
};

describe('RESTOCK intake through /chatbot-api/requests (NL T5, S28)', () => {
  it('sends the customer link, the readable need with the stated quantity and the context, with the unchanged 10-key detail', async () => {
    const i = intake({ variantId: VARIANT });
    const f = build(i);
    await expect(
      f.service.coordinate({ senderId: SENDER, intake: i }),
    ).resolves.toEqual({ decision: 'recorded', historicalPollId: DECISION });
    expect(f.client.createRestockRequest).toHaveBeenCalledTimes(1);
    expect(f.client.createRestockRequest).toHaveBeenCalledWith(i, {
      customer: { phoneCountryCode: '52', phone: '5585876245' },
      conversationRef: 'wa:5215585876245',
      lastCustomerMessageAt: NOW.toISOString(),
      needs:
        'El cliente pregunta cuándo vuelve a haber «Alimento para Peces Tropicales 100 g». Quiere 3 unidades.',
      context: { productIds: [PRODUCT], variantIds: [VARIANT], quantity: 3 },
    });
  });

  it('keeps requestedQuantity optional: no stated count → no quantity in the need or the context, detail still null', async () => {
    const i = intake({ requestedQuantity: null });
    const f = build(i);
    await f.service.coordinate({ senderId: SENDER, intake: i });
    const [detail, envelope] = f.client.createRestockRequest.mock.calls[0];
    expect(detail.requestedQuantity).toBeNull();
    expect(envelope.needs).toBe(
      'El cliente pregunta cuándo vuelve a haber «Alimento para Peces Tropicales 100 g».',
    );
    expect(envelope.context).toEqual({ productIds: [PRODUCT] });
  });

  it('T23 (S25c): a bulk intake (grams) words the need in kilos and keeps the grams detail; the context carries no ambiguous quantity', async () => {
    const i = intake({
      productName: 'Croqueta a Granel Cachorro',
      requestedQuantity: 2500,
    });
    const f = build(i);
    await expect(
      f.service.coordinate({
        senderId: SENDER,
        intake: i,
        bulk: { scale: 1000, unit: 'kg' },
      }),
    ).resolves.toEqual({ decision: 'recorded', historicalPollId: DECISION });
    const [detail, envelope] = f.client.createRestockRequest.mock.calls[0];
    expect(detail).toEqual(i);
    expect(detail.requestedQuantity).toBe(2500);
    expect(envelope.needs).toBe(
      'El cliente pregunta cuándo vuelve a haber «Croqueta a Granel Cachorro». Quiere 2.5 kg.',
    );
    expect(envelope.context).toEqual({ productIds: [PRODUCT] });
  });

  it('T23: a malformed bulk descriptor keeps the unit wording (never guesses)', async () => {
    const i = intake();
    const f = build(i);
    await f.service.coordinate({
      senderId: SENDER,
      intake: i,
      bulk: { scale: 0, unit: 'lb' },
    });
    const envelope = f.client.createRestockRequest.mock.calls[0][1];
    expect(envelope.needs).toContain('Quiere 3 unidades.');
    expect(envelope.context).toEqual({ productIds: [PRODUCT], quantity: 3 });
  });

  it('a sender that is not a Mexican WhatsApp number still posts, without a customer', async () => {
    const i = intake();
    const f = build(i);
    await f.service.coordinate({ senderId: 'not-a-phone', intake: i });
    const envelope = f.client.createRestockRequest.mock.calls[0][1];
    expect(envelope.customer).toBeUndefined();
    expect(envelope.conversationRef).toBe('wa:not-a-phone');
  });

  it('idempotency: the key is the caller-owned sourceRequestId and a key the ledger already used is never posted again', async () => {
    const i = intake();
    const f = build(i);
    f.ledger.beginPost.mockResolvedValueOnce({
      action: 'historical_receipt',
      backendDecisionId: DECISION,
    });
    await expect(
      f.service.coordinate({ senderId: SENDER, intake: i }),
    ).resolves.toEqual({ decision: 'existing', historicalPollId: DECISION });
    expect(f.client.createRestockRequest).not.toHaveBeenCalled();
    expect(f.reservations.reserve).toHaveBeenCalledWith(
      expect.objectContaining({ requestKey: SOURCE, route: 'RESTOCK' }),
    );
  });

  it('collision checks still block before any POST', async () => {
    const i = intake();
    const f = build(i);
    f.reservations.reserve.mockResolvedValueOnce({
      action: 'conflict',
    } as never);
    await expect(
      f.service.coordinate({ senderId: SENDER, intake: i }),
    ).resolves.toEqual({ decision: 'blocked', reason: 'collision' });
    expect(f.client.createRestockRequest).not.toHaveBeenCalled();
  });

  it('failure path unchanged: a rejected create holds and marks the row UNKNOWN', async () => {
    const i = intake();
    const f = build(i);
    f.client.createRestockRequest.mockRejectedValueOnce(new Error('409'));
    await expect(
      f.service.coordinate({ senderId: SENDER, intake: i }),
    ).resolves.toEqual({ decision: 'hold', reason: 'unknown_hold' });
    expect(f.ledger.markUnknown).toHaveBeenCalledWith({
      senderId: SENDER,
      sourceRequestId: SOURCE,
    });
    expect(f.ledger.recordReceipt).not.toHaveBeenCalled();
  });

  it('a client without the /requests method fails closed (hold, never the legacy route)', async () => {
    const i = intake();
    const f = build(i);
    const service = new RestockIntakeService(
      f.reservations,
      f.ledger,
      {},
      undefined,
      () => NOW,
    );
    await expect(
      service.coordinate({ senderId: SENDER, intake: i }),
    ).resolves.toEqual({ decision: 'hold', reason: 'unknown_hold' });
    expect(f.ledger.markUnknown).toHaveBeenCalledTimes(1);
  });
});
