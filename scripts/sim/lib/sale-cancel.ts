/**
 * natural-language T19b (S23): shared steps of the cancel scenarios
 * (95-cancel-unpaid, 96-cancel-paid). A FRESH customer places its own pickup
 * order inside the scenario, so the seed customer Mariana's sales are never
 * touched. Backend reads use the sim's service key (read-only GETs).
 */
import { readFileSync } from 'node:fs';
import { readableText, type GraphEvent } from './events';
import type { Step } from '../scenario';

/** Cart → [Recoger en tienda] → name → summary → [✅ Confirmar pedido]. */
export const PLACE_PICKUP_ORDER: Step[] = [
  { send: 'Hola, quiero 1 bolsa de croquetas adulto pollo 4 kg' },
  { expect: { contains: 'Croquetas Adulto Pollo 4 kg (sim)' } },
  { send: 'sí, agrégalo' },
  { expect: { buttons: ['Terminar mi compra'] } },
  { send: 'quiero comprar' },
  { expect: { buttons: ['Recoger en tienda'] } },
  { tap: 'Recoger en tienda' },
  { expect: { regex: '/nombre/i' } },
  // Simulator finding (pre-existing, model): a bare «Carla Prueba» or
  // «Me llamo Carla Prueba» sometimes gets the delivery-address question for
  // a pickup order; repeating «lo recojo en la tienda» keeps it on pickup.
  { send: 'Me llamo Carla Prueba, lo recojo en la tienda' },
  { expect: { buttons: ['✅ Confirmar pedido'] } },
  { tap: '✅ Confirmar pedido' },
  { expect: { regex: '/A-\\d{6}-\\d{6}/' } },
];

/** The newest A- folio the bot sent to this customer. */
export function placedFolio(events: GraphEvent[], waId: string): string {
  const folios = events
    .filter((event) => event.to === waId)
    .flatMap((event) => readableText(event).match(/A-\d{6}-\d{6}/g) ?? []);
  const folio = folios.at(-1);
  if (folio === undefined) throw new Error('no A- folio sent to the customer');
  return folio;
}

function serviceKey(): string {
  const direct = process.env.SERVICE_KEY;
  if (direct) return direct;
  const file = process.env.SIM_SERVICE_KEY_FILE;
  if (!file) throw new Error('no SERVICE_KEY / SIM_SERVICE_KEY_FILE');
  return readFileSync(file, 'utf8').trim();
}

export function headers(): Record<string, string> {
  const out: Record<string, string> = {
    Authorization: `Bearer ${serviceKey()}`,
  };
  if (process.env.CHATBOT_API_BRANCH_ID)
    out['X-Branch-Id'] = process.env.CHATBOT_API_BRANCH_ID;
  return out;
}

export interface HistoryRow {
  saleId: string;
  folio: string | null;
  paidCents: number;
  totalCents: number;
  cancellable?: boolean;
  cancelBlockReason?: string | null;
  /** T19i: the payments (STORE_CREDIT for store credit applied). */
  payments?: Array<{ method: string; amountCents: number }>;
  /** T19e (backend T2): the open CANCELLATION request. */
  pendingCancellation?: {
    requestId: string;
    folio: string | null;
    requestedAt: string | null;
  } | null;
}

/** The customer's order history from the backend (by phone). */
export async function backendHistory(waId: string): Promise<HistoryRow[]> {
  const base = process.env.CHATBOT_API_BASE_URL ?? '';
  const phone = waId.replace(/^521/, '');
  const res = await fetch(
    `${base}/chatbot-api/customers/by-phone/${phone}/orders?phoneCountryCode=52`,
    { headers: headers() },
  );
  if (!res.ok) throw new Error(`GET order history answered ${res.status}`);
  return (await res.json()) as HistoryRow[];
}

/** The listed order with this folio, or `null` (cancelled ones disappear). */
export async function historyOrder(
  waId: string,
  folio: string,
): Promise<HistoryRow | null> {
  return (await backendHistory(waId)).find((o) => o.folio === folio) ?? null;
}
