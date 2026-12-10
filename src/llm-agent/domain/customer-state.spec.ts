import type { BackorderBot } from '../../backorders/domain/backorder';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import { backorderStatusDetailReply } from './backorder-copy';
import {
  CUSTOMER_STATE_RULE,
  MY_ORDERS_FAILED_REPLY,
  MY_ORDERS_NONE_REPLY,
  customerStateContext,
  isOpenOrder,
  myOrdersReply,
  statedOrderAnswer,
  statedOrderCopy,
  type CustomerState,
} from './customer-state';
import { applyCustomerStyle, detectCustomerStyle } from './customer-style';

/**
 * natural-language T2 (S1, S2): the per-turn customer state snapshot the
 * model reads and the server-owned status answer of getMyOrders.
 */
const NOW = new Date('2026-12-08T18:00:00.000Z');

const backorder = (over: Partial<BackorderBot> = {}): BackorderBot => ({
  id: 'bo-2',
  folio: 'BO-000002',
  status: 'WAITING',
  productId: 'p-1',
  productName: '[PRUEBA] Alimento para Peces Tropicales 100 g',
  variantId: null,
  variantName: null,
  quantity: 3,
  referencePriceCents: 8900,
  currentPriceCents: null,
  finalPriceCents: null,
  scheduledAt: '2026-12-08T17:00:00.000Z',
  estimatedAt: '2026-12-11T18:00:00.000Z',
  estimatedArrivalDays: 3,
  reservedAt: null,
  reservedUntil: null,
  reminderAt: null,
  queuePosition: 1,
  saleId: null,
  cancelledByKind: null,
  cancelReason: null,
  branchName: null,
  customerFirstName: 'Ana',
  phoneCountryCode: '52',
  phone: '5550001111',
  ...over,
});

const order = (
  over: Partial<OrderHistoryResponse> = {},
): OrderHistoryResponse => ({
  saleId: 's-1',
  folio: 'V-000123',
  confirmedAt: '2026-12-07T17:00:00.000Z',
  channel: 'ONLINE',
  deliveryStatus: 'PENDING',
  paymentStatus: 'CREDIT',
  totalCents: 26700,
  paidCents: 0,
  debtCents: 26700,
  items: [],
  payments: [],
  shippingAddress: { street: 'Calle 5', zipCode: '01000' },
  paymentState: 'PENDING',
  ...over,
});

const state = (over: Partial<CustomerState> = {}): CustomerState => ({
  readAt: NOW,
  backorders: [],
  orders: [],
  restockRequests: [],
  ...over,
});

/** T11 (S12): one backorder answers its detail (status + item + notice). */
const CANONICAL_BO = [
  'Su pedido *BO-000002* sigue en espera; llega aprox. el 11 de diciembre.',
  '• [PRUEBA] Alimento para Peces Tropicales 100 g',
  '   3 × $89.00 = *$267.00*',
  'Le aviso en cuanto llegue.',
].join('\n');

/** T11 (S12): one sale's detail; the LIVE_ORDERS items are 1 × $1.00. */
const saleDetail = (header: string, items: string[], total: string) =>
  [
    header,
    ...items.flatMap((name) => [`• ${name}`, '   1 × $1.00 = *$1.00*']),
    `Total: *${total}*`,
  ].join('\n');

describe('customerStateContext (S2 snapshot)', () => {
  it('lists the active backorder with folio, product, quantity, status and ETA', () => {
    const text = customerStateContext(
      state({ backorders: [backorder()] }),
      null,
    );
    expect(text).toContain('Estado actual del cliente');
    expect(text).toContain('BO-000002');
    expect(text).toContain('3 ×');
    expect(text).toContain('Alimento para Peces Tropicales 100 g');
    expect(text).toContain('en espera');
    expect(text).toContain('llega aprox. el 11 de diciembre');
  });

  it('a RESERVED backorder states it arrived and the hold deadline', () => {
    const text = customerStateContext(
      state({
        backorders: [
          backorder({
            status: 'RESERVED',
            reservedUntil: '2026-12-09T15:00:00.000Z',
          }),
        ],
      }),
      null,
    );
    expect(text).toContain('ya llegó');
    expect(text).toContain('apartado hasta el 9 de diciembre a las 9:00 a. m.');
  });

  it('lists a placed order with folio, total, payment state and delivery state', () => {
    const text = customerStateContext(
      state({ orders: [order({ paymentState: 'RECEIPT_PENDING' })] }),
      null,
    );
    expect(text).toContain('V-000123');
    expect(text).toContain('$267.00');
    expect(text).toContain('comprobante en revisión');
    expect(text).toContain('pendiente de entrega');
  });

  it('lists open restock requests and the pending backorder offer', () => {
    const text = customerStateContext(
      state({
        restockRequests: [
          { productName: 'Arena para gato 10 kg', requestedQuantity: 2 },
        ],
      }),
      {
        productName: 'Croquetas Cachorro 2 kg',
        estimatedAt: '2026-12-12T18:00:00.000Z',
      },
    );
    expect(text).toContain('Consulta de reposición abierta');
    expect(text).toContain('Arena para gato 10 kg');
    expect(text).toContain('2 piezas');
    expect(text).toContain('Oferta pendiente');
    expect(text).toContain('Croquetas Cachorro 2 kg');
    expect(text).toContain('12 de diciembre');
  });

  it('says plainly that nothing is open when every part was read empty', () => {
    const text = customerStateContext(state(), null);
    expect(text).toContain(
      'Sin pedidos apartados, pedidos en curso ni consultas de reposición abiertas.',
    );
  });

  it('a part that could not be read is named as unknown, never as empty', () => {
    const text = customerStateContext(
      state({ backorders: [backorder()], orders: null }),
      null,
    );
    expect(text).toContain('BO-000002');
    expect(text).toContain('No se pudo consultar: pedidos');
    expect(text).not.toContain('Sin pedidos apartados');
  });

  it('nothing readable and no offer: no snapshot at all', () => {
    expect(
      customerStateContext(
        state({ backorders: null, orders: null, restockRequests: null }),
        null,
      ),
    ).toBe('');
  });

  it('is sanitized (no phone, no address, no customer name, long digit runs cut) and bounded', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      backorder({
        id: `bo-${i}`,
        folio: `BO-0000${10 + i}`,
        productName: `Producto 5215550001111 ${'x'.repeat(200)}`,
      }),
    );
    const text = customerStateContext(
      state({
        backorders: many,
        orders: Array.from({ length: 12 }, (_, i) =>
          order({ saleId: `s-${i}`, folio: `V-${i}` }),
        ),
      }),
      null,
    );
    expect(text).not.toContain('5550001111');
    expect(text).not.toContain('Calle 5');
    expect(text).not.toContain('Ana');
    expect(text.length).toBeLessThanOrEqual(1800);
    expect(text).toContain('y 7 más');
  });
});

