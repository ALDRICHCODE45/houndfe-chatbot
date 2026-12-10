import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import { applyCustomerStyle, detectCustomerStyle } from './customer-style';
import {
  PAY_IN_STORE_CONFIRM_ASK,
  asksTransferDetails,
  deliveryPayInStoreLead,
  deliveryPaymentLead,
  isOrderPayInStoreQuestion,
  isPayInStoreStatement,
  orderFulfilment,
  payInStoreInfoReply,
  pickupPaymentChoiceReply,
  referencedOrder,
  refersToOrderPayment,
  unknownFulfilmentPayInStoreReply,
} from './order-payment';

/**
 * natural-language T14 (S17, S18): which order a payment question is about
 * («y el otro», «ese de 2318», «el de las croquetas»), how that order is
 * received (pickup / delivery / unknown) and the payment copy that follows.
 */
const order = (
  over: Partial<OrderHistoryResponse> = {},
): OrderHistoryResponse => ({
  saleId: 's-4',
  folio: 'A-202612-000004',
  confirmedAt: '2026-12-09T17:00:00.000Z',
  channel: 'ONLINE',
  deliveryStatus: 'PENDING',
  paymentStatus: 'CREDIT',
  totalCents: 17800,
  paidCents: 0,
  debtCents: 17800,
  items: [
    {
      productId: 'p-4',
      variantId: null,
      productName: '[PRUEBA] Alimento para Peces Tropicales 100 g',
      variantName: null,
      quantity: 2,
      unitPriceCents: 8900,
    },
  ],
  payments: [],
  shippingAddress: { street: 'Av. Coyoacán 10', zipCode: '03100' },
  paymentState: 'PENDING',
  ...over,
});

const FISH = order();
const CROQUETAS = order({
  saleId: 's-3',
  folio: 'A-202612-000003',
  totalCents: 231800,
  debtCents: 231800,
  items: [
    {
      productId: 'p-3',
      variantId: null,
      productName:
        '[PRUEBA] Croquetas Naturales Sin Grano de Salmón y Camote para Perro',
      variantName: '10 kg',
      quantity: 1,
      unitPriceCents: 189900,
    },
    {
      productId: 'p-9',
      variantId: null,
      productName: '[PRUEBA] Arena aglutinante 5 kg',
      variantName: null,
      quantity: 1,
      unitPriceCents: 41900,
    },
  ],
  shippingAddress: null,
});
const ORDERS = [FISH, CROQUETAS];

/** S18 live: the owed list, then the transfer details of the $178 order. */
const OWED_LIST = [
  'Tiene 2 pedidos pendientes de pago:',
  '',
  '• A-202612-000004 · [PRUEBA] Alimento para Peces Tropicales 100 g: $178.00 por pagar.',
  '• A-202612-000003 · [PRUEBA] Croquetas Naturales Sin Grano de Salmón y Camote p…, entre otros: $2,318.00 por pagar.',
].join('\n');
const DETAILS_178 =
  'Su pedido *A-202612-000004* es con envío a domicilio, así que el pago es por transferencia ($178.00):\n\n*Pago por transferencia*\n*Banco:* BBVA';

