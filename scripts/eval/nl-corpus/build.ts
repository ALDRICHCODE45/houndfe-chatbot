import type { NlCase, NlCaseInput, NlIntent, NlOutcome } from './types';

type Item = string | ({ text: string } & Partial<NlCaseInput>);

/**
 * One intent's cases: `base` gives the defaults, each item is a phrasing
 * (or a phrasing with its own state / expect / forbid / note).
 */
export function group(
  intent: NlIntent,
  base: Omit<NlCaseInput, 'text'>,
  items: readonly Item[],
): NlCase[] {
  return items.map((item, index) => {
    const own = typeof item === 'string' ? { text: item } : item;
    return {
      id: `${intent}#${index + 1}`,
      intent,
      ...base,
      ...own,
    };
  });
}

// Expected outcomes shared by several groups.
export const BO_STATUS: readonly NlOutcome[] = [
  'route:backorder.status',
  'tool:getMyOrders',
];
export const BO_CANCEL: readonly NlOutcome[] = [
  'route:backorder.cancel',
  'tool:cancelMyBackorder',
];
export const BO_CONFIRM: readonly NlOutcome[] = [
  'route:backorder.confirm',
  'tool:confirmMyBackorder',
];
export const ORDER_STATUS: readonly NlOutcome[] = [
  'route:order.request',
  'tool:getMyOrders',
];
/**
 * natural-language T11 (S12): the detail of one order — the follow-up route
 * (folio of the bot's last message), the backorder status route (one
 * backorder) or getMyOrders with that folio.
 */
export const ORDER_DETAIL: readonly NlOutcome[] = [
  'route:order.detail',
  'route:backorder.status',
  'tool:getMyOrders',
];
export const HUMAN: readonly NlOutcome[] = [
  'route:talk-to-human',
  'tool:talkToHuman',
];
export const CHECKOUT: readonly NlOutcome[] = [
  'route:checkout.fulfilment-question',
  'tool:chooseStorePickup',
  'tool:requestShippingQuote',
  'tool:lookupCheckoutCustomer',
  'tool:selectCheckoutAddress',
  'tool:confirmCheckoutDetails',
  'tool:reviewCheckout',
  'tool:prepareOrder',
];
/**
 * T6: the restock consent question, from the options message («¿Quiere que
 * le pregunte al equipo cuándo vuelve a llegar?») or from the preparation
 * («¿Quiere que consulte si hay una fecha estimada de reposición?»).
 */
export const RESTOCK_CONSENT =
  /(?:pregunte|pregunto) al equipo cu[aá]ndo (?:nos )?vuelve a llegar|consulte si hay una fecha estimada de reposici[oó]n|le averiguo cu[aá]ndo nos vuelve a llegar/i;
/** A time like «11:00 a. m.» / «4:30 pm» in a model reply. */
export const MENTIONS_TIME = /\b\d{1,2}:\d{2}\s*(?:a|p)\.?\s*m\b/i;
/** The fixture store hours (Lunes a sábado 09:00–19:00, domingo 10–14). */
export const MENTIONS_HOURS =
  /\b(?:0?9|19|10|14)(?::00)?\b|7\s*(?:p|de la tarde)/i;
