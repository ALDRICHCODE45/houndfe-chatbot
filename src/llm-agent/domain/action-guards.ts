/**
 * natural-language T6 (S7): server-side guards of the model's effectful
 * action tools. The model decides to call a tool; these deterministic checks
 * of the customer's OWN words are the last line of defence before an effect
 * without a confirmation step (talk to a person, pay in store) or a reply
 * that only fits a completed action («ya pagué»). Pure, no I/O.
 *
 * Each guard is deliberately narrow on the side that blocks: it blocks only
 * the shapes the live eval (2026-12-08) showed firing wrongly, so natural
 * phrasings of the real request keep working. A blocked call never consumes
 * the one action of the turn: the model answers (or picks the right tool).
 */
import { customerOwnText } from './customer-style';

/** Lower case, no accents, letters / digits / single spaces only. */
const fold = (text: string): string =>
  customerOwnText(text)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

// ------------------------------------------------------------ reportPayment

/**
 * A payment the customer says is DONE («ya pagué», «acabo de transferir»,
 * «hice el depósito», «ya quedó el pago», «ya está pagado»). Future intent
 * («voy a pagar mañana», «en la tarde te transfiero», «ahorita pago»,
 * «voy al banco y te aviso») and a bare present («pago allá») are not.
 */
const PAYMENT_DONE: readonly RegExp[] = [
  // Preterite of the payment verbs («pagué» folds to «pague»).
  /\b(?:pague|transferi|deposite|realice|cubri|liquide|abone|mande|envie|hice)\b/,
  /\b(?:pagado|pagada|transferido|depositado|liquidado)\b/,
  /\bacab(?:o|e|amos) de\b/,
  /\bya (?:quedo|esta|se hizo|se realizo|se pago|cayo|les cayo|te cayo|se reflejo)\b/,
  /\b(?:le|les|te) (?:pague|transferi|deposite|mande)\b/,
];

/** «todavía no he pagado», «no he podido pagar», «aún no transfiero». */
const PAYMENT_NOT_DONE =
  /\b(?:no|todavia no|aun no)\s+(?:(?:he|hemos|ha|han|le|les|te)\s+){0,2}(?:podido\s+)?(?:pagado|pagar|transferido|transferir|transfiero|depositado|depositar|pague|transferi|deposite)\b/;

export function isCompletedPaymentReport(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const own = fold(text);
  if (PAYMENT_NOT_DONE.test(own)) return false;
  return PAYMENT_DONE.some((pattern) => pattern.test(own));
}

// ---------------------------------------------------------- choosePayInStore

/**
 * A question ABOUT paying in store («¿cuánto tiempo me guardan el pedido si
 * lo pago en tienda?», «¿hasta cuándo tengo?»): the policy, not a choice.
 */
const PAY_IN_STORE_INFO =
  /\b(?:cuanto tiempo|por cuanto tiempo|cuantos dias|cuantas horas|hasta cuando|hasta que (?:dia|hora)|que pasa si|se cancela)\b/;
/** Another method named as the way to pay («¿puedo pagar con transferencia…?»). */
const OTHER_METHOD =
  /\b(?:pag\w*|liquid\w*|cubr\w*)\s+(?:(?:lo|la|el pedido)\s+)?(?:con|por|via|mediante|en)\s+(?:una\s+)?(?:transferencia|deposito|spei|oxxo|clabe)\b/;
/** The customer cannot go to the store («no voy a poder pasar a la tienda»). */
const CANNOT_GO =
  /\bno\s+(?:voy\s+a\s+poder|puedo|podre|podria|alcanzo\s+a|me\s+da\s+tiempo\s+de)\s+(?:pasar|ir|recoger|llegar)\b/;

/**
 * True when the message chooses (or proposes) paying in store; false for a
 * policy question, another method, or «no voy a poder pasar». A proposal in
 * question form («¿puedo pagar en la tienda cuando vaya?», «¿y si se lo pago
 * al ir por él?») is still a choice.
 */
export function isPayInStoreChoice(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const own = fold(text);
  if (own === '') return false;
  return !(
    PAY_IN_STORE_INFO.test(own) ||
    OTHER_METHOD.test(own) ||
    CANNOT_GO.test(own)
  );
}

// --------------------------------------------------------------- talkToHuman

