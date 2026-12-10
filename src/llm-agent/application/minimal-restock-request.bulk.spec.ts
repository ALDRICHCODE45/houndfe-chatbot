/**
 * natural-language T23 (S25c): a restock request for a product sold in bulk
 * («a granel»). The customer states kilos («quiero 2.5 kilos», «sí, medio
 * kilo»); the real preflight sends the RESTOCK intake in grams (backend
 * base unit, contract §1.1) with the observed stock, the team request words
 * it in kilos, and the stated kilos wait (as kilos) for the backorder offer.
 * Products not sold in bulk keep the unit count (existing behavior).
 *
 * Stock shapes follow the real `GET /chatbot-api/catalog/:id/stock` body of
 * the local backend seed (anonymized).
 */
import type { StockCheckResponse } from '../../chatbot-api/domain/dtos/catalog.dto';
import { ConversationGates } from '../../conversation-gates/application/conversation-gates';
import { InMemoryConversationGateStore } from '../../conversation-gates/infrastructure/in-memory-conversation-gate.store';
import { BackorderGates } from './gates/backorder.gates';
import { MinimalRestockRequestService } from './minimal-restock-request.service';

const SENDER = '5215550001111';
const PRODUCT = '00000000-0000-4000-8000-000000000001';
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const EVENT = (messageId: string) => ({
  receivingPhoneNumberId: '123456789012345',
  senderId: SENDER,
  messageId,
});

const BULK: StockCheckResponse = {
  productId: PRODUCT,
  name: 'Croqueta a Granel Cachorro',
  soldInBulk: true,
  quantityScale: 1000,
  displayUnit: 'kg',
  category: null,
  stock: {
    status: 'out_of_stock',
    quantity: 0,
    quantityScale: 1000,
    displayUnit: 'kg',
    quantityDisplay: '0.000',
  },
  variants: [],
};
const SIMPLE: StockCheckResponse = {
  productId: PRODUCT,
  name: 'Shampoo Hipoalergénico',
  category: null,
  stock: { status: 'out_of_stock', quantity: 0 },
  variants: [],
};

function world(stock: StockCheckResponse) {
  const gateStore = new InMemoryConversationGateStore(() => new Date(NOW));
  const coordinate = jest.fn<
    Promise<unknown>,
    [
      {
        senderId: string;
        intake: Record<string, unknown>;
        bulk?: unknown;
      },
    ]
  >(async () => ({ decision: 'recorded', historicalPollId: 'POLL' }));
  const boot = () => {
    const gates = new ConversationGates(gateStore, () => NOW);
    const backorder = new BackorderGates(gates);
    const service = new MinimalRestockRequestService({
      chatbotApi: { getStock: jest.fn(async () => stock) } as never,
      store: { get: jest.fn(async () => null) } as never,
      restock: {
        markers: {
          readForSender: jest.fn(async () => ({
            legacyRequestPending: false,
            restockIntentPresent: false,
          })),
        },
        coordinator: { coordinate },
        recovery: { recover: jest.fn() },
      } as never,
      clock: () => NOW,
      gates,
      backorderQuantities: backorder.quantities,
    });
    return { gates, service, quantities: backorder.quantities };
  };
  return { boot, coordinate };
}
type Booted = ReturnType<ReturnType<typeof world>['boot']>;

async function ask(b: Booted, extra: Record<string, unknown> = {}) {
  const offer = await b.service.prepare({
    senderId: SENDER,
    inboundEvent: EVENT('wamid.question'),
    allowedProductIds: new Set([PRODUCT]),
    productId: PRODUCT,
    ...extra,
  });
  if (offer.kind !== 'offer') throw new Error('expected an offer');
  offer.onSent();
  await b.gates.settle(SENDER);
  return offer;
}
const reply = (b: Booted, text: string) =>
  b.service.consume({
    senderId: SENDER,
    text,
    inboundEvent: EVENT('wamid.reply'),
  });