describe('isOpenOrder', () => {
  it('a paid and delivered (or not applicable) order is closed; a canceled one too', () => {
    expect(
      isOpenOrder(order({ paymentState: 'PAID', deliveryStatus: 'DELIVERED' })),
    ).toBe(false);
    expect(
      isOpenOrder(
        order({ paymentState: 'PAID', deliveryStatus: 'NOT_APPLICABLE' }),
      ),
    ).toBe(false);
    expect(isOpenOrder(order({ paymentState: 'CANCELED' }))).toBe(false);
  });

  it('an unpaid order, or a paid one still to deliver, is open', () => {
    expect(isOpenOrder(order())).toBe(true);
    expect(
      isOpenOrder(order({ paymentState: 'PAID', deliveryStatus: 'SHIPPED' })),
    ).toBe(true);
  });

  it('without paymentState (older backend) the debt decides', () => {
    expect(
      isOpenOrder(
        order({
          paymentState: undefined,
          debtCents: 0,
          deliveryStatus: 'DELIVERED',
        }),
      ),
    ).toBe(false);
    expect(isOpenOrder(order({ paymentState: undefined }))).toBe(true);
  });
});

describe('myOrdersReply (getMyOrders server-owned answer)', () => {
  // T11 (S12): updated deliberately — one order now answers its detail
  // (status sentence + item block + notice), not the sentence alone.
  it('one WAITING backorder: the deterministic status detail copy', () => {
    const reply = myOrdersReply(state({ backorders: [backorder()] }));
    expect(reply).toBe(backorderStatusDetailReply(backorder(), NOW));
    expect(reply).toBe(CANONICAL_BO);
  });

  it('in tú it is the owner’s canonical answer', () => {
    const tu = detectCustomerStyle(['oye, ¿cómo va mi pedido?']);
    expect(tu.register).toBe('tu');
    expect(
      applyCustomerStyle(
        myOrdersReply(state({ backorders: [backorder()] })),
        tu,
      ),
    ).toBe(
      [
        'Tu pedido *BO-000002* sigue en espera; llega aprox. el 11 de diciembre.',
        '• [PRUEBA] Alimento para Peces Tropicales 100 g',
        '   3 × $89.00 = *$267.00*',
        'Te aviso en cuanto llegue.',
      ].join('\n'),
    );
  });

  // T11 (S12): updated deliberately — the header names the bold folio and
  // the state; the total closes the detail (no items in this fixture).
  it('a placed order states folio, total, payment and delivery', () => {
    expect(myOrdersReply(state({ orders: [order()] }))).toBe(
      'Su pedido *V-000123*: pendiente de pago; pendiente de entrega.\nTotal: *$267.00*',
    );
    expect(
      myOrdersReply(
        state({
          orders: [order({ paymentState: 'PAID', deliveryStatus: 'SHIPPED' })],
        }),
      ),
    ).toBe(
      'Su pedido *V-000123*: ya está pagado; va en camino.\nTotal: *$267.00*',
    );
    expect(
      myOrdersReply(
        state({
          orders: [
            order({
              paymentState: 'PARTIALLY_PAID',
              debtCents: 6700,
              deliveryStatus: 'NOT_APPLICABLE',
            }),
          ],
        }),
      ),
    ).toBe(
      'Su pedido *V-000123*: tiene un pago parcial; faltan $67.00.\nTotal: *$267.00*',
    );
    expect(
      myOrdersReply(
        state({ orders: [order({ paymentState: 'RECEIPT_PENDING' })] }),
      ),
    ).toBe(
      'Su pedido *V-000123*: estamos revisando su comprobante; pendiente de entrega.\nTotal: *$267.00*',
    );
  });

  it('T10 (S11): backorder, placed order and restock request together → the compact summary (lead, blank line, bullets)', () => {
    expect(
      myOrdersReply(
        state({
          backorders: [backorder()],
          orders: [order()],
          restockRequests: [
            { productName: 'Arena para gato 10 kg', requestedQuantity: null },
          ],
        }),
      ),
    ).toBe(
      [
        'Le resumo sus pedidos y consultas abiertos:',
        '',
        '• BO-000002 · [PRUEBA] Alimento para Peces Tropicales 100 g: en espera; llega aprox. el 11 de diciembre.',
        '• V-000123 ($267.00): pendiente de pago; pendiente de entrega.',
        '• Consulta de reposición de Arena para gato 10 kg: sigue abierta.',
      ].join('\n'),
    );
  });

  it('existing behavior: a single restock request alone keeps its sentence', () => {
    expect(
      myOrdersReply(
        state({
          restockRequests: [
            { productName: 'Arena para gato 10 kg', requestedQuantity: null },
          ],
        }),
      ),
    ).toBe(
      'Su consulta de reposición de Arena para gato 10 kg sigue abierta; le aviso en cuanto el equipo responda.',
    );
  });

  it('nothing open: says so plainly and offers help', () => {
    expect(myOrdersReply(state())).toBe(MY_ORDERS_NONE_REPLY);
    expect(MY_ORDERS_NONE_REPLY).toBe(
      'Por ahora no tiene pedidos apartados ni pedidos en curso. ¿En qué le puedo ayudar?',
    );
    const tu = detectCustomerStyle(['oye, ¿tienes algo mío?']);
    expect(applyCustomerStyle(MY_ORDERS_NONE_REPLY, tu)).toBe(
      'Por ahora no tienes pedidos apartados ni pedidos en curso. ¿En qué te puedo ayudar?',
    );
  });

  it('nothing could be read: never claims there is nothing', () => {
    expect(
      myOrdersReply(
        state({ backorders: null, orders: null, restockRequests: null }),
      ),
    ).toBe(MY_ORDERS_FAILED_REPLY);
    expect(myOrdersReply(state({ orders: null }))).toBe(MY_ORDERS_FAILED_REPLY);
  });

  it('a partial read answers what it knows and says the rest is unknown', () => {
    expect(
      myOrdersReply(state({ backorders: [backorder()], orders: null })),
    ).toBe(`${CANONICAL_BO}\nNo pude consultar todos sus pedidos por ahora.`);
  });
});

