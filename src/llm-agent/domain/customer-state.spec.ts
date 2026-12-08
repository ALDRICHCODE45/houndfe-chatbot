import type { BackorderBot } from '../../backorders/domain/backorder';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import { backorderStatusReply } from './backorder-copy';
import {
  CUSTOMER_STATE_RULE,
  MY_ORDERS_FAILED_REPLY,
  MY_ORDERS_NONE_REPLY,
  customerStateContext,
  isOpenOrder,
  myOrdersReply,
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
  it('one WAITING backorder: the exact deterministic status copy', () => {
    const reply = myOrdersReply(state({ backorders: [backorder()] }));
    expect(reply).toBe(backorderStatusReply(backorder(), NOW));
    expect(reply).toBe(
      'Su pedido BO-000002 sigue en espera; llega aprox. el 11 de diciembre. Le aviso en cuanto llegue.',
    );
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
      'Tu pedido BO-000002 sigue en espera; llega aprox. el 11 de diciembre. Te aviso en cuanto llegue.',
    );
  });

  it('a placed order states folio, total, payment and delivery', () => {
    expect(myOrdersReply(state({ orders: [order()] }))).toBe(
      'Su pedido V-000123 ($267.00): pendiente de pago; pendiente de entrega.',
    );
    expect(
      myOrdersReply(
        state({
          orders: [order({ paymentState: 'PAID', deliveryStatus: 'SHIPPED' })],
        }),
      ),
    ).toBe('Su pedido V-000123 ($267.00): ya está pagado; va en camino.');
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
      'Su pedido V-000123 ($267.00): tiene un pago parcial; faltan $67.00.',
    );
    expect(
      myOrdersReply(
        state({ orders: [order({ paymentState: 'RECEIPT_PENDING' })] }),
      ),
    ).toBe(
      'Su pedido V-000123 ($267.00): estamos revisando su comprobante; pendiente de entrega.',
    );
  });

  it('backorder, placed order and restock request together, one line each', () => {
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
        'Su pedido BO-000002 sigue en espera; llega aprox. el 11 de diciembre. Le aviso en cuanto llegue.',
        'Su pedido V-000123 ($267.00): pendiente de pago; pendiente de entrega.',
        'Su consulta de reposición de Arena para gato 10 kg sigue abierta; le aviso en cuanto el equipo responda.',
      ].join('\n'),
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
    ).toBe(
      'Su pedido BO-000002 sigue en espera; llega aprox. el 11 de diciembre. Le aviso en cuanto llegue.\nNo pude consultar todos sus pedidos por ahora.',
    );
  });
});

describe('CUSTOMER_STATE_RULE (prompt)', () => {
  it('sends order questions to getMyOrders, forbids invented status and unrelated data', () => {
    expect(CUSTOMER_STATE_RULE).toContain('getMyOrders');
    expect(CUSTOMER_STATE_RULE).toContain('apartados');
    expect(CUSTOMER_STATE_RULE).toContain('pagos');
    expect(CUSTOMER_STATE_RULE).toContain('entregas');
    expect(CUSTOMER_STATE_RULE).toContain('nunca inventes');
    expect(CUSTOMER_STATE_RULE).toContain('mascota');
    expect(CUSTOMER_STATE_RULE).toContain('ofrece ayuda');
  });
});
