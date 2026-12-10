import {
  parseCatalogSearchResponse,
  parseStockCheckResponse,
} from './catalog.dto';

const omit = (body: object, key: string) =>
  Object.fromEntries(Object.entries(body).filter(([k]) => k !== key));

/** Real `GET /chatbot-api/catalog/search` item shape (contract-smoke keys). */
const catalogItem = () => ({
  productId: '0b6f2c0e-6a8e-4f7e-9f3a-2d1f6b9c4e11',
  name: 'Croquetas Adulto 20 kg',
  brand: 'Hound',
  imageUrl: 'https://cdn.example.com/p/croquetas.jpg',
  description: null,
  price: {
    priceCents: 89900,
    fromPriceCents: null,
    promoPriceCents: null,
    promotionEvaluationStatus: 'needs_human_review',
  },
  stock: { status: 'available', quantity: 12 },
  packageInfo: { weightGrams: null, dimensions: null },
  variants: [
    {
      variantId: '5d7a9e21-3c4b-4a1f-8e2d-7b6c5a4f3e22',
      name: 'Pollo',
      option: 'Sabor',
      value: 'Pollo',
      priceCents: 89900,
      stock: { status: 'low_stock', quantity: 2 },
    },
  ],
});

/** Real `GET /chatbot-api/catalog/:productId/stock` shape. */
const stockCheck = () => ({
  productId: '0b6f2c0e-6a8e-4f7e-9f3a-2d1f6b9c4e11',
  name: 'Croquetas Adulto 20 kg',
  stock: { status: 'not_managed', quantity: null },
  variants: [
    {
      variantId: '5d7a9e21-3c4b-4a1f-8e2d-7b6c5a4f3e22',
      name: 'Pollo',
      option: null,
      value: null,
      stock: { status: 'out_of_stock', quantity: 0 },
    },
  ],
});

/**
 * natural-language T23 (S25c): real `GET /chatbot-api/catalog/search?q=granel`
 * item of the local backend seed (backend doc 73 §10.5), anonymized. A bulk
 * product carries `soldInBulk` / `quantityScale` / `displayUnit`; its stock
 * `quantity` is in grams with `quantityScale` / `displayUnit` /
 * `quantityDisplay`.
 */
const bulkItem = () => ({
  productId: '7a1f0c1e-1111-4222-8333-444455556666',
  name: 'Croqueta a Granel Cachorro',
  soldInBulk: true,
  quantityScale: 1000,
  displayUnit: 'kg',
  brand: null,
  category: { id: 'cat-perro', name: 'Alimento para perro' },
  imageUrl: 'https://cdn.example.com/p/granel.png',
  description: null,
  price: {
    priceCents: 8500,
    fromPriceCents: 8500,
    promoPriceCents: null,
    promotionEvaluationStatus: 'needs_human_review',
  },
  stock: {
    status: 'available',
    quantity: 3000,
    quantityScale: 1000,
    displayUnit: 'kg',
    quantityDisplay: '3.000',
  },
  packageInfo: { weightGrams: null, dimensions: null },
  variants: [],
  match: 'all',
});
/** Real `GET /chatbot-api/catalog/:id/stock` body of the same product. */
const bulkStock = () => ({
  productId: '7a1f0c1e-1111-4222-8333-444455556666',
  name: 'Croqueta a Granel Cachorro',
  soldInBulk: true,
  quantityScale: 1000,
  displayUnit: 'kg',
  category: { id: 'cat-perro', name: 'Alimento para perro' },
  stock: {
    status: 'available',
    quantity: 3000,
    quantityScale: 1000,
    displayUnit: 'kg',
    quantityDisplay: '3.000',
  },
  variants: [],
});
const bulkVariant = {
  variantId: '5d7a9e21-3c4b-4a1f-8e2d-7b6c5a4f3e22',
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
};