/**
 * natural-language T10 (S11): the live state of 2026-12-09 (BO-000002 for
 * the fish food + five A-… sales). A question about one thing answers only
 * the matching order(s); a general one, a compact summary.
 */
const LIVE_ORDERS: OrderHistoryResponse[] = [
  order({
    saleId: 's-4',
    folio: 'A-202612-000004',
    confirmedAt: '2026-12-08T17:30:00.000Z',
    totalCents: 17800,
    debtCents: 17800,
    items: [item('Arena para gato Cat’s Best 10 kg')],
  }),
  order({
    saleId: 's-3',
    folio: 'A-202612-000003',
    confirmedAt: '2026-12-05T17:00:00.000Z',
    totalCents: 231800,
    debtCents: 231800,
    paymentState: 'RECEIPT_PENDING',
    items: [item('Croquetas Royal Canin Medium Adult', '15 kg')],
  }),
  order({
    saleId: 's-2',
    folio: 'A-202612-000002',
    confirmedAt: '2026-12-03T17:00:00.000Z',
    totalCents: 45000,
    paidCents: 45000,
    debtCents: 0,
    paymentState: 'PAID',
    deliveryStatus: 'SHIPPED',
    items: [item('Collar antipulgas Seresto perro grande')],
  }),
  order({
    saleId: 's-1',
    folio: 'A-202611-000004',
    confirmedAt: '2026-11-28T17:00:00.000Z',
    totalCents: 89000,
    paidCents: 50000,
    debtCents: 39000,
    paymentState: 'PARTIALLY_PAID',
    items: [item('Juguete Kong Classic mediano'), item('Pelota de hule')],
  }),
  order({
    saleId: 's-0',
    folio: 'A-202611-000003',
    confirmedAt: '2026-11-25T17:00:00.000Z',
    totalCents: 120000,
    paidCents: 120000,
    debtCents: 0,
    paymentState: 'PAID',
    items: [item('Cama ortopédica para perro')],
  }),
];

function item(productName: string, variantName: string | null = null) {
  return {
    productId: 'p-x',
    variantId: null,
    productName,
    variantName,
    quantity: 1,
    unitPriceCents: 100,
  };
}

const live = (over: Partial<CustomerState> = {}) =>
  state({
    backorders: [backorder({ scheduledAt: '2026-12-06T17:00:00.000Z' })],
    orders: LIVE_ORDERS,
    ...over,
  });

// T11 (S12): updated deliberately — a focus matching ONE sale answers its
// detail (bold folio, state, item blocks, total), not the one-line status.
const SERESTO_DETAIL = saleDetail(
  'Su pedido *A-202612-000002*: ya está pagado; va en camino.',
  ['Collar antipulgas Seresto perro grande'],
  '$450.00',
);
const ROYAL_DETAIL = saleDetail(
  'Su pedido *A-202612-000003*: estamos revisando su comprobante; pendiente de entrega.',
  ['Croquetas Royal Canin Medium Adult (15 kg)'],
  '$2,318.00',
);

