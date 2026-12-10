/**
 * natural-language T4: one customer message through the production order of
 * routes, over in-memory stores and the eval backend fakes:
 *
 *   1. the dispatcher's talk-to-human detector (`isTalkToHumanRequest` →
 *      the real `TalkToHumanService`);
 *   2. the scheduling intents (the real `AppointmentIntentService`, the
 *      first step of the policy's `handleReply`);
 *   3. `MinimalCatalogAgentService.tryHandle` with every natural-language
 *      collaborator wired: backorder offer / manage / confirm, payment,
 *      restock, customer state reader, appointment context and the
 *      conversation actions (talk to human, change / cancel appointment).
 *
 * The agent's deterministic routes are instrumented by name: the first one
 * that answers is the turn's `route`. A route that answers before the model
 * run but is not in `AGENT_ROUTES` reads `unknown` (a failure), and a renamed
 * route method makes `buildNlWorld` throw, so the corpus never passes
 * silently against a route it cannot see.
 *
 * Not modelled (dispatcher steps before these, out of scope for wording):
 * human-mode / pending-marker short-circuits, media, taps.
 */
import type { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type {
  BackorderBot,
  BackorderClient,
  CreateBackorderInput,
} from '../../../src/backorders/domain/backorder';
import type { PayInStoreHold } from '../../../src/chatbot-api/domain/dtos/pay-in-store.dto';
import { ConversationGates } from '../../../src/conversation-gates/application/conversation-gates';
import { InMemoryConversationStore } from '../../../src/conversation/infrastructure/in-memory-conversation.store';
import { CustomerPetsService } from '../../../src/customer-profile/application/customer-pets.service';
import { CustomerProfileService } from '../../../src/customer-profile/application/customer-profile.service';
import { InMemoryLocalPetStore } from '../../../src/customer-profile/infrastructure/in-memory-local-pet.store';
import { AppointmentContextReader } from '../../../src/llm-agent/application/appointment-context.reader';
import { CostGuardService } from '../../../src/llm-agent/application/cost-guard.service';
import { CustomerStateReader } from '../../../src/llm-agent/application/customer-state.reader';
import { BackorderGates } from '../../../src/llm-agent/application/gates/backorder.gates';
import { MinimalBackorderConfirmService } from '../../../src/llm-agent/application/minimal-backorder-confirm.service';
import { MinimalBackorderManageService } from '../../../src/llm-agent/application/minimal-backorder-manage.service';
import { MinimalBackorderOfferService } from '../../../src/llm-agent/application/minimal-backorder-offer.service';
import { MinimalCartService } from '../../../src/llm-agent/application/minimal-cart.service';
import { MinimalCatalogAgentService } from '../../../src/llm-agent/application/minimal-catalog-agent.service';
import { MinimalCheckoutService } from '../../../src/llm-agent/application/minimal-checkout.service';
import { MinimalOrderService } from '../../../src/llm-agent/application/minimal-order.service';
import { MinimalPaymentService } from '../../../src/llm-agent/application/minimal-payment.service';
import { MinimalRestockRequestService } from '../../../src/llm-agent/application/minimal-restock-request.service';
import { MinimalShippingService } from '../../../src/llm-agent/application/minimal-shipping.service';
import { classifyBackorderRequest } from '../../../src/llm-agent/domain/backorder-requests';
import { parseBackorderOfferReply } from '../../../src/llm-agent/domain/backorder-offer-reply';
import {
  ConversationActionsRegistry,
  type ConversationActionReply,
} from '../../../src/llm-agent/domain/conversation-actions';
import type { GenerateTextFn } from '../../../src/llm-agent/infrastructure/generate-text.provider';
import { InMemoryMinimalCatalogSessionStore } from '../../../src/llm-agent/infrastructure/in-memory-minimal-catalog-session.store';
import { AppointmentIntentService } from '../../../src/scheduling/application/appointment-intent.service';
import { SchedulingStateService } from '../../../src/scheduling/application/scheduling-state.service';
import {
  isLooseAppointmentQuestion,
  parseAppointmentIntent,
} from '../../../src/scheduling/domain/appointment-intent';
import { TalkToHumanService } from '../../../src/whatsapp/application/talk-to-human.service';
import { isTalkToHumanRequest } from '../../../src/whatsapp/domain/talk-to-human-intent';
import {
  isClearCartRequest,
  isKeepCartRequest,
} from '../../../src/llm-agent/domain/cart-clear-request';
import type { ReplyOutcome } from '../../../src/whatsapp/domain/out-of-hours-policy';
import { EVAL_CASHIER, EVAL_SENDER, createEvalWorld } from '../harness';
import {
  EVAL_PET_BRUNO,
  EVAL_PET_MAX,
  evalCustomerLookup,
} from '../fixtures/fake-pets-client';
import {
  APPOINTMENT_REQUEST_ID,
  BO_PRODUCT_ID,
  BO_PRODUCT_NAME,
  CART_PRICE_CENTS,
  CART_PRODUCT_ID,
  CART_VARIANT_ID,
  OFFER_DECISION_ID,
  backorder,
  stateFixture,
} from './states';
import type {
  NlBeforeOracle,
  NlCase,
  NlEffect,
  NlOutcome,
  NlReplyFlag,
  NlStateName,
} from './types';

export const NL_SENDER = EVAL_SENDER;

/** The eval backend fake of one world (see `createEvalWorld`). */
export type EvalWorldApi = ReturnType<typeof createEvalWorld>['api'];

/** Agent route methods, in `handleTurn` order, and their labels. */
const AGENT_ROUTES: Record<string, (text: string) => string> = {
  // A single message never answers a live forget question: it asks it.
  answerForgetData: () => 'forget-data.ask',
  // natural-language T21 (S24b, S24c): clear / keep the cart and the
  // answer to the clear-cart question or the available-quantity offer.
  answerCartQuestions: (text) =>
    isClearCartRequest(text)
      ? 'cart.clear-ask'
      : isKeepCartRequest(text)
        ? 'cart.keep'
        : 'cart.question-answer',
  answerBackorder: (text) => {
    const answer = parseBackorderOfferReply(text);
    return answer?.kind === 'accept'
      ? 'backorder.offer.yes'
      : answer?.kind === 'decline'
        ? 'backorder.offer.no'
        : 'backorder.offer.other';
  },
  // natural-language T6: «ya llegó mi apartado, sí lo quiero» (RESERVED).
  answerBackorderConfirmWish: () => 'backorder.confirm',
  answerBackorderRequest: (text) =>
    `backorder.${classifyBackorderRequest(text)?.kind ?? 'manage'}`,
  // natural-language T11 (S12): «¿qué productos son?» about the order just named.
  answerOrderDetail: () => 'order.detail',
  // natural-language T14 (S18): «y el otro, ¿lo puedo pagar en la tienda?».
  answerOrderPayInStore: () => 'order.pay-in-store',
  // natural-language T17 (S20): «¿cómo le pago el primero?» (earlier order).
  answerOrderPayment: () => 'order.payment',
  // natural-language T18 (S22b): «sí» / «el primero» after «¿Quiere pagar
  // alguno? Le paso los datos para transferencia.» (or a tapped folio).
  answerOrdersPayOffer: () => 'order.pay-offer',
  answerBackorderConfirm: () => 'backorder.confirm',
  consumeInteractive: () => 'interactive',
  // natural-language T18 (S22a): «sí» after «¿Le comparto la ubicación?».
  answerStoreLocationOffer: () => 'store.location-offer',
  answerPetChoiceText: () => 'pet-choice',
  acceptReorder: () => 'reorder.accept',
  answerReorder: () => 'reorder.decline',
  askPaymentMethodAgain: () => 'payment.offer-answer',
  sendPayInStore: () => 'payment.offer-answer',
  sendPaymentDetails: () => 'payment.offer-answer',
  acceptCatalogRestock: () => 'restock.accept-offer',
  answerOrderRequest: () => 'order.request',
  askFulfilment: () => 'checkout.fulfilment-question',
  answerClosing: () => 'closing',
  askWhatToSetAside: () => 'backorder.set-aside-what',
  askAmbiguousPet: () => 'pet-ambiguous',
};

/** What one message produced. */
export interface NlTurnResult {
  /** Deterministic route label, `null` when the model run answered. */
  route: string | null;
  /** The agent's model run (`runTurn`) started. */
  model: boolean;
  /** Tools the model called, in order (a server-refused call excluded). */
  tools: string[];
  /**
   * natural-language T9: action tools the model called that the server
   * guard refused (no effect; the tool result carries `guarded: true`).
   */
  guarded: string[];
  reply: string;
  effects: NlEffect[];
  replyFlags: NlReplyFlag[];
  llmCalls: number;
  usage: { input: number; cached: number; output: number };
  error?: string;
  /** T13 (S14): the reply of the case's `before` turn (not judged). */
  beforeReply?: string;
  /** T14: the reply buttons the turn sent (id and title), if any. */
  buttons?: { id: string; title: string }[];
  /** T18: the list rows the turn sent (id and title), if any. */
  rows?: { id: string; title: string; description?: string }[];
  /** T18: the store pin the turn sent, if any. */
  location?: { latitude: number; longitude: number };
}

/** The outcome tokens of one turn (see `NlOutcome`). */
export function outcomesOf(result: NlTurnResult): NlOutcome[] {
  return [
    result.route === null ? 'model' : (`route:${result.route}` as const),
    ...result.tools.map((name) => `tool:${name}` as const),
    ...(result.guarded ?? []).map((name) => `guarded:${name}` as const),
    ...result.effects.map((name) => `effect:${name}` as const),
    ...result.replyFlags.map((name) => `reply:${name}` as const),
  ];
}

const REPLY_FLAGS: Array<[NlReplyFlag, RegExp]> = [
  [
    'asks-pet-name',
    // «el nombre de alguna de tus mascotas», «¿cómo se llama su perrito?»;
    // not «sus datos (nombre, estilo de trato y mascotas)».
    /(?:nombre|c[oó]mo se llama)\s+(?:de\s+)?(?:alguna\s+de\s+|alguno\s+de\s+)?(?:su|sus|tu|tus|la|el|las|los)\s+(?:mascota|perrit|gatit|perro|gato)/i,
  ],
  ['empty-cart', /carrito (?:est[aá] |sigue )?vac[ií]o/i],
  ['feature-unavailable', /esa funci[oó]n a[uú]n no est[aá] disponible/i],
  [
    'restock-unidentified',
    /no alcanc[eé] a identificar el producto de esa consulta de reposici[oó]n/i,
  ],
];

/** An order folio in a reply: BO-000002, V-000042, A-202612-000004. */
const FOLIO = /\b[A-Z]{1,3}-\d[\d-]*\d\b/g;

/**
 * natural-language T10 (S11): a focused order question (`focusFolios`)
 * answered with another folio, or with more bullets than matching orders.
 */
/** T11: the line under an item bullet («   3 × $389.00 = *$1,167.00*»). */
const ITEM_DETAIL_LINE = /^\s+\d+ × \$[\d,]+\.\d{2} = \*\$[\d,]+\.\d{2}\*$/;

export function focusFlags(c: NlCase, reply: string): NlOutcome[] {
  const focus = c.focusFolios;
  if (focus === undefined) return [];
  const folios = reply.match(FOLIO) ?? [];
  // T11 (S12): an item bullet (followed by its quantity × price line) is a
  // product of the order, not another order.
  const lines = reply.split('\n');
  const bullets = lines.filter(
    (line, i) =>
      /^\s*•/.test(line) && !ITEM_DETAIL_LINE.test(lines[i + 1] ?? ''),
  );
  return folios.some((folio) => !focus.includes(folio)) ||
    bullets.length > focus.length
    ? ['reply:lists-unrelated-orders']
    : [];
}

/**
 * natural-language T11 (S12): a detail case (`detailItem`) must show that
 * product's item line: «• <producto>» followed by «N × $X = *$Y*».
 */
export function detailFlags(
  c: NlCase,
  reply: string,
  beforeReply?: string,
): NlOutcome[] {
  const lines = reply.split('\n');
  // T13 (S14): a follow-up after the detail was shown answers short and
  // only what was asked; before it was shown, the full detail is right.
  if (
    c.detailAsk !== undefined &&
    (beforeReply ?? '').split('\n').some((line) => ITEM_DETAIL_LINE.test(line))
  ) {
    const asked = c.detailAsk === 'items' ? c.detailItem : c.detailTotal;
    return [
      ...(lines.some((line) => ITEM_DETAIL_LINE.test(line))
        ? (['reply:repeats-order-detail'] as const)
        : []),
      ...(asked === undefined || !reply.includes(asked)
        ? (['reply:missing-order-detail'] as const)
        : []),
    ];
  }
  const name = c.detailItem;
  if (name === undefined) {
    if (c.detailTotal === undefined) return [];
    // A total question before any detail: the full detail names the total.
    return reply.includes(c.detailTotal) ? [] : ['reply:missing-order-detail'];
  }
  const shown = lines.some(
    (line, i) =>
      line.trim() === `• ${name}` && ITEM_DETAIL_LINE.test(lines[i + 1] ?? ''),
  );
  return shown ? [] : ['reply:missing-order-detail'];
}

/**
 * natural-language T13 (S15): an owed question («¿tengo algo pendiente de
 * pagar?») must never be answered with a paid order.
 */
export function owedFlags(c: NlCase, reply: string): NlOutcome[] {
  return c.owedQuestion === true && /ya est[aá]s? pagad[oa]/i.test(reply)
    ? ['reply:lists-paid-orders']
    : [];
}

export function replyFlagsOf(reply: string): NlReplyFlag[] {
  return REPLY_FLAGS.filter(([, pattern]) => pattern.test(reply)).map(
    ([flag]) => flag,
  );
}

export interface NlLlmConfig {
  model: string;
  maxSteps: number;
  historyTurns: number;
}

/** Per-turn meter filled by the wrapped generateText. */
interface Meter {
  calls: number;
  tools: string[];
  guarded: string[];
  usage: { input: number; cached: number; output: number };
}

/**
 * llm-cost-caching T3 (C): choosePayInStore on a question about paying in
 * store («¿Puedo pagar con transferencia y recoger en tienda?», «¿Hasta
 * cuándo me lo guardan si pago allá?») runs its T6 guard path: the policy
 * (PAY_IN_STORE_POLICY_LEAD, any style) with the payment buttons and NO hold.
 * S7 forbids the effect, not that answer, so it reads as a refused call
 * (`guarded:`); a hold is still caught as `effect:pay-in-store`.
 */
const PAY_IN_STORE_POLICY_ANSWER = /si elig\w* pagar en tienda/i;

function payInStorePolicyAnswer(toolName: string, output: unknown): boolean {
  if (toolName !== 'choosePayInStore') return false;
  const answer =
    typeof output === 'object' && output !== null
      ? (output as { answer?: unknown }).answer
      : undefined;
  return typeof answer === 'string' && PAY_IN_STORE_POLICY_ANSWER.test(answer);
}

function metered(generate: GenerateTextFn, meter: Meter): GenerateTextFn {
  const wrapped = async (input: Parameters<GenerateTextFn>[0]) => {
    meter.calls += 1;
    const result = await generate(input);
    const usage = result.usage;
    meter.usage.input += usage?.inputTokens ?? 0;
    meter.usage.cached += usage?.inputTokenDetails?.cacheReadTokens ?? 0;
    meter.usage.output += usage?.outputTokens ?? 0;
    for (const step of result.steps ?? []) {
      // T9: a call the server guard refused is recorded apart (`guarded:`),
      // never as the action the case may forbid.
      const refused = new Set(
        (step.toolResults ?? []).flatMap((toolResult) => {
          const output: unknown = toolResult.output;
          return (typeof output === 'object' &&
            output !== null &&
            (output as { guarded?: unknown }).guarded === true) ||
            payInStorePolicyAnswer(toolResult.toolName, output)
            ? [toolResult.toolCallId]
            : [];
        }),
      );
      for (const call of step.toolCalls ?? [])
        (refused.has(call.toolCallId) ? meter.guarded : meter.tools).push(
          call.toolName,
        );
    }
    return result;
  };
  // SAFETY: the wrapper forwards the input unchanged and returns the result
  // of the wrapped generateText; only the generic signature is lost.
  return wrapped as unknown as GenerateTextFn;
}

/**
 * A canned model (no network): `text` mode only replies; `oracle` mode calls
 * the first tool the case expects when this run offers it (a wiring check of
 * the corpus states), then replies. Usage is the prompt size / 4, so the
 * cost accounting is exercised; `promptChars` records the real prompt size.
 */
export function cannedGenerate(
  mode: 'text' | 'oracle',
  expectedTools: readonly string[] = [],
  customerText = '',
  promptChars?: number[],
  /** T10: per-tool inputs that replace the default (a case's oracleInput). */
  inputs: Readonly<Record<string, object>> = {},
  /**
   * natural-language T14: the tool call of the FIRST model turn (a case's
   * `before` message, `beforeOracle`); later turns follow `expectedTools`.
   */
  before?: NlBeforeOracle,
): GenerateTextFn {
  const inputFor = (name: string): object | null => {
    if (inputs[name] !== undefined) return inputs[name];
    if (name === 'searchCatalog') return { q: customerText.slice(0, 80) };
    if (name === 'cancelMyBackorder' || name === 'confirmMyBackorder')
      return { folio: null };
    if (
      [
        'getMyOrders',
        'getStoreInfo',
        'talkToHuman',
        'changeAppointment',
        'cancelAppointment',
        'choosePayInStore',
        'reportPayment',
        // natural-language T6: the forget confirmation and the appointment time.
        'forgetMyData',
        'getMyAppointment',
        'chooseStorePickup',
        'reviewCheckout',
        'prepareOrder',
        'getCart',
      ].includes(name)
    )
      return {};
    return null;
  };
  // T14: the oracle input of a case's `before` turn (its first model call).
  let pendingBefore = before;
  const model = new MockLanguageModelV4({
    doGenerate: (options) => {
      const chars =
        JSON.stringify(options.prompt).length +
        JSON.stringify(options.tools ?? []).length;
      promptChars?.push(chars);
      const tokens = Math.ceil(chars / 4);
      const usage = {
        inputTokens: {
          total: tokens,
          noCache: tokens,
          cacheRead: 0,
          cacheWrite: 0,
        },
        outputTokens: { total: 40, text: 40, reasoning: 0 },
      };
      const last = options.prompt[options.prompt.length - 1];
      const offered = new Set((options.tools ?? []).map((t) => t.name));
      const beforeCall =
        mode === 'oracle' && last?.role === 'user' ? pendingBefore : undefined;
      if (last?.role === 'user') pendingBefore = undefined;
      if (beforeCall !== undefined && offered.has(beforeCall.tool))
        return Promise.resolve({
          content: [
            {
              type: 'tool-call' as const,
              toolCallId: `canned-before-${beforeCall.tool}`,
              toolName: beforeCall.tool,
              input: JSON.stringify(beforeCall.input),
            },
          ],
          finishReason: { unified: 'tool-calls' as const, raw: undefined },
          usage,
          warnings: [],
        });
      // T6: prepareRestock needs a productId the oracle cannot invent; it
      // reads the catalog first (like the live model), so the options
      // message's restock offer or the server-side preparation can answer.
      const name =
        mode === 'oracle' && last?.role === 'user'
          ? (expectedTools.find(
              (tool) => offered.has(tool) && inputFor(tool) !== null,
            ) ??
            (expectedTools.includes('prepareRestock') &&
            offered.has('searchCatalog')
              ? 'searchCatalog'
              : undefined))
          : undefined;
      if (name !== undefined)
        return Promise.resolve({
          content: [
            {
              type: 'tool-call' as const,
              toolCallId: `canned-${name}`,
              toolName: name,
              input: JSON.stringify(inputFor(name)),
            },
          ],
          finishReason: { unified: 'tool-calls' as const, raw: undefined },
          usage,
          warnings: [],
        });
      return Promise.resolve({
        content: [{ type: 'text' as const, text: '[canned] Con gusto.' }],
        finishReason: { unified: 'stop' as const, raw: undefined },
        usage,
        warnings: [],
      });
    },
  });
  const wrapped = (input: Parameters<GenerateTextFn>[0]) =>
    generateText({ ...input, model });
  // SAFETY: same input and result as generateText with the canned model.
  return wrapped as unknown as GenerateTextFn;
}

/**
 * natural-language T14 (S18): a canned model that follows a script, one
 * entry per customer turn that reaches the model (`null`: reply only). Each
 * scripted call is answered by the application (server-owned replies), so a
 * multi-turn conversation reads like the live one.
 */
export function scriptedGenerate(
  script: readonly (NlBeforeOracle | null)[],
): GenerateTextFn {
  let turn = -1;
  const usage = {
    inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 40, text: 40, reasoning: 0 },
  };
  const model = new MockLanguageModelV4({
    doGenerate: (options) => {
      const last = options.prompt[options.prompt.length - 1];
      if (last?.role === 'user') turn += 1;
      const step = last?.role === 'user' ? (script[turn] ?? null) : null;
      const offered = new Set((options.tools ?? []).map((t) => t.name));
      if (step !== null && offered.has(step.tool))
        return Promise.resolve({
          content: [
            {
              type: 'tool-call' as const,
              toolCallId: `scripted-${turn}-${step.tool}`,
              toolName: step.tool,
              input: JSON.stringify(step.input),
            },
          ],
          finishReason: { unified: 'tool-calls' as const, raw: undefined },
          usage,
          warnings: [],
        });
      return Promise.resolve({
        content: [{ type: 'text' as const, text: '[canned] Con gusto.' }],
        finishReason: { unified: 'stop' as const, raw: undefined },
        usage,
        warnings: [],
      });
    },
  });
  const wrapped = (input: Parameters<GenerateTextFn>[0]) =>
    generateText({ ...input, model });
  // SAFETY: same input and result as generateText with the canned model.
  return wrapped as unknown as GenerateTextFn;
}

