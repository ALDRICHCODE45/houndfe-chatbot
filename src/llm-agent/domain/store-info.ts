import type { BranchInfo } from '../../chatbot-api/domain/dtos/branch.dto';
import { customerOwnText } from './customer-style';
import { bold, plain, storeLines } from './whatsapp-format';

/**
 * natural-language T18 (S22a), live step 4: «¿a qué hora me atienden?» was
 * answered with the whole store block (name, address, hours, pin). The
 * store answer now starts with what was asked:
 *  - hours («¿a qué hora abren?», «¿hasta qué hora están?») → today's
 *    status, the week's hours, then a short location line that offers the
 *    pin («¿Le comparto la ubicación?»);
 *  - location («¿dónde están?», «¿me pasa la dirección?») → the name and
 *    the address (the pin rides on it, as before);
 *  - both, or neither («¿puedo pasar a recoger?») → the full block.
 * Every value comes from the backend branch read; nothing is invented.
 */
export type StoreInfoFocus = 'hours' | 'location' | 'all';

/** Lower case, no accents (the customer's own words only). */
const fold = (text: string): string =>
  customerOwnText(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const ASKS_HOURS =
  /\b(?:hora|horas|horario|horarios|abren|abre|abres|abierto|abierta|abiertos|abiertas|cierran|cierra|cierras|cerrado|cerrada|cerrados|atienden|atiende|atiendes)\b/;
const ASKS_LOCATION =
  /\b(?:donde|direccion|ubicacion|ubicados|ubicadas|ubican|quedan|queda|mapa|como llego|como llegar)\b/;

export function storeInfoFocus(text: string): StoreInfoFocus {
  const own = fold(text);
  const hours = ASKS_HOURS.test(own);
  const location = ASKS_LOCATION.test(own);
  if (hours && !location) return 'hours';
  if (location && !hours) return 'location';
  return 'all';
}

/** The offer that closes the hours answer (a «sí» sends the address + pin). */
export const STORE_LOCATION_OFFER = '¿Le comparto la ubicación?';

type Hours = NonNullable<BranchInfo['hours']>;
type Day = Hours['days'][number]['day'];
const WEEK: readonly Day[] = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
];
const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Weekday index and «HH:MM» of `now` in the branch time zone; `null` if unknown. */
function localNow(
  timeZone: string,
  now: Date,
): { weekday: number; clock: string } | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const get = (type: string) =>
      parts.find((part) => part.type === type)?.value;
    const weekday = WEEKDAY_INDEX[get('weekday') ?? ''];
    const hour = get('hour');
    const minute = get('minute');
    if (weekday === undefined || hour === undefined || minute === undefined)
      return null;
    return { weekday, clock: `${hour.padStart(2, '0')}:${minute}` };
  } catch {
    return null;
  }
}

const rangesText = (ranges: Hours['days'][number]['ranges']): string =>
  ranges.map((range) => `de ${range.open} a ${range.close}`).join(' y ');

/**
 * Today's status in the branch time zone: «Hoy abrimos de 09:00 a 14:00 y
 * de 16:00 a 19:30.»; after the last range «Hoy ya cerramos; mañana abrimos
 * a las 09:00.»; a closed day «Hoy no abrimos; mañana abrimos a las 09:00.»
 * («mañana…» only when tomorrow opens). `null` without structured days or
 * with an unknown time zone (never a wrong day).
 */
export function todayHoursLine(hours: Hours, now: Date): string | null {
  if (hours.days.length === 0) return null;
  const local = localNow(hours.timeZone, now);
  if (local === null) return null;
  const dayOf = (index: number) =>
    hours.days.find((day) => day.day === WEEK[index % 7]);
  const today = dayOf(local.weekday);
  if (today === undefined) return null;
  const tomorrow = dayOf(local.weekday + 1);
  const tomorrowOpen =
    tomorrow !== undefined && !tomorrow.closed && tomorrow.ranges.length > 0
      ? `mañana abrimos a las ${tomorrow.ranges[0].open}.`
      : null;
  const closedLine = (lead: string) =>
    tomorrowOpen === null ? `${lead}.` : `${lead}; ${tomorrowOpen}`;
  if (today.closed || today.ranges.length === 0)
    return closedLine('Hoy no abrimos');
  const lastClose = today.ranges[today.ranges.length - 1].close;
  if (local.clock >= lastClose) return closedLine('Hoy ya cerramos');
  return `Hoy abrimos ${rangesText(today.ranges)}.`;
}