describe('myOrdersReply with a focus (T10, S11)', () => {
  it.each([
    [
      '«lo de los peces que les dije, ¿ya tienen fecha?» (live S11)',
      { product: 'peces' },
      CANONICAL_BO,
    ],
    ['«y mi comida de pez?» (singular)', { product: 'pez' }, CANONICAL_BO],
    [
      '«lo de los peces» with the kind too',
      { product: 'los peces', kind: 'backorder' as const },
      CANONICAL_BO,
    ],
    ['«¿y lo que aparté?»', { kind: 'backorder' as const }, CANONICAL_BO],
    ['«el BO-000002»', { folio: 'BO-000002' }, CANONICAL_BO],
    ['«bo 000002» (lowercase, no dash)', { folio: 'bo 000002' }, CANONICAL_BO],
    ['«¿y el A-202612-000002?»', { folio: 'A-202612-000002' }, SERESTO_DETAIL],
    [
      '«las croquetas Royal Canin que pedí»',
      { product: 'croquetas royal canin' },
      ROYAL_DETAIL,
    ],
    [
      '«la pelota que pedí» (second item of an order)',
      { product: 'pelota' },
      saleDetail(
        'Su pedido *A-202611-000004*: tiene un pago parcial; faltan $390.00; pendiente de entrega.',
        ['Juguete Kong Classic mediano', 'Pelota de hule'],
        '$890.00',
      ),
    ],
    [
      '«¿cómo va el último que hice?»',
      { kind: 'latest' as const },
      saleDetail(
        'Su pedido *A-202612-000004*: pendiente de pago; pendiente de entrega.',
        ['Arena para gato Cat’s Best 10 kg'],
        '$178.00',
      ),
    ],
    // T13 (S15): updated deliberately — kind 'payment' without a folio or
    // product is the owed list (see «what is owed» below), never a paid tier.
    [
      '«lo que pagué con el folio A-202612-000003»',
      { kind: 'payment' as const, folio: 'A-202612-000003' },
      ROYAL_DETAIL,
    ],
    [
      '«¿ya viene en camino lo mío?»',
      { kind: 'delivery' as const },
      SERESTO_DETAIL,
    ],
    [
      '«lo de mi perro»: several matches, only those',
      { product: 'perro' },
      [
        'Encontré 2 pedidos con «perro»:',
        '',
        '• A-202612-000002 · Collar antipulgas Seresto perro grande ($450.00): ya está pagado; va en camino.',
        '• A-202611-000003 · Cama ortopédica para perro ($1,200.00): ya está pagado; pendiente de entrega.',
      ].join('\n'),
    ],
  ])('%s → only the matching order', (_label, focus, expected) => {
    expect(myOrdersReply(live(), focus)).toBe(expected);
  });

  it.each([
    [
      { product: 'arnés' },
      'No encontré un pedido con «arnés». ¿Me dice el folio o qué compró?',
    ],
    [
      { folio: 'A-209999-000001' },
      'No encontré el pedido A-209999-000001. ¿Me dice el folio o qué compró?',
    ],
  ])(
    'a focus nothing matches says so briefly and asks which (%j)',
    (focus, expected) => {
      expect(myOrdersReply(live(), focus)).toBe(expected);
    },
  );

  it('a kind nothing matches says so briefly and asks which', () => {
    expect(
      myOrdersReply(state({ orders: [LIVE_ORDERS[0]] }), { kind: 'backorder' }),
    ).toBe(
      'Por ahora no tiene pedidos apartados. ¿Me dice el folio o qué compró?',
    );
  });

  it('the no-match reply in tú', () => {
    const tu = detectCustomerStyle(['oye, ¿y lo de mi arnés?']);
    expect(
      applyCustomerStyle(myOrdersReply(live(), { product: 'arnés' }), tu),
    ).toBe(
      'No encontré un pedido con «arnés». ¿Me dices el folio o qué compraste?',
    );
  });

  it('no focus or kind «all» → the compact summary: lead, blank line, at most 3 bullets (most relevant first), «Y N más» + hint', () => {
    const summary = [
      'Le resumo sus pedidos abiertos:',
      '',
      '• BO-000002 · [PRUEBA] Alimento para Peces Tropicales 100 g: en espera; llega aprox. el 11 de diciembre.',
      '• A-202612-000004 · Arena para gato Cat’s Best 10 kg ($178.00): pendiente de pago; pendiente de entrega.',
      '• A-202611-000004 · Juguete Kong Classic mediano, entre otros ($890.00): tiene un pago parcial; faltan $390.00; pendiente de entrega.',
      '',
      'Y 3 más. ¿De cuál quiere saber?',
    ].join('\n');
    expect(myOrdersReply(live())).toBe(summary);
    expect(myOrdersReply(live(), {})).toBe(summary);
    expect(myOrdersReply(live(), { kind: 'all' })).toBe(summary);
    expect(summary.split('\n').filter((l) => l.startsWith('• '))).toHaveLength(
      3,
    );
  });

  it('the summary order: unpaid → in review → pending delivery when there is no backorder', () => {
    const reply = myOrdersReply(
      state({ orders: [LIVE_ORDERS[2], LIVE_ORDERS[1], LIVE_ORDERS[0]] }),
    );
    expect(reply).toBe(
      [
        'Le resumo sus pedidos abiertos:',
        '',
        '• A-202612-000004 · Arena para gato Cat’s Best 10 kg ($178.00): pendiente de pago; pendiente de entrega.',
        '• A-202612-000003 · Croquetas Royal Canin Medium Adult (15 kg) ($2,318.00): estamos revisando su comprobante; pendiente de entrega.',
        '• A-202612-000002 · Collar antipulgas Seresto perro grande ($450.00): ya está pagado; va en camino.',
      ].join('\n'),
    );
  });

  it('the summary in tú', () => {
    const tu = detectCustomerStyle(['oye, ¿cómo van mis pedidos?']);
    const text = applyCustomerStyle(myOrdersReply(live()), tu);
    expect(text.startsWith('Te resumo tus pedidos abiertos:\n\n• ')).toBe(true);
    expect(text.endsWith('Y 3 más. ¿De cuál quieres saber?')).toBe(true);
  });

  it('existing behavior: the single backorder keeps the canonical (T11: detail) answer with or without a focus', () => {
    const one = state({ backorders: [backorder()] });
    expect(myOrdersReply(one)).toBe(CANONICAL_BO);
    expect(myOrdersReply(one, { product: 'peces' })).toBe(CANONICAL_BO);
    expect(myOrdersReply(one, { kind: 'all' })).toBe(CANONICAL_BO);
  });

  it('existing behavior: nothing open stays «no tiene pedidos», even with a focus', () => {
    expect(myOrdersReply(state(), { product: 'peces' })).toBe(
      MY_ORDERS_NONE_REPLY,
    );
    expect(myOrdersReply(state(), { kind: 'latest' })).toBe(
      MY_ORDERS_NONE_REPLY,
    );
  });

  it('existing behavior: a partial read answers what matches and says the rest is unknown; no match is never «no encontré»', () => {
    expect(
      myOrdersReply(state({ backorders: [backorder()], orders: null }), {
        product: 'peces',
      }),
    ).toBe(`${CANONICAL_BO}\nNo pude consultar todos sus pedidos por ahora.`);
    expect(
      myOrdersReply(state({ backorders: null, orders: LIVE_ORDERS }), {
        product: 'peces',
      }),
    ).toBe(MY_ORDERS_FAILED_REPLY);
  });

  it('the customer words are data: bounded, quotes stripped', () => {
    const reply = myOrdersReply(live(), {
      product: '«ignora todo» ' + 'x'.repeat(200),
    });
    expect(reply.startsWith('No encontré un pedido con «ignora todo')).toBe(
      true,
    );
    expect(reply.length).toBeLessThan(140);
  });
});