/** Someone else wants to talk («mi esposo quiere hablar con su veterinario»). */
const THIRD_PARTY =
  /\b(?:mi|su)\s+(?:espos[oa]|marido|mujer|hij[oa]|herman[oa]|novi[oa]|papa|mama|padre|madre|abuel[oa]|ti[oa]|prim[oa]|amig[oa]|suegr[oa]|vecin[oa]|jef[ea]|veterinari[oa])\s+(?:\w+\s+){0,2}(?:quiere|quieren|necesita|va\s+a|prefiere|desea)\b/;
/** A person who is not from the store («hablar con su veterinario»). */
const OUTSIDE_PERSON =
  /\bhablar\s+con\s+(?:su|mi|el|la|un|una)\s+(?:veterinari[oa]|doctor[a]?|medic[oa]|espos[oa]|marido|mujer|familia)\b/;
/** Words that name a person of the store, or leaving the bot. */
const STORE_PERSON =
  /\b(?:persona|personas|humano|humana|alguien|asesor|asesora|asesoria personal|encargad[oa]|gerente|duen[oa]|dueno|duena|vendedor[a]?|ejecutiv[oa]|agente|representante|operador[a]?|emplead[oa]|equipo|ustedes|con quien|carne y hueso|bot|robot|maquina|me llame|me llamen|me marque|me marquen|me escriba|me escriban|me contacte|me contacten)\b/;

/**
 * True when the customer asks for a person of the store (or to leave the
 * bot). A third party who wants to talk («mi esposo quiere hablar…») or a
 * person outside the store («su veterinario») is not.
 */
export function asksForStorePerson(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const own = fold(text);
  if (THIRD_PARTY.test(own) || OUTSIDE_PERSON.test(own)) return false;
  return STORE_PERSON.test(own);
}

// ------------------------------------------------------------ backorder tools

/**
 * A question ABOUT cancelling («¿si cancelo lo que aparté me cobran algo?»,
 * «¿hasta cuándo puedo cancelar?», «¿qué pasa si ya no lo quiero?»).
 */
const CANCEL_POLICY =
  /\b(?:si\s+(?:lo\s+|la\s+|los\s+|las\s+)?(?:cancel|anul)\w*|me\s+cobra\w*|cobran|cuesta|penaliza\w*|multa|hasta\s+cuando|que\s+pasa\s+si|despues)\b/;
/** Something else is cancelled («anulen la factura», «cancela el envío»). */
const OTHER_OBJECT =
  /\b(?:cancel|anul)\w*\s+(?:(?:el|la|los|las|mi|su|esa|ese)\s+)?(?:factura|facturas|envio|busqueda|cita|llamada|tarjeta|suscripcion|cuenta|compra en linea|carrito)\b/;

/**
 * True when cancelMyBackorder may ask its confirmation for this message;
 * false for a policy question or a cancel of something that is not the
 * backorder.
 */
export function isBackorderCancelAsk(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const own = fold(text);
  if (OTHER_OBJECT.test(own)) return false;
  return !(/[?¿]/.test(text) && CANCEL_POLICY.test(own));
}

/** «no lo cancelen», «no me lo cancelen», «no lo cancelo», «no quiero cancelar». */
const NEGATED_CANCEL = /\bno\s+(?:\w+\s+){0,2}(?:cancel|anul|quit)\w*/;

/**
 * True when confirmMyBackorder may run for this message: never on a
 * negated cancel («no, no lo cancelen»), which keeps the wait, not a
 * confirmation of an arrived backorder.
 */
export function isBackorderConfirmAsk(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  return !NEGATED_CANCEL.test(fold(text));
}

/**
 * The folio the model passed, kept only when the customer wrote it
 * («folio solo si lo dijo»); otherwise `null` (the service asks which when
 * there are several).
 */
export function folioSaidByCustomer(
  folio: string | null,
  text: unknown,
): string | null {
  if (folio === null || typeof text !== 'string') return null;
  const digits = /(\d+)/.exec(folio)?.[1];
  if (digits === undefined) return null;
  const wanted = String(Number(digits));
  const said = [...fold(text).matchAll(/\bbo\s*(\d{1,12})\b/g)].map((m) =>
    String(Number(m[1])),
  );
  return said.includes(wanted) ? folio : null;
}
