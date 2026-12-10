import { CatalogSession } from '../../conversation/domain/catalog-references';
import { preflightRestockRequest } from './restock-request-preflight';

/**
 * natural-language T23 (S25c): a RESTOCK intake for a product sold in bulk
 * («a granel», backend doc 73 §10.5 / restock contract §1.1) carries
 * `requestedQuantity` and `observedStockAtRequest` in the BASE unit (grams /
 * millilitres), the same figure the catalog stock shows. The customer states
 * kilos («2.5 kg», «medio kilo»); the preflight converts with the FRESH
 * stock's `quantityScale`. Products not sold in bulk keep the exact intake.
 *
 * Stock fixtures follow the real `GET /chatbot-api/catalog/:id/stock` body
 * of the local backend seed (anonymized ids/names).
 */
const SENDER = 'whatsapp:+5215500000001';
const PRODUCT = '44444444-4444-4444-8444-444444444444';
const VARIANT = '55555555-5555-4555-8555-555555555555';
const EVENT = {
  receivingPhoneNumberId: '123456789012345',
  senderId: SENDER,
  messageId: 'wamid.ABC123',
};
const SOURCE = '848d8b89-b323-5a4f-952e-41ebcc00d733';
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const NAME = 'Croqueta a Granel Cachorro';

/** Real bulk stock shape (seed «granel 3 kg»), sold out. */
const BULK_STOCK = {
  productId: PRODUCT,
  name: NAME,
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
/** The same product with one sold-out presentation (variant) in bulk. */
const BULK_VARIANT_STOCK = {
  ...BULK_STOCK,
  stock: { ...BULK_STOCK.stock, status: 'available', quantity: 1500 },
  variants: [
    {
      variantId: VARIANT,
      name: 'Pollo',
      option: null,
      value: null,
      stock: {
        status: 'out_of_stock',
        quantity: 0,
        quantityScale: 1000,
        displayUnit: 'kg',
        quantityDisplay: '0.000',
      },
    },
  ],
};
const SIMPLE_STOCK = {
  productId: PRODUCT,
  name: 'Shampoo Hipoalergénico',
  category: null,
  stock: { status: 'out_of_stock', quantity: 0 },
  variants: [],
};

const BULK_INTAKE = {
  sourceRequestId: SOURCE,
  type: 'RESTOCK',
  productId: PRODUCT,
  productName: NAME,
  variantId: null,
  sku: null,
  requestedQuantity: null,
  observedStockAtRequest: 0,
  stockObservedAt: '2026-12-10T12:00:00.000Z',
  supersedesDecisionId: null,
};
const SIMPLE_INTAKE = {
  ...BULK_INTAKE,
  productName: 'Shampoo Hipoalergénico',
  observedStockAtRequest: null,
  stockObservedAt: null,
};

function run(stock: Record<string, unknown>, over: Record<string, unknown>) {
  const session = new CatalogSession(SENDER, 60000, 0);
  session.installSearch(session.beginSearch(), [stock as never]);
  const digest =
    (stock.variants as unknown[]).length > 0
      ? { productId: PRODUCT, name: stock.name, variantId: VARIANT }
      : { productId: PRODUCT, name: stock.name };
  return preflightRestockRequest(
    {
      senderId: SENDER,
      inboundEvent: EVENT,
      digest,
      catalogSession: session,
      restockFeatureEnabled: true,
      ...over,
    },
    {
      conversation: { get: jest.fn().mockResolvedValue(null) },
      markers: {
        readForSender: jest.fn().mockResolvedValue({
          legacyRequestPending: false,
          restockIntentPresent: false,
        }),
      },
      catalog: { getStock: jest.fn().mockResolvedValue(stock) },
      clock: () => NOW,
    },
  );
}

describe('preflightRestockRequest — bulk products in grams (T23/S25c)', () => {
  it.each([
    [2.5, 2500],
    [0.5, 500],
    [2, 2000],
    [1.25, 1250],
    [0.001, 1],
  ])(
    'a stated %p kg becomes requestedQuantity %p g, observed stock 0 g',
    async (kg, grams) => {
      await expect(
        run(BULK_STOCK, { requestedBulkQuantity: kg }),
      ).resolves.toEqual({
        route: 'restock',
        intake: { ...BULK_INTAKE, requestedQuantity: grams },
        bulk: { scale: 1000, unit: 'kg' },
      });
    },
  );

  it('a bare stated count on a bulk product is read as kilos (2 → 2000 g)', async () => {
    await expect(run(BULK_STOCK, { requestedQuantity: 2 })).resolves.toEqual({
      route: 'restock',
      intake: { ...BULK_INTAKE, requestedQuantity: 2000 },
      bulk: { scale: 1000, unit: 'kg' },
    });
  });

  it('the stated kilos win over a bare count', async () => {
    const outcome = await run(BULK_STOCK, {
      requestedQuantity: 3,
      requestedBulkQuantity: 1.5,
    });
    expect(outcome).toMatchObject({ intake: { requestedQuantity: 1500 } });
  });

  it('nothing stated: requestedQuantity null, observed stock still sent in grams', async () => {
    await expect(run(BULK_STOCK, {})).resolves.toEqual({
      route: 'restock',
      intake: BULK_INTAKE,
      bulk: { scale: 1000, unit: 'kg' },
    });
  });

  it.each([0, -1, 1000, Number.NaN, '2', 1.0004, null])(
    'an invalid stated kilo value %p is ignored (null)',
    async (value) => {
      const outcome = await run(BULK_STOCK, { requestedBulkQuantity: value });
      expect(outcome).toMatchObject({
        route: 'restock',
        intake: { requestedQuantity: null },
      });
    },
  );

  it('a sold-out bulk presentation (variant) carries grams and its observed stock', async () => {
    const outcome = await run(BULK_VARIANT_STOCK, {
      requestedBulkQuantity: 2.5,
    });
    expect(outcome).toEqual({
      route: 'restock',
      intake: {
        ...BULK_INTAKE,
        productName: `${NAME} (Pollo)`,
        variantId: VARIANT,
        requestedQuantity: 2500,
        observedStockAtRequest: 0,
      },
      bulk: { scale: 1000, unit: 'kg' },
    });
  });

  it('a bulk product still in stock is not a restock subject', async () => {
    const available = {
      ...BULK_STOCK,
      stock: { ...BULK_STOCK.stock, status: 'available', quantity: 3000 },
    };
    await expect(run(available, { requestedBulkQuantity: 2 })).resolves.toEqual(
      { route: 'blocked', reason: 'catalog_unverified' },
    );
  });

  it('litres: scale 1000 + displayUnit l converts the same way', async () => {
    const litres = {
      ...BULK_STOCK,
      displayUnit: 'l',
      stock: { ...BULK_STOCK.stock, displayUnit: 'l' },
    };
    await expect(run(litres, { requestedBulkQuantity: 1.5 })).resolves.toEqual({
      route: 'restock',
      intake: { ...BULK_INTAKE, requestedQuantity: 1500 },
      bulk: { scale: 1000, unit: 'l' },
    });
  });

  describe('existing behavior: products not sold in bulk are unchanged', () => {
    it('the stated count travels as units; observed stock stays null', async () => {
      await expect(
        run(SIMPLE_STOCK, { requestedQuantity: 2 }),
      ).resolves.toEqual({
        route: 'restock',
        intake: { ...SIMPLE_INTAKE, requestedQuantity: 2 },
      });
    });

    it('a stated kilo value is ignored for a product not sold in bulk', async () => {
      await expect(
        run(SIMPLE_STOCK, { requestedBulkQuantity: 2.5 }),
      ).resolves.toEqual({ route: 'restock', intake: SIMPLE_INTAKE });
    });

    it.each([
      { soldInBulk: false, quantityScale: 1000, displayUnit: 'kg' },
      { soldInBulk: true, quantityScale: 1, displayUnit: 'kg' },
      { soldInBulk: true, quantityScale: 1000, displayUnit: null },
      { soldInBulk: true },
    ])('incomplete bulk flags %p keep the unit intake', async (flags) => {
      await expect(
        run(
          { ...SIMPLE_STOCK, ...flags },
          { requestedQuantity: 2, requestedBulkQuantity: 2.5 },
        ),
      ).resolves.toEqual({
        route: 'restock',
        intake: { ...SIMPLE_INTAKE, requestedQuantity: 2 },
      });
    });
  });
});
