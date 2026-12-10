import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import { NotFoundError, UpstreamError } from '../../chatbot-api/domain/errors';
import {
  MINIMAL_CART_SUMMARY_TAIL,
  MinimalCartService,
  minimalCartReply,
  parseMinimalCart,
  type MinimalCartResult,
} from './minimal-cart.service';
import {
  applyCustomerStyle,
  type CustomerStyle,
} from '../domain/customer-style';

const PRODUCT = '11111111-1111-4111-8111-111111111111';
const VARIANT = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const SENDER = 'sender-a';
function setup() {
  const store = new InMemoryConversationStore();
  const item = {
    productId: PRODUCT,
    name: 'Product',
    price: { priceCents: 1000 },
    variants: [],
  };
  const stock = {
    productId: PRODUCT,
    name: 'Product',
    stock: { status: 'available', quantity: 10 },
    variants: [],
  };
  const api = {
    searchCatalog: jest.fn().mockResolvedValue([item]),
    getStock: jest.fn().mockResolvedValue(stock),
    evaluateCart: jest.fn().mockImplementation(
      (
        items: Array<{
          productId: string;
          variantId?: string;
          quantity: number;
          unitPriceCents: number;
        }>,
      ) => ({
        items: items.map((i) => ({
          ...i,
          variantId: i.variantId ?? null,
          originalPriceCents: i.quantity * i.unitPriceCents,
          finalPriceCents: i.quantity * i.unitPriceCents - 100,
          discountAmountCents: 100,
          appliedPromotionTitle: 'Discount',
        })),
        promotionEvaluationStatus: 'fully_evaluated',
      }),
    ),
  } as unknown as jest.Mocked<ChatbotApiClient>;
  return {
    store,
    api,
    item,
    stock,
    service: new MinimalCartService(api, store),
    allowed: new Set([PRODUCT]),
  };
}