describe('natural-language T14 (S18): the order a pay-in-store question refers to', () => {
  it.each([
    ['y el otro, ¿lo puedo pagar en la tienda?', [DETAILS_178, OWED_LIST]],
    ['y el otro?? se puede pagar en tienda', [DETAILS_178, OWED_LIST]],
    ['ese de 2318 lo pago allá?', [OWED_LIST]],
    ['el de $2,318 ¿lo puedo pagar en la sucursal?', [OWED_LIST]],
    ['el de las croquetas ¿se puede pagar en tienda?', [OWED_LIST]],
    ['y el de croquetas, lo pago al recogerlo?', [OWED_LIST]],
    ['el segundo lo puedo pagar en tienda?', [OWED_LIST]],
    ['¿el A-202612-000003 lo puedo pagar en tienda?', [OWED_LIST]],
  ] as const)('«%s» → A-202612-000003', (text, bot) => {
    expect(isOrderPayInStoreQuestion(text)).toBe(true);
    expect(referencedOrder(text, ORDERS, bot)?.folio).toBe('A-202612-000003');
  });

  it.each([
    ['y ese, ¿lo puedo pagar en tienda?', [DETAILS_178, OWED_LIST]],
    ['el de 178 lo pago allá?', [OWED_LIST]],
    ['el de los peces se puede pagar en tienda?', [OWED_LIST]],
    ['el primero lo pago en la tienda?', [OWED_LIST]],
  ] as const)('«%s» → A-202612-000004', (text, bot) => {
    expect(referencedOrder(text, ORDERS, bot)?.folio).toBe('A-202612-000004');
  });

  it.each([
    // «el otro» with only the list (two candidates): ambiguous.
    ['y el otro, ¿lo puedo pagar en la tienda?', [OWED_LIST]],
    // No order named in the last bot messages: nothing to resolve against.
    [
      'el de las croquetas ¿se puede pagar en tienda?',
      ['¡Hola! ¿En qué le ayudo?'],
    ],
    ['ese de 2318 lo pago allá?', []],
    // An amount no shown order has.
    ['el de 999 lo pago allá?', [OWED_LIST]],
    // No reference at all.
    ['¿puedo pagar en la tienda?', [OWED_LIST]],
  ] as const)('«%s» resolves to no order', (text, bot) => {
    expect(referencedOrder(text, ORDERS, bot)).toBeNull();
  });

  it.each([
    'prefiero pagar en tienda',
    '¿A qué hora abren?',
    '¿dónde queda la tienda?',
    'mejor por transferencia, ¿me pasas la cuenta?',
    'el de las croquetas, ¿qué productos trae?',
  ])('«%s» is not an order pay-in-store question with a reference', (text) => {
    expect(
      isOrderPayInStoreQuestion(text) &&
        referencedOrder(text, ORDERS, [OWED_LIST]) !== null,
    ).toBe(false);
  });

  it('a question is not a statement; «el otro lo pago en tienda» is', () => {
    expect(
      isPayInStoreStatement('y el otro, ¿lo puedo pagar en la tienda?'),
    ).toBe(false);
    expect(isPayInStoreStatement('ese de 2318 lo pago allá?')).toBe(false);
    expect(isPayInStoreStatement('el otro lo pago en tienda')).toBe(true);
  });
});

describe('natural-language T14 (S17/S18): how a placed order is received', () => {
  it('delivery: the order history carries its shipping address', () => {
    expect(orderFulfilment(FISH, null)).toBe('delivery');
  });
  it('pickup: the placed order of this chat was a store pickup', () => {
    expect(
      orderFulfilment(CROQUETAS, { saleId: 's-3', pickup: { held: false } }),
    ).toBe('pickup');
  });
  it('unknown: no address and not this chat’s pickup order (never guessed)', () => {
    expect(orderFulfilment(CROQUETAS, null)).toBe('unknown');
    expect(orderFulfilment(CROQUETAS, { saleId: 's-4', pickup: {} })).toBe(
      'unknown',
    );
    expect(orderFulfilment(CROQUETAS, { saleId: 's-3' })).toBe('unknown');
    expect(orderFulfilment(undefined, { saleId: 's-3' })).toBe('unknown');
  });
});

