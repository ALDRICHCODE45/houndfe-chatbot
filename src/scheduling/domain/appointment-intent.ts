/**
 * Unit 14 T4: deterministic matchers for the customer's messages about their
 * appointment ("¿a qué hora quedé?", change it, cancel it). Conservative on
 * purpose: every pattern is ANCHORED over the whole (normalized) message, only
 * greetings / politeness may surround it, and a message that does more than
 * one thing ("quiero cambiar mi cita pero antes dime…") is not an intent; it
 * goes to the agent. Accent- and case-insensitive; no name or phone is ever
 * looked at.
 */

export type AppointmentIntent = 'what_time' | 'change' | 'cancel';

const MAX_LENGTH = 80;

/** Lowercase, no accents, no keycap/variation marks, no light punctuation. */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ⃣️]/g, '')
    .replace(/[¿?¡!,;:.()[\]"]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const LEAD =
  '(?:(?:hola|buenas|buenos dias|buen dia|buenas tardes|buenas noches|oye|oiga|disculpe|disculpa|perdon|una pregunta|pues|entonces|lo siento|bueno)\\s+)*';
const TRAIL = '(?:\\s+(?:por favor|porfa|pf|gracias|muchas gracias|please))*';

const anchored = (...cores: string[]): RegExp =>
  new RegExp(`^${LEAD}(?:${cores.join('|')})${TRAIL}$`);

const VERB =
  '(?:cambiar|mover|reagendar|reprogramar|modificar|posponer|adelantar|recorrer)';
const WANT =
  '(?:quiero|queria|quisiera|necesito|me gustaria|deseo|favor de|voy a querer)(?: poder)?';
const OWN = '(?:mi |la |el )?';
const OTHER_TIME =
  '(?: (?:para|a|por) (?:otro|otra) (?:dia|hora|horario|fecha))?';

// S12a: who the appointment is with ("con un humano", "con el asesor").
const WITH_PERSON =
  ' con (?:ustedes|(?:un |una |el |la )?(?:humano|humana|persona|asesor|asesora|agente|alguien)(?: del equipo)?)';
// S12a: what was booked. A bare "la atención" may be the store's service
// hours («¿a qué hora es la atención?»), so it needs "mi" or a person.
const BOOKED_THING = `(?:(?:mi |la )?(?:cita|llamada)(?:${WITH_PERSON})?|mi atencion(?:${WITH_PERSON})?|la atencion${WITH_PERSON})`;
const BOOKED = '(?:agendad[oa]|programad[oa]|apartad[oa])';
const ASK_WHEN =
  '(?:a que hora|cuando|que dia(?: y a que hora)?|que dia y hora)';
// natural-language T1 S4(d): «me atienden» / «me van a atender» alone is
// about store hours («¿a qué hora me atienden?»); it is the appointment only
// when the message names it (ATTEND_BOOKED). The other contact verbs (escribir,
// llamar, contactar…) are about the booked contact.
const CONTACT =
  '(?:toca|escriben|hablan|llaman|marcan|contactan|agendaron|programaron|citaron|van a (?:escribir|hablar|llamar|marcar|contactar))';
const ATTEND = '(?:atienden|van a atender)';
const ATTEND_BOOKED = `${ATTEND} (?:en|para|por|de) (?:mi|la) (?:cita|llamada)`;

const WHAT_TIME = anchored(
  'a que hora (?:quede|quedamos|quedo|me toca|me escriben|me van a escribir|me hablan|me llaman|es mi cita|es la cita|era mi cita|era la cita|fue mi cita)(?: con ustedes)?',
  `(?:a que hora|cuando) me ${ATTEND_BOOKED}`,
  '(?:cuando|que dia(?: y a que hora)?|que dia y hora) (?:es|era|fue) (?:mi|la) cita',
  '(?:en )?que (?:horario|hora) quede',
  // S12a: «¿a qué hora teníamos agendada la atención con un humano?»,
  // «¿a qué hora quedó agendada mi cita?», «¿cuándo es mi atención con una persona?»
  `${ASK_WHEN} (?:es|era|fue|sera|seria|queda|quedo|quedaron|esta|estaba|tengo|tenia|tenemos|teniamos) (?:${BOOKED} )?${BOOKED_THING}`,
  // S12a: «¿a qué hora me agendaron?», «¿cuándo me van a contactar?»
  `${ASK_WHEN} me ${CONTACT}(?: con ustedes)?`,
);

/** S12a (2): the looser shape, asked ONLY with an upcoming appointment. */
const LOOSE_ASK = /(?:^| )(?:a que hora|cuando|que dia)(?: |$)/;
const LOOSE_TOPIC =
  /(?:^| )(?:agend|cita|atencion|escrib|contact|humano|persona|asesor)/;
// Store hours, an order or a delivery, a third party's appointment (the vet),
// and change / cancel words (those have their own anchored matchers).
const LOOSE_EXCLUDED =
  /(?:^| )(?:pedido|entrega|envio|envian|enviar|llega|abren|abre|cierran|cierra|horario|tienda|sucursal|local|veterinari|doctor|medic|perro|gato|mascota|cambi|mover|muev|reagend|reprogram|modific|pospon|adelant|recorr|cancel|anul)/;

const CHANGE = anchored(
  `${WANT} ${VERB} ${OWN}cita${OTHER_TIME}`,
  `${WANT} ${VERB} (?:la hora|el horario|el dia|la fecha) de (?:mi|la) cita`,
  `la (?:puedo|podria|podemos) ${VERB}`,
  `(?:puedo|podria|podemos|se puede|se podria|es posible) ${VERB}la`,
  `(?:puedo|podria|podemos|se puede|se podria|es posible|puedes|pueden) ${VERB} (?:mi |la )?cita`,
  `${VERB} (?:mi |la )?cita${OTHER_TIME}`,
  '(?:reagendar|reprogramar)(?: mi cita| la cita)?',
);

// Every cancel phrasing must NAME the appointment ("cita"): a bare "ya no voy
// a poder" / "ya no puedo ir" may be about a pickup, an order or a delivery,
// so it goes to the agent.
const CANCEL = anchored(
  `(?:(?:${WANT}|voy a) )?(?:cancelar|cancela|cancele|cancelen|anular|anula)(?: me)? (?:mi |la |esa |el )?cita`,
  'ya no (?:quiero|necesito|voy a necesitar) (?:mi |la |esa )?cita',
  '(?:ya )?no (?:voy a poder|puedo|podre|podremos|podemos) (?:ir|asistir|llegar|atender) a (?:mi|la|esa) cita',
);

/** Which appointment intent the whole message is, or null. */
export function parseAppointmentIntent(text: string): AppointmentIntent | null {
  if (typeof text !== 'string' || text.length > MAX_LENGTH * 2) return null;
  const normalized = normalize(text);
  if (normalized === '' || normalized.length > MAX_LENGTH) return null;
  if (CANCEL.test(normalized)) return 'cancel';
  if (CHANGE.test(normalized)) return 'change';
  if (WHAT_TIME.test(normalized)) return 'what_time';
  return null;
}

/**
 * S12a (2): a short question about WHEN the booked contact is ("a qué hora" /
 * "cuándo" / "qué día" plus agend / cita / atención / escrib / contact /
 * humano / persona / asesor), never about an order, a delivery, store hours,
 * a third party, nor a change or a cancel. Looser than `parseAppointmentIntent`
 * on purpose: the caller asks it ONLY when the customer has an upcoming
 * appointment, and it only ever answers with that appointment's time.
 */
export function isLooseAppointmentQuestion(text: string): boolean {
  if (typeof text !== 'string' || text.length > MAX_LENGTH * 2) return false;
  const normalized = normalize(text);
  if (normalized === '' || normalized.length > MAX_LENGTH) return false;
  return (
    LOOSE_ASK.test(normalized) &&
    LOOSE_TOPIC.test(normalized) &&
    !LOOSE_EXCLUDED.test(normalized)
  );
}

const CONFIRM_STARTERS: ReadonlySet<string> = new Set([
  'claro',
  'ok',
  'okay',
  'va',
  'dale',
  'simon',
  'andale',
  'aja',
  'cambiarla',
  'cambiala',
]);
const CONFIRM_FILLERS: ReadonlySet<string> = new Set([
  'quiero',
  'cambiar',
  'la',
  'por',
  'favor',
  'porfa',
  'gracias',
  'pues',
]);
const MAX_CONFIRM_WORDS = 6;

const isYes = (word: string): boolean => /^si+$/.test(word);

/**
 * The customer's answer "yes" to «¿Quiere cambiarla?»: only a handful of
 * affirmative words (and politeness), never a sentence. Any "no" or any other
 * word makes it not a confirmation.
 */
export function isChangeConfirmation(text: string): boolean {
  if (typeof text !== 'string' || text.length > MAX_LENGTH * 2) return false;
  const words = normalize(text).split(' ').filter(Boolean);
  if (words.length === 0 || words.length > MAX_CONFIRM_WORDS) return false;
  let affirmative = false;
  for (const word of words) {
    if (isYes(word) || CONFIRM_STARTERS.has(word)) affirmative = true;
    else if (!CONFIRM_FILLERS.has(word)) return false;
  }
  return affirmative;
}

// ------------------------------------------- S15a: near the appointment

/**
 * S15a: what a short message means while the customer's OPEN appointment is
 * near (3 h before to 3 h after its time; the caller checks the window):
 *  - `ack`: a short acknowledgement («sí, gracias, estoy al pendiente»);
 *  - `greeting`: only a greeting («hola», «¿hola?», «buenos días»);
 *  - `waiting`: the customer is waiting («¿ya me van a atender?»);
 *  - `reschedule`: cannot make it («se me complicó», «¿me pueden escribir a
 *    las 10?»), never naming the «cita» (that is an explicit intent);
 *  - `not_needed`: no longer needed («ya lo resolví»).
 * Anchored over the whole message like the explicit intents: a message that
 * also asks for something else (a product, an order) is null.
 */
export type NearAppointmentReply =
  | 'ack'
  | 'greeting'
  | 'waiting'
  | 'reschedule'
  | 'not_needed';

/** `normalize` plus: no skin-tone modifiers, emojis as their own words. */
function normalizeNear(text: string): string {
  return normalize(
    text
      .replace(/\p{Emoji_Modifier}/gu, '')
      .replace(/(\p{Extended_Pictographic})/gu, ' $1 '),
  );
}

const NEAR_GREETINGS: readonly string[] = [
  'hola',
  'holi',
  'buenas',
  'buenos dias',
  'buen dia',
  'buenas tardes',
  'buenas noches',
  'que tal',
  '👋',
];
const NEAR_ACKS: readonly string[] = [
  'gracias a usted',
  'gracias a ti',
  'gracias por avisar',
  'gracias por el recordatorio',
  'muchas gracias',
  'mil gracias',
  'gracias',
  'ok',
  'okay',
  'oki',
  'okey',
  'va',
  'vale',
  'sale',
  'claro',
  'perfecto',
  'perfecta',
  'excelente',
  'genial',
  'listo',
  'muy bien',
  'bien',
  'entendido',
  'enterado',
  'enterada',
  'de acuerdo',
  'aqui estoy',
  'aqui ando',
  'aqui sigo',
  'aca estoy',
  'estoy al pendiente',
  'quedo al pendiente',
  'al pendiente',
  'quedo atento',
  'quedo atenta',
  'estoy atento',
  'estoy atenta',
  'ahi estare',
  'alli estare',
  '👍',
  '👌',
  '🙏',
  '🙂',
  '😊',
  '☺',
  '✅',
  '🫡',
];
/** Joins two pieces («sí y gracias»), never a piece by itself. */
const NEAR_FILLERS: ReadonlySet<string> = new Set(['y']);
const MAX_NEAR_WORDS = 12;

type NearPiece = 'greet' | 'ack';
const NEAR_PIECES: ReadonlyArray<{ words: string[]; kind: NearPiece }> = [
  ...NEAR_GREETINGS.map((phrase) => ({
    words: phrase.split(' '),
    kind: 'greet' as const,
  })),
  ...NEAR_ACKS.map((phrase) => ({
    words: phrase.split(' '),
    kind: 'ack' as const,
  })),
].sort((a, b) => b.words.length - a.words.length);

/** Every word is a greeting / acknowledgement piece: which kind, or null. */
function ackOrGreeting(words: readonly string[]): 'ack' | 'greeting' | null {
  if (words.length === 0 || words.length > MAX_NEAR_WORDS) return null;
  let ack = false;
  let piece = false;
  let index = 0;
  while (index < words.length) {
    const word = words[index];
    if (isYes(word) || word === 'sip' || word === 'simon') {
      ack = true;
      piece = true;
      index += 1;
      continue;
    }
    const match = NEAR_PIECES.find((candidate) =>
      candidate.words.every((part, offset) => words[index + offset] === part),
    );
    if (match !== undefined) {
      if (match.kind === 'ack') ack = true;
      piece = true;
      index += match.words.length;
      continue;
    }
    if (NEAR_FILLERS.has(word)) {
      index += 1;
      continue;
    }
    return null;
  }
  if (!piece) return null;
  return ack ? 'ack' : 'greeting';
}

const WAITING = anchored(
  '(?:y )?ya (?:me )?(?:van a (?:atender|escribir|contactar)|atienden|escriben)',
  'me van a (?:atender|escribir|contactar)',
  '(?:cuando|a que hora) me (?:van a )?(?:atender|atienden|escribir|escriben|contactar|contactan)',
  '(?:sigo|estoy|seguimos|aun estoy|todavia estoy|aqui sigo|aca sigo) esperando',
  'nadie me (?:ha escrito|escribe|ha contactado|contacta|ha atendido|atiende)',
  '(?:aun |todavia |ya )?no me (?:han escrito|escriben|han contactado|contactan|han atendido|atienden)',
  'ya es (?:la )?hora',
  'ya paso la hora',
  'hay alguien(?: ahi| alli)?',
);

const LATER =
  '(?:mas tarde|despues|luego|al rato|mas al rato|otro dia|manana|a las \\d{1,2}(?: \\d{2})?(?: (?:a m|p m|am|pm))?)';
const RESCHEDULE_HINT = anchored(
  '(?:(?:pero |es que )?(?:ya |hoy |creo que |al final )?no (?:voy a poder|podre|puedo)(?: hoy| ahorita| a esa hora| a la hora)?)',
  'mejor (?:otro dia|otro rato|en otro momento|otra hora|otro horario|mas tarde|despues|manana)',
  '(?:es que )?se me (?:complico|atraveso algo|hizo tarde|cruzo algo)',
  '(?:voy a llegar|llego|llegare) tarde',
  `(?:me )?(?:pueden|puede|podrian|podria|podran) (?:escribir|contactar|marcar|llamar|atender)(?:me)? ${LATER}`,
  `(?:mejor )?(?:escribanme|escribame|contactenme|contacteme) ${LATER}`,
);

const NOT_NEEDED = anchored(
  'ya no (?:lo |la )?(?:necesito|ocupo|requiero)',
  'ya no (?:es|sera) necesario',
  'ya no hace falta',
  'ya no se necesita',
  'ya (?:lo |la )?(?:resolvi|solucione|arregle)',
  'ya se (?:resolvio|soluciono|arreglo)',
);

/** S15a: which near-appointment reply the whole message is, or null. The
 *  caller asks it ONLY with an open appointment inside the window. */
export function parseNearAppointmentReply(
  text: string,
): NearAppointmentReply | null {
  if (typeof text !== 'string' || text.length > MAX_LENGTH * 2) return null;
  const normalized = normalizeNear(text);
  if (normalized === '' || normalized.length > MAX_LENGTH) return null;
  // Naming the appointment is an explicit intent (or the agent's).
  if (/(?:^| )cita(?: |$)/.test(normalized)) return null;
  if (NOT_NEEDED.test(normalized)) return 'not_needed';
  if (RESCHEDULE_HINT.test(normalized)) return 'reschedule';
  if (WAITING.test(normalized)) return 'waiting';
  return ackOrGreeting(normalized.split(' ').filter(Boolean));
}

const CANCEL_YES_WORDS: ReadonlySet<string> = new Set([
  'claro',
  'ok',
  'okay',
  'va',
  'dale',
  'simon',
  'andale',
  'adelante',
  'cancelala',
  'cancelela',
  'cancelarla',
]);
const CANCEL_NO_WORDS: ReadonlySet<string> = new Set([
  'mantenla',
  'mantengala',
  'mantenerla',
  'dejala',
  'dejela',
  'asi',
]);
const CANCEL_FILLERS: ReadonlySet<string> = new Set([
  'por',
  'favor',
  'porfa',
  'gracias',
  'mejor',
]);

/**
 * S15a case 4: the typed answer to «¿Quiere que cancele su cita…?»: `yes`
 * («sí», «sí, por favor», «sí, cancélala»), `no` («no», «no, gracias»,
 * «mejor no», «no, mantenla»), or null for anything else (a mixed or longer
 * message goes on to the normal flow).
 */
export function parseCancelAnswer(text: string): 'yes' | 'no' | null {
  if (typeof text !== 'string' || text.length > MAX_LENGTH * 2) return null;
  const words = normalize(text).split(' ').filter(Boolean);
  if (words.length === 0 || words.length > MAX_CONFIRM_WORDS) return null;
  let yes = false;
  let no = false;
  for (const word of words) {
    if (isYes(word) || CANCEL_YES_WORDS.has(word)) yes = true;
    else if (word === 'no' || CANCEL_NO_WORDS.has(word)) no = true;
    else if (!CANCEL_FILLERS.has(word)) return null;
  }
  if (yes === no) return null;
  return yes ? 'yes' : 'no';
}