const SHIPPING_AT = '2026-06-22T12:00:00.000Z';
const shipping = {
  quoteId: 'quote-1',
  expiresAt: '2026-06-22T12:30:00.000Z',
  zoneStatus: 'CARRIER_ONLY',
  option: { carrier: 'Carrier', service: 'Ground', etaDays: null },
  costCents: 10000,
  creditCents: 0,
  customerChargeCents: 10000,
  currency: 'MXN',
  eta: null,
  destinationPin: {
    kind: 'saved',
    addressId: OTHER,
    version: SHIPPING_AT,
  },
  cartPin: [
    {
      productId: PRODUCT,
      quantity: 2,
      unitPriceCents: 1000,
      finalPriceCents: 1900,
    },
  ],
};
describe('Minimal cart public operations', () => {
  const customerEvaluation = (overrides: Record<string, unknown> = {}) => ({
    items: [
      {
        productId: PRODUCT,
        variantId: null,
        quantity: 2,
        unitPriceCents: 800,
        originalPriceCents: 1600,
        finalPriceCents: 1500,
        discountAmountCents: 100,
        appliedPromotionTitle: 'Discount',
        ...overrides,
      },
    ],
    promotionEvaluationStatus: 'fully_evaluated' as const,
  });

  it.each(['5215585876245', '525585876245', '15555555555', 'sender-a'])(
    '[T1c] derives pricing identity only from trusted sender %s on mutation and view',
    async (sender) => {
      const f = setup();
      await f.service.setItem(
        sender,
        { productId: PRODUCT, quantity: 2 },
        f.allowed,
      );
      await f.service.view(sender);
      expect(f.api.evaluateCart).toHaveBeenCalledTimes(2);
      for (const args of f.api.evaluateCart.mock.calls) {
        expect(args[0]).toEqual([
          { productId: PRODUCT, quantity: 2, unitPriceCents: 1000 },
        ]);
        expect(args.slice(1)).toEqual(
          sender.startsWith('52')
            ? [{ phoneCountryCode: '52', phone: '5585876245' }]
            : [],
        );
      }
    },
  );

  it('[T1c] displays and persists the backend unit price, not the catalog price', async () => {
    const f = setup();
    f.api.evaluateCart.mockResolvedValue({
      ...customerEvaluation(),
      customerResolution: 'unique',
    });
    const result = await f.service.setItem(
      '5215585876245',
      { productId: PRODUCT, quantity: 2 },
      f.allowed,
    );
    expect(minimalCartReply(result)).toBe(
      [
        '*Su carrito*',
        '• Product',
        '   2 × $8.00 = *$15.00*',
        '   _Promoción Discount: ahorra $1.00_',
        '',
        '*Total de productos: $15.00*',
        'No incluye envío y no reserva existencias. Todavía no se ha creado un pedido.',
      ].join('\n'),
    );
    expect((await f.store.get('5215585876245'))?.data.minimalCart).toEqual({
      items: [{ productId: PRODUCT, quantity: 2, unitPriceCents: 800 }],
      idempotencyKey: '',
      expectedTotalCents: 1500,
    });
  });

  it('[T1c] keep-only persists repriced retained lines and passes trusted identity', async () => {
    const f = setup();
    const sender = '5215585876245';
    await f.store.commitMinimalCart(
      sender,
      undefined,
      {
        items: [
          { productId: PRODUCT, quantity: 2, unitPriceCents: 1000 },
          { productId: OTHER, quantity: 1, unitPriceCents: 1000 },
        ],
        idempotencyKey: '',
      },
      SHIPPING_AT,
    );
    f.api.evaluateCart.mockResolvedValue(customerEvaluation());
    expect(
      await f.service.keepOnly(sender, [{ productId: PRODUCT }]),
    ).toMatchObject({
      ok: true,
      items: [{ unitPriceCents: 800 }],
      totalCents: 1500,
    });
    expect(f.api.evaluateCart).toHaveBeenCalledWith(
      [{ productId: PRODUCT, quantity: 2, unitPriceCents: 1000 }],
      { phoneCountryCode: '52', phone: '5585876245' },
    );
    expect((await f.store.get(sender))?.data.minimalCart).toEqual({
      items: [{ productId: PRODUCT, quantity: 2, unitPriceCents: 800 }],
      idempotencyKey: '',
      expectedTotalCents: 1500,
    });
  });

  it.each([
    'unique',
    'not_found',
    'ambiguous',
    'not_provided',
    undefined,
  ] as const)(
    '[T1c] accepts customerResolution %s, including older backend omission',
    async (resolution) => {
      const f = setup();
      f.api.evaluateCart.mockResolvedValue({
        ...customerEvaluation(),
        ...(resolution === undefined ? {} : { customerResolution: resolution }),
      });
      expect(
        await f.service.setItem(
          SENDER,
          { productId: PRODUCT, quantity: 2 },
          f.allowed,
        ),
      ).toMatchObject({ ok: true, totalCents: 1500 });
    },
  );

  it.each(['unknown', null, 42, {}, []])(
    '[T1c] rejects malformed customerResolution %j without writing',
    async (resolution) => {
      const f = setup();
      f.api.evaluateCart.mockResolvedValue({
        ...customerEvaluation({
          unitPriceCents: 1000,
          originalPriceCents: 2000,
          finalPriceCents: 1900,
        }),
        customerResolution: resolution,
      } as never);
      const commit = jest.spyOn(f.store, 'commitMinimalCart');
      expect(
        await f.service.setItem(
          SENDER,
          { productId: PRODUCT, quantity: 2 },
          f.allowed,
        ),
      ).toEqual({ ok: false, error: 'invalid_evaluation' });
      expect(commit).not.toHaveBeenCalled();
    },
  );

  it.each([
    { originalPriceCents: 2000 },
    { unitPriceCents: -1 },
    { unitPriceCents: 800.5 },
    { unitPriceCents: NaN },
    { unitPriceCents: Number.MAX_SAFE_INTEGER + 1 },
    {
      unitPriceCents: Number.MAX_SAFE_INTEGER,
      originalPriceCents: Number.MAX_SAFE_INTEGER * 2,
      finalPriceCents: Number.MAX_SAFE_INTEGER,
      discountAmountCents: Number.MAX_SAFE_INTEGER,
    },
  ])(
    '[T1c] rejects invalid backend price arithmetic %j without writing',
    async (overrides) => {
      const f = setup();
      f.api.evaluateCart.mockResolvedValue(customerEvaluation(overrides));
      const commit = jest.spyOn(f.store, 'commitMinimalCart');
      expect(
        await f.service.setItem(
          SENDER,
          { productId: PRODUCT, quantity: 2 },
          f.allowed,
        ),
      ).toEqual({ ok: false, error: 'invalid_evaluation' });
      expect(commit).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      new UpstreamError('unavailable', 409, undefined, 'PRICE_OUT_OF_DATE'),
      'price_unavailable',
    ],
    [
      new NotFoundError('deleted', 404, undefined, 'CUSTOMER_NOT_FOUND'),
      'cart_unavailable',
    ],
    [
      new UpstreamError('deleted', 404, undefined, 'CUSTOMER_NOT_FOUND'),
      'cart_unavailable',
    ],
    [
      new UpstreamError('other conflict', 409, undefined, 'OTHER'),
      'cart_unavailable',
    ],
    [
      new UpstreamError('upstream', 503, undefined, 'PRICE_OUT_OF_DATE'),
      'cart_unavailable',
    ],
  ] as const)(
    '[T1c] maps evaluate-cart failure %s to %s without a cart write',
    async (error, code) => {
      const f = setup();
      await f.service.setItem(
        SENDER,
        { productId: PRODUCT, quantity: 2 },
        f.allowed,
      );
      const before = await f.store.get(SENDER);
      const commit = jest.spyOn(f.store, 'commitMinimalCart');
      f.api.evaluateCart.mockRejectedValue(error);
      const result = await f.service.adjustItem(
        SENDER,
        { productId: PRODUCT, delta: 1 },
        f.allowed,
      );
      expect(result).toEqual({ ok: false, error: code });
      expect(minimalCartReply(result)).toBe(
        'No pude completar esa operación del carrito. No confirmé ningún cambio; por favor, intente de nuevo.',
      );
      expect(commit).not.toHaveBeenCalled();
      expect(await f.store.get(SENDER)).toEqual(before);
    },
  );

  it.each([undefined, VARIANT])(
    '[T1c] sends one line per product/variant after repeated sets and adjustments (%s)',
    async (variantId) => {
      const f = setup();
      if (variantId) {
        f.api.searchCatalog.mockResolvedValue([
          {
            ...f.item,
            variants: [{ variantId, name: 'Small', priceCents: 1000 }],
          },
        ] as never);
        f.api.getStock.mockResolvedValue({
          ...f.stock,
          variants: [{ variantId, name: 'Small', stock: f.stock.stock }],
        } as never);
      }
      const identity = {
        productId: PRODUCT,
        ...(variantId ? { variantId } : {}),
      };
      await f.service.setItem(SENDER, { ...identity, quantity: 2 }, f.allowed);
      await f.service.setItem(SENDER, { ...identity, quantity: 3 }, f.allowed);
      await f.service.adjustItem(SENDER, { ...identity, delta: 1 }, f.allowed);
      expect(f.api.evaluateCart.mock.calls.map(([items]) => items)).toEqual(
        [2, 3, 4].map((quantity) => [
          { ...identity, quantity, unitPriceCents: 1000 },
        ]),
      );
      expect(
        parseMinimalCart({
          items: [
            { ...identity, quantity: 1, unitPriceCents: 1000 },
            { ...identity, quantity: 2, unitPriceCents: 1000 },
          ],
          idempotencyKey: '',
        }),
      ).toBeNull();
    },
  );

  it.each([
    ['Discount', 'Promoción Discount: ahorra'],
    [null, 'Descuento: ahorra'],
    ['', 'Descuento: ahorra'],
    ['   ', 'Descuento: ahorra'],
  ])(
    '[S5] renders a discounted and a normal cart line (title %j)',
    async (title, label) => {
      const f = setup();
      await f.store.commitMinimalCart(
        SENDER,
        undefined,
        {
          items: [
            { productId: PRODUCT, quantity: 2, unitPriceCents: 1000 },
            { productId: OTHER, quantity: 1, unitPriceCents: 1000 },
          ],
          idempotencyKey: '',
        },
        SHIPPING_AT,
      );
      f.api.getStock.mockImplementation(
        async (productId) =>
          ({
            ...f.stock,
            productId,
          }) as never,
      );
      f.api.searchCatalog.mockResolvedValue([
        f.item,
        { ...f.item, productId: OTHER, name: 'Normal' },
      ] as never);
      f.api.evaluateCart.mockImplementation(async (items) => ({
        items: items.map((item) => ({
          ...item,
          variantId: null,
          originalPriceCents: item.quantity * item.unitPriceCents,
          finalPriceCents:
            item.quantity * item.unitPriceCents -
            (item.productId === PRODUCT ? 100 : 0),
          appliedPromotionTitle:
            item.productId === PRODUCT ? title : 'No discount',
          discountAmountCents: item.productId === PRODUCT ? 100 : 0,
        })),
        promotionEvaluationStatus: 'fully_evaluated',
      }));
      const result = await f.service.view(SENDER);
      expect(minimalCartReply(result)).toBe(
        [
          '*Su carrito*',
          '• Product',
          '   2 × $10.00 = *$19.00*',
          `   _${label} $1.00_`,
          '• Normal',
          '   1 × $10.00 = *$10.00*',
          '',
          '*Total de productos: $29.00*',
          'No incluye envío y no reserva existencias. Todavía no se ha creado un pedido.',
        ].join('\n'),
      );
      expect(result).toMatchObject({
        ok: true,
        items: [
          { appliedPromotionTitle: title, discountAmountCents: 100 },
          { appliedPromotionTitle: 'No discount', discountAmountCents: 0 },
        ],
      });
    },
  );

  it.each([42, false, {}, [], undefined])(
    '[S5] rejects malformed promotion title %j without a cart write',
    async (title) => {
      const f = setup();
      f.api.evaluateCart.mockResolvedValue({
        items: [
          {
            productId: PRODUCT,
            variantId: null,
            quantity: 2,
            unitPriceCents: 1000,
            originalPriceCents: 2000,
            finalPriceCents: 1900,
            discountAmountCents: 100,
            appliedPromotionTitle: title,
          },
        ],
        promotionEvaluationStatus: 'fully_evaluated',
      } as never);
      const before = await f.store.get(SENDER);
      const commit = jest.spyOn(f.store, 'commitMinimalCart');
      expect(
        await f.service.setItem(
          SENDER,
          { productId: PRODUCT, quantity: 2 },
          f.allowed,
        ),
      ).toEqual({ ok: false, error: 'invalid_evaluation' });
      expect(commit).not.toHaveBeenCalled();
      expect(await f.store.get(SENDER)).toEqual(before);
    },
  );

  it.each([
    'remove',
    'unknown',
    'variant',
    'locked',
    'noop',
    'conflict',
    'pricing',
    'empty',
  ] as const)(
    '[S3] keep-only %s validates all identities before one CAS, never retries',
    async (mode) => {
      const f = setup();
      const items = [
        { productId: PRODUCT, quantity: 2, unitPriceCents: 1000 },
        {
          productId: OTHER,
          variantId: VARIANT,
          quantity: 4,
          unitPriceCents: 900,
        },
      ];
      await f.store.commitMinimalCart(
        SENDER,
        undefined,
        {
          items: mode === 'noop' ? [items[0]] : items,
          idempotencyKey: mode === 'locked' ? OTHER : '',
        },
        SHIPPING_AT,
      );
      const before = await f.store.get(SENDER);
      const commit = jest.spyOn(f.store, 'commitMinimalCart');
      if (mode === 'conflict') commit.mockResolvedValue(false);
      if (mode === 'pricing')
        f.api.evaluateCart.mockResolvedValue({
          items: [],
          promotionEvaluationStatus: 'fully_evaluated',
        });
      const keep =
        mode === 'empty'
          ? []
          : mode === 'unknown'
            ? [{ productId: PRODUCT }, { productId: VARIANT }]
            : mode === 'variant'
              ? [{ productId: OTHER }]
              : [{ productId: PRODUCT }, { productId: PRODUCT }];
      const result = await f.service.keepOnly(SENDER, keep);
      if (mode === 'remove' || mode === 'noop')
        expect(result).toMatchObject({
          ok: true,
          items: [{ productId: PRODUCT, quantity: 2 }],
        });
      else
        expect(result).toEqual({
          ok: false,
          error:
            mode === 'locked'
              ? 'order_unresolved'
              : mode === 'conflict'
                ? 'cart_changed'
                : mode === 'pricing'
                  ? 'invalid_evaluation'
                  : 'unknown_cart_line',
        });
      expect(commit).toHaveBeenCalledTimes(
        mode === 'remove' || mode === 'conflict' ? 1 : 0,
      );
      if (mode === 'remove')
        expect((await f.store.get(SENDER))?.data.minimalCart).toEqual({
          items: [items[0]],
          idempotencyKey: '',
          expectedTotalCents: 1900,
        });
      else expect(await f.store.get(SENDER)).toEqual(before);
    },
  );
  it('[S1,S4] accepts strict optional shipping and rejects malformed sub-records', () => {
    const cart = { items: [], idempotencyKey: '', shipping };
    expect(parseMinimalCart(cart)).toEqual(cart);
    expect(
      parseMinimalCart({ ...cart, shipping: { ...shipping, extra: true } }),
    ).toBeNull();
    expect(
      parseMinimalCart({
        ...cart,
        shipping: { ...shipping, customerChargeCents: -1 },
      }),
    ).toBeNull();
    expect(parseMinimalCart({ items: [], idempotencyKey: '' })).not.toBeNull();
  });
  it.each(['set', 'adjust'] as const)(
    '[S4] %s item changes drop shipping without touching sibling slots',
    async (operation) => {
      const f = setup();
      await f.store.create(SENDER, {
        lastMessageAt: SHIPPING_AT,
        data: { shippingApproval: { legacy: true } },
      });
      // Seed through the owned CAS, matching the clone realm of cart writes.
      await f.store.commitMinimalCart(
        SENDER,
        undefined,
        {
          items: [{ productId: PRODUCT, quantity: 2, unitPriceCents: 1000 }],
          idempotencyKey: '',
          shipping,
        },
        SHIPPING_AT,
      );
      const result =
        operation === 'set'
          ? await f.service.setItem(
              SENDER,
              { productId: PRODUCT, quantity: 3 },
              f.allowed,
            )
          : await f.service.adjustItem(
              SENDER,
              { productId: PRODUCT, delta: 1 },
              f.allowed,
            );
      expect(result).toMatchObject({ ok: true });
      const data = (await f.store.get(SENDER))!.data;
      expect(data.minimalCart).not.toHaveProperty('shipping');
      expect(data.shippingApproval).toEqual({ legacy: true });
    },
  );
  it.each(['set', 'adjust'] as const)(
    '[S4; inherited order S7] %s preserves shipping and outstanding key under the uncertain-order lock',
    async (operation) => {
      const f = setup();
      await f.store.commitMinimalCart(
        SENDER,
        undefined,
        {
          items: [{ productId: PRODUCT, quantity: 2, unitPriceCents: 1000 }],
          idempotencyKey: OTHER,
          shipping,
        },
        SHIPPING_AT,
      );
      const before = structuredClone(await f.store.get(SENDER));
      const commit = jest.spyOn(f.store, 'commitMinimalCart');
      const result =
        operation === 'set'
          ? await f.service.setItem(
              SENDER,
              { productId: PRODUCT, quantity: 3 },
              f.allowed,
            )
          : await f.service.adjustItem(
              SENDER,
              { productId: PRODUCT, delta: 1 },
              f.allowed,
            );
      expect(result).toEqual({ ok: false, error: 'order_unresolved' });
      expect(commit).not.toHaveBeenCalled();
      expect(f.api.getStock).not.toHaveBeenCalled();
      expect(await f.store.get(SENDER)).toEqual(before);
    },
  );
  it('keeps invalid_variant and unchanged cart when a diagnostic observer throws', async () => {
    const f = setup();
    const observer = jest.fn(() => {
      throw new Error('private diagnostic failure');
    });
    const invoke: (
      senderId: string,
      input: { productId: string; variantId: string; quantity: number },
      allowedIds: ReadonlySet<string>,
      diagnostic: () => void,
    ) => ReturnType<MinimalCartService['setItem']> = f.service.setItem.bind(
      f.service,
    );
    const commit = jest.spyOn(f.store, 'commitMinimalCart');
    const before = await f.service.view(SENDER);
    expect(
      await invoke(
        SENDER,
        { productId: PRODUCT, variantId: VARIANT, quantity: 1 },
        f.allowed,
        observer,
      ),
    ).toEqual({ ok: false, error: 'invalid_variant' });
    expect(observer).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    expect(f.api.evaluateCart).not.toHaveBeenCalled();
    expect(await f.service.view(SENDER)).toEqual(before);
  });

  it('adds, views after a fresh service, replaces total quantity and removes without creating a sale', async () => {
    const f = setup();
    expect(
      await f.service.setItem(
        SENDER,
        { productId: PRODUCT, quantity: 2 },
        f.allowed,
      ),
    ).toMatchObject({ ok: true, totalCents: 1900 });
    expect(f.api.evaluateCart).toHaveBeenCalledWith([
      { productId: PRODUCT, quantity: 2, unitPriceCents: 1000 },
    ]);
    const restarted = new MinimalCartService(f.api, f.store);
    expect(await restarted.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ productId: PRODUCT, quantity: 2 }],
      totalCents: 1900,
    });
    expect(
      await restarted.setItem(
        SENDER,
        { productId: PRODUCT, quantity: 3 },
        new Set(),
      ),
    ).toMatchObject({ ok: true, totalCents: 2900 });
    expect(
      await restarted.setItem(
        SENDER,
        { productId: PRODUCT, quantity: 3 },
        new Set(),
      ),
    ).toMatchObject({ ok: true, totalCents: 2900 });
    expect(
      await restarted.setItem(
        SENDER,
        { productId: PRODUCT, quantity: 0 },
        new Set(),
      ),
    ).toMatchObject({ ok: true, items: [], totalCents: 0 });
    expect(await f.service.view('sender-b')).toMatchObject({
      ok: true,
      items: [],
      totalCents: 0,
    });
  });

  it('preserves live human, shipping, checkout and transcript fields across cart writes and stale generic updates', async () => {
    const f = setup();
    const siblings = {
      pendingHumanRequest: null,
      shippingApproval: { id: 'approval' },
      placedSaleId: 'old-sale',
      cart: { legacy: true },
      messages: [],
    };
    await f.store.create(SENDER, {
      lastMessageAt: '2026-01-01T00:00:00.000Z',
      data: siblings,
    });
    await f.service.setItem(
      SENDER,
      { productId: PRODUCT, quantity: 2 },
      f.allowed,
    );
    expect((await f.store.get(SENDER))?.data).toMatchObject(siblings);
    const snapshot = (await f.store.get(SENDER))!;
    await f.service.setItem(
      SENDER,
      { productId: PRODUCT, quantity: 3 },
      f.allowed,
    );
    await f.store.update(SENDER, {
      lastMessageAt: snapshot.lastMessageAt,
      data: snapshot.data,
    });
    expect(await f.service.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ quantity: 3 }],
    });
  });

  it.each([
    'unknown',
    'quantity',
    'stock',
    'price',
    'evaluation',
    'failure',
    'corrupt',
  ] as const)('rejects %s without changing state', async (reason) => {
    const f = setup();
    await f.service.setItem(
      SENDER,
      { productId: PRODUCT, quantity: 2 },
      f.allowed,
    );
    if (reason === 'stock')
      f.api.getStock.mockResolvedValue({
        ...f.stock,
        stock: { status: 'not_managed', quantity: null },
      } as never);
    if (reason === 'price')
      f.api.searchCatalog.mockResolvedValue([
        { ...f.item, price: { priceCents: null } },
      ] as never);
    if (reason === 'evaluation')
      f.api.evaluateCart.mockResolvedValue({
        items: [],
        promotionEvaluationStatus: 'fully_evaluated',
      });
    if (reason === 'failure')
      f.api.getStock.mockRejectedValue(new Error('secret backend text'));
    if (reason === 'corrupt')
      await f.store.create(SENDER, {
        lastMessageAt: '2026-01-01T00:00:00.000Z',
        data: { minimalCart: { broken: true } },
      });
    const before = structuredClone(await f.store.get(SENDER));
    const result = await f.service.setItem(
      SENDER,
      {
        productId: reason === 'unknown' ? OTHER : PRODUCT,
        quantity: reason === 'quantity' ? -1 : 3,
      },
      f.allowed,
    );
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(await f.store.get(SENDER)).toEqual(before);
  });

  it('requires an owned variant and its own price/stock, never the parent stock', async () => {
    const f = setup();
    f.api.searchCatalog.mockResolvedValue([
      {
        ...f.item,
        variants: [{ variantId: VARIANT, name: 'Small', priceCents: 700 }],
      },
    ] as never);
    f.api.getStock.mockResolvedValue({
      ...f.stock,
      stock: { status: 'out_of_stock', quantity: 0 },
      variants: [
        {
          variantId: VARIANT,
          name: 'Small',
          stock: { status: 'available', quantity: 2 },
        },
      ],
    } as never);
    expect(
      await f.service.setItem(
        SENDER,
        { productId: PRODUCT, quantity: 1 },
        f.allowed,
      ),
    ).toMatchObject({ ok: false, error: 'variant_required' });
    expect(
      await f.service.setItem(
        SENDER,
        { productId: PRODUCT, variantId: OTHER, quantity: 1 },
        f.allowed,
      ),
    ).toMatchObject({ ok: false, error: 'invalid_variant' });
    expect(
      await f.service.setItem(
        SENDER,
        { productId: PRODUCT, variantId: VARIANT, quantity: 2 },
        f.allowed,
      ),
    ).toMatchObject({ ok: true, totalCents: 1300 });
    const before = structuredClone(await f.store.get(SENDER));
    expect(
      await f.service.setItem(
        SENDER,
        { productId: PRODUCT, variantId: VARIANT, quantity: 3 },
        f.allowed,
      ),
    ).toMatchObject({ ok: false, error: 'insufficient_stock' });
    expect(await f.store.get(SENDER)).toEqual(before);
  });

  it('adds requested units to the stored quantity rather than replacing it', async () => {
    const f = setup();
    await f.service.setItem(
      SENDER,
      { productId: PRODUCT, quantity: 2 },
      f.allowed,
    );
    expect(
      await f.service.adjustItem(
        SENDER,
        { productId: PRODUCT, delta: 2 },
        new Set(),
      ),
    ).toMatchObject({
      ok: true,
      items: [{ productId: PRODUCT, quantity: 4 }],
      totalCents: 3900,
    });
    expect(await f.service.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ quantity: 4 }],
    });
  });

  it.each([2, 1])(
    'subtracts one unit from %i, removing the line at zero',
    async (quantity) => {
      const f = setup();
      await f.service.setItem(
        SENDER,
        { productId: PRODUCT, quantity },
        f.allowed,
      );
      const result = await f.service.adjustItem(
        SENDER,
        { productId: PRODUCT, delta: -1 },
        new Set(),
      );
      const expected =
        quantity === 1 ? [] : [{ productId: PRODUCT, quantity: 1 }];
      expect(result).toMatchObject({
        ok: true,
        items: expected,
        totalCents: quantity === 1 ? 0 : 900,
      });
      expect(await f.service.view(SENDER)).toMatchObject({
        ok: true,
        items: expected,
      });
    },
  );

  it('adds to an empty cart and rejects stock overflow without a write or retry', async () => {
    const f = setup();
    const commit = jest.spyOn(f.store, 'commitMinimalCart');
    expect(
      await f.service.adjustItem(
        SENDER,
        { productId: PRODUCT, delta: 2 },
        f.allowed,
      ),
    ).toMatchObject({
      ok: true,
      items: [{ quantity: 2 }],
      totalCents: 1900,
    });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(
      await f.service.adjustItem(
        SENDER,
        { productId: PRODUCT, delta: 10 },
        new Set(),
      ),
    ).toEqual({
      ok: false,
      error: 'insufficient_stock',
      // natural-language T21 (S24c): what there is, for the offer.
      shortage: { productId: PRODUCT, name: 'Product', available: 10 },
    });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(await f.service.view(SENDER)).toMatchObject({
      ok: true,
      items: [{ quantity: 2 }],
      totalCents: 1900,
    });
  });

  it('holds a lost CAS without retry or claiming success', async () => {
    const f = setup();
    jest.spyOn(f.store, 'commitMinimalCart').mockResolvedValue(false);
    expect(
      await f.service.setItem(
        SENDER,
        { productId: PRODUCT, quantity: 1 },
        f.allowed,
      ),
    ).toMatchObject({ ok: false, error: 'cart_changed' });
    expect(f.store.commitMinimalCart).toHaveBeenCalledTimes(1);
    expect(await f.store.get(SENDER)).toBeNull();
  });

  describe('refreshPrices', () => {
    const seed = async (
      f: ReturnType<typeof setup>,
      overrides: Record<string, unknown> = {},
    ) => {
      await f.store.commitMinimalCart(
        SENDER,
        undefined,
        {
          items: [{ productId: PRODUCT, quantity: 2, unitPriceCents: 900 }],
          idempotencyKey: '',
          expectedTotalCents: 1700,
          shipping,
          ...overrides,
        },
        SHIPPING_AT,
      );
      return (await f.store.get(SENDER))?.data.minimalCart;
    };

    it('stores fresh prices of the same lines in one CAS and keeps shipping', async () => {
      const f = setup();
      await seed(f);
      const commit = jest.spyOn(f.store, 'commitMinimalCart');
      expect(await f.service.refreshPrices(SENDER)).toMatchObject({
        repriced: true,
        quote: { ok: true, totalCents: 1900 },
      });
      expect(commit).toHaveBeenCalledTimes(1);
      expect((await f.store.get(SENDER))?.data.minimalCart).toEqual({
        items: [{ productId: PRODUCT, quantity: 2, unitPriceCents: 1000 }],
        idempotencyKey: '',
        expectedTotalCents: 1900,
        shipping,
      });
      expect(await f.service.refreshPrices(SENDER)).toMatchObject({
        repriced: false,
        quote: { ok: true, totalCents: 1900 },
      });
      expect(commit).toHaveBeenCalledTimes(1);
    });

    it('rewrites a promotion-only total change', async () => {
      const f = setup();
      await seed(f, {
        items: [{ productId: PRODUCT, quantity: 2, unitPriceCents: 1000 }],
      });
      expect(await f.service.refreshPrices(SENDER)).toMatchObject({
        repriced: true,
      });
      expect((await f.store.get(SENDER))?.data.minimalCart).toMatchObject({
        expectedTotalCents: 1900,
      });
    });

    it('holds a lost CAS without retry and reports cart_changed', async () => {
      const f = setup();
      const before = await seed(f);
      jest.spyOn(f.store, 'commitMinimalCart').mockResolvedValue(false);
      expect(await f.service.refreshPrices(SENDER)).toEqual({
        repriced: false,
        quote: { ok: false, error: 'cart_changed' },
      });
      expect(f.store.commitMinimalCart).toHaveBeenCalledTimes(1);
      expect((await f.store.get(SENDER))?.data.minimalCart).toEqual(before);
    });

    it('never rewrites a cart with an outstanding order key', async () => {
      const f = setup();
      const before = await seed(f, {
        idempotencyKey: '44444444-4444-4444-8444-444444444444',
      });
      const commit = jest.spyOn(f.store, 'commitMinimalCart');
      expect(await f.service.refreshPrices(SENDER)).toMatchObject({
        repriced: false,
        quote: { ok: true, totalCents: 1900 },
      });
      expect(commit).not.toHaveBeenCalled();
      expect((await f.store.get(SENDER))?.data.minimalCart).toEqual(before);
    });
  });
});