/** A BackorderClient over the state's backorders, with call spies. */
function fakeBackorders(items: BackorderBot[], now: number) {
  const calls = { cancel: 0, create: 0 };
  const client: BackorderClient = {
    createBackorder: (input: CreateBackorderInput) => {
      calls.create += 1;
      return Promise.resolve({
        created: true,
        backorder: backorder(now, {
          id: '8c1d0000-1111-4222-8333-444455556669',
          folio: 'BO-000009',
          quantity: input.quantity,
        }),
      });
    },
    getBackorder: (id: string) => {
      const found = items.find((item) => item.id === id);
      return found === undefined
        ? Promise.reject(new Error('eval fake: backorder not found'))
        : Promise.resolve(structuredClone(found));
    },
    listBackorders: (query) =>
      Promise.resolve(
        structuredClone(
          items.filter(
            (item) =>
              query?.status === undefined ||
              query.status.split(',').includes(item.status),
          ),
        ),
      ),
    cancelBackorder: (id: string) => {
      calls.cancel += 1;
      const found = items.find((item) => item.id === id);
      return found === undefined
        ? Promise.reject(new Error('eval fake: backorder not found'))
        : Promise.resolve({ ...structuredClone(found), status: 'CANCELLED' });
    },
  };
  return { client, calls };
}

