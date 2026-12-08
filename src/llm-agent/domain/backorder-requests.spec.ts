import {
  backorderFolioIn,
  classifyBackorderRequest,
} from './backorder-requests';

describe('classifyBackorderRequest (restock backorder S8: cancel and status)', () => {
  describe('cancel with explicit backorder wording', () => {
    it.each([
      'cancela mi pedido por reposición',
      'Cancela lo que aparté',
      'ya no quiero lo que aparté',
      'quiero cancelar el pedido que agendé',
      'cancela el pedido BO-000012',
      'anula mi pedido apartado',
      'ya no quiero el pedido por reposición',
      'por favor cancela lo que me apartaron',
      '¿puedes cancelar lo que aparté?',
    ])('%s', (text) => {
      expect(classifyBackorderRequest(text)).toEqual({
        kind: 'cancel',
        explicit: true,
      });
    });
  });

  describe('cancel with generic wording (needs the caller to rule out other orders)', () => {
    it.each([
      'ya no quiero el pedido',
      'cancela mi pedido',
      'quiero cancelar mi pedido',
      'ya no quiero mi pedido',
    ])('%s', (text) => {
      expect(classifyBackorderRequest(text)).toEqual({
        kind: 'cancel',
        explicit: false,
      });
    });
  });

  describe('never a backorder cancel', () => {
    it.each([
      // Bare refusals belong to the confirmation gates.
      'cancela',
      'cancelar',
      'no',
      'ya no',
      // Cart removal and product talk.
      'quita las croquetas del carrito',
      'quita el pedido',
      'elimina el producto',
      'ya no quiero las croquetas',
      'ya no quiero ese producto',
      // Negated, a policy question, a previous order.
      'no quiero cancelar mi pedido',
      'no cancele mi pedido por reposición',
      '¿se puede cancelar mi pedido?',
      'cancela el pedido anterior',
      'cuánto cuesta cancelar',
      '',
    ])('%j', (text) => {
      expect(classifyBackorderRequest(text)).toBeNull();
    });

    // natural-language T4 (corpus finding): a question ABOUT cancelling an
    // explicit backorder asked the cancel confirmation; the model answers it.
    it.each([
      '¿si cancelo lo que aparté me cobran algo?',
      '¿Hasta cuándo puedo cancelar mi apartado sin problema?',
      '¿qué pasa si cancelo mi pedido por reposición?',
      '¿cuánto cuesta cancelar lo que aparté?',
      '¿si lo anulo me regresan algo? hablo de lo que encargué',
    ])('a policy question %j is not a cancel request', (text) => {
      expect(classifyBackorderRequest(text)).toBeNull();
    });

    it.each([
      // A request in question form, or a policy word without a question.
      ['¿me puede cancelar lo que aparté?', true],
      ['¿se puede anular lo que encargué?', true],
      ['si me hace el favor, cancele lo que aparté', true],
      [
        'cancela mi pedido por reposición, qué pasa si no llega no importa',
        true,
      ],
    ])('%j is still a cancel request', (text, explicit) => {
      expect(classifyBackorderRequest(text)).toEqual({
        kind: 'cancel',
        explicit,
      });
    });

    it('a negation before a comma does not poison the next clause', () => {
      expect(
        classifyBackorderRequest('no, cancela mi pedido por reposición'),
      ).toEqual({ kind: 'cancel', explicit: true });
    });

    it('non-text and over-long input are never a request', () => {
      expect(classifyBackorderRequest(undefined)).toBeNull();
      expect(classifyBackorderRequest(42)).toBeNull();
      expect(
        classifyBackorderRequest(
          `cancela mi pedido por reposición ${'x '.repeat(100)}`,
        ),
      ).toBeNull();
    });
  });

  describe('status with explicit backorder wording', () => {
    it.each([
      '¿cómo va mi pedido por reposición?',
      '¿ya llegó lo que aparté?',
      '¿cuándo llega lo que aparté?',
      'ya llegó lo que agendé',
      '¿en qué va el pedido BO-000012?',
      '¿cómo va lo que me apartaron?',
      'estatus de mi pedido por reposición',
      'ver mi pedido por reposición',
      'muéstrame lo que aparté',
    ])('%s', (text) => {
      expect(classifyBackorderRequest(text)).toEqual({
        kind: 'status',
        explicit: true,
      });
    });
  });

  describe('status with generic wording', () => {
    it.each([
      '¿cómo va mi pedido?',
      '¿ya llegó mi pedido?',
      '¿cuándo llega mi pedido?',
    ])('%s', (text) => {
      expect(classifyBackorderRequest(text)).toEqual({
        kind: 'status',
        explicit: false,
      });
    });
  });

  describe('never a backorder status', () => {
    it.each([
      'ya llegó',
      '¿ya llegaron las croquetas?',
      '¿cuándo llega el envío?',
      '¿cómo pago?',
      'quiero ver mi pedido',
      'ver mi pedido',
      'muéstrame mi carrito',
      'mi resumen',
      '¿cómo va el carrito?',
      'apártame otro por reposición',
    ])('%s', (text) => {
      expect(classifyBackorderRequest(text)).toBeNull();
    });
  });
});

