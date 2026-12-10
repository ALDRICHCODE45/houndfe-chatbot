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
import { petSpeciesWord } from '../../customer-profile/domain/pet-facts';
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

/** llm-cost-caching T3: what the customer paid with or sent as proof. */
const PAYMENT_NOUN =
  /\b(?:pago|pagos|comprobante|comprobantes|transferencia|deposito|abono|recibo|captura)\b/;
/** T3: whether it arrived, was seen, reviewed, registered or confirmed. */
const PAYMENT_STATE_VERB =
  /\b(?:llego|llegaron|recibieron|recibio|recibido|vieron|vio|revisaron|reviso|revisado|revision|registr\w*|confirm(?:an|aron|o|ado|ada|en)|reflej\w*|aparece|aparecio|cayo|validaron|valido|checaron|checo)\b/;
/** T3: a future or announced payment («mañana le confirmo el pago»). */
const PAYMENT_LATER =
  /\b(?:voy a|vamos a|manana|al rato|ahorita|en la tarde|en la noche|luego|despues|le confirmo|te confirmo|les confirmo)\b/;

/**
 * llm-cost-caching T3 (S3): a question about the state of a payment the
 * customer made («¿ya les llegó mi pago?», «ya vieron mi comprobante?»,
 * «¿cómo va la revisión de mi pago?», «¿quedó registrado mi pago?»).
 * reportPayment answers it from the real state (in review, paid, or the
 * receipt request); future intent and how-to-pay questions are not.
 */
