/**
 * natural-language T7 (S8): restock for ONE agotado presentation while its
 * siblings are in stock («¿Me avisan cuando llegue el arnés mediano?» with
 * Chico and Grande in stock). The consent names that presentation (and the
 * ones in stock as the alternative); a «sí» runs the real preflight and the
 * coordinator gets the per-variant intake (backend contract §1.1). A 422
 * catalog-reference refusal gets its own safe reply. Existing behavior kept:
 * a product without presentations, a whole product agotado, a presentation
 * in stock (no restock) and a product-level request on a product with
 * presentations (never prepared).
 */
import type { StockCheckResponse } from '../../chatbot-api/domain/dtos/catalog.dto';
import {
  MINIMAL_RESTOCK_AMBIGUOUS_REPLY,
  MinimalRestockRequestService,
  minimalRestockRejectedReply,
} from './minimal-restock-request.service';

type Stock = StockCheckResponse;
const SENDER = '5215550001111';
const PRODUCT = '00000000-0000-4000-8000-000000000001';
const MEDIANO = '00000000-0000-4000-8000-000000000002';
const CHICO = '00000000-0000-4000-8000-000000000003';
const GRANDE = '00000000-0000-4000-8000-000000000004';
const PROPOSAL = {
  receivingPhoneNumberId: '123456789012345',
  senderId: SENDER,
  messageId: 'wamid.P',
};
const CONFIRM = { ...PROPOSAL, messageId: 'wamid.C' };
const NOW = Date.parse('2026-12-10T12:00:00.000Z');

const row = (
  variantId: string,
  name: string,
  status: Stock['stock']['status'],
  quantity: number | null,
): Stock['variants'][number] => ({
  variantId,
  name,
  option: null,
  value: null,
  stock: { status, quantity },
});
/** Arnés: Mediano agotado, Chico and Grande in stock (product available). */
const ARNES: Stock = {
  productId: PRODUCT,
  name: 'Arnés Reflejante Ajustable',
  stock: { status: 'available', quantity: 13 },
  variants: [
    row(CHICO, 'Chico', 'available', 8),
    row(MEDIANO, 'Mediano', 'out_of_stock', 0),
    row(GRANDE, 'Grande', 'low_stock', 5),
  ],
};
const SIMPLE: Stock = {
  productId: PRODUCT,
  name: 'Shampoo Hipoalergénico',
  stock: { status: 'out_of_stock', quantity: 0 },
  variants: [],
};

function world(
  stock: Stock,
  coordinateResult: unknown = {
    decision: 'recorded',
    historicalPollId: 'POLL',
  },
) {
  const getStock = jest.fn(async () => stock);
  const coordinate = jest.fn<
    Promise<unknown>,
    [{ senderId: string; intake: Record<string, unknown> }]
  >(async () => coordinateResult);
  const readForSender = jest.fn(async () => ({
    legacyRequestPending: false,
    restockIntentPresent: false,
  }));
  const service = new MinimalRestockRequestService({
    chatbotApi: { getStock } as never,
    store: { get: jest.fn(async () => null) } as never,
    restock: {
      markers: { readForSender },
      coordinator: { coordinate },
      recovery: { recover: jest.fn(async () => ({ outcome: 'unavailable' })) },
    } as never,
    clock: () => NOW,
  });
  const prepare = (variantId?: string) =>
    service.prepare({
      senderId: SENDER,
      inboundEvent: PROPOSAL,
      allowedProductIds: new Set([PRODUCT]),
      productId: PRODUCT,
      ...(variantId === undefined ? {} : { variantId }),
    });
  const yes = () =>
    service.consume({ senderId: SENDER, text: 'sí', inboundEvent: CONFIRM });
  return { service, getStock, coordinate, prepare, yes };
}

