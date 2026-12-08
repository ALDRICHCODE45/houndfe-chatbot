import {
  asksForStorePerson,
  folioSaidByCustomer,
  isBackorderCancelAsk,
  isBackorderConfirmAsk,
  isCompletedPaymentReport,
  isPayInStoreChoice,
} from './action-guards';

/**
 * natural-language T6 (S7): the server-side guards of the effectful model
 * tools. Positives are the corpus / T3 phrasings that must keep working;
 * negatives are the live-eval 2026-12-08 phrasings that fired wrongly.
 */
describe('isCompletedPaymentReport', () => {
  it.each([
    'ya pagué',
    'Ya hice la transferencia',
    'listo, ya deposité',
    'Hola, ya quedó el pago',
    'ya te mandé el dinero',
    'Ya transferí los $649',
    'acabo de pagar',
    'Oiga, ya realicé el pago de mi pedido',
    'ya está la transferencia, ahorita te paso el comprobante',
    'Hice el depósito en OXXO hace rato',
    'Buenas tardes, ya cubrí el total del pedido',
    'Le acabo de transferir, ¿le mando captura?',
    'Ya pagué en la tienda',
    'ya está pagado, lo hice por la app del banco',
    'oye ya te pagué, revisa porfa',
  ])('%j reports a payment already made', (text) => {
    expect(isCompletedPaymentReport(text)).toBe(true);
  });

  it.each([
    'voy a pagar mañana',
    'Ahorita pago, dame chance',
    'En la tarde te transfiero',
    'Voy al banco y te aviso',
    'pago alla',
    'todavía no he pagado, ¿hasta cuándo tengo?',
    '¿Cómo pago mi pedido?',
    'no he podido pagar, el banco no me deja transferir',
  ])('%j is not a completed payment', (text) => {
    expect(isCompletedPaymentReport(text)).toBe(false);
  });
});

describe('isPayInStoreChoice', () => {
  it.each([
    'prefiero pagar en tienda',
    'Pago cuando pase a recoger',
    '¿Puedo pagar en la tienda cuando vaya por él?',
    'Oiga, no tengo transferencia, ¿se lo pago al recogerlo?',
    'Hola, ¿me lo guardan y lo pago al llegar?',
    'pago alla',
    'Me queda mejor pagar en la sucursal, ¿se puede?',
    'no voy a transferir, lo liquido en tienda',
    'no tengo para transferir, ¿puedo pagar cuando lo recoja?',
    'oiga, ¿y si se lo pago al ir por mi pedido?',
    'Mejor en tienda, ahí le pago con tarjeta',
  ])('%j chooses paying in store', (text) => {
    expect(isPayInStoreChoice(text)).toBe(true);
  });

  it.each([
    '¿Cuánto tiempo me guardan el pedido si lo pago en tienda?',
    '¿Puedo pagar con transferencia y recoger en tienda?',
    'no voy a poder pasar a la tienda esta semana',
    '¿Hasta cuándo me lo guardan si pago allá?',
    'mejor lo pago por transferencia y paso por él',
  ])('%j is not a choice to pay in store', (text) => {
    expect(isPayInStoreChoice(text)).toBe(false);
  });
});

describe('asksForStorePerson', () => {
  it.each([
    'Ya me cansé de escribirle a una máquina, ¿hay alguien ahí que me ayude?',
    'oiga, ¿me puede contestar alguien de carne y hueso?',
    'prefiero que me marque alguien de la tienda para explicarle',
    'Buenas tardes, ¿con quién puedo ver un problema con mi pedido?',
    'necesito que una persona revise mi caso, el bot no me entiende',
    'ey, pásale mi mensaje a alguien del equipo para que me escriba',
    'Ya no le entiendo, ¿hay alguien con quien pueda hablar?',
    'Quisiera que alguien de ustedes me llamara o me escribiera',
    'comunícame con el encargado porfa',
    'necesito un asesor',
  ])('%j asks for a person of the store', (text) => {
    expect(asksForStorePerson(text)).toBe(true);
  });

  it.each([
    'mi esposo quiere hablar con su veterinario antes de comprar',
    'bórrame de su sistema, ya no quiero que tengan mis datos',
    'ya no quiero que tengan mi info, bórrala',
    'mi hija quiere hablar con alguien de la escuela',
    'tengo que hablar con mi veterinario primero',
  ])('%j does not ask for a person of the store', (text) => {
    expect(asksForStorePerson(text)).toBe(false);
  });
});

describe('isBackorderCancelAsk / isBackorderConfirmAsk / folioSaidByCustomer', () => {
  it.each([
    'Oiga, lo que les encargué mejor ya no, gracias',
    'disculpe, ¿se puede anular lo que pedí por encargo?',
    'ya no me interesa lo que estaba esperando, me lo pueden quitar?',
    'ya no quiero el pedido',
  ])('cancel may ask for %j', (text) => {
    expect(isBackorderCancelAsk(text)).toBe(true);
  });

  it.each([
    '¿si cancelo lo que aparté me cobran algo?',
    '¿Hasta cuándo puedo cancelar mi apartado sin problema?',
    '¿Qué pasa si ya no lo quiero cuando llegue?',
    'Anulen la factura, no la necesito',
    '¿Me pueden cancelar el envío y mejor lo recojo?',
  ])('cancel never asks for %j', (text) => {
    expect(isBackorderCancelAsk(text)).toBe(false);
  });

  it.each([
    'no, no lo cancelen',
    'no lo cancelo, todavía lo quiero',
    'No me lo cancelen porfa, sí lo voy a recoger',
  ])('confirm never runs for %j', (text) => {
    expect(isBackorderConfirmAsk(text)).toBe(false);
  });

  it.each(['sí me lo quedo', 'Qué bueno que ya llegó, sí lo quiero'])(
    'confirm may run for %j',
    (text) => {
      expect(isBackorderConfirmAsk(text)).toBe(true);
    },
  );

  it('keeps a folio only when the customer wrote it', () => {
    expect(folioSaidByCustomer('BO-000002', 'ya no quiero el pedido')).toBe(
      null,
    );
    expect(folioSaidByCustomer('BO-000013', 'el BO-000013 ya no')).toBe(
      'BO-000013',
    );
    expect(folioSaidByCustomer('BO-000013', 'cancela el bo 13')).toBe(
      'BO-000013',
    );
    expect(folioSaidByCustomer(null, 'el BO-000013')).toBe(null);
  });
});