describe('bulk fields (T23/S25c)', () => {
  it('keeps the real bulk search fields with no unknown keys', () => {
    expect(parseCatalogSearchResponse([bulkItem()])).toEqual({
      value: [bulkItem()],
      unknownKeys: [],
    });
  });

  it('keeps the real bulk stock fields with no unknown keys', () => {
    expect(parseStockCheckResponse(bulkStock())).toEqual({
      value: bulkStock(),
      unknownKeys: [],
    });
  });

  it('keeps the bulk stock fields of a variant (search and stock)', () => {
    const search = parseCatalogSearchResponse([
      { ...bulkItem(), variants: [{ ...bulkVariant, priceCents: 8500 }] },
    ]);
    expect(search?.value[0].variants[0].stock).toEqual(bulkVariant.stock);
    expect(search?.unknownKeys).toEqual([]);
    const stock = parseStockCheckResponse({
      ...bulkStock(),
      variants: [bulkVariant],
    });
    expect(stock?.value.variants[0].stock).toEqual(bulkVariant.stock);
    expect(stock?.unknownKeys).toEqual([]);
  });

  // Like `match`: an unknown value reads as undefined (never a rejection).
  it.each<[string, Record<string, unknown>]>([
    ['soldInBulk', { soldInBulk: 'yes' }],
    ['soldInBulk', { soldInBulk: 1 }],
    ['quantityScale', { quantityScale: 0 }],
    ['quantityScale', { quantityScale: 1.5 }],
    ['quantityScale', { quantityScale: '1000' }],
    ['displayUnit', { displayUnit: 'lb' }],
    ['displayUnit', { displayUnit: '' }],
    ['displayUnit', { displayUnit: 3 }],
  ])(
    'ignores the unknown product-level %s value %p without rejecting',
    (key, patch) => {
      const search = parseCatalogSearchResponse([{ ...bulkItem(), ...patch }]);
      expect(search).not.toBeNull();
      expect(
        (search?.value[0] as unknown as Record<string, unknown>)[key],
      ).toBeUndefined();
      expect(search?.unknownKeys).toEqual([]);
      const stock = parseStockCheckResponse({ ...bulkStock(), ...patch });
      expect(stock).not.toBeNull();
      expect(
        (stock?.value as unknown as Record<string, unknown>)[key],
      ).toBeUndefined();
      expect(stock?.unknownKeys).toEqual([]);
    },
  );

  it.each<[string, Record<string, unknown>]>([
    ['quantityScale', { quantityScale: -1000 }],
    ['displayUnit', { displayUnit: 'KG ' }],
    ['quantityDisplay', { quantityDisplay: 3 }],
    ['quantityDisplay', { quantityDisplay: '' }],
  ])(
    'ignores the unknown stock-level %s value %p without rejecting',
    (key, patch) => {
      const stock = parseStockCheckResponse({
        ...bulkStock(),
        stock: { ...bulkStock().stock, ...patch },
      });
      expect(stock).not.toBeNull();
      expect(
        (stock?.value.stock as unknown as Record<string, unknown>)[key],
      ).toBeUndefined();
      expect(stock?.value.stock.quantity).toBe(3000);
      expect(stock?.unknownKeys).toEqual([]);
    },
  );

  it('accepts a null displayUnit (non-bulk products may send it) as undefined', () => {
    const stock = parseStockCheckResponse({
      ...stockCheck(),
      soldInBulk: false,
      quantityScale: 1,
      displayUnit: null,
    });
    expect(stock?.value).toEqual({
      ...stockCheck(),
      soldInBulk: false,
      quantityScale: 1,
      category: null,
    });
    expect(stock?.value.displayUnit).toBeUndefined();
    expect(stock?.unknownKeys).toEqual([]);
  });

  it('existing behavior: a non-bulk body gains no bulk keys', () => {
    const search = parseCatalogSearchResponse([catalogItem()]);
    expect(Object.keys(search?.value[0] ?? {}).sort()).toEqual(
      [...Object.keys(catalogItem()), 'category'].sort(),
    );
    expect(Object.keys(search?.value[0].stock ?? {}).sort()).toEqual([
      'quantity',
      'status',
    ]);
    const stock = parseStockCheckResponse(stockCheck());
    expect(Object.keys(stock?.value ?? {}).sort()).toEqual(
      [...Object.keys(stockCheck()), 'category'].sort(),
    );
  });
});

