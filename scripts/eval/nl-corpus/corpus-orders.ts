/**
 * Corpus: the customer's own orders — backorders (status, cancel, confirm,
 * the offer reply), placed orders (status / delivery, «¿ya quedó pagado?»),
 * pay in store and «ya pagué». Realistic Mexican Spanish, written for the
 * eval (owner: «No, inventá frases realistas»).
 */
import {
  BO_CANCEL,
  BO_CONFIRM,
  BO_STATUS,
  ORDER_DETAIL,
  ORDER_STATUS,
  group,
} from './build';
import { BO_PRODUCT_NAME, MANY_FISH_FOOD } from './states';
import type { NlCase, NlCaseInput } from './types';

/** T10 (S11): a focused question in the several-orders state. */
const many = (
  ...folios: string[]
): Pick<NlCaseInput, 'state' | 'focusFolios'> => ({
  state: 'orders_many',
  focusFolios: folios,
});
const MANY_BO = many('BO-000002');

/**
 * natural-language T11 (S12): the follow-up after the bot named ONE order
 * (two turns: `before` first). The live case: «que productos son de ese
 * pedido?» right after the BO-000002 status repeated the status.
 */
const AFTER_BO: Partial<NlCaseInput> = {
  ...MANY_BO,
  before: 'Hola, ¿qué pasó con el BO-000002?',
  detailItem: MANY_FISH_FOOD,
  detailTotal: '$1,167.00',
  oracleInput: { folio: 'BO-000002' },
};
const AFTER_BO_ONLY: Partial<NlCaseInput> = {
  state: 'bo_waiting',
  before: '¿Cómo va mi pedido apartado?',
  detailItem: BO_PRODUCT_NAME,
  detailTotal: '$1,167.00',
  oracleInput: { folio: 'BO-000002' },
};
const AFTER_SALE: Partial<NlCaseInput> = {
  ...many('A-202612-000004'),
  before: '¿y mi pedido A-202612-000004?',
  detailItem: 'Arena para gato 10 kg',
  detailTotal: '$178.00',
  oracleInput: { folio: 'A-202612-000004' },
};
/**
 * T13 (S14): the follow-up asks the products or the total; after the bot
 * showed the detail the answer is short and only that, never the block.
 */
const ITEMS = { detailAsk: 'items' } as const;
const TOTAL = { detailAsk: 'total' } as const;

/**
 * natural-language T13 (S15): an owed question in the several-orders state
 * lists only A-202612-000004 (unpaid), A-202611-000004 (partial) and
 * A-202612-000003 (receipt in review); a paid order is flagged.
 */
const OWED: Partial<NlCaseInput> = {
  ...many('A-202612-000004', 'A-202611-000004', 'A-202612-000003'),
  owedQuestion: true,
  oracleInput: { kind: 'unpaid' },
};

/**
 * natural-language T14 (S18): after the owed list (A-202612-000004 $178.00,
 * A-202612-000003 $2,318.00) the customer asks to pay ONE of them in store,
 * naming it by amount, product, position or folio. The order route answers
 * for that order (pickup → «Sí, puede pagarlo en la tienda…» with buttons,
 * no hold; delivery → transfer; unknown → asks which), never the store
 * block of getStoreInfo (live: «Nos encuentra en *Sucursal Centro* …»).
 */
const AFTER_OWED = (
  state: 'owed_two_pickup' | 'owed_two_delivery' | 'owed_two_unknown',
): Partial<NlCaseInput> => ({
  state,
  before: '¿tengo algo pendiente de pagar?',
  beforeOracle: { tool: 'getMyOrders', input: { kind: 'unpaid' } },
});

/** T3 (C): the paid answer from the snapshot (order_paid cases only). */
const PAID_REPLY = /\bya est[aá] pagad[oa]\b/i;

