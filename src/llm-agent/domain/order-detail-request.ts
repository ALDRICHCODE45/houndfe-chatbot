/**
 * natural-language T11 (S12): a short question about the detail of the
 * order the bot just talked about — «¿qué productos son de ese pedido?»,
 * «¿qué pedí?», «¿cuánto era?», «¿de cuánto es?», «¿qué traía?». Pure,
 * whole-message and accent-free: after the optional lead-in and tail words,
 * the WHOLE message must be one of these questions, so a question naming a
 * product («¿cuánto cuesta el Pro Plan?»), the store («¿qué productos
 * tienen?») or shipping («¿cuánto es el envío?») never matches. The caller
 * also needs the bot's last message to name exactly one open order.
 */

const MAX_LENGTH = 80;

const normalize = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Greeting / filler before the question («oye, y…», «perdón,»). */
const LEAD =
  /^(?:(?:hola|oye|oiga|oigan|y|e|ah|ok|okay|va|pero|entonces|perdon|disculpa|disculpe|una pregunta|pregunta|otra cosa|oye y)\s+)+/;
/** Politeness after the question. */
const TAIL =
  /(?:\s+(?:porfa|por favor|plis|pls|entonces|de nuevo|otra vez|gracias))+$/;

/** «ese pedido», «del pedido», «en mi pedido», «de eso». */
const ORDER_REF =
  '(?:\\s+(?:en|de|del|dentro de|para)?\\s*(?:ese|este|el|mi|su|aquel|lo)?\\s*(?:pedido|orden|apartado|encargo|compra|eso|esto))?';

const PATTERNS: readonly RegExp[] = [
  // «qué productos son (de ese pedido)», «qué cosas traía», «qué productos tiene mi pedido».
  new RegExp(
    `^(?:que|q|qe|cuales)\\s+(?:productos|cosas|articulos)\\s+(?:son|eran|fueron|trae|traia|tiene|tenia|lleva|llevaba|incluye|incluia|vienen|venian|hay|habia|pedi|compre|encargue|aparte)${ORDER_REF}$`,
  ),
  // «qué pedí», «qué compré (en ese pedido)».
  new RegExp(
    `^(?:que|q|qe)\\s+(?:es\\s+lo\\s+que\\s+|fue\\s+lo\\s+que\\s+)?(?:pedi|compre|encargue|aparte|ordene)${ORDER_REF}$`,
  ),
  // «qué traía», «qué tiene ese pedido», «qué incluye».
  new RegExp(
    `^(?:que|q|qe)\\s+(?:traia|trae|tenia|tiene|lleva|llevaba|incluye|incluia)${ORDER_REF}$`,
  ),
  // «cuánto era», «de cuánto es», «cuánto es en total», «cuánto fue el total».
  new RegExp(
    `^(?:de\\s+|y\\s+)?cuanto\\s+(?:era|es|fue|seria|salio|quedo|da|daba|sale)(?:\\s+(?:en\\s+total|el\\s+total|total))?${ORDER_REF}$`,
  ),
  // «cuál es el total», «me das el detalle», «el desglose de ese pedido».
  new RegExp(
    `^(?:(?:cual\\s+(?:es|era)|me\\s+(?:das|da|pasas|pasa|dices|dice)|dame|pasame|digame|dime)\\s+)?(?:el\\s+)?(?:total|detalle|desglose)${ORDER_REF}$`,
  ),
  // «de qué es ese pedido», «de qué era».
  new RegExp(`^de\\s+que\\s+(?:es|era|fue)${ORDER_REF}$`),
];

export function isOrderDetailQuestion(text: unknown): boolean {
  if (typeof text !== 'string' || text.length > MAX_LENGTH) return false;
  const core = normalize(text).replace(LEAD, '').replace(TAIL, '').trim();
  if (core === '') return false;
  return PATTERNS.some((pattern) => pattern.test(core));
}