describe('natural-language T16 (S17/S18): the backend fulfillmentMode wins over inference', () => {
  it('PICKUP: an earlier order (not this chat’s) without an address is pickup', () => {
    expect(
      orderFulfilment({ ...CROQUETAS, fulfillmentMode: 'PICKUP' }, null),
    ).toBe('pickup');
  });
  it('PICKUP wins over a shipping address', () => {
    expect(orderFulfilment({ ...FISH, fulfillmentMode: 'PICKUP' }, null)).toBe(
      'pickup',
    );
  });
  it('DELIVERY + shippingAddress null is delivery (never pickup / unknown)', () => {
    expect(
      orderFulfilment({ ...CROQUETAS, fulfillmentMode: 'DELIVERY' }, null),
    ).toBe('delivery');
  });
  it('DELIVERY wins over this chat’s pickup record', () => {
    expect(
      orderFulfilment(
        { ...CROQUETAS, fulfillmentMode: 'DELIVERY' },
        { saleId: 's-3', pickup: { held: false } },
      ),
    ).toBe('delivery');
  });
  it('null or absent: today’s inference still holds', () => {
    expect(orderFulfilment({ ...FISH, fulfillmentMode: null }, null)).toBe(
      'delivery',
    );
    expect(
      orderFulfilment(
        { ...CROQUETAS, fulfillmentMode: null },
        { saleId: 's-3', pickup: {} },
      ),
    ).toBe('pickup');
    expect(orderFulfilment({ ...CROQUETAS, fulfillmentMode: null }, null)).toBe(
      'unknown',
    );
    expect(orderFulfilment(CROQUETAS, null)).toBe('unknown');
  });
});

describe('natural-language T16 (S18): pay in store for an earlier pickup order (informational)', () => {
  it('says yes without offering to set it (the hold path is this chat’s order only)', () => {
    expect(payInStoreInfoReply('A-202612-000003', 231800)).toBe(
      'Sí, puede pagarlo en la tienda al recogerlo. Su pedido *A-202612-000003* ($2,318.00) es para recoger en tienda; lo paga en caja cuando pase por él.',
    );
    expect(payInStoreInfoReply(null, 231800)).toBe(
      'Sí, puede pagarlo en la tienda al recogerlo. Su pedido ($2,318.00) es para recoger en tienda; lo paga en caja cuando pase por él.',
    );
  });
});

describe('natural-language T14: getStoreInfo guard and transfer asks', () => {
  it.each([
    'y el otro, ¿lo puedo pagar en la tienda?',
    'ese de 2318 lo pago allá?',
    '¿Cuánto tiempo me guardan el pedido si lo pago en tienda?',
    'el de las croquetas ¿se puede pagar en tienda?',
  ])('«%s» is about paying an order (no store block)', (text) => {
    expect(refersToOrderPayment(text)).toBe(true);
  });

  it.each([
    '¿A qué hora abren?',
    '¿dónde queda la tienda?',
    '¿Aceptan tarjeta en la tienda?',
    '¿A qué hora puedo pasar a pagar mi pedido?',
    '¿Hasta qué hora puedo pasar a recoger?',
    'ese de 2318 lo pago allá, ¿dónde están?',
  ])('«%s» may still get the store info', (text) => {
    expect(refersToOrderPayment(text)).toBe(false);
  });

  it.each([
    '¿me pasas la CLABE?',
    'mejor por transferencia',
    '¿a qué cuenta deposito?',
    'pásame los datos para pagar',
  ])('«%s» asks for the transfer details', (text) => {
    expect(asksTransferDetails(text)).toBe(true);
  });
  it.each(['¿cómo le pago?', '¿cómo pago mi pedido?', 'sí'])(
    '«%s» does not name the transfer',
    (text) => {
      expect(asksTransferDetails(text)).toBe(false);
    },
  );
});