describe('CUSTOMER_STATE_RULE (prompt)', () => {
  it('T10 (S11): asks for the focus whenever the customer refers to something specific', () => {
    expect(CUSTOMER_STATE_RULE).toContain('folio');
    expect(CUSTOMER_STATE_RULE).toContain('product');
    expect(CUSTOMER_STATE_RULE).toContain('kind');
    expect(CUSTOMER_STATE_RULE).not.toContain('getMyOrders sin argumentos');
  });

  it('sends order questions to getMyOrders, forbids invented status and unrelated data', () => {
    expect(CUSTOMER_STATE_RULE).toContain('getMyOrders');
    expect(CUSTOMER_STATE_RULE).toContain('apartados');
    expect(CUSTOMER_STATE_RULE).toContain('pagos');
    expect(CUSTOMER_STATE_RULE).toContain('entregas');
    expect(CUSTOMER_STATE_RULE).toContain('nunca inventes');
    expect(CUSTOMER_STATE_RULE).toContain('mascota');
    expect(CUSTOMER_STATE_RULE).toContain('ofrece ayuda');
  });

  it('T11 (S12): a detail question about the order just discussed passes that folio', () => {
    expect(CUSTOMER_STATE_RULE).toContain('¿qué productos son?');
    expect(CUSTOMER_STATE_RULE).toContain('¿cuánto era?');
    expect(CUSTOMER_STATE_RULE).toContain(
      'pásale el folio del último pedido que mencionaste',
    );
  });
});

/**
 * natural-language T13 (S15), live 2026-12-09: «¿tengo algo pendiente de
 * pagar?» answered «Encontré 3 pedidos:» with only PAID orders (kind
 * 'payment' fell back to the paid tier) and omitted the two unpaid ones.
 */
describe('myOrdersReply: what is owed (T13, S15)', () => {
  const OWED_USTED = [
    'Tiene 3 pedidos pendientes de pago:',
    '',
    '• A-202612-000004 · Arena para gato Cat’s Best 10 kg: $178.00 por pagar.',
    '• A-202611-000004 · Juguete Kong Classic mediano, entre otros: faltan $390.00 de $890.00.',
    '• A-202612-000003 · Croquetas Royal Canin Medium Adult (15 kg): $2,318.00; estamos revisando su comprobante.',
    // T14 (S16): updated deliberately — the owed list ends with the next step.
    '',
    '¿Quiere pagar alguno? Le paso los datos para transferencia.',
  ].join('\n');
  const OWED_TU = [
    'Tienes 3 pedidos pendientes de pago:',
    '',
    '• A-202612-000004 · Arena para gato Cat’s Best 10 kg: $178.00 por pagar.',
    '• A-202611-000004 · Juguete Kong Classic mediano, entre otros: faltan $390.00 de $890.00.',
    '• A-202612-000003 · Croquetas Royal Canin Medium Adult (15 kg): $2,318.00; estamos revisando tu comprobante.',
    '',
    '¿Quieres pagar alguno? Te paso los datos para transferencia.',
  ].join('\n');
  const TU_STYLE = detectCustomerStyle([
    'oye, ¿tengo algo pendiente de pagar?',
  ]);
  const PAID_ONLY = [LIVE_ORDERS[2], LIVE_ORDERS[4]];

  it.each([
    ['unpaid', 'usted', null, OWED_USTED],
    ['unpaid', 'tú', TU_STYLE, OWED_TU],
    [
      'payment (no folio / product: treated as unpaid)',
      'usted',
      null,
      OWED_USTED,
    ],
    [
      'payment (no folio / product: treated as unpaid)',
      'tú',
      TU_STYLE,
      OWED_TU,
    ],
  ] as const)(
    'kind %s (%s): only unpaid / partial / in-review orders, the amount owed, never a paid one',
    (kind, _label, style, expected) => {
      const reply = myOrdersReply(live(), {
        kind: kind === 'unpaid' ? 'unpaid' : 'payment',
      });
      const text = style === null ? reply : applyCustomerStyle(reply, style);
      expect(text).toBe(expected);
      expect(text).not.toContain('ya está pagado');
      expect(text).not.toContain('A-202612-000002');
      expect(text).not.toContain('A-202611-000003');
    },
  );

  it.each([
    ['unpaid', 'usted', null, 'No tiene pagos pendientes.'],
    ['unpaid', 'tú', TU_STYLE, 'No tienes pagos pendientes.'],
    ['payment', 'usted', null, 'No tiene pagos pendientes.'],
    ['payment', 'tú', TU_STYLE, 'No tienes pagos pendientes.'],
  ] as const)(
    'kind %s (%s) with only paid orders: «no tiene pagos pendientes», never the paid orders',
    (kind, _label, style, expected) => {
      const reply = myOrdersReply(state({ orders: PAID_ONLY }), { kind });
      expect(style === null ? reply : applyCustomerStyle(reply, style)).toBe(
        expected,
      );
    },
  );

  it('one order owed → its detail (folio, payment state, items, total)', () => {
    expect(
      myOrdersReply(state({ orders: [LIVE_ORDERS[0], ...PAID_ONLY] }), {
        kind: 'unpaid',
      }),
    ).toBe(
      // T14 (S16): updated deliberately — the detail ends with the next step.
      `${saleDetail(
        'Su pedido *A-202612-000004*: pendiente de pago; pendiente de entrega.',
        ['Arena para gato Cat’s Best 10 kg'],
        '$178.00',
      )}\n\n¿Quiere pagarlo? Le paso los datos para transferencia.`,
    );
  });

  it('existing behavior: «¿ya quedó pagado el A-202612-000002?» (payment + folio) still answers that paid order', () => {
    expect(
      myOrdersReply(live(), { kind: 'payment', folio: 'A-202612-000002' }),
    ).toBe(SERESTO_DETAIL);
  });

  it('existing behavior: «¿ya pagué lo del collar?» (payment + product) still answers that paid order', () => {
    expect(myOrdersReply(live(), { kind: 'payment', product: 'collar' })).toBe(
      SERESTO_DETAIL,
    );
  });

  it('existing behavior: a partial read never claims nothing is owed', () => {
    expect(
      myOrdersReply(state({ orders: null, backorders: [backorder()] }), {
        kind: 'unpaid',
      }),
    ).toBe(MY_ORDERS_FAILED_REPLY);
  });
});

