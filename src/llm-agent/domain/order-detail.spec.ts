import type { BackorderBot } from '../../backorders/domain/backorder';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import {
  backorderScheduledReply,
  backorderStatusDetailReply,
  backorderStatusListReply,
  backorderStatusReply,
} from './backorder-copy';
import {
  myOrdersReply,
  orderDetailFollowUpReply,
  type CustomerState,
} from './customer-state';
import { applyCustomerStyle, detectCustomerStyle } from './customer-style';
import { isOrderDetailQuestion, orderDetailAsk } from './order-detail-request';

/**
 * natural-language T11 (S12): the status of ONE specific order carries its
 * detail (status sentence + item lines + total), and a follow-up about the
 * order just discussed («¿qué productos son?», «¿cuánto era?») answers
 * that order's detail.
 */
const NOW = new Date('2026-12-08T18:00:00.000Z');
const USTED = detectCustomerStyle(['Buenas tardes, ¿me podría informar?']);
const TU = detectCustomerStyle(['oye, ¿cómo va mi pedido?']);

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
  ...over,
});

const line = (
  productName: string,
  quantity: number,
  unitPriceCents: number,
  variantName: string | null = null,
) => ({
  productId: 'p-x',
  variantId: null,
  productName,
  variantName,
  quantity,
  unitPriceCents,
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
  items: [
    line('Arena para gato 10 kg', 2, 8900),
    line('Pelota de hule', 1, 8900, 'chica'),
  ],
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

const BO_DETAIL = [
  'Su pedido *BO-000002* sigue en espera; llega aprox. el 11 de diciembre.',
  '• [PRUEBA] Alimento para Peces Tropicales 100 g',
  '   3 × $89.00 = *$267.00*',
  'Le aviso en cuanto llegue.',
].join('\n');

const SALE_DETAIL = [
  'Su pedido *V-000123*: pendiente de pago; pendiente de entrega.',
  '• Arena para gato 10 kg',
  '   2 × $89.00 = *$178.00*',
  '• Pelota de hule (chica)',
  '   1 × $89.00 = *$89.00*',
  'Total: *$267.00*',
].join('\n');

/** The item block of one line, as the scheduled-backorder copy writes it. */
const ITEM_DETAIL = /^ {3}\d+ × \$[\d,]+\.\d{2} = \*\$[\d,]+\.\d{2}\*$/m;

describe('backorderStatusDetailReply (T11, S12)', () => {
  it('WAITING: status sentence, the item block of the scheduled copy, the notice', () => {
    expect(backorderStatusDetailReply(backorder(), NOW)).toBe(BO_DETAIL);
  });

  it('in tú', () => {
    expect(
      applyCustomerStyle(backorderStatusDetailReply(backorder(), NOW), TU),
    ).toBe(
      [
        'Tu pedido *BO-000002* sigue en espera; llega aprox. el 11 de diciembre.',
        '• [PRUEBA] Alimento para Peces Tropicales 100 g',
        '   3 × $89.00 = *$267.00*',
        'Te aviso en cuanto llegue.',
      ].join('\n'),
    );
  });

  it('the item lines are exactly the ones of the scheduled-backorder copy', () => {
    const scheduled = backorderScheduledReply(backorder(), NOW).split('\n');
    const detail = backorderStatusDetailReply(backorder(), NOW).split('\n');
    expect(detail.slice(1, 3)).toEqual(scheduled.slice(1, 3));
  });

  it('WAITING with a past estimate: no date promised', () => {
    expect(
      backorderStatusDetailReply(
        backorder({ estimatedAt: '2026-12-01T18:00:00.000Z' }),
        NOW,
      ),
    ).toBe(
      [
        'Su pedido *BO-000002* sigue en espera; estamos confirmando la fecha con el equipo.',
        '• [PRUEBA] Alimento para Peces Tropicales 100 g',
        '   3 × $89.00 = *$267.00*',
        'Le aviso en cuanto llegue.',
      ].join('\n'),
    );
  });

  it('RESERVED: arrived, the hold deadline, the item at its final price (usted + tú)', () => {
    const reserved = backorder({
      status: 'RESERVED',
      reservedUntil: '2026-12-09T15:00:00.000Z',
      finalPriceCents: 9500,
    });
    const text = backorderStatusDetailReply(reserved, NOW);
    expect(text).toBe(
      [
        '¡Ya llegó su pedido *BO-000002*! Se lo tenemos apartado hasta el 9 de diciembre a las 9:00 a. m.',
        '• [PRUEBA] Alimento para Peces Tropicales 100 g',
        '   3 × $95.00 = *$285.00*',
      ].join('\n'),
    );
    expect(applyCustomerStyle(text, TU).split('\n')[0]).toBe(
      '¡Ya llegó tu pedido *BO-000002*! Te lo tenemos apartado hasta el 9 de diciembre a las 9:00 a. m.',
    );
  });

  it('RESERVED without a known deadline', () => {
    expect(
      backorderStatusDetailReply(
        backorder({ status: 'RESERVED', reservedUntil: null }),
        NOW,
      ).split('\n')[0],
    ).toBe(
      '¡Ya llegó su pedido *BO-000002*! Estamos confirmando con el equipo hasta cuándo se lo tenemos apartado.',
    );
  });

  it('existing behavior: the sentence-only status copy (offer / confirm replays) is unchanged', () => {
    expect(backorderStatusReply(backorder(), NOW)).toBe(
      'Su pedido BO-000002 sigue en espera; llega aprox. el 11 de diciembre. Le aviso en cuanto llegue.',
    );
    expect(
      backorderStatusReply(
        backorder({
          status: 'RESERVED',
          reservedUntil: '2026-12-09T15:00:00.000Z',
        }),
        NOW,
      ),
    ).toBe(
      '¡Ya llegó! Se lo tenemos apartado hasta el 9 de diciembre a las 9:00 a. m.',
    );
  });

  it('existing behavior: several backorders stay one line each, no item lines', () => {
    const text = backorderStatusListReply(
      [backorder(), backorder({ folio: 'BO-000003' })],
      NOW,
    );
    expect(text.split('\n')[0]).toBe('Tiene varios pedidos por reposición:');
    expect(text).not.toMatch(ITEM_DETAIL);
  });

  it('existing behavior: the scheduled-backorder copy is unchanged', () => {
    expect(backorderScheduledReply(backorder({ quantity: 2 }), NOW)).toBe(
      [
        'Listo, quedó agendado su pedido *BO-000002*:',
        '• [PRUEBA] Alimento para Peces Tropicales 100 g',
        '   2 × $89.00 = *$178.00*',
        '',
        'Le aviso en cuanto llegue (aprox. el 11 de diciembre); no paga nada hasta entonces.',
      ].join('\n'),
    );
  });
});

describe('myOrdersReply: one order answers its detail (T11, S12)', () => {
  it('one backorder → the backorder detail', () => {
    expect(myOrdersReply(state({ backorders: [backorder()] }))).toBe(BO_DETAIL);
  });

  it('one placed order → folio, payment and delivery state, item lines, total', () => {
    expect(myOrdersReply(state({ orders: [order()] }))).toBe(SALE_DETAIL);
  });

  it('the sale detail in tú', () => {
    expect(
      applyCustomerStyle(
        myOrdersReply(
          state({ orders: [order({ paymentState: 'RECEIPT_PENDING' })] }),
        ),
        TU,
      ).split('\n')[0],
    ).toBe(
      'Tu pedido *V-000123*: estamos revisando tu comprobante; pendiente de entrega.',
    );
    expect(applyCustomerStyle(SALE_DETAIL, USTED)).toBe(SALE_DETAIL);
  });

  it('a long order shows 6 item blocks, then «Y N productos más.», then the total', () => {
    const items = Array.from({ length: 8 }, (_, i) =>
      line(`Producto ${i + 1}`, 1, 1000),
    );
    const text = myOrdersReply(
      state({ orders: [order({ items, totalCents: 8000 })] }),
    );
    const lines = text.split('\n');
    expect(lines.filter((l) => l.startsWith('• '))).toHaveLength(6);
    expect(lines.slice(-2)).toEqual(['Y 2 productos más.', 'Total: *$80.00*']);
  });

  it('partial and paid states read in the header', () => {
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
      ).split('\n')[0],
    ).toBe('Su pedido *V-000123*: tiene un pago parcial; faltan $67.00.');
    expect(
      myOrdersReply(
        state({
          orders: [order({ paymentState: 'PAID', deliveryStatus: 'SHIPPED' })],
        }),
      ).split('\n')[0],
    ).toBe('Su pedido *V-000123*: ya está pagado; va en camino.');
  });

  it('a focus matching one order answers its detail', () => {
    const s = state({
      backorders: [backorder()],
      orders: [order(), order({ saleId: 's-2', folio: 'V-000124' })],
    });
    expect(myOrdersReply(s, { folio: 'V-000123' })).toBe(SALE_DETAIL);
    expect(myOrdersReply(s, { product: 'peces' })).toBe(BO_DETAIL);
  });

  it('existing behavior: several orders stay the compact summary (≤ 3 bullets, no item lines)', () => {
    const s = state({
      backorders: [backorder()],
      orders: [
        order(),
        order({ saleId: 's-2', folio: 'V-000124' }),
        order({ saleId: 's-3', folio: 'V-000125' }),
      ],
    });
    const text = myOrdersReply(s);
    expect(text.split('\n')[0]).toBe('Le resumo sus pedidos abiertos:');
    expect(text.split('\n').filter((l) => l.startsWith('• '))).toHaveLength(3);
    expect(text).toContain('Y 1 más.');
    expect(text).not.toMatch(ITEM_DETAIL);
    expect(text).not.toContain('Total:');
  });

  it('existing behavior: a focus nothing matches still asks which', () => {
    expect(
      myOrdersReply(state({ orders: [order()] }), { folio: 'V-999999' }),
    ).toBe('No encontré el pedido V-999999. ¿Me dice el folio o qué compró?');
  });
});

