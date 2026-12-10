/**
 * S2 tone mirroring: the customer's register (usted/tú), emoji use and
 * formality, read from their own recent messages, and the pure rules that
 * apply it to the LLM prompt and to the server-owned fixed replies.
 *
 * Start with usted; the latest explicit signal wins. Fixed replies are
 * written in usted; the tú variants come from the curated phrase pairs
 * below (whole phrases of the real copy, never a word-level regex), so
 * amounts, folios, CLABE and interpolated data are never rewritten.
 */

import { TITLE_EMOJI_LINE } from './whatsapp-format';

export type CustomerRegister = 'usted' | 'tu';
export type CustomerTone = 'formal' | 'neutral' | 'casual';

export interface CustomerStyle {
  register: CustomerRegister;
  emojis: boolean;
  tone: CustomerTone;
}

export const DEFAULT_CUSTOMER_STYLE: CustomerStyle = Object.freeze({
  register: 'usted',
  emojis: false,
  tone: 'neutral',
});

/**
 * Emojis are allowed only when the customer's latest message has one, or at
 * least 2 of their last 3 do; a single emoji further back is not a style.
 */
const EMOJI_WINDOW = 3;
const EMOJI_WINDOW_MIN = 2;
const TONE_WINDOW = 3;

const EMOJI = /\p{Extended_Pictographic}/u;
const EMOJI_SEQUENCE =
  /[ \t]*\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0F|\u200D\p{Extended_Pictographic})*/gu;

const USTED_MARKERS = [
  /\busted(es)?\b/,
  /\ble agradec\w*/,
  /\b(me|nos) (puede|podria)\b/,
  /\bdisculpe\b/,
  /\boiga\b/,
  /\b(seria|sea) tan amable\b/,
];
const TU_MARKERS = [
  /\b(tu|tus|ti|te|contigo)\b/,
  // Curated present-tense tú verbs; never an -as/-es suffix (más, gas, veces).
  /\b(tienes|puedes|podrias|quieres|sabes|manejas|vendes|mandas|envias|haces|cobras|aceptas|ocupas|necesitas|crees)\b/,
  /\b(recomiendas|recomendarias|das|sugieres|aconsejas|conoces|ayudas|prefieres|dices|pides|traes|llevas|buscas|ofreces)\b/,
  /\b(oye|dime|dame|disculpa|checa|fijate|ponme|agrega|ensename)\b/,
  // Tú imperatives of -ar verbs with enclitics: agrégame, mándamelos, pásalo.
  /\b(agrega|manda|pasa|quita|aparta|cotiza|muestra|envia|ayuda|avisa|confirma|regala|cambia)(?:(?:me|te|nos)(?:lo|la|los|las)?|lo|la|los|las)\b/,
];
const FORMAL_MARKERS = [
  /\bbuen(os|as) (dias|tardes|noches)\b/,
  /\busted(es)?\b/,
  /\ble agradec\w*/,
  /\bfavor de\b/,
  /\bestimad[oa]s?\b/,
  /\bcordial\w*/,
  /\batentamente\b/,
  /\bdisculpe\b/,
];
const CASUAL_MARKERS = [
  /\b(ja){2,}\w*/,
  /\b(je){2,}\w*/,
  /\b(porfa|porfis|plis|pls|xfa|holi\w*|wey|guey|oye|sale|chido)\b/,
  /\bq(ue)? onda\b/,
  /\bhola{2,}\b/,
  /!.*!/,
];