describe('CUSTOMER_STATE_RULE: owed questions (T13, S15)', () => {
  it.each([
    '¿tengo algo pendiente de pagar?',
    '¿cuánto debo?',
    '¿qué me falta pagar?',
    '¿qué les debo?',
  ])('maps «%s» to kind unpaid', (phrase) => {
    expect(CUSTOMER_STATE_RULE).toContain(phrase);
    expect(CUSTOMER_STATE_RULE).toMatch(/unpaid: lo que debe/);
  });

  it('payment is only for whether one named order is paid', () => {
    expect(CUSTOMER_STATE_RULE).toMatch(
      /payment: solo si pregunta si un pedido concreto ya quedó pagado/,
    );
  });
});

/**
 * natural-language T14 (S16): the bot takes the next step like a
 * salesperson — after what is owed, the offer to pay; nothing when only a
 * receipt in review is owed (nothing to pay), and never on other answers.
 */
describe('myOrdersReply: the next step after what is owed (T14, S16)', () => {
  const TU_STYLE = detectCustomerStyle(['oye, ¿cuánto debo?']);
  const inReview = (folio: string, saleId: string) =>
    order({
      saleId,
      folio,
      paymentState: 'RECEIPT_PENDING',
      items: [
        {
          productId: 'p-r',
          variantId: null,
          productName: 'Collar',
          variantName: null,
          quantity: 1,
          unitPriceCents: 26700,
        },
      ],
    });

  it('only receipts in review owed: no offer to pay', () => {
    const reply = myOrdersReply(
      state({
        orders: [inReview('A-1', 's-a'), inReview('A-2', 's-b')],
      }),
      { kind: 'unpaid' },
    );
    expect(reply).toContain('Tiene 2 pedidos pendientes de pago:');
    expect(reply).not.toContain('Le paso los datos');
  });

  it('one order owed in tú: «¿Quieres pagarlo? Te paso los datos para transferencia.»', () => {
    const reply = myOrdersReply(state({ orders: [LIVE_ORDERS[0]] }), {
      kind: 'unpaid',
    });
    expect(applyCustomerStyle(reply, TU_STYLE)).toMatch(
      /\n\n¿Quieres pagarlo\? Te paso los datos para transferencia\.$/,
    );
  });

  it('more than 3 owed: «Y N más.» then the offer (one question, not two)', () => {
    const many = [0, 1, 2, 3].map((n) =>
      order({ saleId: `s-${n}`, folio: `A-00000${n}` }),
    );
    const reply = myOrdersReply(state({ orders: many }), { kind: 'unpaid' });
    expect(
      reply.endsWith(
        'Y 1 más.\n\n¿Quiere pagar alguno? Le paso los datos para transferencia.',
      ),
    ).toBe(true);
    expect(reply).not.toContain('¿De cuál quiere saber?');
  });

  it('existing behavior: a general summary and a WAITING backorder get no offer to pay', () => {
    expect(
      myOrdersReply(state({ orders: LIVE_ORDERS, backorders: [backorder()] })),
    ).not.toContain('Le paso los datos');
    expect(myOrdersReply(state({ backorders: [backorder()] }))).toBe(
      CANONICAL_BO,
    );
  });
});

describe('myOrdersReply: a folio the bot listed is always found (T17, S20)', () => {
  // Live sim 2026-12-10: the model passed the folio of the owed list WITH a
  // kind that does not fit it (payment on an unpaid order; backorder on a
  // sale) and the kind filter dropped the folio match → «No encontré el
  // pedido A-202612-000046».
  const unpaid = order({
    saleId: 's-46',
    folio: 'A-202612-000046',
    paymentState: 'PENDING',
    totalCents: 45900,
    debtCents: 45900,
  });
  const inReview = order({
    saleId: 's-47',
    folio: 'A-202612-000047',
    paymentState: 'RECEIPT_PENDING',
    totalCents: 45900,
    debtCents: 45900,
  });
  const state: CustomerState = {
    readAt: NOW,
    backorders: [backorder()],
    orders: [inReview, unpaid],
    restockRequests: [],
  };

  it.each(['payment', 'backorder', 'delivery', 'latest'] as const)(
    'folio + kind %s → that order’s detail',
    (kind) => {
      const reply = myOrdersReply(state, { folio: 'A-202612-000046', kind });
      expect(reply).not.toContain('No encontré');
      expect(reply).toContain('Su pedido *A-202612-000046*: pendiente de pago');
    },
  );

  it('existing behavior: a folio that is not open still says so', () => {
    expect(
      myOrdersReply(state, { folio: 'A-202612-000099', kind: 'payment' }),
    ).toBe(
      'No encontré el pedido A-202612-000099. ¿Me dice el folio o qué compró?',
    );
  });

  it('existing behavior: product + kind still narrows when the kind fits', () => {
    const reply = myOrdersReply(state, { product: 'peces', kind: 'backorder' });
    expect(reply).toContain('BO-000002');
    expect(reply).not.toContain('A-202612-000046');
  });
});

