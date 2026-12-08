import type { StockCheckResponse } from '../../chatbot-api/domain/dtos/catalog.dto';
import { deriveExpirationSourceRequestId } from '../../human-decisions/domain/expiration-source-identity';
import { MinimalExpirationRequestService } from './minimal-expiration-request.service';

/**
 * NL T5 / audit S24a: the EXPIRATION request the POS shows names the product
 * and the WhatsApp message that triggered it, so it is never «El bot no dejó
 * más detalles». The minimal route hands the orchestrator those details; the
 * orchestrator owns the customer link and the /requests transport.
 */
const SENDER = '5215585876245';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const VARIANT = '22222222-2222-4222-8222-222222222222';
const INBOUND = {
  receivingPhoneNumberId: '123456789012345',
  senderId: SENDER,
  messageId: 'wamid.E1',
};
const SOURCE = deriveExpirationSourceRequestId(INBOUND) as string;
const stock = (variants: unknown[] = []): StockCheckResponse => ({
  productId: PRODUCT,
  name: 'Leche deslactosada 1 L',
  stock: { status: 'available', quantity: 5 },
  variants: variants as StockCheckResponse['variants'],
});

function harness(catalog: StockCheckResponse) {
  const orchestrate = jest.fn().mockResolvedValue({
    action: 'receipt_recorded',
    backendDecisionId: '99999999-9999-4999-8999-999999999999',
  });
  const service = new MinimalExpirationRequestService({
    chatbotApi: { getStock: jest.fn().mockResolvedValue(catalog) },
    reservations: {
      reserve: jest
        .fn()
        .mockResolvedValue({ action: 'claim', reason: 'single_sender_vacant' }),
    },
    orchestrator: { orchestrateExpirationPost: orchestrate },
  });
  return { service, orchestrate };
}

describe('MinimalExpirationRequestService request details (NL T5, S24a)', () => {
  it('passes the product label and the triggering message id with the unchanged intake', async () => {
    const h = harness(stock());
    await expect(
      h.service.prepare({
        senderId: SENDER,
        inboundEvent: INBOUND,
        allowedProductIds: new Set([PRODUCT]),
        productId: PRODUCT,
      }),
    ).resolves.toMatchObject({ kind: 'registered' });
    expect(h.orchestrate).toHaveBeenCalledWith({
      senderId: SENDER,
      sourceRequestId: SOURCE,
      intake: {
        sourceRequestId: SOURCE,
        type: 'EXPIRATION',
        productId: PRODUCT,
        variantId: null,
      },
      details: {
        needs:
          'El cliente pregunta la fecha de caducidad de «Leche deslactosada 1 L».',
        triggerWaMessageId: 'wamid.E1',
      },
    });
  });

  it('names the chosen variant in the need', async () => {
    const h = harness(
      stock([
        {
          variantId: VARIANT,
          name: 'Fresa',
          option: null,
          value: null,
          stock: { status: 'available', quantity: 1 },
        },
      ]),
    );
    await h.service.prepare({
      senderId: SENDER,
      inboundEvent: INBOUND,
      allowedProductIds: new Set([PRODUCT]),
      productId: PRODUCT,
      variantId: VARIANT,
    });
    const call = (h.orchestrate.mock.calls as unknown[][])[0][0] as {
      details: { needs: string };
    };
    expect(call.details.needs).toBe(
      'El cliente pregunta la fecha de caducidad de «Leche deslactosada 1 L (Fresa)».',
    );
  });
});
