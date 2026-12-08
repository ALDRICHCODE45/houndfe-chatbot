import { ExpirationPostOrchestrator } from './expiration-post-orchestrator.service';
import type { ExpirationIntakeReceipt } from '../../chatbot-api/domain/dtos/human-decisions-expiration-receipt.dto';

/**
 * NL T5 / audit S24a (backend v0.2, L30): the EXPIRATION intake moves to
 * `POST /chatbot-api/requests` subtype EXPIRATION with the optional customer /
 * conversationRef / lastCustomerMessageAt / triggerWaMessageId envelope and
 * `detail` = today's 4-key body. The recorded poll id stays the legacy
 * decision id (polled on `human-decisions:read`).
 */
const SENDER = '5215585876245';
const REQUEST_ID = 'a1b2c3d4-e5f6-1a7b-8c9d-0e1f2a3b4c5d';
const PRODUCT_ID = '99999999-9999-4999-8999-999999999999';
const VARIANT_ID = '88888888-8888-4888-8888-888888888888';
const BACKEND_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NOW = new Date('2026-12-08T18:00:00.000Z');
const INTAKE = {
  sourceRequestId: REQUEST_ID,
  type: 'EXPIRATION' as const,
  productId: PRODUCT_ID,
  variantId: VARIANT_ID,
};
const receipt = (): ExpirationIntakeReceipt => ({
  id: BACKEND_ID,
  sourceRequestId: REQUEST_ID,
  type: 'EXPIRATION',
  status: 'PENDING',
  version: 1,
  createdAt: NOW.toISOString(),
  snapshot: {
    branchId: 'branch-1',
    branchName: 'Centro',
    productId: PRODUCT_ID,
    productName: 'Leche',
    unit: 'pieza',
    variantId: VARIANT_ID,
    variantName: 'Sabor',
    variantOption: 'Sabor',
    variantValue: 'Fresa',
  },
  supersedesDecisionId: null,
  resolution: null,
  applyBefore: null,
});

function build() {
  const store = {
    preparePost: jest.fn().mockResolvedValue({ action: 'prepared' }),
    beginPost: jest.fn().mockResolvedValue({ action: 'authorize_post' }),
    recordReceipt: jest.fn().mockResolvedValue({
      action: 'record_receipt',
      backendDecisionId: BACKEND_ID,
    }),
    markUnknown: jest
      .fn()
      .mockResolvedValue({ action: 'mark_unknown', reason: 'ambiguous_post' }),
  };
  const client = {
    createExpirationRequest: jest.fn().mockResolvedValue(receipt()),
  };
  return {
    orchestrator: new ExpirationPostOrchestrator(store, client, () => NOW),
    store,
    client,
  };
}

describe('EXPIRATION intake through /chatbot-api/requests (NL T5, S24a)', () => {
  it('sends the envelope (customer, conversationRef, lastCustomerMessageAt, triggerWaMessageId, need, context) with the 4-key detail and records the legacy id as poll key', async () => {
    const { orchestrator, client, store } = build();
    await expect(
      orchestrator.orchestrateExpirationPost({
        senderId: SENDER,
        sourceRequestId: REQUEST_ID,
        intake: { ...INTAKE },
        details: {
          needs:
            'El cliente pregunta la fecha de caducidad de «Leche (Sabor: Fresa)».',
          triggerWaMessageId: 'wamid.E1',
        },
      }),
    ).resolves.toEqual({
      action: 'receipt_recorded',
      backendDecisionId: BACKEND_ID,
    });
    expect(client.createExpirationRequest).toHaveBeenCalledTimes(1);
    expect(client.createExpirationRequest).toHaveBeenCalledWith(INTAKE, {
      customer: { phoneCountryCode: '52', phone: '5585876245' },
      conversationRef: 'wa:5215585876245',
      lastCustomerMessageAt: NOW.toISOString(),
      needs:
        'El cliente pregunta la fecha de caducidad de «Leche (Sabor: Fresa)».',
      context: { productIds: [PRODUCT_ID], variantIds: [VARIANT_ID] },
      triggerWaMessageId: 'wamid.E1',
    });
    // The store still sees exactly the three-key input (ledger unchanged).
    const prepared = (
      store.preparePost.mock.calls as unknown[][]
    )[0][0] as object;
    expect(Object.keys(prepared).sort()).toEqual([
      'intake',
      'senderId',
      'sourceRequestId',
    ]);
    expect(store.recordReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ backendDecisionId: BACKEND_ID }),
    );
  });

  it('without details it still links the customer from the sender', async () => {
    const { orchestrator, client } = build();
    await orchestrator.orchestrateExpirationPost({
      senderId: SENDER,
      sourceRequestId: REQUEST_ID,
      intake: { ...INTAKE },
    });
    expect(
      (client.createExpirationRequest.mock.calls as unknown[][])[0][1],
    ).toEqual({
      customer: { phoneCountryCode: '52', phone: '5585876245' },
      conversationRef: 'wa:5215585876245',
      lastCustomerMessageAt: NOW.toISOString(),
      context: { productIds: [PRODUCT_ID], variantIds: [VARIANT_ID] },
    });
  });

  it('idempotency: a key the claim store already used is never posted again', async () => {
    const { orchestrator, client, store } = build();
    store.beginPost.mockResolvedValueOnce({
      action: 'historical_receipt',
      backendDecisionId: BACKEND_ID,
    });
    await expect(
      orchestrator.orchestrateExpirationPost({
        senderId: SENDER,
        sourceRequestId: REQUEST_ID,
        intake: { ...INTAKE },
      }),
    ).resolves.toEqual({
      action: 'historical_receipt',
      backendDecisionId: BACKEND_ID,
    });
    expect(client.createExpirationRequest).not.toHaveBeenCalled();
  });

  it('failure path unchanged: a rejected create is held UNKNOWN, never resent', async () => {
    const { orchestrator, client, store } = build();
    client.createExpirationRequest.mockRejectedValueOnce(new Error('409'));
    await expect(
      orchestrator.orchestrateExpirationPost({
        senderId: SENDER,
        sourceRequestId: REQUEST_ID,
        intake: { ...INTAKE },
      }),
    ).resolves.toEqual({ action: 'held_unknown', reason: 'ambiguous_post' });
    expect(client.createExpirationRequest).toHaveBeenCalledTimes(1);
    expect(store.recordReceipt).not.toHaveBeenCalled();
  });

  it('malformed details or an unknown extra key are still rejected before any write', async () => {
    const { orchestrator, client, store } = build();
    for (const raw of [
      {
        senderId: SENDER,
        sourceRequestId: REQUEST_ID,
        intake: { ...INTAKE },
        extra: 1,
      },
      {
        senderId: SENDER,
        sourceRequestId: REQUEST_ID,
        intake: { ...INTAKE },
        details: 'x',
      },
      {
        senderId: SENDER,
        sourceRequestId: REQUEST_ID,
        intake: { ...INTAKE },
        details: { needs: 5 },
      },
    ]) {
      await expect(
        orchestrator.orchestrateExpirationPost(raw),
      ).resolves.toEqual({
        action: 'blocked',
        reason: 'malformed_input',
      });
    }
    expect(store.preparePost).not.toHaveBeenCalled();
    expect(client.createExpirationRequest).not.toHaveBeenCalled();
  });
});