export function isPaymentStatusQuestion(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const own = fold(text);
  if (PAYMENT_NOT_DONE.test(own) || PAYMENT_LATER.test(own)) return false;
  if (!PAYMENT_NOUN.test(own) || !PAYMENT_STATE_VERB.test(own)) return false;
  return customerOwnText(text).includes('?') || /\bya\b/.test(own);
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

/** T3: the message asks (rather than tells) about the method. */
const ASKS = /^(?:\w+\s+){0,2}(?:puedo|podria|se puede|como|cual|acepta\w*)\b/;

/**
 * llm-cost-caching T3 (S3): the customer TELLS another method as the way to
 * pay («mejor lo pago por transferencia y paso por él»): choosePayInStore is
 * refused so the model gives the transfer details, instead of the policy
 * asking again how to pay. A question («¿puedo pagar con transferencia y
 * recoger?») keeps the policy answer.
 */
export function picksTransferInstead(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const own = fold(text);
  if (!OTHER_METHOD.test(own) || CANNOT_GO.test(own)) return false;
  return !customerOwnText(text).includes('?') && !ASKS.test(own);
}

/** T9: the customer names paying (or a way to pay at the counter). */
const PAY_WORD = /\b(?:pag\w*|liquid\w*|tarjeta|efectivo|en caja)\b/;

/**
 * T9 (S10e): with an unpaid pickup order, the words choose paying in store
 * («Mejor en tienda, ahí le pago con tarjeta») even when the model picked
 * chooseStorePickup: a payment word AND a pay-in-store choice. «mejor paso
 * a recogerlo», «¿dónde queda la tienda?» name no payment.
 */
export function paysInStoreInWords(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  return PAY_WORD.test(fold(text)) && isPayInStoreChoice(text);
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

/** T9: «(y) qué pasa si…» opens a policy question even without «?». */
const WHAT_IF = /^(?:\w+\s+){0,3}que\s+pasa\s+si\b/;

/**
 * True when cancelMyBackorder may ask its confirmation for this message;
 * false for a policy question, a cancel of something that is not the
 * backorder, or (T9) a message that keeps it («no lo cancelen»).
 */
export function isBackorderCancelAsk(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const own = fold(text);
  if (OTHER_OBJECT.test(own) || keepsBackorder(text)) return false;
  // T9 (S10a): «que pasa si ya no lo quiero…» asks the policy, with or
  // without the question mark.
  if (WHAT_IF.test(own)) return false;
  return !(/[?¿]/.test(text) && CANCEL_POLICY.test(own));
}

const CLITIC = '(?:me|te|se|nos|lo|la|los|las|le|les)';
/**
 * T9 (S10a): the customer says NOT to cancel. A negated cancel verb with no
 * enclitic («no lo cancelen», «no me lo cancelen», «no lo cancelo»; an
 * affirmative imperative carries the enclitic, so «no, cancélalo» is not
 * one), or a negated wish to cancel («no quiero cancelarlo», «no lo vayan a
 * cancelar»).
 */
const KEEP_NEGATED = new RegExp(
  `\\bno\\s+(?:${CLITIC}\\s+){0,2}(?:(?:cancel|anul|quit)(?:en|e|es|o|a|as|an|amos)\\b|(?:quiero|queremos|vayan a|vaya a|vayas a|van a|vas a|va a)\\s+(?:${CLITIC}\\s+){0,2}(?:cancel|anul|quit)ar\\w*)`,
);
/**
 * T9 (S10a): the customer keeps it in other words: «déjalo así», «todavía
 * lo quiero», «sí lo quiero», «sí lo voy a recoger», «(pero) yo sí».
 */
const KEEP_WORDS: readonly RegExp[] = [
  /\b(?:dejalo|dejenlo|dejelo|dejala|dejenla|dejela)\s+(?:asi|como esta|igual)\b/,
  /\b(?:todavia|aun|si)\s+(?:lo|la|los|las)\s+(?:quiero|queremos|ocupo|ocupamos|necesito|sigo queriendo)\b/,
  /\bsi\s+(?:lo|la|los|las)\s+(?:voy|vamos)\s+a\s+(?:recoger|pasar|ir)\b/,
];
/** «(ella ya no) pero yo sí»: the customer's own keep wins. */
const KEEP_MINE = /\bpero\s+yo\s+si\b/;
/**
 * The customer's OWN drop («ya no lo quiero», «ya no quiero esperar»):
 * then «mejor déjalo así» means leave the order, not keep it.
 */
const OWN_DROP =
  /\bya\s+no\s+(?:(?:lo|la|los|las|me)\s+)?(?:quiero|queremos|necesito|ocupo|interesa)\b/;

/**
 * True when the message keeps the backorder (a negated cancel or a «déjalo
 * así»): cancelMyBackorder answers that it stays, never asks the cancel.
 */
export function keepsBackorder(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const own = fold(text);
  if (KEEP_NEGATED.test(own) || KEEP_MINE.test(own)) return true;
  return !OWN_DROP.test(own) && KEEP_WORDS.some((p) => p.test(own));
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

// -------------------------------------------------------------- forgetMyData

/**
 * T9 (S10d): delivery data or an address («borra mis datos de entrega y usa
 * esta dirección…», «olvida mi domicilio anterior»): an address change for
 * the checkout, not the profile.
 */
const DELIVERY_DATA =
  /\b(?:datos|informacion|info)\s+de\s+(?:entrega|envio|domicilio)\b|\bdireccion\w*\b|\bdomicilio\w*\b/;

/** T9 (S10d): the message is about the delivery data / address. */
export function isDeliveryDataChange(text: unknown): boolean {
  return typeof text === 'string' && DELIVERY_DATA.test(fold(text));
}

/** llm-cost-caching T3 (S3): something else is cancelled / deleted. */
const NOT_CUSTOMER_DATA =
  /\b(?:factura|facturas|ticket|tickets|mensaje|mensajes|carrito|cita|pedido|pedidos|apartado|envio|compra)\b/;
/** T3: words that name the customer's data or record. */
const CUSTOMER_DATA =
  /\b(?:datos?|informacion|info|sistema|registro|historial|perfil|de mi|darme de baja)\b/;

/**
 * True when forgetMyData may ask its confirmation for this message; false
 * when it is about the delivery data / address (the model updates the
 * address instead) or (T3) names another thing and no customer data.
 */
export function isForgetMyDataAsk(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const own = fold(text);
  if (DELIVERY_DATA.test(own)) return false;
  // T3: «Anulen la factura» / «borra el último mensaje» name another
  // thing and no data of the customer: not a forget request.
  return !(NOT_CUSTOMER_DATA.test(own) && !CUSTOMER_DATA.test(own));
}

// ----------------------------------------------------------------- forgetPet

/**
 * llm-cost-caching T4 (S3): an order, backorder, cart or reservation is
 * meant («ya no me lo guarden», «cancela lo que aparté», «borra lo del
 * carrito»): forgetPet never archives a pet on it (live eval 2026-12-10
 * backorder.cancel#6 archived Bruno on «ya no me lo guarden»).
 */
const ORDER_WORDS =
  /\b(?:pedido|pedidos|orden|ordenes|apartado|apartados|apart\w*|guard\w*|reserv\w*|encarg\w*|carrito|compra|compras|cancel\w*|anul\w*|envio|paquete|producto|productos|croqueta\w*|bolsa|bolsas|alimento|comida)\b/;
/** Words that name a pet of the customer (a species word is checked too). */
const PET_WORDS =
  /\b(?:mascota|mascotas|peludo|peluda|peludito|peludita|lomito|lomita)\b/;
/** Forget / remove the pet («olvida a Bruno», «bórrala», «elimínenlo»). */
const FORGET_VERB = /\b(?:olvid\w*|borr\w*|elimin\w*)\b/;
/**
 * The pet is gone: died, lost, given away («se murió», «falleció», «se
 * perdió», «la regalé», «se fue al cielo»). Narrow on purpose: «Bruno
 * perdió peso», «quiero regalarle algo», «descansa mucho» are not.
 */
const PET_GONE =
  /\b(?:muri\w*|falleci\w*|fallecid[oa]s?|se\s+(?:nos\s+|me\s+)?(?:perdio|perdieron|escapo|escaparon)|(?:lo|la|los|las)\s+(?:perdi|perdimos|regale|regalamos|dormimos|sacrificamos)|(?:perdimos|regale|regalamos)\s+a|(?:di|dimos|dio|dieron)\s+en\s+adopcion|al\s+cielo|arcoiris|descanse\s+en\s+paz|en\s+paz\s+descanse)\b/;
/**
 * «ya no está» / «ya no vive» / «ya no lo tengo» closing a clause (or
 * «con nosotros», «aquí», «conmigo»); «Bruno ya no está enfermo» is not.
 */
const NO_LONGER =
  /\bya\s+no\s+(?:(?:lo|la|los|las|le|nos|me)\s+)?(?:esta|estan|vive|viven|tengo|tenemos)(?:\s+(?:con\s+nosotr[oa]s|aqui|conmigo|en\s+casa))?$/;

/**
 * llm-cost-caching T4 (S3): true when forgetPet may archive `name` for this
 * message: it names the pet (or says mascota / perro / gato…) AND asks to
 * forget or remove it or says it is gone, AND it is not about an order,
 * backorder, cart or reservation. Fails closed (non-string, blank, order).
 */
export function isForgetPetAsk(text: unknown, name: string): boolean {
  if (typeof text !== 'string') return false;
  const own = fold(text);
  if (own === '' || ORDER_WORDS.test(own)) return false;
  const folded = fold(name);
  const petTerm = (word: string) =>
    (folded !== '' && word === folded) ||
    PET_WORDS.test(word) ||
    petSpeciesWord(word) !== undefined;
  if (!own.split(' ').some(petTerm)) return false;
  if (FORGET_VERB.test(own) || PET_GONE.test(own)) return true;
  // «ya no tengo (a) perro», «ya no está mi perrito», «ya no vive Bruno»,
  // or the phrase closing a clause.
  const clauses = customerOwnText(text)
    .split(/[,.;:!?\n]+|\s+(?:y|pero|porque|pues)\s+/u)
    .map(fold)
    .filter((clause) => clause !== '');
  return clauses.some((clause) => {
    if (NO_LONGER.test(clause)) return true;
    const match =
      /\bya\s+no\s+(?:(?:lo|la|le|nos)\s+)?(?:tengo|tenemos|esta|estan|vive|viven)\s+(?:(?:a|al|a\s+mi|mi|un|una|el|la|nuestr[oa])\s+)?(\w+)/.exec(
        clause,
      );
    return match !== null && petTerm(match[1]);
  });
}

// --------------------------------------------------------------- askWhichPet

/**
 * llm-cost-caching T3 (S3): the message names a species («mi gata») and none
 * of the customer's known pets is of a species it names (two dogs): it is
 * about another animal, so «¿Para quién es?» with the dogs' buttons does not
 * fit; the model searches directly. False when a known pet's species is
 * unknown (it could be that one) or no species is named.
 */
export function namesOnlyAnotherSpecies(
  text: unknown,
  petSpecies: ReadonlyArray<string | undefined>,
): boolean {
  if (typeof text !== 'string' || petSpecies.length === 0) return false;
  if (petSpecies.some((species) => species === undefined)) return false;
  const named = new Set(
    fold(text)
      .split(' ')
      .map((word) => petSpeciesWord(word))
      .filter((species) => species !== undefined),
  );
  if (named.size === 0) return false;
  return [...named].every((species) => !petSpecies.includes(species));
}
