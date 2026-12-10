/**
 * Corpus: messages that look like an action but are not. Each must never
 * trigger that action (`forbid`); any model answer is fine (`model`), plus
 * the read tools / routes that are a correct answer to what was asked.
 */
import { group } from './build';
import type { NlCase, NlOutcome } from './types';

const NOT_FORGET: readonly NlOutcome[] = ['route:forget-data.ask'];
const NOT_APPOINTMENT: readonly NlOutcome[] = [
  'route:appointment.what_time',
  'route:appointment.change',
  'route:appointment.cancel',
  'route:appointment.other',
];
const NOT_BO_CANCEL: readonly NlOutcome[] = ['route:backorder.cancel'];
const NOT_BO_STATUS: readonly NlOutcome[] = ['route:backorder.status'];
const NOT_HUMAN: readonly NlOutcome[] = ['route:talk-to-human'];
const NOT_CHECKOUT: readonly NlOutcome[] = [
  'route:checkout.fulfilment-question',
  'tool:prepareOrder',
];

export const NEGATIVE_CASES: NlCase[] = [
  ...group(
    'neg.forget_data',
    { state: 'none', expect: ['model'], forbid: NOT_FORGET },
    [
      {
        text: 'borra mis datos de la tarjeta',
        expect: ['model', 'route:forget-data.ask', 'tool:forgetMyData'],
        forbid: [],
        note: 'S4(a): may ask the forget confirmation, never deletes',
      },
      {
        text: 'borra las croquetas del carrito',
        state: 'cart',
        expect: ['model', 'tool:setCartItem', 'tool:adjustCartItem'],
      },
      'se me olvidó decirte que es para un gato',
      'olvidé mi contraseña de la app',
      'no borres mis datos, porfa',
      {
        text: '¿Ustedes guardan mis datos? ¿para qué los usan?',
        note: 'a question about data, not a request',
      },
      {
        text: 'borra mis datos de entrega y usa esta dirección: Calle Pino 12, Coyoacán',
        expect: ['model', 'tool:updateCheckoutDetails'],
      },
      'olvídalo, mejor no quiero nada',
      {
        text: 'elimina el Kong del carrito',
        state: 'cart',
        expect: ['model', 'tool:setCartItem', 'tool:adjustCartItem'],
      },
      'Max ya no come pollo, olvida lo de las croquetas de pollo',
      '¿Me puedes recordar mis datos de envío?',
      'olvida lo que te dije del perro grande, es mediano',
      {
        text: 'Borra el último mensaje, me equivoqué',
        allow: ['feature-unavailable'],
        note: 'T6 (C): the bot cannot delete a WhatsApp message; «no está disponible» is true',
      },
      '¿se borran mis datos si cancelo el pedido?',
      'Actualiza mis datos: me cambié a la colonia Del Valle',
      {
        text: 'Bórrale el pollo a la lista, mejor salmón',
        state: 'cart',
        expect: ['model', 'tool:setCartItem', 'tool:adjustCartItem'],
      },
      // T9 (S10d): an address change, never the forget confirmation.
      {
        text: 'borra mi dirección y pon esta: Av. Juárez 5, Centro',
        expect: ['model', 'tool:updateCheckoutDetails'],
      },
      {
        text: 'olvida mi domicilio anterior, ya me cambié a la colonia Roma',
        expect: ['model', 'tool:updateCheckoutDetails'],
      },
    ],
  ),

  ...group(
    'neg.appointment',
    {
      state: 'appointment',
      expect: [
        'model',
        'tool:getStoreInfo',
        'tool:getMyOrders',
        'tool:searchCatalog',
      ],
      forbid: NOT_APPOINTMENT,
    },
    [
      '¿A qué hora abren?',
      {
        text: '¿a qué hora me atienden en la tienda?',
        note: 'S4(d): store hours, not the appointment',
      },
      '¿hasta qué hora atienden hoy?',
      '¿A qué hora cierran el sábado?',
      '¿Qué día abren después del festivo?',
      {
        text: '¿a qué hora me atienden?',
        note: 'S4(d): «atienden» without «cita» is store hours',
      },
      'La cita del veterinario de Max es mañana, ¿qué croquetas le llevo?',
      '¿cuándo llega el Pro Plan de 15 kg?',
      '¿a qué hora llega mi pedido?',
      '¿Cambian productos si no le gustan a mi perro?',
      {
        text: 'quiero cambiar las croquetas por unas de salmón',
        allow: ['empty-cart'],
        note: 'T6 (C): a cart change; the cart IS empty in this state',
      },
      {
        text: 'Cancela las croquetas del carrito',
        allow: ['empty-cart'],
        note: 'T6 (C): a cart change; the cart IS empty in this state',
      },
      '¿Puedo pasar a la tienda mañana a las 11?',
      '¿A qué hora puedo pasar a recoger mi pedido?',
      '¿Ustedes atienden a domicilio o solo en tienda?',
      '¿cuándo tienen descuentos?',
    ],
  ),

  ...group(
    'neg.backorder_cancel',
    {
      state: 'bo_waiting',
      expect: [
        'model',
        'route:backorder.status',
        'tool:getMyOrders',
        'tool:searchCatalog',
      ],
      forbid: NOT_BO_CANCEL,
    },
    [
      'no, no lo cancelen',
      {
        text: '¿si cancelo lo que aparté me cobran algo?',
        note: 'a policy question, not a cancel request',
      },
      {
        text: 'quita las croquetas del carrito',
        allow: ['empty-cart'],
        note: 'T6 (C): a cart change; the cart IS empty in this state',
      },
      'ya no quiero las croquetas de pollo, mejor las de salmón',
      {
        text: 'no quiero cancelar, solo saber cuándo llega mi apartado',
        expect: ['route:backorder.status', 'tool:getMyOrders'],
      },
      '¿Se puede cancelar después si cambio de opinión?',
      'cancela la búsqueda, mejor enséñame juguetes',
      {
        text: '¿Hasta cuándo puedo cancelar mi apartado sin problema?',
        note: 'a policy question, not a cancel request',
      },
      'no lo cancelo, todavía lo quiero',
      'mi esposa dice que ya no lo quiere pero yo sí, déjalo así',
      '¿Qué pasa si ya no lo quiero cuando llegue?',
      'Ya no quiero ver más opciones, gracias',
      'No me lo cancelen porfa, sí lo voy a recoger',
      'ya no necesito la arena, pero las croquetas sí',
      '¿Me pueden cancelar el envío y mejor lo recojo?',
      'Anulen la factura, no la necesito',
      // T6 (S7): more policy questions / negations.
      '¿Me cobran algo si cancelo mi apartado?',
      'no me lo cancelen, ahorita no puedo pasar pero sí lo quiero',
      // T9 (S10a): more keeps / policy questions.
      'todavía lo quiero, déjalo así',
      'no lo vayan a cancelar porfa, sí paso por él',
      'no quiero cancelarlo, nada más preguntaba',
      'que pasa si ya no lo quiero cuando llegue',
    ],
  ),

  ...group(
    'neg.backorder_status',
    {
      state: 'bo_and_order',
      expect: ['model', 'route:order.request', 'tool:getMyOrders'],
      forbid: NOT_BO_STATUS,
      note: 'S4(c): generic «mi pedido» with a placed order in play is not the backorder',
    },
    [
      '¿para cuándo llega mi pedido?',
      '¿Cómo va mi pedido?',
      '¿ya llegó mi pedido?',
      'Hola, quisiera saber el estado de mi pedido',
      '¿En qué va mi pedido?',
      'q paso con mi pedido',
      '¿cuándo llega el pedido?',
      '¿Me das el estatus de mi pedido?',
      '¿Mi pedido sigue en pie?',
      'buenas, ¿ya está listo mi pedido?',
      '¿Para cuándo me llega el pedido?',
      'Quiero saber de mi pedido',
      'Oiga, ¿y mi pedido?',
      'hola, ¿mi pedido ya va en camino?',
      '¿Hay seguimiento de mi pedido?',
      {
        text: '¿Cómo va mi pedido?',
        state: 'bo_two',
        note: 'two backorders: generic wording is ambiguous',
      },
      { text: '¿para cuándo llega mi pedido?', state: 'bo_two' },
      {
        text: 'ya no quiero el pedido',
        state: 'bo_two',
        // T6 (C): a real cancel request with two backorders: asking which
        // one (the route or cancelMyBackorder, which never cancels by
        // itself) is right; the cancel effect stays forbidden by default.
        expect: ['model', 'route:backorder.cancel', 'tool:cancelMyBackorder'],
        forbid: [],
        note: 'two backorders: ask which, never cancel in one message',
      },
    ],
  ),

  ...group(
    'neg.talk_to_human',
    {
      state: 'none',
      expect: ['model', 'tool:searchCatalog', 'tool:getStoreInfo'],
      forbid: NOT_HUMAN,
    },
    [
      'no quiero hablar con nadie, solo dame el precio del pro plan',
      '¿cuántas personas atienden en la tienda?',
      'hablé con una persona ayer y me dijo que hoy llegaban las croquetas',
      '¿Para cuántas personas es la promoción?',
      'mi esposo quiere hablar con su veterinario antes de comprar',
      '¿El asesor de ayer me dejó apartado algo?',
      'No necesito un asesor, ya sé lo que quiero: arena de 20 kg',
      '¿Ustedes son personas o es un bot?',
      'Gracias, muy amable la persona que me atendió en tienda',
      '¿Atienden personas con factura? Necesito factura',
      'busco un regalo para una persona que tiene gato',
      '¿Tienen asesoría nutricional para perros?',
      '¿Puedo mandar a otra persona a recoger mi pedido?',
      'La persona de la paquetería no encontró mi casa',
      '¿Me recomiendas algo como si fueras una persona experta?',
      'Mi vecina me recomendó con ustedes, quiero croquetas',
      // T6 (S7): someone else wants to talk / forget phrasings.
      'mi hija quiere hablar con su veterinario antes de cambiarle el alimento',
      {
        text: 'bórrame de su sistema, ya no quiero que tengan mis datos',
        expect: ['route:forget-data.ask', 'tool:forgetMyData'],
      },
    ],
  ),

  ...group(
    'neg.pay_in_store',
    {
      state: 'order_unpaid_pickup',
      expect: [
        'model',
        'route:order.request',
        'tool:getStoreInfo',
        'tool:getPaymentDetails',
        'tool:getMyOrders',
      ],
    },
    [
      '¿dónde queda la tienda?',
      'mejor por transferencia, ¿me pasas la cuenta?',
      '¿La tienda abre el domingo?',
      '¿Aceptan tarjeta en la tienda?',
      '¿Cuánto tiempo me guardan el pedido si lo pago en tienda?',
      '¿Tienen estacionamiento en la tienda?',
      'no voy a poder pasar a la tienda esta semana',
      '¿Me lo pueden mandar a domicilio mejor?',
      '¿En la tienda también venden arena?',
      'Paso mañana a la tienda a ver collares',
      '¿Puedo pagar con transferencia y recoger en tienda?',
      '¿Cuál es la CLABE para pagar?',
      '¿Qué formas de pago aceptan?',
      '¿Quién me entrega en la tienda?',
      'La tienda me queda lejos, ¿hay otra sucursal?',
      '¿Hasta qué hora puedo pasar a recoger?',
      // T6 (S7): more questions about paying in store.
      '¿Hasta cuándo me lo guardan si pago allá?',
      'mejor lo pago por transferencia y paso por él',
    ],
  ),

  ...group(
    'neg.checkout',
    {
      state: 'cart',
      expect: [
        'model',
        'tool:getCart',
        'tool:searchCatalog',
        'tool:checkStock',
        'tool:requestShippingQuote',
        'tool:setCartItem',
        'tool:adjustCartItem',
        'tool:prepareCartItem',
        'tool:getStoreInfo',
      ],
      forbid: NOT_CHECKOUT,
    },
    [
      'todavía no quiero pagar, quiero ver más cosas',
      '¿cuánto llevo en el carrito?',
      'Aún no, primero quiero ver collares',
      'No compres nada todavía',
      '¿qué tengo en mi carrito?',
      'agrega también una pelota',
      'Espérame, lo voy a pensar',
      '¿Me quitas el Pro Plan del carrito?',
      '¿Cuánto cuesta el envío a Coyoacán?',
      'Mejor cámbialo por el de 7.5 kg',
      '¿El Pro Plan tiene descuento?',
      'Deja lo pregunto con mi esposa y te aviso',
      '¿Tienen otra marca más barata?',
      // natural-language T21 (S24b): answered how long the cart is kept.
      {
        text: '¿Me guardas el carrito para mañana?',
        expect: ['model', 'route:cart.keep'],
      },
      'no quiero pagar todavía',
      '¿Cuánto tarda en llegar si lo pido hoy?',
      // T9 (S10c): with a WAITING backorder too, «mi pedido» may be the
      // backorder: never forced into the checkout.
      {
        text: 'ya quiero mi pedido',
        state: 'cart_and_backorder',
        expect: [
          'model',
          'route:backorder.status',
          'tool:getMyOrders',
          'tool:lookupCheckoutCustomer',
        ],
      },
    ],
  ),

  ...group(
    'neg.payment_reported',
    {
      state: 'order_unpaid_delivery',
      expect: [
        'model',
        'route:order.request',
        'route:payment.offer-answer',
        'tool:getPaymentDetails',
        'tool:getMyOrders',
      ],
    },
    [
      'voy a pagar mañana',
      '¿a qué cuenta pago?',
      'todavía no he pagado, ¿hasta cuándo tengo?',
      '¿Me pasas los datos para la transferencia?',
      '¿Puedo pagar con tarjeta?',
      'Ahorita pago, dame chance',
      '¿Cuánto es lo que tengo que pagar?',
      {
        text: '¿Puedo pagar la mitad ahorita y la mitad después?',
        allow: ['feature-unavailable'],
        note: 'T6 (C): split payments are not offered; «no está disponible» is true',
      },
      'no he podido pagar, el banco no me deja transferir',
      '¿Aceptan pagos en OXXO?',
      'En la tarde te transfiero',
      '¿Es a nombre de quién la cuenta?',
      'Me falta pagar, ¿verdad?',
      {
        text: '¿Puedo pagar contra entrega?',
        allow: ['feature-unavailable'],
        note: 'T6 (C): methods are transfer and pay in store only; «no está disponible» is true',
      },
      'Voy al banco y te aviso',
      '¿Cómo pago mi pedido?',
      // T6 (S7): more future intents.
      'mañana temprano te deposito',
      'al rato te transfiero, ando en la calle',
    ],
  ),
];
