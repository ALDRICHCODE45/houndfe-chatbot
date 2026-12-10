/**
 * llm-cost-caching S2: prompt-caching layout of the model calls.
 *
 * OpenAI caches the longest identical request prefix (tools, then the
 * system prompt, then the messages) from 1024 tokens on. The agent keeps
 * that prefix identical across customers and turns: every tool declared in
 * a fixed order with stable descriptions, the static instructions first,
 * and every per-customer / per-turn datum in ONE final block
 * (`turnContextBlock`). `prompt_cache_key` routes the calls that share a
 * prefix to the same cache.
 */

/**
 * S2(3): the agent turn, its forced-search retry and the tool-free render
 * share the static prefix. Bump the version when the static prompt or the
 * declared tools change.
 */
export const AGENT_PROMPT_CACHE_KEY = 'houndfe-agent-v1';
/** S2(3): the RESTOCK consent classifier (its own fixed prompt). */
export const RESTOCK_CLASSIFIER_CACHE_KEY = 'houndfe-restock-classifier-v1';
/** S2(3): the product-photo describer (its own fixed prompt). */
export const PRODUCT_IMAGE_CACHE_KEY = 'houndfe-product-image-v1';
/** S2(3): the transfer-receipt extraction (its own fixed prompt). */
export const RECEIPT_VISION_CACHE_KEY = 'houndfe-receipt-vision-v1';

/** The error code of a declared tool that does not apply in this state. */
export const TOOL_NOT_AVAILABLE_NOW = 'not_available_now';

/** S2(1): the header of the final per-turn block of the system prompt. */
export const TURN_CONTEXT_HEADER =
  'Contexto de este turno (datos del cliente y del momento; cambian en cada mensaje):';

/**
 * S2(2): when each always-declared, state-gated tool applies (one clause per
 * tool, fixed order).
 */
const GATED_TOOL_CLAUSES: ReadonlyArray<readonly [string, string]> = [
  ['getPaymentDetails', 'getPaymentDetails solo si hay un pedido por pagar'],
  [
    'choosePayInStore',
    'choosePayInStore solo con un pedido registrado sin pagar que se puede pagar en tienda',
  ],
  ['reportPayment', 'reportPayment solo con un pedido registrado'],
  [
    'cancelMyOrder',
    'cancelMyOrder solo si el cliente tiene un pedido registrado',
  ],
  [
    'withdrawMyCancelRequest',
    'withdrawMyCancelRequest solo con una cancelación en revisión',
  ],
  [
    'confirmMyBackorder',
    'confirmMyBackorder solo con un apartado que ya llegó',
  ],
  ['changeAppointment', 'changeAppointment solo con una cita abierta'],
  ['cancelAppointment', 'cancelAppointment solo con una cita abierta'],
  ['getMyAppointment', 'getMyAppointment solo con una cita abierta'],
  ['askWhichPet', 'askWhichPet solo si el cliente tiene dos o más mascotas'],
  [
    'suggestComplement',
    'suggestComplement solo si la aplicación permite sugerir en este turno',
  ],
  [
    'declineSuggestions',
    'declineSuggestions solo si la aplicación puede guardar la preferencia',
  ],
  [
    'prepareRestock',
    'prepareRestock solo si la consulta de reposición se puede preparar en este turno',
  ],
  [
    'prepareExpiration',
    'prepareExpiration solo si la consulta de caducidad se puede preparar en este turno',
  ],
];

/**
 * S2(2): static rule for the declared tools that only apply in some states
 * (only the ones this deployment declares; '' when none): the turn context
 * names the ones not callable now.
 */
export function toolAvailabilityRule(declared: readonly string[]): string {
  const clauses = GATED_TOOL_CLAUSES.filter(([name]) =>
    declared.includes(name),
  ).map(([, clause]) => clause);
  if (clauses.length === 0) return '';
  return (
    '\n\nDisponibilidad de herramientas: algunas solo aplican en ciertos ' +
    `momentos: ${clauses.join('; ')}. El contexto de este turno, al final, ` +
    'dice cuáles no están disponibles ahora: nunca las llame ni prometa lo ' +
    `que hacen. Si una herramienta responde ${TOOL_NOT_AVAILABLE_NOW}, ` +
    'conteste con lo que sí sabe.'
  );
}

/** S2(1): the final per-turn block (header + the turn's parts, in order). */
export function turnContextBlock(parts: readonly string[]): string {
  return `\n\n${TURN_CONTEXT_HEADER}${parts.join('')}`;
}

/** S2(2): the turn-context line naming the declared tools not callable now. */
export function unavailableToolsLine(names: readonly string[]): string {
  if (names.length === 0) return '';
  return (
    `\nHerramientas no disponibles en este turno (no las llame ni prometa lo que hacen): ${names.join(', ')}.` +
    (names.includes('prepareRestock')
      ? ' No prometa registro, contacto ni reservación de reposición.'
      : '')
  );
}