/**
 * natural-language T1 S4(c): paraphrases of the status question that name the
 * apartado / reposición / encargo reach the backorder status (live L43:
 * «Hola que tal, quisiera saber el estado de mi pedido apartado.»).
 */
describe('S4c: explicit status paraphrases', () => {
  it.each([
    'Hola que tal, quisiera saber el estado de mi pedido apartado.',
    'hola que tal quisiera saber el estado de mi pedido apartado',
    'Buenas tardes, me gustaría saber de mi pedido apartado',
    '¿Cuál es el estado de lo que aparté?',
    'oye, ¿qué pasó con lo que encargué?',
    '¿para cuándo llega lo que encargué?',
    'Hola! ¿Sigue en pie mi apartado?',
    'quiero saber como va mi pedido de reposicion',
    'buen dia, ya llego mi pedido apartado?',
    'Disculpe, ¿me puede decir el estado de mi encargo?',
    'hola, cómo va lo que te encargué',
    'qe paso con mi pedido apartado',
  ])('%s', (text) => {
    expect(classifyBackorderRequest(text)).toEqual({
      kind: 'status',
      explicit: true,
    });
  });

  it.each([
    'hola que tal',
    'quiero apartar unas croquetas',
    'apártame otro por reposición',
    '¿cuánto cuesta apartar?',
    '¿qué es un pedido apartado?',
    'quiero saber el precio de las croquetas',
    '¿cuál es el estado de la república donde están?',
    'quiero encargar unas croquetas',
    '¿se puede apartar?',
    'quisiera saber si tienen arena para gato',
  ])('%j is not a backorder status', (text) => {
    expect(classifyBackorderRequest(text)).toBeNull();
  });

  it.each([
    '¿para cuándo llega mi pedido?',
    'Hola, quisiera saber el estado de mi pedido',
    '¿Qué pasó con mi pedido?',
    'buenas, cómo va mi pedido?',
    'ya llego mi pedido?',
    '¿Mi pedido sigue en pie?',
    'hola que tal, me gustaría saber de mi pedido',
    'cual es el estado de mi pedido',
  ])('generic %j stays generic (the caller rules out other orders)', (text) => {
    expect(classifyBackorderRequest(text)).toEqual({
      kind: 'status',
      explicit: false,
    });
  });
});

describe('backorderFolioIn', () => {
  it.each([
    ['cancela el BO-000012', 'BO-000012'],
    ['la bo 12', null],
    ['cancela bo000345 por favor', 'BO-000345'],
    ['el segundo', null],
  ])('%j → %j', (text, folio) => {
    expect(backorderFolioIn(text)).toBe(folio);
  });
});