describe('isOrderDetailQuestion (T11, S12)', () => {
  it.each([
    'que productos son de ese pedido?',
    '¿Qué productos son?',
    '¿qué pedí?',
    'que pedi',
    '¿Qué compré?',
    '¿cuánto era?',
    '¿De cuánto es?',
    'de cuanto era',
    '¿Qué traía?',
    'y qué traía ese pedido?',
    '¿qué trae?',
    'Oye, ¿y qué productos eran?',
    '¿Cuánto es en total?',
    '¿cuánto fue?',
    'perdón, ¿qué encargué?',
    '¿qué tiene ese pedido?',
    '¿qué incluye?',
    '¿me das el detalle?',
    '¿cuál es el total?',
    'que productos tiene mi pedido porfa',
  ])('«%s» asks the detail of the order just discussed', (text) => {
    expect(isOrderDetailQuestion(text)).toBe(true);
  });

  it.each([
    '¿cuánto cuesta el Pro Plan de 3 kg?',
    '¿qué productos tienen para gato?',
    '¿cuánto es el envío a Coyoacán?',
    'quiero cancelar mi pedido',
    '¿cómo va mi pedido?',
    'sí',
    '¿qué me recomiendas para un cachorro?',
    '¿cuánto tiempo tarda?',
    '¿qué horario tienen?',
  ])('«%s» is not a detail follow-up', (text) => {
    expect(isOrderDetailQuestion(text)).toBe(false);
  });
});