describe('MinimalRestockRequestService — bulk restock in grams (T23/S25c)', () => {
  it('«quiero 2.5 kilos» + «sí» sends requestedQuantity 2500 g, observed 0 g, and the bulk unit to the coordinator', async () => {
    const w = world(BULK);
    const b = w.boot();
    const offer = await ask(b, { statedTexts: ['quiero 2.5 kilos'] });
    expect(offer.reply).toBe(
      'Por ahora no tenemos «Croqueta a Granel Cachorro» 😕. ¿Quiere que ' +
        'consulte si hay una fecha estimada de reposición?',
    );
    await expect(reply(b, 'sí')).resolves.toEqual({
      kind: 'handled',
      reply:
        '¡Listo! 😊 Ya quedó registrada su consulta sobre la reposición de ' +
        '«Croqueta a Granel Cachorro». ¡Gracias!',
    });
    expect(w.coordinate).toHaveBeenCalledTimes(1);
    const sent = w.coordinate.mock.calls[0][0];
    expect(sent.intake).toMatchObject({
      productId: PRODUCT,
      variantId: null,
      requestedQuantity: 2500,
      observedStockAtRequest: 0,
      stockObservedAt: '2026-12-10T12:00:00.000Z',
    });
    expect(sent.bulk).toEqual({ scale: 1000, unit: 'kg' });
  });

  it('the stated kilos wait for the backorder offer as kilos (unit kept)', async () => {
    const w = world(BULK);
    const b = w.boot();
    await ask(b, { statedTexts: ['quiero 2.5 kilos'] });
    await reply(b, 'sí');
    expect(b.quantities.read(SENDER, PRODUCT, null)).toBe(2.5);
    expect(b.quantities.readUnit(SENDER, PRODUCT, null)).toBe('kg');
  });

  it('a bulk request with no stated amount still notes the unit (the offer asks in kilos)', async () => {
    const w = world(BULK);
    const b = w.boot();
    await ask(b);
    await reply(b, 'sí');
    expect(w.coordinate.mock.calls[0][0].intake.requestedQuantity).toBeNull();
    expect(b.quantities.read(SENDER, PRODUCT, null)).toBeNull();
    expect(b.quantities.readUnit(SENDER, PRODUCT, null)).toBe('kg');
  });

  it('«sí, medio kilo» states the amount in the yes itself (500 g)', async () => {
    const w = world(BULK);
    const b = w.boot();
    await ask(b);
    await reply(b, 'sí, medio kilo');
    expect(w.coordinate).toHaveBeenCalledTimes(1);
    expect(w.coordinate.mock.calls[0][0].intake.requestedQuantity).toBe(500);
    expect(b.quantities.read(SENDER, PRODUCT, null)).toBe(0.5);
  });

  it('a bare stated count on a bulk product reads as kilos (3 → 3000 g)', async () => {
    const w = world(BULK);
    const b = w.boot();
    await ask(b, { statedQuantity: 3 });
    await reply(b, 'sí');
    expect(w.coordinate.mock.calls[0][0].intake.requestedQuantity).toBe(3000);
    expect(b.quantities.read(SENDER, PRODUCT, null)).toBe(3);
  });

  it('the stated kilos survive a restart of the 5-minute question', async () => {
    const w = world(BULK);
    const first = w.boot();
    await ask(first, { statedTexts: ['quiero kilo y medio'] });
    const restarted = w.boot();
    await restarted.gates.begin(SENDER);
    await reply(restarted, 'sí');
    expect(w.coordinate).toHaveBeenCalledTimes(1);
    expect(w.coordinate.mock.calls[0][0].intake.requestedQuantity).toBe(1500);
    expect(restarted.quantities.read(SENDER, PRODUCT, null)).toBe(1.5);
  });

  describe('existing behavior: a product not sold in bulk is unchanged', () => {
    it('the unit count travels as units, no bulk unit, kilo phrasing ignored', async () => {
      const w = world(SIMPLE);
      const b = w.boot();
      await ask(b, { statedQuantity: 3, statedTexts: ['quiero 2.5 kilos'] });
      await reply(b, 'sí');
      const sent = w.coordinate.mock.calls[0][0];
      expect(sent.intake).toMatchObject({
        requestedQuantity: 3,
        observedStockAtRequest: null,
        stockObservedAt: null,
      });
      expect(sent).not.toHaveProperty('bulk');
      expect(b.quantities.read(SENDER, PRODUCT, null)).toBe(3);
      expect(b.quantities.readUnit(SENDER, PRODUCT, null)).toBeNull();
    });

    it('«sí, medio kilo» is no verdict for a unit product (unchanged: clarification, no write)', async () => {
      const w = world(SIMPLE);
      const b = w.boot();
      await ask(b);
      await expect(reply(b, 'sí, medio kilo')).resolves.toEqual({
        kind: 'handled',
        reply:
          'Perdón, no estoy seguro de haberle entendido. ¿Quiere que consulte ' +
          'si hay una fecha estimada de reposición?',
      });
      expect(w.coordinate).not.toHaveBeenCalled();
    });
  });
});
