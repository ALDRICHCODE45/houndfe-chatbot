/** EXPIRATION intake only; never polls, sends or ACKs. Registration requires a
 * confirmed receipt and durable local association; failures never imply success.
 */
import { Logger } from '@nestjs/common';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import type { StockCheckResponse } from '../../chatbot-api/domain/dtos/catalog.dto';
import { CatalogSession } from '../../conversation/domain/catalog-references';
import { preflightExpirationSubject } from '../../human-decisions/application/expiration-subject-preflight';
import type { ExpirationPostOrchestrator } from '../../human-decisions/application/expiration-post-orchestrator.service';
import type { SharedReservationPort } from '../../human-decisions/domain/shared-reservation';
import { bindExpirationInboundEvent } from '../../human-decisions/domain/expiration-source-identity';
import { expirationNeeds } from '../../human-decisions/domain/wrapped-request-envelope';

export const MINIMAL_EXPIRATION_SESSION_TTL_MS = 5 * 60 * 1000;
export const MINIMAL_EXPIRATION_CAUTIOUS_REPLY =
  'Por ahora no puedo registrar esa consulta de información.';
export const MINIMAL_EXPIRATION_CLARIFY_REPLY =
  '¿Me confirma la presentación exacta del producto?';

export const MINIMAL_EXPIRATION_OPEN_LIMIT_REPLY =
  'Ya tiene varias consultas abiertas con el equipo. En cuanto se resuelva ' +
  'alguna, con gusto registro esta.';

export type MinimalExpirationOutcome = {
  readonly kind:
    | 'registered'
    | 'existing'
    | 'clarify'
    | 'open_limit'
    | 'unavailable';
  readonly reply: string;
};

export interface MinimalExpirationDeps {
  readonly chatbotApi: Pick<ChatbotApiClient, 'getStock'>;
  readonly reservations: Pick<SharedReservationPort, 'reserve'>;
  readonly orchestrator: Pick<
    ExpirationPostOrchestrator,
    'orchestrateExpirationPost'
  >;
  readonly clock?: () => number;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const unavailable = (): MinimalExpirationOutcome => ({
  kind: 'unavailable',
  reply: MINIMAL_EXPIRATION_CAUTIOUS_REPLY,
});

/** Trusted catalog label of the grounded subject, or null. */
function subjectLabel(
  stock: StockCheckResponse,
  variantId: string | null,
): string | null {
  const name = typeof stock.name === 'string' ? stock.name.trim() : '';
  if (name === '') return null;
  if (variantId === null) return name;
  const variant = stock.variants.find((v) => v.variantId === variantId);
  const variantName =
    typeof variant?.name === 'string' ? variant.name.trim() : '';
  return variantName === '' ? name : `${name} (${variantName})`;
}

export class MinimalExpirationRequestService {
  private readonly logger = new Logger(MinimalExpirationRequestService.name);
  private readonly clock: () => number;
  constructor(private readonly deps: MinimalExpirationDeps) {
    this.clock = deps.clock ?? (() => Date.now());
  }
  async prepare(input: {
    readonly senderId: string;
    readonly inboundEvent: unknown;
    readonly allowedProductIds: ReadonlySet<string>;
    readonly productId: string;
    readonly variantId?: string;
  }): Promise<MinimalExpirationOutcome> {
    let stage: 'validation' | 'stock' | 'grounding' | 'reservation' | 'post' =
      'validation';
    const reject = (
      reason:
        | 'invalid_product_id'
        | 'invalid_variant_id'
        | 'unknown_product'
        | 'invalid_stock'
        | 'subject_blocked'
        | 'reservation_not_claimed'
        | 'receipt_not_recorded'
        | 'exception',
      shape?: 'absent' | 'null' | 'wrong_type' | 'invalid_format',
    ) => {
      // Fixed codes only: never log input, adapter reasons or raw exceptions.
      this.logger.warn(
        `expiration_intake stage=${stage} reason=${reason}${shape === undefined ? '' : ` shape=${shape}`}`,
      );
      return unavailable();
    };
    const invalidShape = (value: unknown) => {
      if (value === undefined) return 'absent';
      if (value === null) return 'null';
      return typeof value === 'string' ? 'invalid_format' : 'wrong_type';
    };
    try {
      if (!UUID.test(input.productId))
        return reject('invalid_product_id', invalidShape(input.productId));
      if (input.variantId !== undefined && !UUID.test(input.variantId)) {
        return reject('invalid_variant_id', invalidShape(input.variantId));
      }
      if (!input.allowedProductIds.has(input.productId))
        return reject('unknown_product');
      stage = 'stock';
      let stock: StockCheckResponse;
      try {
        stock = await this.deps.chatbotApi.getStock(input.productId);
      } catch {
        return reject('exception');
      }
      const variants = stock.variants;
      if (stock.productId !== input.productId || !Array.isArray(variants)) {
        return reject('invalid_stock');
      }
      stage = 'grounding';
      const session = new CatalogSession(
        input.senderId,
        MINIMAL_EXPIRATION_SESSION_TTL_MS,
        0,
        undefined,
        [],
        this.clock,
      );
      session.installSearch(session.beginSearch(), [stock]);
      const grounded = preflightExpirationSubject({
        senderId: input.senderId,
        catalogSession: session,
        inboundEvent: input.inboundEvent,
        candidate: {
          productId: input.productId,
          variantId:
            input.variantId ?? (variants.length === 0 ? null : undefined),
        },
      });
      if (grounded.status === 'clarification') {
        return { kind: 'clarify', reply: MINIMAL_EXPIRATION_CLARIFY_REPLY };
      }
      if (grounded.status !== 'grounded') return reject('subject_blocked');
      const { intake } = grounded;
      stage = 'reservation';
      const reserved = await this.deps.reservations.reserve({
        senderId: input.senderId,
        route: 'EXPIRATION',
        requestKey: intake.sourceRequestId,
        intake,
      });
      if (reserved.action === 'limit_reached') {
        this.logger.warn(
          'expiration_intake stage=reservation reason=sender_open_limit',
        );
        return {
          kind: 'open_limit',
          reply: MINIMAL_EXPIRATION_OPEN_LIMIT_REPLY,
        };
      }
      if (reserved.action !== 'claim' && reserved.action !== 'replay') {
        return reject('reservation_not_claimed');
      }
      stage = 'post';
      // NL T5 (S24a): what the POS request shows besides the customer link.
      const trigger = bindExpirationInboundEvent(
        input.inboundEvent,
        input.senderId,
      )?.event.messageId;
      const outcome = await this.deps.orchestrator.orchestrateExpirationPost({
        senderId: input.senderId,
        sourceRequestId: intake.sourceRequestId,
        intake,
        details: {
          needs: expirationNeeds(subjectLabel(stock, intake.variantId)),
          ...(trigger === undefined ? {} : { triggerWaMessageId: trigger }),
        },
      });
      if (outcome.action === 'receipt_recorded') {
        return {
          kind: 'registered',
          reply:
            '¡Con gusto! 😊 Voy a consultar la fecha de caducidad con el equipo. En cuanto tenga la respuesta, se la comparto por aquí.',
        };
      }
      if (
        outcome.action === 'receipt_replayed' ||
        outcome.action === 'historical_receipt'
      ) {
        return {
          kind: 'existing',
          reply: 'Su consulta ya estaba registrada con el equipo de HoundFe.',
        };
      }
      return reject('receipt_not_recorded');
    } catch {
      return reject('exception');
    }
  }
}