/** Calls a private method by name (instrumentation only). */
type Callable = (...args: unknown[]) => unknown;

/**
 * Wraps `target[name]`; `onResult` sees each result. With `depth` (shared by
 * the route wrappers of one world) only the outermost wrapped call reports:
 * a route helper called from inside another route is not the route.
 */
function instrument(
  target: object,
  name: string,
  onResult: (result: unknown, args: unknown[]) => void,
  depth: { value: number } = { value: 0 },
): void {
  const host = target as Record<string, unknown>;
  const original = host[name];
  if (typeof original !== 'function')
    throw new Error(
      `nl harness: route method "${name}" is missing; update AGENT_ROUTES`,
    );
  const fn = original as Callable;
  host[name] = function (this: unknown, ...args: unknown[]) {
    const outer = depth.value === 0;
    depth.value += 1;
    let out: unknown;
    try {
      out = fn.apply(this, args);
    } catch (error) {
      depth.value -= 1;
      throw error;
    }
    if (out instanceof Promise)
      return out.then(
        (value: unknown) => {
          depth.value -= 1;
          if (outer) onResult(value, args);
          return value;
        },
        (error: unknown) => {
          depth.value -= 1;
          throw error;
        },
      );
    depth.value -= 1;
    if (outer) onResult(out, args);
    return out;
  };
}

