/**
 * NL T5 (audit S24a/S28): the optional envelope a wrapped RESTOCK/EXPIRATION
 * create sends next to today's human-decisions body, so the POS request is
 * linked to the customer and the conversation and says what the customer
 * needs (never «Cliente sin vincular» / «El bot no dejó más detalles»).
 * Pure: no I/O, never throws for a string sender. Every key is optional for
 * wrapped subtypes, so an unusable piece is omitted instead of failing.
 */
import {
  formatBulkQuantity,
  type BulkUnit,
} from '../../chatbot-api/domain/dtos/bulk-quantity';
import { conversationRefFor } from '../../backend-outbox/domain/backend-outbox';
import {
  HUMAN_REQUEST_CONVERSATION_REF_MAX_LENGTH,
  HUMAN_REQUEST_NEEDS_MAX_LENGTH,
  type HumanRequestContext,
  type WrappedIntakeEnvelope,
} from '../../chatbot-api/domain/dtos/human-requests.dto';
import { parseMexicanWhatsAppPhone } from '../../sale-flow/domain/mexican-whatsapp-phone';

export interface WrappedRequestEnvelopeInput {
  /** Raw Meta wa_id of the customer. */
  readonly senderId: string;
  /** The turn's time: the customer's message is the one being handled now. */
  readonly now: Date;
  readonly needs?: string | null;
  readonly context?: HumanRequestContext;
  readonly triggerWaMessageId?: string | null;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]+/g;
// eslint-disable-next-line no-control-regex
const HAS_CONTROL = /[\u0000-\u001f\u007f]/;

/** Plain one-line text within the contract bound, or null. */
export function plainNeeds(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (text === '') return null;
  return text.slice(0, HUMAN_REQUEST_NEEDS_MAX_LENGTH);
}

export function buildWrappedRequestEnvelope(
  input: WrappedRequestEnvelopeInput,
): WrappedIntakeEnvelope {
  const phone = parseMexicanWhatsAppPhone(input.senderId);
  const ref =
    typeof input.senderId === 'string' && input.senderId.trim() !== ''
      ? conversationRefFor(input.senderId)
      : null;
  const at = input.now.getTime();
  const needs = plainNeeds(input.needs);
  const context = input.context ?? {};
  const trigger = input.triggerWaMessageId;
  return {
    ...(phone === null
      ? {}
      : {
          customer: {
            phoneCountryCode: phone.phoneCountryCode,
            phone: phone.phone,
          },
        }),
    ...(ref !== null &&
    ref.length <= HUMAN_REQUEST_CONVERSATION_REF_MAX_LENGTH &&
    !HAS_CONTROL.test(ref)
      ? { conversationRef: ref }
      : {}),
    ...(Number.isFinite(at)
      ? { lastCustomerMessageAt: new Date(at).toISOString() }
      : {}),
    ...(needs === null ? {} : { needs }),
    ...(Object.keys(context).length === 0 ? {} : { context }),
    ...(typeof trigger === 'string' && trigger.trim() !== ''
      ? { triggerWaMessageId: trigger }
      : {}),
  };
}

/**
 * RESTOCK: what the customer is waiting for, with the count they stated.
 * natural-language T23 (S25c): for a product sold in bulk the intake's
 * `requestedQuantity` is in base units (grams); the line says the kilos
 * («Quiere 2.5 kg.»).
 */
export function restockNeeds(
  productName: string,
  requestedQuantity: number | null,
  bulk: BulkUnit | null = null,
): string {
  const base = `El cliente pregunta cuándo vuelve a haber «${productName}».`;
  if (requestedQuantity === null) return base;
  if (bulk !== null)
    return `${base} Quiere ${formatBulkQuantity(requestedQuantity / bulk.scale, bulk.unit)}.`;
  return `${base} Quiere ${requestedQuantity} ${requestedQuantity === 1 ? 'unidad' : 'unidades'}.`;
}

/** EXPIRATION: which product's expiration date the customer asks for. */
export function expirationNeeds(label: string | null): string {
  return label === null
    ? 'El cliente pregunta la fecha de caducidad del producto.'
    : `El cliente pregunta la fecha de caducidad de «${label}».`;
}

/** Context ids from the trusted intake subject (never prices). */
export function subjectContext(
  productId: string,
  variantId: string | null,
  quantity?: number | null,
): HumanRequestContext {
  return {
    productIds: [productId],
    ...(variantId === null ? {} : { variantIds: [variantId] }),
    ...(typeof quantity === 'number' ? { quantity } : {}),
  };
}