describe('natural-language T14: payment copy (usted and tú)', () => {
  const tu = detectCustomerStyle(['oye, ¿me ayudas con mi pedido?'], null);
  const usted = detectCustomerStyle(['Buenas tardes, ¿me ayuda?'], null);

  it('S17 delivery lead names why transfer is the only method', () => {
    const lead = deliveryPaymentLead('A-202612-000004', 17800);
    expect(lead).toBe(
      'Su pedido *A-202612-000004* es con envío a domicilio, así que el pago es por transferencia ($178.00):',
    );
    expect(applyCustomerStyle(lead, usted)).toBe(lead);
    expect(applyCustomerStyle(lead, tu)).toBe(
      'Tu pedido *A-202612-000004* es con envío a domicilio, así que el pago es por transferencia ($178.00):',
    );
    expect(deliveryPaymentLead(null, 17800)).toBe(
      'Su pedido es con envío a domicilio, así que el pago es por transferencia ($178.00):',
    );
  });

  it('S17 pickup: the method question', () => {
    const text = pickupPaymentChoiceReply('V-000042', 64900);
    expect(text).toBe(
      'Su pedido *V-000042* ($649.00) es para recoger en tienda: puede pagarlo por transferencia o en la tienda al recogerlo. ¿Cómo desea pagar?',
    );
    expect(applyCustomerStyle(text, tu)).toBe(
      'Tu pedido *V-000042* ($649.00) es para recoger en tienda: puedes pagarlo por transferencia o en la tienda al recogerlo. ¿Cómo deseas pagar?',
    );
  });

  it('S18 pickup: the yes and the confirm question', () => {
    expect(PAY_IN_STORE_CONFIRM_ASK).toBe(
      'Sí, puede pagarlo en la tienda al recogerlo. ¿Quiere que se lo deje así?',
    );
    expect(applyCustomerStyle(PAY_IN_STORE_CONFIRM_ASK, tu)).toBe(
      'Sí, puedes pagarlo en la tienda al recogerlo. ¿Quieres que te lo deje así?',
    );
  });

  it('S18 delivery: «Ese pedido … se paga por transferencia»', () => {
    const lead = deliveryPayInStoreLead('A-202612-000003', 231800);
    expect(lead).toBe(
      'Ese pedido (*A-202612-000003*) es con envío a domicilio, así que se paga por transferencia ($2,318.00):',
    );
    expect(applyCustomerStyle(lead, tu)).toBe(lead);
  });

  it('S18 unknown: says so and asks which, never guesses', () => {
    const text = unknownFulfilmentPayInStoreReply('A-202612-000003', 231800);
    expect(text).toBe(
      'No alcanzo a ver si su pedido *A-202612-000003* ($2,318.00) es para recoger en tienda o con envío a domicilio. Si es para recoger, puede pagarlo en la tienda al recogerlo; si es con envío, se paga por transferencia. ¿Cuál es su caso?',
    );
    expect(applyCustomerStyle(text, tu)).toBe(
      'No alcanzo a ver si tu pedido *A-202612-000003* ($2,318.00) es para recoger en tienda o con envío a domicilio. Si es para recoger, puedes pagarlo en la tienda al recogerlo; si es con envío, se paga por transferencia. ¿Cuál es tu caso?',
    );
  });
});

describe('natural-language T17 (S20): «el otro» after a list of three owed orders', () => {
  // Live sim 2026-12-10: owed list A-…046, A-…043 (unpaid) and A-…047
  // (receipt in review); the payment of A-…046 was shown; «y el otro» is
  // the other order that can still be paid.
  const first = order({ saleId: 's-46', folio: 'A-202612-000046' });
  const second = order({ saleId: 's-43', folio: 'A-202612-000043' });
  const review = order({
    saleId: 's-47',
    folio: 'A-202612-000047',
    paymentState: 'RECEIPT_PENDING',
  });
  const list =
    'Tiene 3 pedidos pendientes de pago:\n\n• A-202612-000046 · Croquetas: $459.00 por pagar.\n• A-202612-000043 · Croquetas: $459.00 por pagar.\n• A-202612-000047 · Croquetas: $459.00; estamos revisando su comprobante.';
  const paid =
    'Su pedido *A-202612-000046* ($459.00) es para recoger en tienda: …';

  it('→ the other order that can still be paid', () => {
    expect(
      referencedOrder(
        'y el otro, ¿lo puedo pagar en la tienda?',
        [review, first, second],
        [paid, list],
      ),
    ).toBe(second);
  });

  it('two others that can both be paid stay ambiguous (null)', () => {
    const third = order({ saleId: 's-48', folio: 'A-202612-000048' });
    const four =
      'Tiene 3 pedidos pendientes de pago:\n\n• A-202612-000046 · x\n• A-202612-000043 · x\n• A-202612-000048 · x';
    expect(
      referencedOrder(
        'y el otro, ¿lo puedo pagar en la tienda?',
        [first, second, third],
        [paid, four],
      ),
    ).toBeNull();
  });
});