describe('cart reply S2 layout (message formatting F3a)', () => {
  const USTED: CustomerStyle = {
    register: 'usted',
    emojis: false,
    tone: 'neutral',
  };
  const TU: CustomerStyle = { ...USTED, register: 'tu' };
  const cart = (): Extract<MinimalCartResult, { ok: true }> => ({
    ok: true,
    items: [
      {
        productId: PRODUCT,
        quantity: 1,
        unitPriceCents: 125000,
        name: 'Croquetas Nupec Adulto',
        variantName: '15 kg',
        finalPriceCents: 112500,
        appliedPromotionTitle: 'Buen Fin',
        discountAmountCents: 12500,
        pet: { id: 'pet-1', name: 'Max' },
      },
      {
        productId: OTHER,
        quantity: 1,
        unitPriceCents: 48000,
        name: 'Arena',
        variantName: '10 kg',
        finalPriceCents: 48000,
        appliedPromotionTitle: null,
        discountAmountCents: 0,
        backorder: {
          id: 'bo-1',
          folio: 'BO-000012',
          productName: 'Arena',
          variantName: '10 kg',
          reservedUntil: '2026-12-01T00:00:00.000Z',
        },
      },
    ],
    totalCents: 160500,
    promotionEvaluationStatus: 'fully_evaluated',
  });
  const usted = [
    '*Su carrito*',
    '• Croquetas Nupec Adulto — 15 kg (para Max)',
    '   1 × $1,250.00 = *$1,125.00*',
    '   _Promoción Buen Fin: ahorra $125.00_',
    '• Arena — 10 kg (pedido apartado BO-000012)',
    '   1 × $480.00 = *$480.00*',
    '',
    '*Total de productos: $1,605.00*',
    'No incluye envío y no reserva existencias. Todavía no se ha creado un pedido.',
  ].join('\n');

  it('[S2,S4] renders the usted cart with the shared item lines, bold title and bold total', () => {
    expect(minimalCartReply(cart())).toBe(usted);
    expect(applyCustomerStyle(minimalCartReply(cart()), USTED)).toBe(usted);
  });

  it('[S2] the tú cart converts the title and keeps the item indentation', () => {
    expect(applyCustomerStyle(minimalCartReply(cart()), TU)).toBe(
      usted.replace('*Su carrito*', '*Tu carrito*'),
    );
  });

  it('[S2] still ends with the summary tail so the closing question and buttons attach', () => {
    expect(minimalCartReply(cart()).endsWith(MINIMAL_CART_SUMMARY_TAIL)).toBe(
      true,
    );
  });

  it('[S2] promotion review note sits under the total; empty cart is unchanged', () => {
    expect(
      minimalCartReply({
        ...cart(),
        promotionEvaluationStatus: 'needs_human_review',
      }),
    ).toContain(
      '\n*Total de productos: $1,605.00*\nLas promociones requieren revisión del equipo.\nNo incluye envío',
    );
    expect(
      minimalCartReply({
        ok: true,
        items: [],
        totalCents: 0,
        promotionEvaluationStatus: 'fully_evaluated',
      }),
    ).toBe('Su carrito está vacío.');
  });

  it('[F2-fix G1] catalog names with markup characters stay plain in the cart', () => {
    const result = cart();
    result.items[0].name = '*Croquetas* _Nupec_';
    expect(minimalCartReply(result)).toContain(
      '\n• Croquetas Nupec — 15 kg (para Max)\n',
    );
  });
});
