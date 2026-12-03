import type {
  ChatbotApiClient,
  HumanRequestsClient,
  ShippingChargeDecisionsClient,
} from '../domain/chatbot-api.client';
import type { ShippingChargeDecision } from '../domain/dtos/human-decisions-shipping-charge.dto';
import type {
  RestockApplicationOutcomeAck,
  RestockApplicationOutcomeRequest,
} from '../domain/dtos/human-decisions.dto';
import type {
  CreateHumanRequestInput,
  CreateHumanRequestResult,
} from '../domain/dtos/human-requests.dto';

type Step<T> = T | Error;

function next<T>(queue: Array<Step<T>>, label: string): Promise<T> {
  const step = queue.shift();
  if (step === undefined)
    return Promise.reject(new Error(`no ${label} queued`));
  return step instanceof Error ? Promise.reject(step) : Promise.resolve(step);
}

/** In-memory SHIPPING_CHARGE cycle for unit tests (intake through the
 *  wrapper, decision poll, DELIVERY_ZONE-style ACK): queued results,
 *  recorded calls. */
export class FakeShippingChargeClient
  implements
    Pick<HumanRequestsClient, 'createHumanRequest'>,
    ShippingChargeDecisionsClient,
    Pick<ChatbotApiClient, 'recordRestockApplicationOutcome'>
{
  readonly createCalls: CreateHumanRequestInput[] = [];
  readonly decisionCalls: string[] = [];
  readonly ackCalls: Array<{
    decisionId: string;
    request: RestockApplicationOutcomeRequest;
  }> = [];
  private readonly creates: Array<Step<CreateHumanRequestResult>> = [];
  private readonly decisions: Array<Step<ShippingChargeDecision>> = [];
  private readonly acks: Array<Step<RestockApplicationOutcomeAck>> = [];

  enqueueCreate(result: Step<CreateHumanRequestResult>): this {
    this.creates.push(result);
    return this;
  }

  enqueueDecision(result: Step<ShippingChargeDecision>): this {
    this.decisions.push(result);
    return this;
  }

  enqueueAck(result: Step<RestockApplicationOutcomeAck>): this {
    this.acks.push(result);
    return this;
  }

  createHumanRequest(
    input: CreateHumanRequestInput,
  ): Promise<CreateHumanRequestResult> {
    this.createCalls.push(input);
    return next(this.creates, 'create result');
  }

  getShippingChargeDecision(
    decisionId: string,
  ): Promise<ShippingChargeDecision> {
    this.decisionCalls.push(decisionId);
    return next(this.decisions, 'decision');
  }

  recordRestockApplicationOutcome(
    decisionId: string,
    request: RestockApplicationOutcomeRequest,
  ): Promise<RestockApplicationOutcomeAck> {
    this.ackCalls.push({ decisionId, request });
    return next(this.acks, 'ACK');
  }
}