describe('orderDetailFollowUpReply (T11, S12)', () => {
  const s = state({
    backorders: [backorder()],
    orders: [order(), order({ saleId: 's-2', folio: 'V-000124' })],
  });

  it('the bot just named one folio → that order’s detail', () => {
    expect(
      orderDetailFollowUpReply(
        s,
        'Su pedido BO-000002 sigue en espera; llega aprox. el 11 de diciembre. Le aviso en cuanto llegue.',
      ),
    ).toBe(BO_DETAIL);
    expect(
      orderDetailFollowUpReply(
        s,
        'Su pedido *V-000123*: pendiente de pago; pendiente de entrega.',
      ),
    ).toBe(SALE_DETAIL);
  });

  it('several folios, none, or one that is not open → null (the model answers)', () => {
    expect(
      orderDetailFollowUpReply(s, 'Le resumo: • BO-000002 … • V-000123 …'),
    ).toBeNull();
    expect(orderDetailFollowUpReply(s, '¡Hola! ¿En qué le ayudo?')).toBeNull();
    expect(orderDetailFollowUpReply(s, 'Su pedido V-000999 …')).toBeNull();
    expect(
      orderDetailFollowUpReply(
        state({ backorders: null, orders: null }),
        'Su pedido BO-000002 …',
      ),
    ).toBeNull();
  });

  it('a folio is matched whole (V-0001234 is not V-000123)', () => {
    expect(orderDetailFollowUpReply(s, 'Su pedido V-0001234 …')).toBeNull();
  });
});

/**
 * natural-language T13 (S14), live 2026-12-09: «¿qué productos son de ese
 * pedido?» right after the BO-000002 detail repeated the whole block. When
 * the bot's last message already showed that order's detail, the follow-up
 * answers short and only what was asked.
 */