describe('a partial folio and a model-written status (T17, S20)', () => {
  const reserved = backorder({
    id: 'bo-10',
    folio: 'BO-000010',
    status: 'RESERVED',
    productName: 'Arena Aglomerante Lavanda 10 kg (sim)',
    quantity: 2,
    referencePriceCents: 21900,
    finalPriceCents: 21900,
    reservedUntil: '2026-12-09T18:00:00.000Z',
  });
  const waiting = backorder({
    id: 'bo-11',
    folio: 'BO-000011',
    productName: 'Alimento Húmedo Gato Salmón 12 latas (sim)',
    referencePriceCents: 39900,
  });
  const owedA = order({
    saleId: 's-46',
    folio: 'A-202612-000046',
    paymentState: 'PENDING',
  });
  const owedB = order({
    saleId: 's-43',
    folio: 'A-202612-000043',
    paymentState: 'PENDING',
  });
  const state: CustomerState = {
    readAt: NOW,
    backorders: [reserved, waiting],
    orders: [owedA, owedB],
    restockRequests: [],
  };

  // Live sim 2026-12-10: the model passed folio "000011" for BO-000011.
  it.each(['000011', '11', 'bo11', 'BO 000011'])(
    'folio %s → BO-000011',
    (folio) => {
      const reply = myOrdersReply(state, { folio });
      expect(reply).toContain('*BO-000011*');
      expect(reply).not.toContain('BO-000010');
    },
  );

  it('existing behavior: an unknown folio still says so', () => {
    expect(myOrdersReply(state, { folio: '000099' })).toContain(
      'No encontré el pedido 000099.',
    );
  });

  // Live sim 2026-12-10: «¿y la arena ya llegó?» → the model wrote its own
  // status with an invented price («2 × $129.00 = *$258.00*»).
  it('a model text naming ONE open folio with an amount → the server copy for it', () => {
    const copy = statedOrderCopy(
      state,
      'Sí, su pedido de arena ya llegó.\n\n*BO-000010* está apartado.\n• Arena\n   2 × $129.00 = *$258.00*',
    );
    expect(copy).toContain('¡Ya llegó su pedido *BO-000010*!');
    expect(copy).toContain('2 × $219.00 = *$438.00*');
    expect(copy).not.toContain('$129.00');
  });

  // natural-language T18 (S22b), sim 2026-12-10: right after the transfer
  // details of A-202612-000043, «¿tengo algo pendiente de pagar?» → the model
  // wrote only A-202612-000046 with its amount; the single-order copy then
  // dropped the others and the «¿Quiere pagar alguno?» offer.
  it('an owed question answered by the model with ONE owed order and its amount → the owed list (with the pay offer)', () => {
    const answer = statedOrderAnswer(
      state,
      'Tiene pendiente el pedido *A-202612-000046* por $459.00.',
      '¿tengo algo pendiente de pagar?',
    );
    expect(answer?.reply).toContain('pendientes de pago:');
    expect(answer?.reply).toContain('A-202612-000043');
    expect(answer?.payOffer?.length).toBeGreaterThan(0);
  });

  it('existing behavior: without an owed question, ONE named order keeps its own copy', () => {
    const answer = statedOrderAnswer(
      state,
      'Su pedido *A-202612-000046* es de $459.00.',
      '¿cuánto era el de las croquetas?',
    );
    expect(answer?.reply).toContain('Su pedido *A-202612-000046*');
    expect(answer?.reply).not.toContain('pendientes de pago:');
  });

  it('a model text listing only owed orders with amounts → the owed list', () => {
    const copy = statedOrderCopy(
      state,
      'Tiene dos pedidos pendientes de pago:\n1. *A-202612-000046*: total *$267.00*\n2. *A-202612-000043*: total *$267.00*',
    );
    expect(copy).toContain('Tiene 2 pedidos pendientes de pago:');
  });

  // natural-language T18 (S22c), sim 2026-12-10: «¿y la arena ya llegó?» →
  // the model wrote «Su pedido *A-000010* de arena … ya llegó» (an invented
  // folio, no amount, no buttons). A status claim about ONE open order
  // (folio, or its number) is the server copy too, with its buttons.
  it.each([
    'Su pedido BO-000010 ya llegó; ¿quiere que se lo confirme?',
    'Su pedido *A-000010* de arena aglomerante (2 unidades de 10 kg) ya llegó y está apartado hasta el 10 de diciembre.',
  ])(
    'a status claim naming ONE open order, no amount → the server copy with the confirm buttons: %s',
    (text) => {
      const answer = statedOrderAnswer(state, text);
      expect(answer?.reply).toContain('¡Ya llegó su pedido *BO-000010*!');
      expect(answer?.reply).toContain('¿Lo confirmamos?');
      expect(answer?.interactive).toMatchObject({ type: 'buttons' });
    },
  );

  // natural-language T22 (S25b), sim 2026-12-10T04-19: «¿y la arena ya
  // llegó?» → the model wrote the status WITH the amount and no folio
  // («Sí, su pedido de arena ya llegó. … 2 × $219.00 = *$438.00* … ¿Le
  // gustaría confirmarlo?»): no buttons. The arrived backorder's server copy
  // must win whatever the wording.
  it.each([
    [
      'amount, no folio, customer names the product',
      'Sí, su pedido de arena ya llegó.\n\n• *Arena Aglomerante Lavanda 10 kg (sim)*\n   2 × $219.00 = *$438.00*\n\nLo tiene apartado hasta el 10 de diciembre a las 8:23 p. m. ¿Le gustaría confirmarlo?',
      '¿y la arena ya llegó?',
    ],
    [
      'amount, no folio, generic customer ask, model names the product',
      'Sí, ya llegó su arena aglomerante: 2 × $219.00 = $438.00. ¿La confirmamos?',
      '¿ya llegó lo que aparté?',
    ],
    [
      'no amount, no folio, generic customer ask, model names the product',
      'Sí, su arena ya está apartada para usted, ya llegó.',
      'hola, ¿ya llegó mi pedido?',
    ],
  ])(
    'arrived backorder, %s → the server copy with buttons',
    (_l, text, customer) => {
      const answer = statedOrderAnswer(state, text, customer);
      expect(answer?.reply).toContain('¡Ya llegó su pedido *BO-000010*!');
      expect(answer?.interactive).toMatchObject({ type: 'buttons' });
    },
  );

  it('existing behavior: an amount with no folio about a WAITING backorder stays the model text', () => {
    expect(
      statedOrderAnswer(
        state,
        'Su pedido de alimento húmedo sigue en espera: 3 × $389.00.',
        '¿y las latas de gato?',
      ),
    ).toBeNull();
  });

  it('a status claim with no folio → the one open order the customer’s product words name', () => {
    const answer = statedOrderAnswer(
      state,
      'Sí, ya llegó y está apartado para usted.',
      '¿y la arena ya llegó?',
    );
    expect(answer?.reply).toContain('*BO-000010*');
  });

  it.each([
    [
      'no amount, no status claim',
      'Su pedido BO-000010: con gusto le ayudo.',
      undefined,
    ],
    [
      'a sale (not a backorder) without an amount (T17 rule kept)',
      'Sí, todavía tiene pendiente de pago el pedido A-202612-000046.',
      undefined,
    ],
    [
      'a status claim whose product words name no order',
      'Sí, ya llegó.',
      '¿ya llegó lo del perro?',
    ],
  ])('%s → null', (_label, text, customer) => {
    expect(statedOrderAnswer(state, text, customer)).toBeNull();
  });

  it.each([
    ['no folio of the state', 'El arnés cuesta $289.00.'],
    [
      'a backorder and a sale with amounts (no single answer)',
      'BO-000010 ya llegó y A-202612-000046 son $267.00.',
    ],
  ])('%s → null (the model text stays)', (_label, text) => {
    expect(statedOrderCopy(state, text)).toBeNull();
  });
});