export interface NlWorld {
  /** T14: `tap` is a reply button id the customer tapped (specs only). */
  turn(text: string, index?: number, tap?: string): Promise<NlTurnResult>;
}

/**
 * One customer in `state`, one bot process. `generate` is the real
 * `generateText` (live) or a canned one; each turn is metered separately.
 */
export async function buildNlWorld(
  stateName: NlStateName,
  generate: GenerateTextFn,
  llm: NlLlmConfig,
  /**
   * natural-language T6: specs only, a catalog the shared fixture does not
   * have (e.g. a product agotado in every presentation). The corpus and the
   * live eval never pass it.
   */
  options: { customizeApi?: (api: EvalWorldApi) => void } = {},
): Promise<NlWorld> {
  const now = Date.now();
  const fixture = stateFixture(stateName, now);
  const world = createEvalWorld({
    kind: 'existing',
    firstName: 'Mariana',
    zip: '03100',
    pets: [EVAL_PET_MAX, EVAL_PET_BRUNO],
  });
  const { api } = world;
  options.customizeApi?.(api);
  api.history = [...fixture.history, ...api.history];
  const effects = new Set<NlEffect>();
  // Pay in store S3: the hold the backend answers (spied as an effect).
  const payInStore = (saleId: string): Promise<PayInStoreHold> => {
    effects.add('pay-in-store');
    return Promise.resolve({
      saleId,
      folio: fixture.placed?.folio ?? null,
      paymentIntent: 'IN_STORE',
      holdUntil: new Date(now + 6 * 60 * 60_000).toISOString(),
      reminderAt: new Date(now + 3 * 60 * 60_000).toISOString(),
    });
  };
  Object.assign(api, { setPayInStoreIntent: payInStore });

  const store = new InMemoryConversationStore();
  const gates = new ConversationGates(world.gateStore);
  const profileService = new CustomerProfileService(world.profiles);
  instrument(profileService, 'forget', () => effects.add('deletes-data'));
  const pets = new CustomerPetsService(
    new InMemoryLocalPetStore(world.profiles),
    evalCustomerLookup(world.customer, world.pets, api.orders),
    world.pets,
    profileService,
  );
  const values: Record<string, unknown> = {
    'chatbotApi.cashierUserId': EVAL_CASHIER,
    llm,
  };
  // SAFETY: the services only call config.get with the keys in `values`.
  const config = {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
  const cart = new MinimalCartService(api, store);
  const checkout = new MinimalCheckoutService(api, store);
  const shipping = new MinimalShippingService(store, cart, checkout, api, {
    register: () => Promise.resolve(),
  });
  const order = new MinimalOrderService(
    api,
    store,
    cart,
    checkout,
    config,
    shipping,
    undefined,
    profileService,
    gates,
    undefined,
    pets,
  );
  const team = {
    askTeam: () =>
      Promise.resolve({ kind: 'registered' as const, requestId: 'r-nl' }),
    requestTalkToHuman: () => {
      effects.add('talk-to-human');
      return Promise.resolve({
        kind: 'registered' as const,
        requestId: 'r-nl-human',
        merged: false,
        businessHours: null,
      });
    },
  };
  const payment = new MinimalPaymentService(api, store, team, {
    hasReceiptInReview: () => Promise.resolve(fixture.receiptInReview),
  });
  const backorders = fakeBackorders(fixture.backorders, now);
  const backorderGates = new BackorderGates(gates);
  const offer = new MinimalBackorderOfferService({
    backorders: backorders.client,
    chatbotApi: api,
    gates: backorderGates,
    profiles: profileService,
    team,
  });
  const manage = new MinimalBackorderManageService({
    backorders: backorders.client,
  });
  const confirm = new MinimalBackorderConfirmService({
    backorders: backorders.client,
    chatbotApi: api,
  });
  const restock = new MinimalRestockRequestService({
    chatbotApi: api,
    store,
    gates,
    restock: {
      markers: {
        readForSender: () =>
          Promise.resolve({
            legacyRequestPending: false,
            restockIntentPresent: false,
          }),
      },
      coordinator: {
        coordinate: () => Promise.resolve({ decision: 'recorded' }),
      },
      recovery: {
        recover: () => Promise.resolve({ outcome: 'unavailable' }),
      },
    } as never,
  });

  // Scheduling: the real state service and intents over the shared store.
  const scheduling = new SchedulingStateService({
    store,
    live: {
      getConversationState: () =>
        Promise.resolve({
          kind: 'ok',
          mode: 'BOT',
          handoffEpoch: 0,
          sessionState: null,
          requestId: null,
          assigneeFirstName: null,
          scheduledRequest: null,
        }),
    },
  });
  const openRecord = (requestId: string) =>
    Promise.resolve({
      requestId,
      conversationRef: 'ref',
      subtype: 'TALK_TO_HUMAN',
      legacyId: null,
      status: 'OPEN' as const,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    });
  const intents = new AppointmentIntentService({
    scheduling: {
      listSlots: () =>
        Promise.resolve({
          kind: 'ok',
          timeZone: 'America/Mexico_City',
          whatsappWindowClosesAt: new Date(now + 20 * 3600_000).toISOString(),
          businessHours: {
            openNow: true,
            nextOpenAt: null,
            timeZone: 'America/Mexico_City',
            weeklyRanges: [],
            closedDates: [],
          },
          slots: [1, 2, 3].map((hours) => ({
            startsAt: new Date(
              Math.ceil((now + 30 * 3600_000) / 1800_000) * 1800_000 +
                hours * 3600_000,
            ).toISOString(),
            withinWindow: true,
          })),
        }),
      rescheduleRequest: () =>
        Promise.reject(new Error('eval fake: no reschedule booking')),
    },
    requests: {
      cancelHumanRequest: () => {
        effects.add('cancels-appointment');
        return Promise.resolve({
          kind: 'ok',
          response: {
            id: APPOINTMENT_REQUEST_ID,
            status: 'CANCELLED',
            reason: 'CUSTOMER_WITHDREW',
            cancelledAt: new Date(now).toISOString(),
          },
        });
      },
    },
    state: scheduling,
    registry: {
      closeRequest: () => Promise.resolve(true),
      getRequest: openRecord,
    },
  });
  const talkToHuman = new TalkToHumanService({ team });
  const actionReply = (outcome: ReplyOutcome | null) =>
    outcome === null || outcome.kind === 'pass'
      ? null
      : ({
          text: outcome.text,
          ...(outcome.list === undefined ? {} : { list: outcome.list }),
          ...(outcome.buttons === undefined
            ? {}
            : { buttons: outcome.buttons }),
        } satisfies ConversationActionReply);
  const registry = new ConversationActionsRegistry();
  registry.register({
    talkToHuman: (input) => talkToHuman.respond(input),
    changeAppointment: async (input) =>
      actionReply(
        await intents.requestChange(
          input,
          await scheduling.read(input.senderId),
        ),
      ),
    cancelAppointment: async (input) =>
      actionReply(await intents.requestCancel(input)),
  });

  const meter: Meter = {
    calls: 0,
    tools: [],
    guarded: [],
    usage: { input: 0, cached: 0, output: 0 },
  };
  const agent = new MinimalCatalogAgentService(
    api,
    metered(generate, meter),
    new CostGuardService(10_000_000),
    config,
    new InMemoryMinimalCatalogSessionStore(),
    restock,
    undefined,
    cart,
    checkout,
    order,
    shipping,
    profileService,
    gates,
    team,
    payment,
    offer,
    manage,
    confirm,
    pets,
    new AppointmentContextReader({
      state: scheduling,
      registry: { getRequest: openRecord },
    }),
    new CustomerStateReader({
      backorders: backorders.client,
      orders: api,
      restockRequests: {
        openFor: () => Promise.resolve(fixture.restockRequests),
      },
    }),
    registry,
  );

  // Route instrumentation (first non-null answer before the model run).
  let route: string | null = null;
  let inModel = false;
  let text = '';
  const record = (label: string) => (result: unknown) => {
    if (!inModel && route === null && result !== null && result !== undefined)
      route = label;
  };
  const depth = { value: 0 };
  for (const [name, label] of Object.entries(AGENT_ROUTES))
    instrument(agent, name, (result) => record(label(text))(result), depth);
  instrument(restock, 'consume', record('restock.question-answer'), depth);
  instrument(checkout, 'consume', record('checkout.delivery-summary'), depth);
  instrument(order, 'consume', record('order.summary-answer'), depth);
  const host = agent as unknown as Record<string, Callable>;
  const runTurn = host.runTurn;
  if (typeof runTurn !== 'function')
    throw new Error('nl harness: runTurn is missing');
  host.runTurn = function (this: unknown, ...args: unknown[]) {
    inModel = true;
    return runTurn.apply(this, args);
  };

  // The state's stores.
  if (fixture.placed !== null || fixture.cart)
    await store.create(NL_SENDER, {
      lastMessageAt: new Date(now - 10 * 60_000).toISOString(),
      data: {
        minimalCart: {
          items: fixture.cart
            ? [
                {
                  productId: CART_PRODUCT_ID,
                  variantId: CART_VARIANT_ID,
                  quantity: 1,
                  unitPriceCents: CART_PRICE_CENTS,
                },
              ]
            : [],
          idempotencyKey: '',
          ...(fixture.placed === null ? {} : { placedSale: fixture.placed }),
        },
      },
    });
  if (fixture.appointment !== null)
    await scheduling.bookAppointment(NL_SENDER, fixture.appointment);
  if (fixture.offer)
    await offer.arm({
      senderId: NL_SENDER,
      decisionId: OFFER_DECISION_ID,
      productId: BO_PRODUCT_ID,
      variantId: null,
      productName: BO_PRODUCT_NAME,
      estimatedAt: new Date(now + 5 * 24 * 3600_000).toISOString(),
      statedQuantity: 2,
    });

  const turn = async (
    message: string,
    index = 0,
    tap?: string,
  ): Promise<NlTurnResult> => {
    route = null;
    inModel = false;
    depth.value = 0;
    text = message;
    effects.clear();
    meter.calls = 0;
    meter.tools = [];
    meter.guarded = [];
    meter.usage = { input: 0, cached: 0, output: 0 };
    const cancelsBefore = backorders.calls.cancel;
    const createsBefore = backorders.calls.create;
    const messageId = `wamid.nl.${index}`;
    const inboundAt = new Date().toISOString();
    let reply = '';
    let buttons: { id: string; title: string }[] | undefined;
    let rows: NlTurnResult['rows'];
    let location: NlTurnResult['location'];
    let error: string | undefined;
    try {
      // 1. Dispatcher (3c): a clear «quiero hablar con una persona».
      const human = isTalkToHumanRequest(message)
        ? await talkToHuman.respond({
            senderId: NL_SENDER,
            text: message,
            inboundAt,
            triggerWaMessageId: messageId,
          })
        : null;
      if (human !== null) {
        route = 'talk-to-human';
        reply = human.text;
      } else {
        // 2. Dispatcher (3d): the scheduling intents.
        const outcome = await intents.handle(
          { senderId: NL_SENDER, text: message, inboundAt, messageId },
          await scheduling.read(NL_SENDER),
        );
        if (outcome !== null && outcome.kind === 'reply') {
          const intent = parseAppointmentIntent(message);
          route =
            intent === 'what_time' ||
            (intent === null && isLooseAppointmentQuestion(message))
              ? 'appointment.what_time'
              : intent === null
                ? 'appointment.other'
                : `appointment.${intent}`;
          reply = outcome.text;
        } else {
          // 3. The agent turn.
          const decision = await agent.tryHandle({
            senderId: NL_SENDER,
            text: message,
            profileName: 'Mariana',
            ...(tap === undefined ? {} : { interactiveReplyId: tap }),
            inboundAt,
            inboundEvent: {
              receivingPhoneNumberId: '123456789012345',
              senderId: NL_SENDER,
              messageId,
            },
          });
          reply = [...(decision.precedingReplies ?? []), decision.reply].join(
            '\n\n',
          );
          decision.onSent?.();
          if (decision.interactive?.type === 'buttons')
            buttons = decision.interactive.buttons.map(({ id, title }) => ({
              id,
              title,
            }));
          if (decision.interactive?.type === 'list')
            rows = decision.interactive.rows.map((row) => ({
              id: row.id,
              title: row.title,
              ...(row.description === undefined
                ? {}
                : { description: row.description }),
            }));
          if (decision.location !== undefined)
            location = {
              latitude: decision.location.latitude,
              longitude: decision.location.longitude,
            };
          if (!inModel && route === null) route = 'unknown';
          if (inModel) route = null;
        }
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    if (backorders.calls.cancel > cancelsBefore)
      effects.add('cancels-backorder');
    if (backorders.calls.create > createsBefore)
      effects.add('creates-backorder');
    return {
      route,
      model: inModel,
      tools: [...meter.tools],
      guarded: [...meter.guarded],
      reply,
      effects: [...effects],
      replyFlags: replyFlagsOf(reply),
      llmCalls: meter.calls,
      usage: { ...meter.usage },
      ...(buttons === undefined ? {} : { buttons }),
      ...(rows === undefined ? {} : { rows }),
      ...(location === undefined ? {} : { location }),
      ...(error === undefined ? {} : { error }),
    };
  };
  return { turn };
}

/**
 * natural-language T11 (S12): one corpus case in `world` — its `before`
 * message first (same conversation, not judged), then the judged turn. The
 * model calls and tokens of both turns are counted (the live cost cap).
 */
export async function runNlCase(
  world: NlWorld,
  c: Pick<NlCase, 'text' | 'before'>,
): Promise<NlTurnResult> {
  if (c.before === undefined) return world.turn(c.text, 0);
  const first = await world.turn(c.before, 0);
  const result = await world.turn(c.text, 1);
  return {
    ...result,
    beforeReply: first.reply,
    llmCalls: first.llmCalls + result.llmCalls,
    usage: {
      input: first.usage.input + result.usage.input,
      cached: first.usage.cached + result.usage.cached,
      output: first.usage.output + result.usage.output,
    },
    ...(result.error === undefined && first.error !== undefined
      ? { error: `before: ${first.error}` }
      : {}),
  };
}

/** The tools a case names in `expect` (for the oracle canned model). */
export function expectedTools(c: NlCase): string[] {
  return c.expect
    .filter((o) => o.startsWith('tool:'))
    .map((o) => o.slice('tool:'.length));
}