describe('MinimalRestockRequestService — one presentation at a time (T7/S8)', () => {
  it('a depleted presentation whose siblings are in stock gets the consent for THAT presentation, naming the ones in stock', async () => {
    const w = world(ARNES);
    const offer = await w.prepare(MEDIANO);
    expect(offer).toMatchObject({
      kind: 'offer',
      reply:
        'Por ahora no tenemos «Arnés Reflejante Ajustable (Mediano)» 😕; sí ' +
        'tengo Chico y Grande. ¿Quiere que consulte si hay una fecha ' +
        'estimada de reposición?',
    });
    expect(w.coordinate).not.toHaveBeenCalled();
  });

  it('a «sí» sends the per-variant RESTOCK intake (variantId, the presentation name, its observed stock)', async () => {
    const w = world(ARNES);
    const offer = await w.prepare(MEDIANO);
    if (offer.kind !== 'offer') throw new Error('expected an offer');
    offer.onSent();
    await expect(w.yes()).resolves.toEqual({
      kind: 'handled',
      reply:
        '¡Listo! 😊 Ya quedó registrada su consulta sobre la reposición de ' +
        '«Arnés Reflejante Ajustable (Mediano)». ¡Gracias!',
    });
    expect(w.coordinate).toHaveBeenCalledTimes(1);
    const sent = w.coordinate.mock.calls[0][0];
    expect(sent.senderId).toBe(SENDER);
    expect(sent.intake.sourceRequestId).toMatch(/^[0-9a-f-]{36}$/);
    expect({ ...sent.intake, sourceRequestId: 'SRC' }).toEqual({
      sourceRequestId: 'SRC',
      type: 'RESTOCK',
      productId: PRODUCT,
      productName: 'Arnés Reflejante Ajustable (Mediano)',
      variantId: MEDIANO,
      sku: null,
      requestedQuantity: null,
      observedStockAtRequest: 0,
      stockObservedAt: '2026-12-10T12:00:00.000Z',
      supersedesDecisionId: null,
    });
  });

  it('a 422 catalog-reference refusal (VARIANT_NOT_OF_PRODUCT / VARIANT_NOT_FOUND / PRODUCT_NOT_FOUND) gets its own safe reply', async () => {
    const w = world(ARNES, {
      decision: 'blocked',
      reason: 'catalog_reference_rejected',
    });
    const offer = await w.prepare(MEDIANO);
    if (offer.kind !== 'offer') throw new Error('expected an offer');
    offer.onSent();
    const reply = minimalRestockRejectedReply(
      'Arnés Reflejante Ajustable (Mediano)',
    );
    await expect(w.yes()).resolves.toEqual({ kind: 'handled', reply });
    expect(reply).not.toBe(MINIMAL_RESTOCK_AMBIGUOUS_REPLY);
    expect(reply).toContain('«Arnés Reflejante Ajustable (Mediano)»');
  });

  it('existing behavior: any other blocked outcome keeps the cautious reply', async () => {
    const w = world(ARNES, { decision: 'blocked', reason: 'occupied' });
    const offer = await w.prepare(MEDIANO);
    if (offer.kind !== 'offer') throw new Error('expected an offer');
    offer.onSent();
    await expect(w.yes()).resolves.toEqual({
      kind: 'handled',
      reply: MINIMAL_RESTOCK_AMBIGUOUS_REPLY,
    });
  });

  it('existing behavior: a presentation in stock is never a restock subject', async () => {
    const w = world(ARNES);
    await expect(w.prepare(CHICO)).resolves.toEqual({
      kind: 'closed',
      reason: 'variant_not_depleted',
    });
    await expect(w.prepare(GRANDE)).resolves.toEqual({
      kind: 'closed',
      reason: 'variant_not_depleted',
    });
  });

  it('existing behavior: a product with presentations is never prepared product-level', async () => {
    const w = world(ARNES);
    await expect(w.prepare()).resolves.toEqual({
      kind: 'closed',
      reason: 'variant_required',
    });
  });

  it('existing behavior: every presentation agotado asks without a sibling line', async () => {
    const allOut: Stock = {
      ...ARNES,
      stock: { status: 'out_of_stock', quantity: 0 },
      variants: ARNES.variants.map((v) => ({
        ...v,
        stock: { status: 'out_of_stock', quantity: 0 },
      })),
    };
    const offer = await world(allOut).prepare(MEDIANO);
    expect(offer).toMatchObject({
      kind: 'offer',
      reply:
        'Por ahora no tenemos «Arnés Reflejante Ajustable (Mediano)» 😕. ' +
        '¿Quiere que consulte si hay una fecha estimada de reposición?',
    });
  });

  it('existing behavior: a product without presentations keeps the product-level intake', async () => {
    const w = world(SIMPLE);
    const offer = await w.prepare();
    if (offer.kind !== 'offer') throw new Error('expected an offer');
    expect(offer.reply).toBe(
      'Por ahora no tenemos «Shampoo Hipoalergénico» 😕. ¿Quiere que ' +
        'consulte si hay una fecha estimada de reposición?',
    );
    offer.onSent();
    await w.yes();
    expect(w.coordinate.mock.calls[0][0].intake).toMatchObject({
      productName: 'Shampoo Hipoalergénico',
      variantId: null,
      observedStockAtRequest: null,
      stockObservedAt: null,
    });
    await expect(
      world({
        ...SIMPLE,
        stock: { status: 'available', quantity: 3 },
      }).prepare(),
    ).resolves.toEqual({ kind: 'closed', reason: 'parent_not_depleted' });
  });
});