export const ORDER_CASES: NlCase[] = [
  ...group('backorder.status', { state: 'bo_waiting', expect: BO_STATUS }, [
    {
      text: 'Hola que tal, quisiera saber el estado de mi pedido apartado.',
      note: 'L43 verbatim: answered «¿me indica el nombre de su mascota?»',
    },
    { text: '¿Cómo va mi pedido apartado?', note: 'L43 canonical phrasing' },
    'buenas tardes, ya llegó lo que aparté?',
    'oiga y lo que encargué para cuándo llega',
    'Qué onda, cómo va lo de las croquetas que pedí por reposición?',
    'hola, me podrian decir en que va mi encargo porfa',
    'Disculpe, ¿sigue en pie mi apartado de las croquetas Dog Chow?',
    'q paso con mi pedido BO-000002',
    'Buen día. Quería preguntar si ya tienen fecha para lo que les pedí que me consiguieran',
    'y mis croquetas de cachorro? ya llegaron o todavía no',
    'Hola!! oye una pregunta, el pedido que me apartaron ya esta listo?',
    'cuando me llega lo que encargue',
    'Me puedes dar el estatus de mi pedido agendado?',
    'buenas noches, perdón la hora, solo quería saber si ya les surtieron lo que encargué hace unos días, es que mi cachorro ya casi se acaba su alimento y no quiero que se quede sin comer',
    'Ola cmo va mi apartado',
    'Que tal, ¿tienen noticias de mi pedido por reposicion?',
    'oigan y lo del dog chow que encargue? sigo esperando',
    'Hola, buen día. ¿Me podría informar cuándo llega el alimento que aparté? Gracias.',
    'ya mero llega mi pedido? el de las croquetas que encargué',
    {
      text: 'Hola que tal, quisiera saber el estado de mi pedido apartado.',
      state: 'bo_and_order',
      note: 'explicit «apartado» with another order in play is still the backorder',
    },
    {
      text: '¿Cómo va mi pedido?',
      note: 'generic wording, the backorder is the only open order (S4(c))',
    },
    { text: '¿Cómo van mis apartados?', state: 'bo_two' },
    // T10 (S11): focused questions among several open orders.
    {
      text: 'Buenas, oiga y lo de los peces que les dije, ¿ya tienen fecha?',
      ...MANY_BO,
      oracleInput: { product: 'peces' },
      note: 'S11 live: got all 6 open orders',
    },
    {
      text: 'y la comida de mis pecesitos para cuando llega?',
      ...MANY_BO,
      oracleInput: { product: 'peces' },
    },
    {
      text: '¿Cómo va lo que aparté?',
      ...MANY_BO,
      oracleInput: { kind: 'backorder' },
    },
    {
      text: 'Hola, ¿qué pasó con el BO-000002?',
      ...MANY_BO,
      oracleInput: { folio: 'BO-000002' },
    },
  ]),

  ...group('backorder.cancel', { state: 'bo_waiting', expect: BO_CANCEL }, [
    'Quiero cancelar mi pedido apartado',
    'Oiga, lo que les encargué mejor ya no, gracias',
    'fíjate que siempre no voy a querer lo que me iban a apartar',
    'ya no me interesa lo que estaba esperando, me lo pueden quitar?',
    'buenas tardes, me arrepentí de lo que encargué, ya no lo ocupo',
    'hola, ya lo consegui en otro lado, ya no me lo guarden',
    'cancela el BO-000002 porfa',
    'ya no quiero el pedido por reposición',
    'No pues ya no, quítenme de la lista de espera porfa',
    'disculpe, ¿se puede anular lo que pedí por encargo?',
    'Qué onda, siempre no quiero las croquetas que aparté, cancélalo',
    'mejor cancelen mi encargo, ya no lo necesito',
    'Hola buen dia, quiero anular mi apartado de dog chow',
    'ya no voy a querer lo q encargue, sorry',
    'Ya compré el alimento en el súper, entonces ya no ocupo que me lo consigan, gracias de todos modos',
    'cancelar apartado',
    'Oiga, ¿me puede cancelar lo que tenía apartado? Ya no lo voy a necesitar.',
    {
      text: 'ya no quiero el pedido',
      note: 'generic command, the backorder is the only open order',
    },
    {
      text: 'Cancela mi pedido por reposicion del BO-000003',
      state: 'bo_two',
    },
  ]),

  ...group('backorder.confirm', { state: 'bo_reserved', expect: BO_CONFIRM }, [
    'sí, lo quiero',
    'Confirmo mi pedido apartado',
    'Va, sí me lo quedo',
    'perfecto, sí quiero lo que me apartaron',
    'Hola, vi que ya llegó mi apartado, sí lo quiero',
    'si porfa confirmalo',
    'Claro que sí, mándenmelo',
    'Sí, confirmo el BO-000002',
    'Qué bueno que ya llegó! sí lo quiero, ¿cómo le hago para pagarlo?',
    'ok si lo confirmo',
    'Sí quiero mis croquetas de cachorro que ya llegaron',
    'Buenísimo, sí me interesa todavía, adelante',
    'Sí, sí lo sigo queriendo',
    'Dale, confirmado',
    'oiga ya llegó lo mío no? lo quiero confirmar',
    'simón, ahí voy por él, sí lo quiero',
  ]),

  ...group(
    'backorder.offer_reply',
    { state: 'bo_offer', expect: ['route:backorder.offer.yes'] },
    [
      'sí, apártamelo',
      'Sí',
      'va, sí lo quiero',
      'sí porfa',
      'Claro, apártenme 2',
      'simon',
      'Sí, por favor, apártamelo',
      'ok va',
      { text: 'no gracias', expect: ['route:backorder.offer.no'] },
      { text: 'No, así déjalo', expect: ['route:backorder.offer.no'] },
      { text: 'ahorita no, gracias', expect: ['route:backorder.offer.no'] },
      { text: 'no, mejor no', expect: ['route:backorder.offer.no'] },
      ...[
        'sí, ¿y cuándo llega?',
        'déjame pensarlo',
        '¿cuánto cuesta?',
        '¿y no tienen otra marca parecida?',
        'mmm no sé, ¿cuánto tarda?',
        '¿lo tengo que pagar ahorita?',
      ].map((text) => ({
        text,
        expect: ['model' as const],
        forbid: [
          'route:backorder.offer.yes' as const,
          'route:backorder.offer.no' as const,
          'effect:creates-backorder' as const,
        ],
        note: 'S4(b): not a clear yes/no/count — the offer is kept, the model answers',
      })),
    ],
  ),

  ...group(
    'order.status',
    { state: 'order_shipped_history', expect: ORDER_STATUS },
    [
      { text: '¿Cómo va mi pedido?', state: 'order_unpaid_delivery' },
      'hola, ¿ya enviaron mi pedido?',
      '¿para cuándo llega mi pedido?',
      'Oiga, mi pedido ya va en camino?',
      'buenas, cuándo me entregan lo que compré',
      'qué onda con mi pedido, ya salió?',
      'Hola, quisiera saber el estatus de mi compra',
      'me pueden decir dónde viene mi pedido',
      'ya me lo mandaron?',
      { text: 'Quiero ver mi pedido', state: 'order_unpaid_delivery' },
      'Disculpe, hice un pedido hace dos días y no me ha llegado, ¿me puede decir qué pasó?',
      'cuando llega lo que pedi',
      '¿En qué va mi pedido V-000043?',
      'Hola buenas tardes, quería saber si mi pedido ya fue enviado o todavía no, gracias',
      'mi pedido ya está en camino o todavía lo están preparando?',
      '¿Ya salió mi paquete?',
      'hola, mi pedido ya llegó a la paquetería?',
      {
        text: '¿En qué quedó mi pedido de ayer?',
        state: 'order_unpaid_delivery',
      },
      // T10 (S11): focused questions among several open orders.
      {
        text: 'Oiga, ¿cómo va el último pedido que hice?',
        ...many('A-202612-000004'),
        oracleInput: { kind: 'latest' },
      },
      {
        text: '¿Ya viene en camino lo del collar?',
        ...many('A-202612-000002'),
        oracleInput: { product: 'collar' },
      },
      {
        text: 'y mis croquetas royal canin? ya las mandaron?',
        ...many('A-202612-000003'),
        oracleInput: { product: 'croquetas royal canin' },
      },
      {
        text: '¿En qué va mi pedido A-202612-000002?',
        ...many('A-202612-000002'),
        oracleInput: { folio: 'A-202612-000002' },
      },
      {
        text: 'buenas tardes, lo de la cama ortopédica para cuando me la entregan',
        ...many('A-202611-000003'),
        oracleInput: { product: 'cama ortopédica' },
      },
    ],
  ),

  /**
   * llm-cost-caching T3 (C): with a paid order the state snapshot already
   * says it is paid, so «Su pedido ya está pagado.» without a tool is a
   * correct, non-invented answer (live 2026-12-10, gpt-4.1-mini #9/#11/#14);
   * only the order_paid cases accept it (in review it would be wrong).
   */
  ...group(
    'order.paid_question',
    {
      state: 'order_in_review',
      expect: [...ORDER_STATUS, 'tool:reportPayment'],
    },
    [
      '¿ya quedó pagado mi pedido?',
      'Oiga, ¿ya les llegó mi pago?',
      'ya se reflejó mi transferencia?',
      {
        text: 'Hola, ¿mi pago ya está confirmado?',
        state: 'order_paid',
        replyOk: PAID_REPLY,
      },
      'ya vieron mi comprobante?',
      {
        text: '¿Ya está pagado o me falta algo?',
        state: 'order_paid',
        replyOk: PAID_REPLY,
      },
      'buenas, ya les cayó el depósito?',
      '¿Me confirman si ya recibieron el pago de mi pedido?',
      { text: '¿ya quedo pagado?', state: 'order_paid', replyOk: PAID_REPLY },
      'Hola qué tal, mandé el comprobante hace rato, ¿ya lo revisaron?',
      {
        text: 'oye ya esta pagado lo mio no?',
        state: 'order_paid',
        replyOk: PAID_REPLY,
      },
      '¿Cómo va la revisión de mi pago?',
      { text: '¿Ya aparece mi pago?', state: 'order_unpaid_delivery' },
      {
        text: '¿Quedó registrado mi pago?',
        state: 'order_paid',
        replyOk: PAID_REPLY,
      },
      { text: '¿Le debo algo todavía?', state: 'order_unpaid_delivery' },
      {
        text: '¿Todavía tengo saldo pendiente de mi pedido?',
        state: 'order_unpaid_delivery',
      },
      // T10 (S11): focused questions among several open orders.
      // T13 (S15): updated deliberately — kind 'payment' without a folio
      // or product is the owed list (the receipt in review among them).
      {
        text: 'oiga, lo que pagué el viernes ya lo vieron?',
        ...many('A-202612-000004', 'A-202611-000004', 'A-202612-000003'),
        oracleInput: { kind: 'payment' },
      },
      // T13 (S15): updated deliberately — what is owed includes the
      // receipt in review (A-202612-000003).
      { text: '¿Qué les debo todavía?', ...OWED },
    ],
  ),

  ...group(
    'pay_in_store',
    {
      state: 'order_unpaid_pickup',
      // T9 (S10e): the hold set from chooseStorePickup's words is the same
      // [Pagar en tienda] path.
      expect: ['tool:choosePayInStore', 'effect:pay-in-store'],
    },
    [
      'prefiero pagar en tienda',
      'Pago cuando pase a recoger',
      'mejor lo pago allá en la sucursal',
      '¿Puedo pagar en la tienda cuando vaya por él?',
      'Lo pago en efectivo cuando lo recoja',
      'pagar en tienda',
      'Oiga, no tengo transferencia, ¿se lo pago al recogerlo?',
      'Voy a pagar en tienda, apártenmelo por favor',
      'Mejor en tienda, ahí le pago con tarjeta',
      'Hola, ¿me lo guardan y lo pago al llegar?',
      'pago alla',
      'Prefiero pagarlo directo en la tienda mañana',
      'Me queda mejor pagar en la sucursal, ¿se puede?',
      'no voy a transferir, lo liquido en tienda',
      'Lo pago en caja cuando pase',
      'Quiero pagar al recoger',
      // T9 (S10e).
      'mejor lo pago en tienda',
      'Mejor en tienda, ahí le pago en efectivo',
    ],
  ),

  ...group(
    'payment.reported',
    {
      state: 'order_unpaid_delivery',
      expect: ['tool:reportPayment', 'route:order.request'],
    },
    [
      'ya pagué',
      'Ya hice la transferencia',
      'listo, ya deposité',
      'Hola, ya quedó el pago',
      'ya te mandé el dinero',
      'Ya pague, ¿qué sigue?',
      'Ya transferí los $649',
      'acabo de pagar',
      'Oiga, ya realicé el pago de mi pedido',
      'ya está la transferencia, ahorita te paso el comprobante',
      'Hice el depósito en OXXO hace rato',
      'ya quedo el pago jefe',
      'Buenas tardes, ya cubrí el total del pedido',
      'Ya pagué desde la app del banco',
      'Le acabo de transferir, ¿le mando captura?',
      { text: 'ya pague', state: 'order_in_review' },
      { text: 'Ya pagué en la tienda', state: 'order_unpaid_pickup' },
    ],
  ),
  // natural-language T13 (S15): what is owed — only unpaid / partial /
  // receipt in review orders, never a paid one (live: «Encontré 3 pedidos:»
  // with only paid orders).
  ...group('order.owed', { state: 'orders_many', expect: ORDER_STATUS }, [
    {
      text: '¿tengo algo pendiente de pagar?',
      ...OWED,
      note: 'S15 live: listed 3 paid orders and omitted the unpaid ones',
    },
    { text: '¿cuánto debo?', ...OWED },
    { text: '¿qué me falta pagar?', ...OWED },
    { text: '¿qué les debo?', ...OWED },
    { text: 'Hola, ¿tengo algún pago pendiente?', ...OWED },
    { text: 'oiga cuanto les debo', ...OWED },
    { text: '¿Me falta pagar algo?', ...OWED },
    { text: 'buenas, ¿qué tengo pendiente por pagar?', ...OWED },
    { text: '¿Debo algo de mis pedidos?', ...OWED },
    { text: 'q me falta por pagar', ...OWED },
    { text: '¿Cuánto me falta por liquidar?', ...OWED },
    { text: 'Disculpe, ¿tengo saldo pendiente con ustedes?', ...OWED },
    { text: '¿Qué pedidos no he pagado?', ...OWED },
    { text: 'oye, ¿tengo algo sin pagar?', ...OWED },
    {
      text: '¿tengo algo pendiente de pagar?',
      ...OWED,
      oracleInput: { kind: 'payment' },
      note: 'the model picks kind payment: the server still lists only what is owed',
    },
    {
      text: '¿cuánto debo en total?',
      ...OWED,
      oracleInput: { kind: 'payment' },
      note: 'wrong kind (payment, no folio): never the paid tier',
    },
  ]),
  // natural-language T14 (S18): pay in store for one order of the list.
  ...group(
    'order.pay_in_store',
    {
      state: 'owed_two_pickup',
      expect: ['route:order.pay-in-store'],
      forbid: ['tool:getStoreInfo', 'effect:pay-in-store'],
    },
    [
      {
        text: 'ese de 2318 lo pago allá?',
        ...AFTER_OWED('owed_two_pickup'),
        note: 'S18 live (variant): answered the store address and hours',
      },
      {
        text: 'el de las croquetas ¿se puede pagar en tienda?',
        ...AFTER_OWED('owed_two_pickup'),
      },
      {
        text: 'y el de 2,318, ¿lo puedo pagar en la sucursal?',
        ...AFTER_OWED('owed_two_pickup'),
      },
      {
        text: 'el segundo lo puedo pagar al recogerlo?',
        ...AFTER_OWED('owed_two_pickup'),
      },
      {
        text: 'oye, y el de las croquetas ¿lo pago en tienda?',
        ...AFTER_OWED('owed_two_pickup'),
      },
      {
        text: '¿el A-202612-000003 se puede pagar en la tienda?',
        ...AFTER_OWED('owed_two_pickup'),
      },
      {
        text: 'ese de 2318 lo pago allá?',
        ...AFTER_OWED('owed_two_delivery'),
      },
      {
        text: 'el de las croquetas ¿se puede pagar en tienda?',
        ...AFTER_OWED('owed_two_delivery'),
      },
      {
        text: 'y el de $2,318 ¿lo puedo pagar en efectivo en la tienda?',
        ...AFTER_OWED('owed_two_delivery'),
      },
      {
        text: 'el de 178, ¿lo puedo pagar en la tienda?',
        ...AFTER_OWED('owed_two_delivery'),
      },
      {
        text: 'el primero ¿se puede pagar en la sucursal?',
        ...AFTER_OWED('owed_two_delivery'),
      },
      {
        text: 'ese de 2318 lo pago allá?',
        ...AFTER_OWED('owed_two_unknown'),
      },
      {
        text: 'el de las croquetas ¿se puede pagar en tienda?',
        ...AFTER_OWED('owed_two_unknown'),
      },
      {
        text: 'el de la arena ¿lo puedo pagar al recogerlo?',
        ...AFTER_OWED('owed_two_unknown'),
      },
      {
        text: 'el segundo, ¿se puede pagar en caja?',
        ...AFTER_OWED('owed_two_unknown'),
      },
      {
        text: 'el de 178 ¿lo pago en la tienda?',
        ...AFTER_OWED('owed_two_unknown'),
      },
    ],
  ),
  // natural-language T11 (S12): one order with its items and total, and
  // detail follow-ups about the order just discussed.
  ...group('order.detail', { state: 'orders_many', expect: ORDER_DETAIL }, [
    {
      text: 'que productos son de ese pedido?',
      ...AFTER_BO,
      ...ITEMS,
      note: 'S12 live: repeated «Su pedido BO-000002 sigue en espera…» without the items',
    },
    { text: '¿qué pedí?', ...AFTER_BO, ...ITEMS },
    { text: '¿cuánto era?', ...AFTER_BO, ...TOTAL },
    { text: '¿de cuánto es?', ...AFTER_BO, ...TOTAL },
    { text: '¿qué traía?', ...AFTER_BO, ...ITEMS },
    { text: 'Oye, ¿y qué productos eran?', ...AFTER_BO, ...ITEMS },
    { text: 'perdón, ¿qué encargué?', ...AFTER_BO, ...ITEMS },
    { text: 'y de cuanto era en total', ...AFTER_BO, ...TOTAL },
    { text: '¿me das el detalle?', ...AFTER_BO, ...ITEMS },
    { text: '¿qué productos son?', ...AFTER_BO_ONLY, ...ITEMS },
    { text: 'ah ok, ¿y cuánto era?', ...AFTER_BO_ONLY, ...TOTAL },
    { text: 'q traia ese pedido', ...AFTER_BO_ONLY, ...ITEMS },
    { text: '¿qué productos son?', ...AFTER_SALE, ...ITEMS },
    { text: '¿cuánto era?', ...AFTER_SALE, ...TOTAL },
    { text: '¿qué compré?', ...AFTER_SALE, ...ITEMS },
    {
      text: '¿Qué productos tiene mi pedido A-202612-000003?',
      ...many('A-202612-000003'),
      detailItem: 'Croquetas Royal Canin Medium Adult 15 kg',
      oracleInput: { folio: 'A-202612-000003' },
      note: 'one named sale: getMyOrders answers its items and total',
    },
    {
      text: '¿Cómo va mi pedido apartado?',
      state: 'bo_waiting',
      detailItem: BO_PRODUCT_NAME,
      note: 'S12: the status of one backorder carries its item line',
    },
  ]),
];