const withoutFinalDot = (text: string): string =>
  text.trim().replace(/\.+$/, '').trim();

/**
 * The hours answer: today's status (when the days are known), the bold
 * «Horario:» line, then «Estamos en *<sucursal>*. ¿Le comparto la
 * ubicación?» when there is an address or a pin to share. `null` without
 * hours (the caller sends the full block).
 */
export function storeHoursReply(
  branch: BranchInfo,
  now: Date,
): { text: string; offersLocation: boolean } | null {
  if (branch.hours === null) return null;
  const summary = plain(branch.hours.summary);
  if (summary === '') return null;
  const today = todayHoursLine(branch.hours, now);
  const lines = [
    ...(today === null ? [] : [today]),
    `${bold('Horario:')} ${summary}`,
  ];
  const offersLocation = branch.address !== null || branch.location !== null;
  if (!offersLocation) return { text: lines.join('\n'), offersLocation };
  const name = withoutFinalDot(plain(branch.name));
  const place =
    name === '' ? 'Estamos en la tienda.' : `Estamos en ${bold(name)}.`;
  return {
    text: [...lines, '', `${place} ${STORE_LOCATION_OFFER}`].join('\n'),
    offersLocation,
  };
}

/**
 * The location answer: «<lead>*<sucursal>*» and the address (no hours
 * line). `null` without an address (the caller sends the full block).
 */
export function storeLocationReply(
  branch: BranchInfo,
  lead: string,
): string | null {
  if (branch.address === null) return null;
  return storeLines(lead, { ...branch, hours: null }).join('\n');
}

/** Words that make an hours question about an order or an appointment. */
const ABOUT_SOMETHING_ELSE =
  /\b(?:pedido|pedidos|orden|cita|entrega|envio|llega|llegan|paquete|apartado|pago|pagar)\b/;

/**
 * T18 (S22a), sim: the customer asks for the store's hours or location
 * (not about an order, a delivery or an appointment).
 */
/** The customer gives their own address or location (not a question). */
const OWN_PLACE =
  /\b(?:mi|mis|nuestra|nuestro)\s+(?:direccion|ubicacion|casa|domicilio)\b/;
const ASKS =
  /[?¿]|\b(?:donde|cual|cuales|que|me (?:pasa|da|manda|comparte)|pasame|mandame)\b/;

export function asksStoreInfo(text: string): boolean {
  const own = fold(text);
  const raw = customerOwnText(text);
  return (
    (ASKS_HOURS.test(own) || ASKS_LOCATION.test(own)) &&
    (ASKS.test(own) || /[?¿]/.test(raw)) &&
    !OWN_PLACE.test(own) &&
    !ABOUT_SOMETHING_ELSE.test(own)
  );
}

/** A model text that states hours or an address («09:00», «Horario», «Av.»). */
const STATES_STORE =
  /\b\d{1,2}:\d{2}\b|\b(?:horario|abrimos|cerramos)\b|\b(?:av\.?|avenida|calle|blvd\.?|boulevard|calzada)\s+[\p{L}\d][^\n]*\d/u;

/**
 * T18 (S22a), sim: with the store already in the history the live model
 * wrote the hours (and once an address) from memory instead of calling
 * getStoreInfo. Such a text is replaced by the server store answer.
 */
export function statesStoreInfo(modelText: string): boolean {
  return STATES_STORE.test(
    modelText.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(),
  );
}