/** The product-photo synthetic block is app text, not the customer's voice. */
const SYNTHETIC_IMAGE_BLOCK = /\n?\[Imagen enviada por el cliente:[\s\S]*$/;

/** The customer's own words of a turn (the synthetic image block removed). */
export function customerOwnText(text: string): string {
  return text.replace(SYNTHETIC_IMAGE_BLOCK, '');
}

function normalize(text: string): string {
  return text
    .replace(SYNTHETIC_IMAGE_BLOCK, '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

const matches = (patterns: readonly RegExp[], text: string): number =>
  patterns.filter((pattern) => pattern.test(text)).length;

function registerSignal(text: string): CustomerRegister | null {
  if (matches(USTED_MARKERS, text) > 0) return 'usted';
  if (matches(TU_MARKERS, text) > 0) return 'tu';
  return null;
}

function toneSignal(raw: string, text: string): CustomerTone {
  const formal = matches(FORMAL_MARKERS, text);
  const casual = matches(CASUAL_MARKERS, text) + (EMOJI.test(raw) ? 1 : 0);
  if (formal > casual) return 'formal';
  if (casual > formal) return 'casual';
  return 'neutral';
}

/** The emoji rule over the customer's own messages, oldest first. */
export function customerAllowsEmojis(userTexts: readonly string[]): boolean {
  const recent = userTexts
    .slice(-EMOJI_WINDOW)
    .map((raw) => EMOJI.test(raw.replace(SYNTHETIC_IMAGE_BLOCK, '')));
  return (
    recent.at(-1) === true || recent.filter(Boolean).length >= EMOJI_WINDOW_MIN
  );
}

/**
 * Style of the customer's own messages, oldest first. S1: `seed` is the
 * stored profile style; it fills the register and tone until this session
 * shows an explicit signal. Emojis always follow this session's messages.
 */
export function detectCustomerStyle(
  userTexts: readonly string[],
  seed?: CustomerStyle | null,
): CustomerStyle {
  const texts = userTexts.map((raw) => ({
    raw: raw.replace(SYNTHETIC_IMAGE_BLOCK, ''),
    text: normalize(raw),
  }));
  let register: CustomerRegister =
    seed?.register ?? DEFAULT_CUSTOMER_STYLE.register;
  for (const { text } of texts) register = registerSignal(text) ?? register;
  const emojis = customerAllowsEmojis(texts.map(({ raw }) => raw));
  let tone: CustomerTone = seed?.tone ?? DEFAULT_CUSTOMER_STYLE.tone;
  for (const { raw, text } of texts.slice(-TONE_WINDOW).reverse()) {
    const signal = toneSignal(raw, text);
    if (signal !== 'neutral') {
      tone = signal;
      break;
    }
  }
  return { register, emojis, tone };
}

/** S1: the explicit register/tone signals of one message (none → {}). */
export function explicitStyleSignal(
  text: string,
): Partial<Pick<CustomerStyle, 'register' | 'tone'>> {
  const raw = text.replace(SYNTHETIC_IMAGE_BLOCK, '');
  const normalized = normalize(raw);
  const register = registerSignal(normalized);
  const tone = toneSignal(raw, normalized);
  return {
    ...(register === null ? {} : { register }),
    ...(tone === 'neutral' ? {} : { tone }),
  };
}

const TONE_REPLY: Record<CustomerTone, string> = {
  casual: 'tono cercano y cálido, sin jerga',
  neutral: 'tono cordial y profesional',
  formal: 'tono profesional y sobrio',
};

/** Per-turn prompt directive for the detected style. */
export function customerStyleDirective(style: CustomerStyle): string {
  const tu = style.register === 'tu';
  return (
    `Estilo del cliente: ${tu ? 'tutea' : 'de usted'}, ` +
    `${style.emojis ? 'usa emojis' : 'sin emojis'}, tono ${style.tone}. ` +
    `Responde ${tu ? 'de tú (tú, te, tu; nunca usted ni voseo)' : 'de usted (usted, le, su; nunca de tú)'}, ` +
    `${style.emojis ? 'con 1 emoji natural como máximo por mensaje y nunca más emojis que el cliente' : 'sin emojis'}, ` +
    `${TONE_REPLY[style.tone]}. Mantén este estilo en todo el mensaje.`
  );
}

/**
 * Curated usted → tú phrase pairs for the fixed customer copy, applied in
 * order (longer phrases first). A phrase that is not listed stays in usted:
 * a missing pair degrades to the safe default, never to broken grammar.
 */
const TU_PHRASES: ReadonlyArray<readonly [string, string]> = [
  // natural-language T21 (S24b, S24c): clear / keep the cart and the
  // available-quantity offer (whole copy, so no partial rule mixes them).
  [
    '¿Quiere que vacíe su carrito? Se quitarán todos los productos que tiene.',
    '¿Quieres que vacíe tu carrito? Se quitarán todos los productos que tienes.',
  ],
  [
    'Listo, vacié su carrito. ¿Le ayudo a buscar algo más?',
    'Listo, vacié tu carrito. ¿Te ayudo a buscar algo más?',
  ],
  [
    'Claro, su carrito se queda guardado en este chat y no se borra solo: cuando me escriba mañana, seguimos donde lo dejamos. Solo tome en cuenta que el carrito no aparta existencias y los precios se revisan de nuevo al hacer el pedido.',
    'Claro, tu carrito se queda guardado en este chat y no se borra solo: cuando me escribas mañana, seguimos donde lo dejamos. Solo toma en cuenta que el carrito no aparta existencias y los precios se revisan de nuevo al hacer el pedido.',
  ],
  [
    'Entendido, no agregué nada. ¿Le ayudo con algo más?',
    'Entendido, no agregué nada. ¿Te ayudo con algo más?',
  ],
  ['». ¿Le agrego las ', '». ¿Te agrego las '],
  ['». ¿Le agrego esa pieza?', '». ¿Te agrego esa pieza?'],
  // natural-language T21 (S24a): the replies to a location pin.
  [
    'Gracias por su ubicación. ¿Es para un envío? Me ayuda con la dirección escrita (calle, número, colonia y CP).',
    'Gracias por tu ubicación. ¿Es para un envío? Me ayudas con la dirección escrita (calle, número, colonia y CP).',
  ],
  [
    'Gracias por su ubicación, la agregué como referencia para la entrega. Me ayuda también con la dirección escrita (calle, número, colonia y CP).',
    'Gracias por tu ubicación, la agregué como referencia para la entrega. Me ayudas también con la dirección escrita (calle, número, colonia y CP).',
  ],
  [
    'Gracias por su ubicación, la agregué como referencia para la entrega.',
    'Gracias por tu ubicación, la agregué como referencia para la entrega.',
  ],
  [
    'Gracias por su ubicación, me sirve como referencia para la entrega. Para su envío me ayuda con la dirección escrita (calle, número, colonia y CP).',
    'Gracias por tu ubicación, me sirve como referencia para la entrega. Para tu envío me ayudas con la dirección escrita (calle, número, colonia y CP).',
  ],
  [
    'Gracias por su ubicación. Ya tengo su dirección de entrega escrita y seguimos con esa; si es otra, escríbamela (calle, número, colonia y CP).',
    'Gracias por tu ubicación. Ya tengo tu dirección de entrega escrita y seguimos con esa; si es otra, escríbemela (calle, número, colonia y CP).',
  ],
  // natural-language T1 S4(a): the forget-data confirmation (whole copy, so
  // no partial rule below leaves a mixed register).
  [
    '¿Seguro que quiere que borre los datos que tengo guardados de usted (nombre, estilo de trato y mascotas)? Esto no se podrá deshacer. Sus pedidos registrados en la tienda no se borran.',
    '¿Seguro que quieres que borre los datos que tengo guardados de ti (nombre, estilo de trato y mascotas)? Esto no se podrá deshacer. Tus pedidos registrados en la tienda no se borran.',
  ],
  ['¿Borro sus datos?', '¿Borro tus datos?'],
  [
    'Listo, no borré nada. Sus datos siguen guardados.',
    'Listo, no borré nada. Tus datos siguen guardados.',
  ],
  // Cost protection phase 1: budget spent, number limited, closing reply.
  [
    'En este momento no puedo atenderle por aquí; ya le avisé al equipo y le escriben en cuanto puedan.',
    'En este momento no puedo atenderte por aquí; ya le avisé al equipo y te escriben en cuanto puedan.',
  ],
  [
    'Estamos revisando sus mensajes; en un momento le atiende alguien del equipo.',
    'Estamos revisando tus mensajes; en un momento te atiende alguien del equipo.',
  ],
  [
    '¡Con gusto! Aquí estoy si necesita algo más.',
    '¡Con gusto! Aquí estoy si necesitas algo más.',
  ],
  // Whole clauses whose verbs depend on context.
  // Human requests: team answers, staff cancel notice and the askTeam copy.
  [
    'Le comparto la respuesta del equipo:',
    'Te comparto la respuesta del equipo:',
  ],
  [
    'El equipo cerró su consulta. Si necesita algo más, escríbame por aquí.',
    'El equipo cerró tu consulta. Si necesitas algo más, escríbeme por aquí.',
  ],
  [
    'Todavía no tengo respuesta del equipo; sigue pendiente y le aviso en cuanto la tenga.',
    'Todavía no tengo respuesta del equipo; sigue pendiente y te aviso en cuanto la tenga.',
  ],
  [
    'Sigo buscando a alguien del equipo para que le atienda; en cuanto se desocupe, le escribe por aquí.',
    'Sigo buscando a alguien del equipo para que te atienda; en cuanto se desocupe, te escribe por aquí.',
  ],
  [
    'Ya le pregunté al equipo, le aviso por aquí en cuanto me respondan.',
    'Ya le pregunté al equipo, te aviso por aquí en cuanto me respondan.',
  ],
  [
    'Ya tiene varias consultas abiertas con el equipo; en cuanto respondan le aviso por aquí.',
    'Ya tienes varias consultas abiertas con el equipo; en cuanto respondan te aviso por aquí.',
  ],
  [
    'El equipo ya tiene sus consultas recientes; por favor espere un poco antes de enviar otra.',
    'El equipo ya tiene tus consultas recientes; por favor espera un poco antes de enviar otra.',
  ],
  [
    'Estoy registrando su consulta con el equipo; le aviso por aquí.',
    'Estoy registrando tu consulta con el equipo; te aviso por aquí.',
  ],
  // Talk-to-human flow: the request is created, queued out of hours, or
  // still being registered (owner-approved whole sentences).
  [
    'Con gusto, ya le pedí a una persona del equipo que le atienda. En cuanto alguien esté disponible, le escribe por aquí.',
    'Con gusto, ya le pedí a una persona del equipo que te atienda. En cuanto alguien esté disponible, te escribe por aquí.',
  ],
  // Out of hours: "Volvemos a atender {cuándo}; ya dejé su solicitud…"
  // (the capitalized fallback is covered by the scheduling pair below).
  [
    'ya dejé su solicitud y le escriben en cuanto abramos',
    'ya dejé tu solicitud y te escriben en cuanto abramos',
  ],
  [
    'Estoy registrando su solicitud para que le atienda una persona del equipo; le aviso por aquí.',
    'Estoy registrando tu solicitud para que te atienda una persona del equipo; te aviso por aquí.',
  ],
  // Live conversation (unit 11) notices: start, reassignment, end, resume.
  // The staff first name sits between the phrases and is never rewritten.
  ['Ahora le atiende ', 'Ahora te atiende '],
  ['Le atiende ', 'Te atiende '],
  [
    'Si necesita algo más, aquí sigo para ayudarle.',
    'Si necesitas algo más, aquí sigo para ayudarte.',
  ],
  [
    'Seguimos por aquí, ¿en qué le ayudo?',
    'Seguimos por aquí, ¿en qué te ayudo?',
  ],
  // Scheduled conversations (unit 14; S14a «Amable y breve» copy, T10).
  // Phrase-level on purpose: these texts interpolate day/time pieces, so the
  // pairs only cover the fixed usted wording around them.
  [
    ', pero con gusto le agendo para que una persona le atienda. ¿Qué horario le queda mejor?',
    ', pero con gusto te agendo para que una persona te atienda. ¿Qué horario te queda mejor?',
  ],
  // S9a: the call to action under every slot offer (the «no entendí»
  // variant ends at «la hora.» and its «prefiere» is the pair below).
  ['Puede tocar *Ver horarios*', 'Puedes tocar *Ver horarios*'],
  ['el día y la hora que prefiere.', 'el día y la hora que prefieres.'],
  [
    'Si quiere que una persona de nuestro equipo le atienda, dígame y con gusto le muestro los horarios de nuevo.',
    'Si quieres que una persona de nuestro equipo te atienda, dime y con gusto te muestro los horarios de nuevo.',
  ],
  ['qué horario prefiere', 'qué horario prefieres'],
  ['le escribe por aquí', 'te escribe por aquí'],
  ['le atiende por aquí', 'te atiende por aquí'],
  ['A esa hora le escribimos', 'A esa hora te escribimos'],
  ['cuando le llegue el mensaje', 'cuando te llegue el mensaje'],
  ['respóndanos', 'respóndenos'],
  [
    'pero ya dejé su solicitud: una persona de nuestro equipo le escribe en cuanto abramos',
    'pero ya dejé tu solicitud: una persona de nuestro equipo te escribe en cuanto abramos',
  ],
  // Talk-to-human out-of-hours copy (`out-of-hours-policy.ts`).
  [
    'Ya dejé su solicitud y le escriben en cuanto abramos',
    'Ya dejé tu solicitud y te escriben en cuanto abramos',
  ],
  // S15a: near-appointment replies (T11); «su cita», «le escribe por aquí»
  // and «¡Le esperamos!» are the pairs around them.
  [
    'Su solicitud ya está con nuestro equipo',
    'Tu solicitud ya está con nuestro equipo',
  ],
  [
    'si busca algún producto, con gusto le ayudo.',
    'si buscas algún producto, con gusto te ayudo.',
  ],
  ['¿Quiere que cambiemos', '¿Quieres que cambiemos'],
  ['¿Quiere que cancele', '¿Quieres que cancele'],
  ['Ya tiene una cita', 'Ya tienes una cita'],
  ['¿Quiere cambiarla?', '¿Quieres cambiarla?'],
  [
    'Si necesita algo más, aquí estoy para ayudarle.',
    'Si necesitas algo más, aquí estoy para ayudarte.',
  ],
  ['Le aviso que nuestro equipo cambió', 'Te aviso que nuestro equipo cambió'],
  ['Le recuerdo que', 'Te recuerdo que'],
  ['¡Le esperamos!', '¡Te esperamos!'],
  ['Su cita', 'Tu cita'],
  ['su cita', 'tu cita'],
  // Live conversation safety notice (contract rule 8, owner-approved).
  [
    'Tenemos una falla técnica, en cuanto se resuelva le respondemos.',
    'Tenemos una falla técnica, en cuanto se resuelva te respondemos.',
  ],
  // S4 interactive prompts and the change-button reply.
  // Retest S4 (N15): delivery-or-pickup question at checkout start.
  [
    '¿Se lo enviamos a su dirección o prefiere recogerlo en tienda?',
    '¿Te lo enviamos a tu dirección o prefieres recogerlo en tienda?',
  ],
  ['¿Confirma su pedido?', '¿Confirmas tu pedido?'],
  // Message formatting F2b: the S2 order summary closing («¿Está todo
  // bien?» reads the same in tú) and its bold SÍ.
  [
    '¿Está todo bien? Responda *SÍ* para crear el pedido, o dígame qué cambiar.',
    '¿Está todo bien? Responde *SÍ* para crear el pedido, o dime qué cambiar.',
  ],
  // Message formatting F3a: the delivery-data SÍ line (before the short
  // «Responda *SÍ*» pair, which it contains).
  [
    'Responda *SÍ* para confirmar estos datos, o dígame qué quiere cambiar.',
    'Responde *SÍ* para confirmar estos datos, o dime qué quieres cambiar.',
  ],
  ['Responda *SÍ*', 'Responde *SÍ*'],
  ['dígame qué cambiar', 'dime qué cambiar'],
  ['Claro, ¿qué desea cambiar?', 'Claro, ¿qué quieres cambiar?'],
  ['¿Qué desea hacer?', '¿Qué quieres hacer?'],
  // S2 reorder offer, its buttons and replies.
  ['Su último pedido', 'Tu último pedido'],
  ['Lo último que pidió para ', 'Lo último que pediste para '],
  ['Sí, agréguelo', 'Sí, agrégalo'],
  [
    '¿Desea agregar algo más o terminamos su compra?',
    '¿Quieres agregar algo más o terminamos tu compra?',
  ],
  ['¿Qué producto busca?', '¿Qué producto buscas?'],
  // S13 code-rendered catalog options: closing and restock offer.
  ['¿Cuáles le gustaría llevar?', '¿Cuáles te gustaría llevar?'],
  ['¿Cuál le gustaría llevar?', '¿Cuál te gustaría llevar?'],
  ['¿Se lo agrego al carrito?', '¿Te lo agrego al carrito?'],
  // T16 (S18d): the add offer under pet sections says for whom.
  ['¿Se lo agrego al carrito para ', '¿Te lo agrego al carrito para '],
  ['Y si la que busca es ', 'Y si la que buscas es '],
  [', con gusto le averiguo cuándo', ', con gusto te averiguo cuándo'],
  // L26 dead end: longer pair first, so its «te busco» wins over the short one.
  [
    '¿Quiere que le pregunte al equipo si lo pueden conseguir, o le busco otra cosa?',
    '¿Quieres que le pregunte al equipo si lo pueden conseguir, o te busco otra cosa?',
  ],
  ['¿Quiere que le pregunte al equipo', '¿Quieres que le pregunte al equipo'],
  // S2 cart summary [Elegir más productos] reply (S21; formerly «Agregar algo más»).
  [
    'Claro, ¿qué producto desea agregar?',
    'Claro, ¿qué producto quieres agregar?',
  ],
  // S1 "olvida mis datos" confirmation.
  ['tenía guardados de usted', 'tenía guardados de ti'],
  ['Sus pedidos', 'Tus pedidos'],
  // S1 later notices: receipt outcomes, zone resolved, restock, expiration.
  [
    '¿Desea continuar con la compra o prefiere que le ayude con alguna otra consulta?',
    '¿Quieres continuar con la compra o prefieres que te ayude con alguna otra consulta?',
  ],
  [
    'Si quería enviarnos su comprobante, mándelo de nuevo; si no, dígame en qué le ayudo.',
    'Si querías enviarnos tu comprobante, mándalo de nuevo; si no, dime en qué te ayudo.',
  ],
  ['Escríbanos y le ayudamos.', 'Escríbenos y te ayudamos.'],
  [
    'si cree que es un error, escríbanos.',
    'si crees que es un error, escríbenos.',
  ],
  ['Por favor envíelo de nuevo', 'Por favor envíalo de nuevo'],
  ['Su PDF está protegido', 'Tu PDF está protegido'],
  ['¿Nos envía una captura', '¿Nos envías una captura'],
  ['Confirmamos su pago', 'Confirmamos tu pago'],
  // Retest S3 (N19): payment request while a receipt is in review.
  [
    'no hace falta que vuelva a pagar. Le aviso en cuanto quede confirmado.',
    'no hace falta que vuelvas a pagar. Te aviso en cuanto quede confirmado.',
  ],
  ['Gracias por su compra', 'Gracias por tu compra'],
  // natural-language T3 (S3): «ya pagué» answered from the order state.
  ['Para confirmar su pago', 'Para confirmar tu pago'],
  [
    'envíe aquí la foto de su comprobante de transferencia.',
    'envía aquí la foto de tu comprobante de transferencia.',
  ],
  ['Si pagó por transferencia,', 'Si pagaste por transferencia,'],
  // Third-person verbs that read as usted markers in the tú copy.
  ['en cuanto se confirme.', 'en cuanto quede confirmado.'],
  ['contados desde su confirmación', 'contados desde esa confirmación'],
  ['puede enviarnos el comprobante', 'puedes enviarnos el comprobante'],
  ['Puede enviarnos el comprobante', 'Puedes enviarnos el comprobante'],
  ['cuando lo tenga.', 'cuando lo tengas.'],
  ['¡Que esté muy bien!', '¡Que estés muy bien!'],
  // Restock backorder S1: the offer closing of the estimate message first
  // (the longer phrase), then its short button body and the shorter phrases
  // of the answering turn (ask the count, confirm, already scheduled, stock
  // came back) that the closing contains.
  [
    '¿Quiere que se lo apartemos en cuanto llegue? Le aviso y no paga nada hasta entonces.',
    '¿Quieres que te lo apartemos en cuanto llegue? Te aviso y no pagas nada hasta entonces.',
  ],
  ['¿Quiere que se lo apartemos?', '¿Quieres que te lo apartemos?'],
  ['¿Cuántas piezas le aparto?', '¿Cuántas piezas te aparto?'],
  // natural-language T23 (S25c): the same question for a product in bulk.
  ['¿Cuántos kilos le aparto?', '¿Cuántos kilos te aparto?'],
  ['¿Cuántos litros le aparto?', '¿Cuántos litros te aparto?'],
  // T26 (S32): the failed schedule (offer kept, team told) and the
  // set-aside question with no offer.
  [
    'Tuve un problema para apartarlo; ya avisé al equipo y le escriben por aquí. Si quiere, intente de nuevo con *Sí, apártamelo*.',
    'Tuve un problema para apartarlo; ya avisé al equipo y te escriben por aquí. Si quieres, intenta de nuevo con *Sí, apártamelo*.',
  ],
  [
    '¿Qué producto quiere que le aparte?',
    '¿Qué producto quieres que te aparte?',
  ],
  [
    '¿Cuántas piezas le agrego al carrito?',
    '¿Cuántas piezas te agrego al carrito?',
  ],
  ['Ya tiene agendado', 'Ya tienes agendado'],
  // Restock backorder S8 (T6): cancel question, status lines, several orders.
  [
    'Tiene varios pedidos por reposición',
    'Tienes varios pedidos por reposición',
  ],
  ['¿Cuál pedido desea cancelar?', '¿Cuál pedido quieres cancelar?'],
  ['¿Cuál desea cancelar?', '¿Cuál quieres cancelar?'],
  ['Se lo tenemos apartado', 'Te lo tenemos apartado'],
  ['se lo tenemos apartado', 'te lo tenemos apartado'],
  ['Le aviso en cuanto llegue', 'Te aviso en cuanto llegue'],
  // natural-language T2 (S1/S2): the getMyOrders status answer.
  ['no tiene pedidos apartados', 'no tienes pedidos apartados'],
  // natural-language T10 (S11): the focused answer and the compact summary.
  ['no tiene pedidos en curso', 'no tienes pedidos en curso'],
  ['no tiene pedidos pendientes', 'no tienes pedidos pendientes'],
  ['Le resumo sus ', 'Te resumo tus '],
  ['¿De cuál quiere saber?', '¿De cuál quieres saber?'],
  ['¿Me dice el folio o qué compró?', '¿Me dices el folio o qué compraste?'],
  ['¿En qué le puedo ayudar?', '¿En qué te puedo ayudar?'],
  ['consultar sus pedidos', 'consultar tus pedidos'],
  ['todos sus pedidos', 'todos tus pedidos'],
  ['tiene un pago parcial', 'tienes un pago parcial'],
  // natural-language T13 (S15): the owed list (order history holds ≤ 5).
  ['No tiene pagos pendientes.', 'No tienes pagos pendientes.'],
  // natural-language T14 (S16-S18): the next step and the payment copy of
  // one order (pickup / delivery / unknown).
  [
    '¿Quiere pagar alguno? Le paso los datos para transferencia.',
    '¿Quieres pagar alguno? Te paso los datos para transferencia.',
  ],
  [
    '¿Quiere pagarlo? Le paso los datos para transferencia.',
    '¿Quieres pagarlo? Te paso los datos para transferencia.',
  ],
  [
    'Sí, puede pagarlo en la tienda al recogerlo. ¿Quiere que se lo deje así?',
    'Sí, puedes pagarlo en la tienda al recogerlo. ¿Quieres que te lo deje así?',
  ],
  ['¿Quiere que se lo deje así?', '¿Quieres que te lo deje así?'],
  // natural-language T18 (S22a/S22b): the hours answer's offer and the
  // which-order question after «sí» to «¿Quiere pagar alguno?».
  ['¿Le comparto la ubicación?', '¿Te comparto la ubicación?'],
  ['¿Cuál quiere pagar?', '¿Cuál quieres pagar?'],
  // natural-language T16 (S18): the informational yes of an earlier pickup
  // order (after the full ask pair above, so that one keeps its own text).
  [
    'Sí, puede pagarlo en la tienda al recogerlo. ',
    'Sí, puedes pagarlo en la tienda al recogerlo. ',
  ],
  [
    '; lo paga en caja cuando pase por él.',
    '; lo pagas en caja cuando pases por él.',
  ],
  [
    ': puede pagarlo por transferencia o en la tienda al recogerlo.',
    ': puedes pagarlo por transferencia o en la tienda al recogerlo.',
  ],
  [
    'Si es para recoger, puede pagarlo en la tienda al recogerlo; si es con envío, se paga por transferencia. ¿Cuál es su caso?',
    'Si es para recoger, puedes pagarlo en la tienda al recogerlo; si es con envío, se paga por transferencia. ¿Cuál es tu caso?',
  ],
  ['No alcanzo a ver si su pedido', 'No alcanzo a ver si tu pedido'],
  ...Array.from(
    { length: 19 },
    (_, i) =>
      [
        `Tiene ${i + 2} pedidos pendientes de pago:`,
        `Tienes ${i + 2} pedidos pendientes de pago:`,
      ] as const,
  ),
  [
    'le aviso en cuanto el equipo responda',
    'te aviso en cuanto el equipo responda',
  ],
  // Shipping support phase 2 S3: the registered SHIPPING_CHARGE review.
  [
    'Le escribo por aquí en cuanto esté listo.',
    'Te escribo por aquí en cuanto esté listo.',
  ],
  // Phase 2 S7 (T3): the rejected-review notice.
  ['Si quiere, puede recogerlo', 'Si quieres, puedes recogerlo'],
  ['le aviso en cuanto llegue', 'te aviso en cuanto llegue'],
  // Restock backorder T5b (S6): confirm, checkout refusals and reschedule.
  [
    '¿Quiere que se lo agende de nuevo? Quedaría al final de la fila de espera.',
    '¿Quieres que te lo agende de nuevo? Quedaría al final de la fila de espera.',
  ],
  ['Sigue primero en la fila', 'Sigues primero en la fila'],
  ['ya no se lo tenemos apartado', 'ya no te lo tenemos apartado'],
  ['el equipo le va a llamar', 'el equipo te va a llamar'],
  ['Pida ayuda al equipo', 'Pide ayuda al equipo'],
  ['Si quiere, dígame', 'Si quieres, dime'],
  ['el equipo le ayuda', 'el equipo te ayuda'],
  ['no paga nada hasta entonces', 'no pagas nada hasta entonces'],
  ['La fecha puede variar.', 'La fecha podría variar.'],
  ['Disculpe, no pude consultar', 'Disculpa, no pude consultar'],
  ['Elija una opción', 'Elige una opción'],
  [
    'Si vuelve a pedir el resumen y responde SÍ',
    'Si vuelves a pedir el resumen y respondes SÍ',
  ],
  [
    'Puede revisar su carrito y pedir de nuevo el resumen cuando quiera.',
    'Puedes revisar tu carrito y pedir de nuevo el resumen cuando quieras.',
  ],
  [
    'elija de nuevo el producto o su presentación',
    'elige de nuevo el producto o la presentación',
  ],
  [
    'Cuando haga la transferencia, envíe aquí',
    'Cuando hagas la transferencia, envía aquí',
  ],
  ['¿Cómo desea pagar?', '¿Cómo deseas pagar?'],
  // Audit S25a: the payment reminder (folio and total sit before it).
  [
    'Cuando quiera le paso los datos para la transferencia.',
    'Cuando quieras te paso los datos para la transferencia.',
  ],
  // Pay in store S3: the hold answer, its failure and the feed notices.
  // Phrase-level: folio, dates and the store sit between the phrases.
  ['Listo, le apartamos su pedido', 'Listo, te apartamos tu pedido'],
  ['Páselo a recoger y pagar en ', 'Pásalo a recoger y pagar en '],
  [
    'Si no pasa antes de esa fecha, el pedido se cancela.',
    'Si no pasas antes de esa fecha, el pedido se cancela.',
  ],
  [
    'No pude apartar su pedido en este momento; puede pagar por transferencia o intentarlo de nuevo en unos minutos.',
    'No pude apartar tu pedido en este momento; puedes pagar por transferencia o intentarlo de nuevo en unos minutos.',
  ],
  ['Le recordamos que su pedido', 'Te recordamos que tu pedido'],
  [
    'Si todavía lo quiere, con gusto le ayudo a pedirlo de nuevo.',
    'Si todavía lo quieres, con gusto te ayudo a pedirlo de nuevo.',
  ],
  ['Le ampliamos el plazo de su pedido', 'Te ampliamos el plazo de tu pedido'],
  // pay-in-store-templates S3: a shortened deadline and the expired hold
  // with a payment registered.
  ['Actualizamos el plazo de su pedido', 'Actualizamos el plazo de tu pedido'],
  ['El plazo de su pedido', 'El plazo de tu pedido'],
  [
    'Como tiene un pago registrado, alguien del equipo le va a contactar para cerrarlo.',
    'Como tienes un pago registrado, alguien del equipo te va a contactar para cerrarlo.',
  ],
  [': ahora puede recogerlo y pagarlo', ': ahora puedes recogerlo y pagarlo'],
  [
    'ya le avisé al equipo y se los comparto',
    'ya te avisé al equipo y te los comparto',
  ],
  [
    'Los datos de pago de su nuevo pedido se los comparto en cuanto lo confirme.',
    'Los datos de pago de tu nuevo pedido te los comparto en cuanto lo confirmes.',
  ],
  [
    'Ya estoy atendiendo su consulta; por favor espere',
    'Ya estoy atendiendo tu consulta; por favor espera',
  ],
  ['Listo, usted recoge su pedido', 'Listo, recoges tu pedido'],
  [
    'Le agregué 1 unidad; si desea otra cantidad',
    'Te agregué 1 unidad; si quieres otra cantidad',
  ],
  ['¿A cuál producto se refiere', '¿A cuál producto te refieres'],
  // Audit T17 (S19): the per-pet pick after «las dos».
  ['Listo, le agregué lo de', 'Listo, te agregué lo de'],
  ['. ¿Cuál prefiere?', '. ¿Cuál prefieres?'],
  [
    'No pude registrar que recoge su pedido',
    'No pude registrar que recoges tu pedido',
  ],
  ['no puedo cambiar cómo lo recibe.', 'no puedo cambiar cómo lo recibes.'],
  ['cómo recibirá su pedido', 'cómo recibirás tu pedido'],
  // natural-language T19b (S23): cancel a placed order.
  [
    'Su solicitud de cancelación quedó en revisión con el equipo; le aviso por aquí.',
    'Tu solicitud de cancelación quedó en revisión con el equipo; te aviso por aquí.',
  ],
  [
    'Su solicitud de cancelación del pedido',
    'Tu solicitud de cancelación del pedido',
  ],
  [
    'ya está en revisión con el equipo; le aviso por aquí.',
    'ya está en revisión con el equipo; te aviso por aquí.',
  ],
  ['Le reembolsamos', 'Te reembolsamos'],
  ['No pude revisar sus pedidos', 'No pude revisar tus pedidos'],
  ['El equipo le reembolsa', 'El equipo te reembolsa'],
  ['le aviso cuando quede', 'te aviso cuando quede'],
  ['¿Cuál pedido quiere cancelar?', '¿Cuál pedido quieres cancelar?'],
  [
    'Ya pasé su caso al equipo; le escriben por aquí en cuanto lo revisen.',
    'Ya pasé tu caso al equipo; te escriben por aquí en cuanto lo revisen.',
  ],
  ['No pude pasarle su caso al equipo', 'No pude pasarle tu caso al equipo'],
  [
    'No encuentro ese pedido a su nombre. ¿Me dice el folio?',
    'No encuentro ese pedido a tu nombre. ¿Me dices el folio?',
  ],
  // natural-language T19e (S23): approval, feed notices, withdraw.
  ['); le aviso por aquí.', '); te aviso por aquí.'],
  ['Si la aprueban, le reembolsamos', 'Si la aprueban, te reembolsamos'],
  [
    'Su solicitud de cancelación de este pedido está en revisión con el equipo; le aviso por aquí.',
    'Tu solicitud de cancelación de este pedido está en revisión con el equipo; te aviso por aquí.',
  ],
  ['Listo, retiré su solicitud', 'Listo, retiré tu solicitud'],
  ['No pude retirar su solicitud', 'No pude retirar tu solicitud'],
  ['ya había revisado su solicitud', 'ya había revisado tu solicitud'],
  [
    'Tiene varias solicitudes de cancelación',
    'Tienes varias solicitudes de cancelación',
  ],
  // natural-language T19f (S23): the refund account (CLABE + holder).
  [
    'necesito una cuenta: mándeme la CLABE',
    'necesito una cuenta: mándame la CLABE',
  ],
  ['Ahora mándeme la CLABE', 'Ahora mándame la CLABE'],
  ['Revísela y mándemela otra vez.', 'Revísala y mándamela otra vez.'],
  [
    'Revise los 18 dígitos y mándemela otra vez.',
    'Revisa los 18 dígitos y mándamela otra vez.',
  ],
  ['Va, mándeme otra vez la CLABE', 'Va, mándame otra vez la CLABE'],
  ['la cuenta que me mandó.', 'la cuenta que me mandaste.'],
  [
    'Si quiere cancelar un pedido pagado, dígame cuál y ahí le pido la cuenta.',
    'Si quieres cancelar un pedido pagado, dime cuál y ahí te pido la cuenta.',
  ],
  ['La cuenta para su reembolso', 'La cuenta para tu reembolso'],
  ['el equipo ya le reembolsó', 'el equipo ya te reembolsó'],
  // natural-language T19i (S23): store credit (refund choice, balance,
  // checkout).
  ['¿Cómo prefiere su reembolso', '¿Cómo prefieres tu reembolso'],
  ['Elija una opción:', 'Elige una opción:'],
  ['Le abonamos', 'Te abonamos'],
  ['Si la aprueban, le abonamos', 'Si la aprueban, te abonamos'],
  ['Le regresamos', 'Te regresamos'],
  ['a su saldo a favor', 'a tu saldo a favor'],
  ['y el equipo le reembolsa', 'y el equipo te reembolsa'],
  ['el equipo le abonó', 'el equipo te abonó'],
  [
    'lo puede usar en su próxima compra.',
    'lo puedes usar en tu próxima compra.',
  ],
  ['No tiene saldo a favor por ahora.', 'No tienes saldo a favor por ahora.'],
  ['Tiene $', 'Tienes $'],
  ['de su saldo a favor', 'de tu saldo a favor'],
  ['con su saldo a favor', 'con tu saldo a favor'],
  ['No pude revisar su saldo', 'No pude revisar tu saldo'],
  ['Su saldo a favor cambió', 'Tu saldo a favor cambió'],
  ['¿Usamos su saldo a favor?', '¿Usamos tu saldo a favor?'],
  // natural-language T19j (S23): split refunds, unknown rest after a
  // checkout with store credit.
  ['Si la aprueban, le regresamos', 'Si la aprueban, te regresamos'],
  [
    'Si la aprueban, lo que pagó con saldo a favor vuelve a su saldo',
    'Si la aprueban, lo que pagaste con saldo a favor vuelve a tu saldo',
  ],
  ['y le reembolsamos', 'y te reembolsamos'],
  // T19k (W-b): no proactive promise; the on-request unread rest.
  // Fragments: earlier pairs already turn «Su pedido» / «su saldo».
  [
    'cuando quiera pagar lo que resta, escríbame y le confirmo el monto.',
    'cuando quieras pagar lo que resta, escríbeme y te confirmo el monto.',
  ],
  ['ya tiene aplicado su saldo a favor', 'ya tiene aplicado tu saldo a favor'],
  [
    'Escríbame de nuevo en unos minutos y se lo confirmo.',
    'Escríbeme de nuevo en unos minutos y te lo confirmo.',
  ],
  // Audit T4: re-select and address-required questions (no command).
  ['o prefiere darme una nueva?', 'o prefieres darme una nueva?'],
  [
    'o prefiere escribirme una dirección nueva?',
    'o prefieres escribirme una dirección nueva?',
  ],
  ['después deberá confirmar', 'después deberás confirmar'],
  ['necesito que confirme', 'necesito que confirmes'],
  ['para que lo confirme de nuevo', 'para que lo confirmes de nuevo'],
  // Message formatting F3a: the bold delivery-data heading (no colon).
  ['Confirme sus datos de entrega', 'Confirma tus datos de entrega'],
  ['Usted tiene un crédito de', 'Tienes un crédito de'],
  ['sin costo para usted', 'sin costo para ti'],
  ['Usted paga', 'Pagas'],
  // Shipping support S6: the free-shipping upsell.
  ['Le faltan', 'Te faltan'],
  ['Si está de acuerdo', 'Si estás de acuerdo'],
  ['Tengo un pedido suyo', 'Tengo un pedido tuyo'],
  ['el nombre del producto que busca?', 'el nombre del producto que buscas?'],
  ['presentación busca?', 'presentación buscas?'],
  ['Disculpe, no alcancé', 'Disculpa, no alcancé'],
  // Questions.
  ['¿Me confirma o corrige', '¿Me confirmas o corriges'],
  ['¿Me confirma', '¿Me confirmas'],
  ['¿Me los comparte', '¿Me los compartes'],
  ['¿Me lo comparte?', '¿Me lo compartes?'],
  ['¿Me puede', '¿Me puedes'],
  [
    '¿puede indicarme de nuevo qué desea?',
    '¿puedes indicarme de nuevo qué quieres?',
  ],
  ['¿Le parece?', '¿Te parece?'],
  ['¿Quiere que consulte', '¿Quieres que consulte'],
  ['¿Qué dato quiere corregir?', '¿Qué dato quieres corregir?'],
  ['qué quiere cambiar', 'qué quieres cambiar'],
  ['¿Desea cambiar', '¿Quieres cambiar'],
  ['unidades desea agregar', 'unidades quieres agregar'],
  ['presentación desea agregar', 'presentación quieres agregar'],
  ['¿Qué producto desea?', '¿Qué producto quieres?'],
  ['Si desea comprar', 'Si quieres comprar'],
  // Imperatives and usted verb forms.
  ['Dígame', 'Dime'],
  ['dígame', 'dime'],
  ['Pídame', 'Pídeme'],
  ['Responda "SÍ"', 'Responde "SÍ"'],
  ['responda SÍ', 'responde SÍ'],
  ['Pida de nuevo', 'Pide de nuevo'],
  ['pida de nuevo', 'pide de nuevo'],
  ['pida otra vez', 'pide otra vez'],
  ['Revise ', 'Revisa '],
  ['revise ', 'revisa '],
  ['Comuníquese', 'Comunícate'],
  ['comuníquese', 'comunícate'],
  ['Agregue ', 'Agrega '],
  ['elija ', 'elige '],
  ['quítelo', 'quítalo'],
  ['quite ese producto', 'quita ese producto'],
  ['ajuste la cantidad', 'ajusta la cantidad'],
  ['vuelva a pedir', 'vuelve a pedir'],
  ['Confírmela', 'Confírmala'],
  ['Intente de nuevo', 'Intenta de nuevo'],
  ['intente de nuevo', 'intenta de nuevo'],
  ['Indique ', 'Indica '],
  ['escríbame', 'escríbeme'],
  ['Envíenos', 'Envíanos'],
  ['Recójalo', 'Recógelo'],
  ['Puede intentarlo', 'Puedes intentarlo'],
  ['Puede pedirme', 'Puedes pedirme'],
  ['Puede pedírmelo', 'Puedes pedírmelo'],
  ['Puede recoger', 'Puedes recoger'],
  ['puede recoger', 'puedes recoger'],
  ['Puede solicitar', 'Puedes solicitar'],
  ['si prefiere', 'si prefieres'],
  // Object pronouns.
  ['haberle entendido', 'haberte entendido'],
  ['Le mostraré', 'Te mostraré'],
  ['le mostraré', 'te mostraré'],
  ['mostrarle', 'mostrarte'],
  ['le muestro', 'te muestro'],
  ['le cotizo', 'te cotizo'],
  ['Le avisamos', 'Te avisamos'],
  ['le avisamos', 'te avisamos'],
  ['darle', 'darte'],
  ['se la comparto', 'te la comparto'],
  ['se la confirmamos', 'te la confirmamos'],
  // Possessives (always the customer's own things in this copy).
  ['Su carrito', 'Tu carrito'],
  ['su carrito', 'tu carrito'],
  ['Su pedido', 'Tu pedido'],
  ['su pedido', 'tu pedido'],
  ['Sus datos', 'Tus datos'],
  ['sus datos', 'tus datos'],
  ['Su dirección', 'Tu dirección'],
  ['su dirección', 'tu dirección'],
  ['sus direcciones', 'tus direcciones'],
  ['su código postal', 'tu código postal'],
  ['Su envío', 'Tu envío'],
  ['su cotización', 'tu cotización'],
  ['sus productos', 'tus productos'],
  ['su comprobante', 'tu comprobante'],
  ['Su consulta', 'Tu consulta'],
  ['su consulta', 'tu consulta'],
  ['su teléfono', 'tu teléfono'],
  ['su nombre', 'tu nombre'],
  ['su imagen', 'tu imagen'],
  ['su mensaje', 'tu mensaje'],
];

function toTu(text: string): string {
  let out = text;
  for (const [usted, tu] of TU_PHRASES) out = out.split(usted).join(tu);
  return out;
}

/**
 * Keeps the first `keep` emojis and drops the rest. Message formatting S3:
 * with `keepTitleEmojis` (server-owned copy only, F2-fix G3) a title emoji
 * closing a bold title line (`TITLE_EMOJI_LINE`) is never dropped nor
 * counted; model text never gets that exemption. S2: only the whitespace a
 * removed leading emoji left at the start of its own line is trimmed, so
 * item indentation survives.
 */
function limitEmojis(
  text: string,
  keep: number,
  keepTitleEmojis: boolean,
): string {
  let seen = 0;
  let changed = false;
  const lines = text.split('\n').map((line) => {
    const titleEmoji = keepTitleEmojis
      ? (TITLE_EMOJI_LINE.exec(line)?.[1] ?? '')
      : '';
    const body = line.slice(0, line.length - titleEmoji.length);
    let leadingRemoved = false;
    const out = body.replace(EMOJI_SEQUENCE, (emoji, offset: number) => {
      seen += 1;
      if (seen <= keep) return emoji;
      changed = true;
      if (offset === 0) leadingRemoved = true;
      return '';
    });
    return (leadingRemoved ? out.replace(/^[ \t]+/, '') : out) + titleEmoji;
  });
  return changed ? lines.join('\n').trim() : text;
}

/**
 * A server-owned customer reply in the customer's style: usted copy is kept
 * byte-identical for usted customers, converted with the curated phrase
 * pairs for tú customers; emojis are stripped for customers who use none and
 * capped at one existing emoji otherwise (none is ever added).
 */
export function applyCustomerStyle(text: string, style: CustomerStyle): string {
  const registered = style.register === 'tu' ? toTu(text) : text;
  return limitEmojis(registered, style.emojis ? 1 : 0, true);
}

/**
 * S4: register only (usted/tú), emojis untouched. For interactive button
 * titles, whose emoji is part of the control, not decoration.
 */
export function applyCustomerRegister(
  text: string,
  style: CustomerStyle,
): string {
  return style.register === 'tu' ? toTu(text) : text;
}

/**
 * Emoji guard only, for model-authored text the prompt already styled. The
 * S3 title-emoji exemption is server copy only (F2-fix G3): a model line
 * «*Listo* ✅» loses its ✅ for a customer who uses no emojis.
 */
export function limitCustomerEmojis(
  text: string,
  style: CustomerStyle,
): string {
  return style.emojis ? text : limitEmojis(text, 0, false);
}