describe('orderDetailAsk (T13, S14)', () => {
  it.each([
    'que productos son de ese pedido?',
    '¿Qué productos son?',
    '¿qué pedí?',
    '¿Qué compré?',
    '¿Qué traía?',
    'Oye, ¿y qué productos eran?',
    'perdón, ¿qué encargué?',
    '¿qué incluye?',
    '¿me das el detalle?',
    '¿de qué es ese pedido?',
  ])('«%s» asks the items', (text) => {
    expect(orderDetailAsk(text)).toBe('items');
  });

  it.each([
    '¿cuánto era?',
    '¿De cuánto es?',
    'y de cuanto era en total',
    '¿Cuánto es en total?',
    '¿cuánto fue?',
    '¿cuál es el total?',
  ])('«%s» asks the total', (text) => {
    expect(orderDetailAsk(text)).toBe('total');
  });

  it.each(['¿cuánto cuesta el Pro Plan de 3 kg?', '¿cómo va mi pedido?', 'sí'])(
    'existing behavior: «%s» is not a detail question',
    (text) => {
      expect(orderDetailAsk(text)).toBeNull();
      expect(isOrderDetailQuestion(text)).toBe(false);
    },
  );
});

describe('orderDetailFollowUpReply after the detail was shown (T13, S14)', () => {
  const s = state({
    backorders: [backorder()],
    orders: [order(), order({ saleId: 's-2', folio: 'V-000124' })],
  });
  const oneItemSale = order({
    saleId: 's-3',
    folio: 'V-000125',
    totalCents: 17800,
    debtCents: 17800,
    items: [line('Arena para gato 10 kg', 2, 8900)],
  });
  const withOne = state({ orders: [oneItemSale] });
  const ONE_ITEM_SALE_DETAIL = myOrdersReply(withOne, { folio: 'V-000125' });

  it.each([
    [
      'usted',
      'items',
      USTED,
      BO_DETAIL,
      s,
      'Son 3 × [PRUEBA] Alimento para Peces Tropicales 100 g, $267.00 en total.',
    ],
    [
      'tú',
      'items',
      TU,
      BO_DETAIL,
      s,
      'Son 3 × [PRUEBA] Alimento para Peces Tropicales 100 g, $267.00 en total.',
    ],
    ['usted', 'total', USTED, BO_DETAIL, s, 'Son $267.00 en total.'],
    ['tú', 'total', TU, BO_DETAIL, s, 'Son $267.00 en total.'],
    [
      'usted',
      'items',
      USTED,
      SALE_DETAIL,
      s,
      [
        '• 2 × Arena para gato 10 kg',
        '• 1 × Pelota de hule (chica)',
        'Total: $267.00',
      ].join('\n'),
    ],
    [
      'tú',
      'items',
      TU,
      SALE_DETAIL,
      s,
      [
        '• 2 × Arena para gato 10 kg',
        '• 1 × Pelota de hule (chica)',
        'Total: $267.00',
      ].join('\n'),
    ],
    ['usted', 'total', USTED, SALE_DETAIL, s, 'Son $267.00 en total.'],
    [
      'usted',
      'items',
      USTED,
      ONE_ITEM_SALE_DETAIL,
      withOne,
      'Son 2 × Arena para gato 10 kg, $178.00 en total.',
    ],
  ] as const)(
    '%s, asks the %s → short and focused, never the block again',
    (_label, ask, style, previous, st, expected) => {
      const previousShown = applyCustomerStyle(previous, style);
      const reply = orderDetailFollowUpReply(st, previousShown, ask);
      expect(reply).not.toBeNull();
      const text = applyCustomerStyle(reply!, style);
      expect(text).toBe(expected);
      expect(text).not.toMatch(ITEM_DETAIL);
      expect(text).not.toMatch(/Su pedido|Tu pedido/);
    },
  );

  it('existing behavior: the first status answer (bot named the folio without the detail) stays the full detail', () => {
    for (const ask of ['items', 'total'] as const) {
      expect(
        orderDetailFollowUpReply(
          s,
          'Su pedido BO-000002 sigue en espera; llega aprox. el 11 de diciembre. Le aviso en cuanto llegue.',
          ask,
        ),
      ).toBe(BO_DETAIL);
    }
  });

  it('existing behavior: no folio in the last message (e.g. the short answer itself) → null, the model answers', () => {
    expect(
      orderDetailFollowUpReply(
        s,
        'Son 3 × [PRUEBA] Alimento para Peces Tropicales 100 g, $267.00 en total.',
        'total',
      ),
    ).toBeNull();
  });

  it('existing behavior: several folios in the last message → null', () => {
    expect(
      orderDetailFollowUpReply(s, `${BO_DETAIL}\n${SALE_DETAIL}`, 'items'),
    ).toBeNull();
  });
});