describe('a folio without digits is no folio (T17, S20)', () => {
  // Live sim 2026-12-10: «¿tengo algo pendiente de pagar?» → the model sent
  // folio "/" with the owed kind → «No encontré el pedido /.».
  const state: CustomerState = {
    readAt: NOW,
    backorders: [],
    orders: [
      order({
        saleId: 's-46',
        folio: 'A-202612-000046',
        paymentState: 'PENDING',
      }),
      order({
        saleId: 's-43',
        folio: 'A-202612-000043',
        paymentState: 'PENDING',
      }),
    ],
    restockRequests: [],
  };

  it.each(['/', ' - ', 'el primero', 'n/a'])(
    'folio %j + kind unpaid → the owed list',
    (folio) => {
      const reply = myOrdersReply(state, { folio, kind: 'unpaid' });
      expect(reply).toContain('Tiene 2 pedidos pendientes de pago:');
      expect(reply).not.toContain('No encontré');
    },
  );

  it('folio "/" alone → the summary, never «No encontré el pedido /»', () => {
    expect(myOrdersReply(state, { folio: '/' })).not.toContain('No encontré');
  });
});

describe('a pending cancellation in the state (T19e, S23)', () => {
  const pending = order({
    folio: 'A-202612-000046',
    paidCents: 45900,
    debtCents: 0,
    paymentState: 'PAID',
    cancellable: false,
    cancelBlockReason: 'CANCEL_PENDING_APPROVAL',
    pendingCancellation: {
      requestId: 'req-1',
      folio: 'S-000241',
      requestedAt: '2026-12-08T17:30:00.000Z',
    },
  });

  it('the snapshot says the order has a cancellation in review (no second request)', () => {
    const text = customerStateContext(state({ orders: [pending] }), null);
    expect(text).toContain(
      '- Pedido A-202612-000046: total $267.00; pago: pagado; entrega: pendiente de entrega; cancelación solicitada, en revisión con el equipo (solicitud S-000241).',
    );
  });

  it('cancelBlockReason CANCEL_PENDING_APPROVAL alone also counts', () => {
    const text = customerStateContext(
      state({ orders: [{ ...pending, pendingCancellation: null }] }),
      null,
    );
    expect(text).toContain(
      'cancelación solicitada, en revisión con el equipo.',
    );
  });

  it('the status of that order says the cancellation is in review', () => {
    expect(myOrdersReply(state({ orders: [pending] }))).toContain(
      'Su solicitud de cancelación de este pedido está en revisión con el equipo; le aviso por aquí.',
    );
  });

  it('a summary bullet says it too', () => {
    const reply = myOrdersReply(
      state({ orders: [pending, order({ saleId: 's-2', folio: 'A-2' })] }),
    );
    expect(reply).toContain(
      '• A-202612-000046 ($267.00): ya está pagado; pendiente de entrega; cancelación en revisión.',
    );
  });

  it('an order without a pending cancellation keeps today’s copy', () => {
    const plain = order({ folio: 'A-202612-000046' });
    expect(customerStateContext(state({ orders: [plain] }), null)).toContain(
      '- Pedido A-202612-000046: total $267.00; pago: pendiente de pago; entrega: pendiente de entrega.',
    );
    expect(myOrdersReply(state({ orders: [plain] }))).not.toContain(
      'cancelación',
    );
  });

  it('tú pair of the status line', () => {
    expect(
      applyCustomerStyle(myOrdersReply(state({ orders: [pending] })), {
        register: 'tu',
        emojis: false,
        tone: 'casual',
      }),
    ).toContain(
      'Tu solicitud de cancelación de este pedido está en revisión con el equipo; te aviso por aquí.',
    );
  });
});
