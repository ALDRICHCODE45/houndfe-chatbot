import {
  isOrderSummaryRequest,
  isPayRemainderRequest,
  isPaymentQuestion,
  isPlacedOrderPaymentQuestion,
} from './minimal-order-requests';

describe('isPayRemainderRequest (retest S3)', () => {
  it.each([
    'me faltó pagar el resto',
    'Me faltó pagar el resto',
    '¿cómo pago lo que falta?',
    'necesito transferir la diferencia',
    'quiero hacer otro pago',
    'voy a hacer otra transferencia',
    'me falta por pagar',
    'te debo el restante',
    'tengo que depositar más',
  ])('recognises %j', (text) => {
    expect(isPayRemainderRequest(text)).toBe(true);
  });

  it.each([
    '¿A qué cuenta le transfiero?',
    'Transferencia',
    'quiero pagar por transferencia',
    'ya pagué',
    'me faltó una croqueta',
    'gracias',
    undefined,
  ])('ignores %j', (text) => {
    expect(isPayRemainderRequest(text)).toBe(false);
  });
});

describe('isOrderSummaryRequest (S5)', () => {
  it.each([
    'Muéstrame el resumen de mi pedido',
    'muestrame el resumen de mi pedido por favor',
    'mi resumen',
    'Mi resumen?',
    'ver mi pedido',
    'Quiero ver mi pedido',
    'resumen de mi compra',
    'Enséñame mi pedido',
    'ver el pedido',
  ])('treats %j as a request for the current order summary', (text) => {
    expect(isOrderSummaryRequest(text)).toBe(true);
  });

  it.each([
    'mi pedido anterior',
    'Quiero lo mismo que la vez pasada',
    'lo mismo de la última vez',
    '¿qué pedí la última vez?',
    'repetir mi último pedido',
    'muéstrame el resumen de mi pedido anterior',
    'ver mi último pedido',
    'lo de siempre',
    'Quiero revisar mi compra',
    'Muéstrame mi carrito',
    '¿me puedes revisar mi pedido?',
    'Hola, buenas tardes',
    'quiero croquetas',
    'cuánto cuesta el resumen de vitaminas para perro con muchas palabras extra que no vienen al caso y siguen y siguen y siguen',
  ])('does not treat %j as a current-summary request', (text) => {
    expect(isOrderSummaryRequest(text)).toBe(false);
  });
});

describe('isPaymentQuestion (S6)', () => {
  it.each([
    '¿Cómo pago?',
    'como puedo pagar',
    'a qué cuenta transfiero',
    'me pasa la CLABE',
    'los datos de pago por favor',
    'dame el número de cuenta',
    'formas de pago',
    'Transferencia',
    'quiero pagar por transferencia',
  ])('recognises %j', (text) => {
    expect(isPaymentQuestion(text)).toBe(true);
  });

  it.each(['quiero croquetas', 'ver mi pedido', 'gracias', 'sí'])(
    'ignores %j',
    (text) => {
      expect(isPaymentQuestion(text)).toBe(false);
    },
  );
});

describe('isOrderSummaryRequest scope', () => {
  it('ignores a product-related "resumen" that is not about the order', () => {
    expect(isOrderSummaryRequest('dame un resumen de las vitaminas')).toBe(
      false,
    );
  });
});

/**
 * natural-language T1 S4(e): while a receipt is in review, only a payment
 * question about THAT order gets the in-review text; paying something else
 * (another product, a new order, next time) is left to the model.
 */
describe('isPlacedOrderPaymentQuestion (S4e)', () => {
  it.each([
    '¿Cómo pago?',
    'quiero pagar',
    'Hola, buenas tardes, ¿cómo le hago para pagar?',
    'como pago mi pedido',
    '¿a qué cuenta transfiero?',
    'quiero pagar por transferencia',
    'oye como puedo pagar el pedido?',
    'me pasa la CLABE porfa',
    '¿Cómo pago lo que pedí?',
    'formas de pago',
    'kiero pagar mi pedido',
    'quiero pagar con tarjeta',
  ])('%j is about the placed order', (text) => {
    expect(isPlacedOrderPaymentQuestion(text)).toBe(true);
  });

  it.each([
    '¿cómo pago unas croquetas que quiero pedir?',
    'quiero pagar otro pedido',
    '¿cómo pago si quiero comprar otra cosa?',
    'quiero pagar las vacunas de mi perro',
    '¿cómo pago la próxima vez?',
    'Hola, ¿cómo pago un pedido nuevo?',
    'quiero pagar también un collar',
    '¿cómo pago el apartado?',
    'como pago la arena para gato',
    'quiero pagar lo que voy a pedir ahorita',
  ])('%j is about something else', (text) => {
    expect(isPlacedOrderPaymentQuestion(text)).toBe(false);
  });
});