describe('parseCatalogSearchResponse', () => {
  it('parses a real-shaped search body with no unknown keys', () => {
    // S14: an absent category is read as null.
    expect(parseCatalogSearchResponse([catalogItem()])).toEqual({
      value: [{ ...catalogItem(), category: null }],
      unknownKeys: [],
    });
    expect(parseCatalogSearchResponse([])).toEqual({
      value: [],
      unknownKeys: [],
    });
  });

  describe('optional per-item match flag (S10d)', () => {
    it.each(['all', 'partial'] as const)('accepts match: %s', (match) => {
      const parsed = parseCatalogSearchResponse([{ ...catalogItem(), match }]);
      expect(parsed?.value[0].match).toBe(match);
      expect(parsed?.unknownKeys).toEqual([]);
    });

    it('treats an absent flag as unknown (no key at all)', () => {
      const parsed = parseCatalogSearchResponse([catalogItem()]);
      expect(parsed?.value[0]).not.toHaveProperty('match');
      expect(parsed?.value[0].match).toBeUndefined();
    });

    it.each(['exact', '', 'PARTIAL', 1, null, {}])(
      'ignores the unknown value %p without rejecting the item',
      (match) => {
        const parsed = parseCatalogSearchResponse([
          { ...catalogItem(), match },
        ]);
        expect(parsed).not.toBeNull();
        expect(parsed?.value[0].match).toBeUndefined();
        expect(parsed?.value[0].productId).toBe(catalogItem().productId);
        expect(parsed?.unknownKeys).toEqual([]);
      },
    );

    it('keeps rejecting broken existing fields next to a valid flag', () => {
      expect(
        parseCatalogSearchResponse([
          { ...catalogItem(), match: 'all', name: 7 },
        ]),
      ).toBeNull();
    });
  });

  describe('optional per-item category (S14)', () => {
    const category = { id: 'cat-aves', name: 'Alimento para aves' };

    it('accepts a present category without unknown keys', () => {
      const parsed = parseCatalogSearchResponse([
        { ...catalogItem(), category },
      ]);
      expect(parsed?.value[0].category).toEqual(category);
      expect(parsed?.unknownKeys).toEqual([]);
    });

    it('keeps an explicit null as null', () => {
      const parsed = parseCatalogSearchResponse([
        { ...catalogItem(), category: null },
      ]);
      expect(parsed?.value[0].category).toBeNull();
      expect(parsed?.unknownKeys).toEqual([]);
    });

    it('reads an absent category as null (older backend)', () => {
      const parsed = parseCatalogSearchResponse([catalogItem()]);
      expect(parsed?.value[0].category).toBeNull();
      expect(parsed?.unknownKeys).toEqual([]);
    });

    it.each([
      'Alimento para aves',
      7,
      [],
      {},
      { id: 'c1' },
      { name: 'Aves' },
      { id: 1, name: 'Aves' },
      { id: 'c1', name: 2 },
      { id: '', name: 'Aves' },
      { id: 'c1', name: '   ' },
    ])('reads the malformed category %p as null, never rejecting', (bad) => {
      const parsed = parseCatalogSearchResponse([
        { ...catalogItem(), category: bad },
      ]);
      expect(parsed).not.toBeNull();
      expect(parsed?.value[0].category).toBeNull();
      expect(parsed?.value[0].productId).toBe(catalogItem().productId);
      expect(parsed?.unknownKeys).toEqual([]);
    });

    it('keeps rejecting broken existing fields next to a valid category', () => {
      expect(
        parseCatalogSearchResponse([{ ...catalogItem(), category, brand: 3 }]),
      ).toBeNull();
    });
  });

  it('strips unknown keys and reports their paths once, never values', () => {
    const item = {
      ...catalogItem(),
      sku: 'SECRET-SKU',
      price: { ...catalogItem().price, listPriceCents: 1 },
      variants: [
        { ...catalogItem().variants[0], barcode: '750' },
        { ...catalogItem().variants[0], barcode: '751' },
      ],
    };
    const parsed = parseCatalogSearchResponse([item, item]);
    expect(parsed?.value[0]).not.toHaveProperty('sku');
    expect(parsed?.value[0].price).not.toHaveProperty('listPriceCents');
    expect(parsed?.value[0].variants[1]).not.toHaveProperty('barcode');
    expect(parsed?.unknownKeys.sort()).toEqual(
      ['[].sku', '[].price.listPriceCents', '[].variants[].barcode'].sort(),
    );
    expect(JSON.stringify(parsed?.unknownKeys)).not.toContain('SECRET');
  });

  it.each<[string, (item: ReturnType<typeof catalogItem>) => unknown]>([
    ['non-array body', (item) => item],
    ['missing productId', (item) => [omit(item, 'productId')]],
    ['numeric name', (item) => [{ ...item, name: 7 }]],
    ['brand undefined', (item) => [omit(item, 'brand')]],
    [
      'negative price',
      (item) => [{ ...item, price: { ...item.price, priceCents: -1 } }],
    ],
    [
      'fractional price',
      (item) => [{ ...item, price: { ...item.price, priceCents: 10.5 } }],
    ],
    [
      'string price',
      (item) => [{ ...item, price: { ...item.price, fromPriceCents: '1' } }],
    ],
    [
      'unknown promotion status',
      (item) => [
        {
          ...item,
          price: {
            ...item.price,
            promotionEvaluationStatus: 'fully_evaluated',
          },
        },
      ],
    ],
    [
      'unknown stock status',
      (item) => [{ ...item, stock: { status: 'in_stock', quantity: 1 } }],
    ],
    [
      'string stock quantity',
      (item) => [{ ...item, stock: { status: 'available', quantity: '1' } }],
    ],
    [
      'non-null package weight',
      (item) => [
        { ...item, packageInfo: { weightGrams: 500, dimensions: null } },
      ],
    ],
    ['variants not an array', (item) => [{ ...item, variants: {} }]],
    [
      'variant missing stock',
      (item) => [
        {
          ...item,
          variants: [{ ...item.variants[0], stock: undefined }],
        },
      ],
    ],
    [
      'variant negative price',
      (item) => [
        { ...item, variants: [{ ...item.variants[0], priceCents: -5 }] },
      ],
    ],
  ])('rejects %s', (_label, mutate) => {
    expect(parseCatalogSearchResponse(mutate(catalogItem()))).toBeNull();
  });
});

