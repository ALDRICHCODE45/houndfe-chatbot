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
  'por cancelado.';

export const CONFIRM_BACKORDER_RULE =
  ' confirmMyBackorder: si dice que sí quiere su pedido apartado que ya llegó ' +
  '(«me lo quedo», «sí lo sigo queriendo»); folio solo si lo dijo. La ' +
  'aplicación lo agrega a su carrito y sigue con la compra.';

export const TALK_TO_HUMAN_RULE =
  ' talkToHuman: si pide que le atienda, le llame o le escriba una persona ' +
  'del equipo, o ya no quiere seguir con el bot.';

export const CHANGE_APPOINTMENT_RULE =
  ' changeAppointment: si quiere mover su cita o llamada a otro día u hora; ' +
  'la aplicación le muestra los horarios libres.';

export const CANCEL_APPOINTMENT_RULE =
  ' cancelAppointment: si ya no necesita su cita o llamada; la aplicación le ' +
  'pide confirmar antes de cancelarla.';

export const PAY_IN_STORE_RULE =
  ' choosePayInStore: si quiere pagar su pedido al recogerlo en la tienda ' +
  '(efectivo, en caja, en la sucursal).';

export const REPORT_PAYMENT_RULE =
  ' reportPayment: si dice que ya pagó, ya transfirió o ya depositó; la ' +
  'aplicación le dice si su comprobante está en revisión o le pide la foto ' +
  'del comprobante.';
