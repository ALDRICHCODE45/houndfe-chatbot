import {
  asksForStorePerson,
  folioSaidByCustomer,
  isBackorderCancelAsk,
  isBackorderConfirmAsk,
  isCompletedPaymentReport,
  isForgetMyDataAsk,
  isForgetPetAsk,
  isPaymentStatusQuestion,
  isPayInStoreChoice,
  keepsBackorder,
  namesOnlyAnotherSpecies,
  paysInStoreInWords,
  picksTransferInstead,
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

/**
 * llm-cost-caching T3 (S3): a question about whether a payment already
 * arrived / was registered / is being reviewed is answered by reportPayment
 * from the real state (in review, paid, or the receipt request); refusing it
 * with «payment not made yet» led the model to deny a receipt in review
 * (live eval 2026-12-10, order.paid_question #2/#5/#12).
 */
describe('isPaymentStatusQuestion', () => {
  it.each([
    'Oiga, ¿ya les llegó mi pago?',
    'ya vieron mi comprobante?',
    '¿Cómo va la revisión de mi pago?',
    '¿Quedó registrado mi pago?',
    '¿Me confirman si ya recibieron el pago de mi pedido?',
    '¿Ya aparece mi pago?',
    'buenas, ya les cayó el depósito?',
    'ya se reflejó mi transferencia?',
  ])('%j asks the state of a payment', (text) => {
    expect(isPaymentStatusQuestion(text)).toBe(true);
  });

  it.each([
    'voy a pagar mañana',
    'En la tarde te transfiero',
    'mañana le confirmo el pago',
    '¿Cuál es la CLABE para pagar?',
    '¿Qué formas de pago aceptan?',
    '¿Puedo pagar con transferencia y recoger en tienda?',
    '¿cómo le pago el de 178?',
    '¿tengo algo pendiente de pagar?',
    '¿Le debo algo todavía?',
    'todavía no he pagado, ¿hasta cuándo tengo?',
  ])('%j is not a payment-state question', (text) => {
    expect(isPaymentStatusQuestion(text)).toBe(false);
  });
});

/**
 * llm-cost-caching T3 (S3): «mejor lo pago por transferencia y paso por él»
 * chooses the transfer: choosePayInStore refuses it (the model calls
 * getPaymentDetails) instead of asking again how to pay. A question about
 * the transfer keeps the policy answer.
 */
describe('picksTransferInstead', () => {
  it.each([
    'mejor lo pago por transferencia y paso por él',
    'lo pago con transferencia, ahorita le paso el comprobante',
    'prefiero pagarlo por transferencia',
  ])('%j picks the transfer', (text) => {
    expect(picksTransferInstead(text)).toBe(true);
  });

  it.each([
    '¿Puedo pagar con transferencia y recoger en tienda?',
    'prefiero pagar en tienda',
    '¿Hasta cuándo me lo guardan si pago allá?',
    'no voy a poder pasar a la tienda esta semana',
  ])('%j does not pick the transfer', (text) => {
    expect(picksTransferInstead(text)).toBe(false);
  });
});

/**
 * llm-cost-caching T3 (S3): «mi gata está esterilizada…» from a customer
 * whose known pets are two dogs names another pet: askWhichPet would ask
 * «¿Para quién es?» with the dogs' buttons (live eval 2026-12-10,
 * greeting_question #11).
 */
describe('namesOnlyAnotherSpecies', () => {
  const DOGS = ['perro', 'perro'];
  it.each([
    [
      'Buenas tardes, mi gata está esterilizada, ¿qué alimento tienen para ella?',
      DOGS,
    ],
    ['¿tienen arena para mi gatito?', DOGS],
    ['busco un collar para mi perro', ['gato', 'gato']],
  ])('%j names only a species none of the pets has', (text, species) => {
    expect(namesOnlyAnotherSpecies(text, species)).toBe(true);
  });

  it.each([
    ['busco un collar para mi perro', DOGS],
    ['busco croquetas', DOGS],
    ['croquetas para mi gata', ['perro', 'gato']],
    ['croquetas para mi gata', ['perro', undefined]],
    ['croquetas para mi perro y mi gata', DOGS],
  ])('%j does not (or the species are not all known)', (text, species) => {
    expect(namesOnlyAnotherSpecies(text, species)).toBe(false);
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

/**
 * natural-language T9 (S10): the live eval rerun after T6
 * (scripts/eval/out/nl-2026-12-08T23-27-14-848Z.md).
 */
describe('T9 (S10a): cancelMyBackorder never asks on a negation or a keep', () => {
  it.each([
    'no, no lo cancelen',
    'No me lo cancelen porfa, sí lo voy a recoger',
    'mi esposa dice que ya no lo quiere pero yo sí, déjalo así',
    'no me lo cancelen, ahorita no puedo pasar pero sí lo quiero',
    'no lo cancelo, todavía lo quiero',
    'déjalo así',
    'todavía lo quiero',
    'sí lo voy a recoger',
    'no quiero cancelarlo, nada más preguntaba',
    'no lo quiero cancelar',
    'no lo vayan a cancelar porfa',
  ])('%j keeps the backorder: no cancel question', (text) => {
    expect(keepsBackorder(text)).toBe(true);
    expect(isBackorderCancelAsk(text)).toBe(false);
  });

  it.each([
    '¿Qué pasa si ya no lo quiero cuando llegue?',
    'que pasa si ya no lo quiero cuando llegue',
    '¿y si ya no lo quiero me cobran?',
  ])('%j is a policy question: no cancel question', (text) => {
    expect(isBackorderCancelAsk(text)).toBe(false);
  });

  it.each([
    'Oiga, lo que les encargué mejor ya no, gracias',
    'ya no lo quiero',
    'no, ya no lo quiero, cancélalo',
    'No, cancélalo',
    'quítenme de la espera',
    'ya lo conseguí en otro lado, cancélenlo',
    'cancela mi pedido apartado',
    'mejor dejalo asi, ya no quiero esperar a que llegue',
  ])('existing behavior: %j still asks the cancel confirmation', (text) => {
    expect(keepsBackorder(text)).toBe(false);
    expect(isBackorderCancelAsk(text)).toBe(true);
  });
});

describe('T9 (S10d): forgetMyData is never the delivery data / address', () => {
  it.each([
    'borra mis datos de entrega y usa esta dirección: Calle Pino 12, Coyoacán',
    'borra mi dirección y pon esta: Av. Juárez 5, Centro',
    'elimina mis datos de envío, ahora es otra dirección',
    'olvida mi domicilio anterior, ya me cambié',
  ])('%j is an address change, not a forget request', (text) => {
    expect(isForgetMyDataAsk(text)).toBe(false);
  });

  // llm-cost-caching T3 (S3): live eval 2026-12-10, neg.backorder_cancel #16.
  it.each([
    'Anulen la factura, no la necesito',
    'Borra el último mensaje, me equivoqué',
    'borra el carrito',
  ])('%j names something that is not the customer data', (text) => {
    expect(isForgetMyDataAsk(text)).toBe(false);
  });

  it.each([
    'borra mis datos por favor',
    'bórrame de su sistema, ya no quiero que tengan mis datos',
    'borra mis datos de la tarjeta',
    'Borra todo lo que sepas de mí',
    'quiero darme de baja y que borren mis datos',
    'sáquenme de su base de datos',
  ])('existing behavior: %j still asks the forget confirmation', (text) => {
    expect(isForgetMyDataAsk(text)).toBe(true);
  });
});

describe('T9 (S10e): pay in store named in words (chooseStorePickup on a placed order)', () => {
  it.each([
    'Mejor en tienda, ahí le pago con tarjeta',
    'mejor lo pago en tienda',
    'Lo pago en efectivo cuando lo recoja',
    'mejor pago allá en la sucursal',
  ])('%j chooses paying in store', (text) => {
    expect(paysInStoreInWords(text)).toBe(true);
  });

  it.each([
    'mejor lo pago por transferencia y paso por él',
    '¿Cuánto tiempo me guardan el pedido si lo pago en tienda?',
    'no voy a poder pasar a la tienda esta semana',
    'mejor paso a recogerlo a la tienda',
    '¿Dónde queda la tienda?',
  ])('%j is not a pay-in-store choice', (text) => {
    expect(paysInStoreInWords(text)).toBe(false);
  });
});

describe('llm-cost-caching T4 (S3): forgetPet only on a request to forget a pet', () => {
  it.each([
    ['olvida a Bruno', 'Bruno'],
    ['Bruno ya no está, se murió', 'Bruno'],
    ['mi perrito Bruno falleció la semana pasada', 'Bruno'],
    ['ya no tengo a Luna, la regalé', 'Luna'],
    ['borra a Max de mis mascotas', 'Max'],
    ['mi gata ya no está con nosotros', 'Michi'],
    ['se nos murió el perro', 'Bruno'],
    ['ya no tengo perro', 'Bruno'],
    ['elimina a mi mascota Toby, se perdió', 'Toby'],
    ['Bruno murió', 'bruno'],
    ['mi perrita falleció ayer', 'Luna'],
    ['ya no tengo gato, olvídenlo', 'Michi'],
    ['Bruno ya no está', 'Bruno'],
    ['ya no tenemos a Bruno', 'Bruno'],
    ['mi perro se perdió', 'Bruno'],
    ['a Luna la dimos en adopción', 'Luna'],
    ['Bruno se fue al cielo', 'Bruno'],
    ['ya no está mi perrito, era un chihuahua de 10 años', 'Bruno'],
    ['ya no vive Bruno', 'Bruno'],
  ])('%j (name %j) asks to forget the pet', (text, name) => {
    expect(isForgetPetAsk(text, name)).toBe(true);
  });

  it.each([
    // Live eval 2026-12-10 backorder.cancel#6: forgetPet ran on this.
    ['hola, ya lo conseguí en otro lado, ya no me lo guarden', 'Bruno'],
    ['ya no lo quiero', 'Bruno'],
    ['cancela lo que aparté', 'Bruno'],
    ['ya no me guarden el pedido de Bruno', 'Bruno'],
    ['borra lo del carrito de mi perro', 'Bruno'],
    ['olvida el apartado, ya no lo necesito', 'Bruno'],
    ['ya no quiero las croquetas para Bruno, cancélalas', 'Bruno'],
    ['cancela mi pedido', 'Bruno'],
    ['olvídalo', 'Bruno'],
    ['Bruno ya comió', 'Bruno'],
    ['quiero croquetas para Bruno', 'Bruno'],
    ['borra mis datos', 'Bruno'],
    ['ya no me interesa la reserva', 'Luna'],
    ['', 'Bruno'],
    ['Bruno perdió peso', 'Bruno'],
    ['le quiero regalar algo a mi perro', 'Bruno'],
    ['Bruno ya no está enfermo', 'Bruno'],
    ['voy a sacar a pasear a Bruno', 'Bruno'],
    ['mi gato descansa mucho', 'Michi'],
    ['Bruno se muere de ganas de salir', 'Bruno'],
    ['ya no tengo tiempo para mi perro', 'Bruno'],
  ])('%j (name %j) is not a request to forget a pet', (text, name) => {
    expect(isForgetPetAsk(text, name)).toBe(false);
  });

  it('a non-string message never forgets', () => {
    expect(isForgetPetAsk(undefined, 'Bruno')).toBe(false);
  });
});