describe('parseStockCheckResponse', () => {
  it('parses a real-shaped stock body', () => {
    // S14: an absent category is read as null.
    expect(parseStockCheckResponse(stockCheck())).toEqual({
      value: { ...stockCheck(), category: null },
      unknownKeys: [],
    });
  });

  describe('optional category (S14)', () => {
    it('accepts a present category', () => {
      const category = { id: 'cat-gato', name: 'Alimento para gato' };
      const parsed = parseStockCheckResponse({ ...stockCheck(), category });
      expect(parsed?.value.category).toEqual(category);
      expect(parsed?.unknownKeys).toEqual([]);
    });

    it.each([null, undefined, 'Aves', { id: 'c1' }, { id: 2, name: 'x' }])(
      'reads %p as null without rejecting the body',
      (category) => {
        const body =
          category === undefined ? stockCheck() : { ...stockCheck(), category };
        const parsed = parseStockCheckResponse(body);
        expect(parsed).not.toBeNull();
        expect(parsed?.value.category).toBeNull();
        expect(parsed?.unknownKeys).toEqual([]);
      },
    );
  });

  it('strips unknown keys and reports their paths', () => {
    const body = {
      ...stockCheck(),
      warehouse: 'A1',
      stock: { ...stockCheck().stock, reservedQuantity: 3 },
    };
    const parsed = parseStockCheckResponse(body);
    expect(parsed?.value).toEqual({ ...stockCheck(), category: null });
    expect(parsed?.unknownKeys.sort()).toEqual(
      ['stock.reservedQuantity', 'warehouse'].sort(),
    );
  });

  it.each<[string, (body: ReturnType<typeof stockCheck>) => unknown]>([
    ['null body', () => null],
    ['array body', (body) => [body]],
    ['missing name', (body) => omit(body, 'name')],
    ['empty productId', (body) => ({ ...body, productId: '' })],
    [
      'unknown stock status',
      (body) => ({ ...body, stock: { status: 'AVAILABLE', quantity: 1 } }),
    ],
    [
      'fractional quantity',
      (body) => ({ ...body, stock: { status: 'available', quantity: 1.5 } }),
    ],
    ['variants null', (body) => ({ ...body, variants: null })],
    [
      'variant numeric option',
      (body) => ({ ...body, variants: [{ ...body.variants[0], option: 1 }] }),
    ],
  ])('rejects %s', (_label, mutate) => {
    expect(parseStockCheckResponse(mutate(stockCheck()))).toBeNull();
  });
});
