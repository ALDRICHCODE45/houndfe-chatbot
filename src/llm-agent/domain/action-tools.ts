import { bold } from './whatsapp-format';

/**
 * natural-language T3 (S1, S3): the prompt rules of the model's action
 * tools. Each rule is sent only with its tool (a tool exists only when its
 * server service is wired); `ACTION_TOOLS_RULE` goes with any of them.
 */
export const ACTION_TOOLS_RULE =
  '\n\nAcciones del cliente: entienda la intención con cualquier redacción ' +
  '(con saludo, sin acentos, indirecta o mezclada con otra pregunta) y use la ' +
  'herramienta de la acción. Una acción por turno. Nunca diga que una acción ' +
  'ya se hizo (cancelado, confirmado, apartado, cambiado, pagado, que una ' +
  'persona le escribirá) sin el resultado de la herramienta: la aplicación ' +
  'le responde el resultado al cliente. Si la herramienta no puede, dígalo ' +
  'sin inventar.';

export const CANCEL_BACKORDER_RULE =
  ' cancelMyBackorder: si ya no quiere un pedido apartado o por reposición ' +
  '(«ya no lo quiero», «quítenme de la espera», «ya lo conseguí»); folio solo ' +
  'si lo dijo. La aplicación le pide confirmar antes de cancelar; nunca lo dé ' +
  'por cancelado. No la use para una pregunta sobre cancelar («¿si cancelo me ' +
  'cobran algo?», «¿hasta cuándo puedo cancelar?»): respóndala; ni para otra ' +
  'cosa (factura, envío, carrito).';

export const CONFIRM_BACKORDER_RULE =
  ' confirmMyBackorder: si dice que sí quiere su pedido apartado que ya llegó ' +
  '(«me lo quedo», «sí lo sigo queriendo»); folio solo si lo dijo. La ' +
  'aplicación lo agrega a su carrito y sigue con la compra. Solo si ya llegó ' +
  '(apartado para él); nunca por «no lo cancelen» (sigue esperando).';

export const TALK_TO_HUMAN_RULE =
  ' talkToHuman: si pide que le atienda, le llame o le escriba una persona ' +
  'del equipo, o ya no quiere seguir con el bot. No si otra persona quiere ' +
  'hablar con alguien («mi esposo quiere hablar con su veterinario») ni para ' +
  'borrar sus datos.';

export const CHANGE_APPOINTMENT_RULE =
  ' changeAppointment: si quiere mover su cita o llamada a otro día u hora, ' +
  'adelantarla o atrasarla, también si lo pregunta o lo propone («¿se puede ' +
  'más temprano?», «¿me escriben mejor en la noche?», «¿y si lo dejamos ' +
  'para el lunes?»); la aplicación le muestra los horarios libres.';

export const CANCEL_APPOINTMENT_RULE =
  ' cancelAppointment: si ya no necesita su cita o llamada; la aplicación le ' +
  'pide confirmar antes de cancelarla.';

export const PAY_IN_STORE_RULE =
  ' choosePayInStore: si elige pagar su pedido al recogerlo en la tienda ' +
  '(efectivo, en caja, en la sucursal; «pago allá»). Para una pregunta ' +
  'sobre pagar en tienda («¿cuánto tiempo me lo guardan?», «¿puedo pagar ' +
  'allá?») también llámela: la aplicación explica cómo funciona y le ' +
  'pregunta cómo pagar, sin apartarlo. Si paga por transferencia use ' +
  'getPaymentDetails; si no puede pasar, respóndale.';

export const REPORT_PAYMENT_RULE =
  ' reportPayment: si dice que ya pagó, ya transfirió o ya depositó, o ' +
  'pregunta si ya les llegó, ya revisaron o ya quedó registrado su pago o ' +
  'su comprobante; la ' +
  'aplicación le dice si su comprobante está en revisión o le pide la foto ' +
  'del comprobante. Nunca si va a pagar después («voy a pagar mañana», «en ' +
  'la tarde te transfiero»).';

export const FORGET_MY_DATA_RULE =
  ' forgetMyData: si pide que borren u olviden sus datos o toda su ' +
  'información («bórrame de su sistema»); la aplicación le pide confirmar ' +
  'antes de borrar. Para una sola mascota use forgetPet.';

export const GET_MY_APPOINTMENT_RULE =
  ' getMyAppointment: si pregunta a qué hora o cuándo es su cita o cuándo le ' +
  'escriben o llaman («a qué hora me toca»); no getMyOrders.';

/**
 * natural-language T6 (S7): a question about paying in store («¿cuánto
 * tiempo me guardan el pedido si lo pago en tienda?», «¿puedo pagar con
 * transferencia y recoger?») answers the policy and offers the payment
 * buttons; only a choice sets the hold.
 */
export const PAY_IN_STORE_POLICY_LEAD =
  'Puede pagar por transferencia o pagar en la tienda al recoger. Si elige ' +
  'pagar en tienda, le apartamos su pedido y le digo hasta cuándo; si no ' +
  'pasa antes de esa fecha, el pedido se cancela.';

/**
 * llm-cost-caching T4 (S3): the policy for an order the backend already
 * holds to pay in store, with its live deadline (`deadline`: the formatted
 * date and time, e.g. «sábado 21 de noviembre a las 12:00 p. m.»). Reply
 * text only (never part of the prompt).
 */
export function payInStoreHeldPolicyLead(deadline: string): string {
  return (
    `Su pedido está apartado para pagar en la tienda hasta el ${bold(deadline)}; ` +
    'si no pasa antes de esa fecha, el pedido se cancela. También puede ' +
    'pagar por transferencia.'
  );
}
