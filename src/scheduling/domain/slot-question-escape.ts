/**
 * natural-language T22 (S25a): while the slot question waits for an answer,
 * a message that clearly asks for something else (forget my data, talk to a
 * person, an order / payment / cart question, a product question) is not an
 * unclear slot answer. The policy drops the offer and the normal turn
 * answers it, instead of «no entendí qué horario prefiere».
 *
 * Only consulted after the slot parser found no offered slot, so a real
 * choice («el 2», «mañana a las 10») always books first.
 */
import { isForgetDataRequest } from '../../llm-agent/domain/forget-data-request';
import { isTalkToHumanRequest } from '../../whatsapp/domain/talk-to-human-intent';

const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** Orders, payments, delivery, the cart. */
const ORDER_WORDS =
  /\b(?:pedidos?|apartad[oa]s?|aparte|folio|compra|carrito|pagar|pago|pague|transferencia|comprobante|debo|adeudo|envio|paqueteria|guia|entrega|llego|ya llego)\b/;
/** A product / catalog question. */
const PRODUCT_WORDS =
  /\b(?:tienen|tienes|venden|vendes|manejan|precio|cuesta|cuestan|cuanto sale|busco|quiero comprar|croquetas|alimento|arena|juguete|arnes|correa|collar|shampoo|medicamento|vacuna)\b/;

export function isClearNewIntent(text: string): boolean {
  if (text.trim() === '') return false;
  if (isForgetDataRequest(text) || isTalkToHumanRequest(text)) return true;
  const folded = fold(text);
  return ORDER_WORDS.test(folded) || PRODUCT_WORDS.test(folded);
}
