/** Live smoke of the SHIPPING_CHARGE review cycle (odd/tasks/
 * shipping-charge-review.md S12) with the REAL ChatbotApiHttpClient against a
 * dev backend. Same env and client construction as contract-smoke.ts.
 * WRITES DEV DATA: one SHIPPING_CHARGE review (inbox request), a merged
 * request on it and, once a person resolves it, one ACK. No sale is created.
 * Never prints the service key, request headers or full phone numbers: only
 * outcomes, ids, amounts and key names. Staff must resolve the review
 * (APPROVE_SHIPPING_CHARGE / REJECT_SHIPPING_CHARGE) while step 5 polls. */
import { randomUUID } from 'node:crypto';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { ChatbotApiHttpClient } from '../../src/chatbot-api/infrastructure/chatbot-api-http.client';
import { ChatbotApiError } from '../../src/chatbot-api/domain/errors';
import type { CatalogItemResponse } from '../../src/chatbot-api/domain/dtos/catalog.dto';
import type { CartEvaluationResult } from '../../src/chatbot-api/domain/dtos/pricing.dto';
import {
  isShippingQuoteReview,
  normalizeShippingQuoteResponse,
  type CreateShippingQuoteInput,
  type ShippingQuoteResponse,
} from '../../src/chatbot-api/domain/dtos/shipping-quote.dto';
import {
  SHIPPING_CHARGE_ACK_WINDOW_MS,
  toApprovedShippingQuote,
  type ShippingChargeDecision,
  type ShippingChargeIntakeInput,
} from '../../src/chatbot-api/domain/dtos/human-decisions-shipping-charge.dto';
import {
  HUMAN_REQUEST_SUMMARY_MAX_LENGTH,
  type CreateHumanRequestInput,
  type CreateHumanRequestResult,
} from '../../src/chatbot-api/domain/dtos/human-requests.dto';
import type {
  RestockApplicationOutcomeAck,
  RestockApplicationOutcomeRequest,
} from '../../src/chatbot-api/domain/dtos/human-decisions.dto';

const REQUIRED_ENV = [
  'CHATBOT_API_BASE_URL',
  'SERVICE_KEY',
  'CHATBOT_API_BRANCH_ID',
  'CHATBOT_API_CASHIER_USER_ID',
] as const;

/** contract-smoke's delivery product (the only one with packaging in dev). */
const DEFAULT_PRODUCT_ID = '45935cb9-7370-4148-8d6a-1a63b625c2b8';
/** contract-smoke's SURCHARGE zone neighborhood for 04000. */
const DEFAULT_NEIGHBORHOOD = 'Villa Coyoacán';
const POLL_INTERVAL_MS = 10_000;

/* ------------------------------------------------------------ reporting */

type Status = 'PASS' | 'FAIL' | 'SKIP';
interface StepResult {
  step: string;
  status: Status;
  deviations: string[];
}
const results: StepResult[] = [];

function line(step: string, outcome: string, fields: Record<string, unknown>) {
  const rendered = Object.entries(fields)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ');
  process.stdout.write(
    `[${step}] ${outcome}${rendered ? ` ${rendered}` : ''}\n`,
  );
}

function record(step: string, deviations: string[]): boolean {
  const status: Status = deviations.length === 0 ? 'PASS' : 'FAIL';
  results.push({ step, status, deviations });
  if (deviations.length > 0) line(step, 'DEVIATION', { deviations });
  return status === 'PASS';
}

function skip(step: string, reason: string): void {
  results.push({ step, status: 'SKIP', deviations: [reason] });
  line(step, 'SKIP', { reason });
}

/** `path: expected X, got Y` when the values differ (JSON compare). */
function diff(path: string, expected: unknown, actual: unknown): string[] {
  return JSON.stringify(expected) === JSON.stringify(actual)
    ? []
    : [
        `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
      ];
}

function keysDiff(path: string, expected: string[], value: object): string[] {
  const actual = Object.keys(value);
  const missing = expected.filter((k) => !actual.includes(k));
  const extra = actual.filter((k) => !expected.includes(k));
  return [
    ...(missing.length ? [`${path}: missing keys ${missing.join(',')}`] : []),
    ...(extra.length ? [`${path}: unexpected keys ${extra.join(',')}`] : []),
  ];
}

type KeyTree = string | KeyTree[] | { [key: string]: KeyTree };

/** Key tree of a body: names and JSON types only, never values. */
function keyTree(value: unknown, depth = 0): KeyTree {
  if (Array.isArray(value))
    return value.length === 0 ? '[]' : [keyTree(value[0], depth + 1)];
  if (typeof value === 'object' && value !== null) {
    if (depth > 4) return '{…}';
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, keyTree(v, depth + 1)]),
    );
  }
  return value === null ? 'null' : typeof value;
}

/** One-line error description; never the raw error (Axios carries headers). */
function describeError(error: unknown): string {
  if (error instanceof ChatbotApiError) {
    const parseFailure = /response was invalid/.test(error.message);
    return [
      parseFailure ? 'CONTRACT_MISMATCH' : error.name,
      `status=${error.statusCode}`,
      `errorCode=${error.errorCode}`,
      `message=${JSON.stringify(error.message)}`,
      ...(parseFailure
        ? [`bodyKeys=${JSON.stringify(keyTree(error.responseBody))}`]
        : []),
    ].join(' ');
  }
  return `error=${error instanceof Error ? error.name : typeof error}`;
}

function sellable(s: { status: string; quantity: number | null }): boolean {
  return (
    ['available', 'low_stock'].includes(s.status) &&
    Number.isSafeInteger(s.quantity) &&
    (s.quantity as number) >= 1
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ---------------------------------------------------------------- steps */

interface Cart {
  productId: string;
  variantId: string | null;
  name: string;
  quantity: number;
  merchandiseTotal: number;
}

/** Step 1: the product (contract-smoke delivery pick, or env overrides),
 *  priced with evaluate-cart for the test phone. */
async function pickCart(
  client: ChatbotApiHttpClient,
  phoneCountryCode: string,
  phone: string,
): Promise<Cart | null> {
  const step = '1.product';
  const productId = process.env.PRODUCT_ID ?? DEFAULT_PRODUCT_ID;
  const variantId = process.env.VARIANT_ID ?? null;
  const quantity = Number(process.env.QUANTITY ?? '1');
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    record(step, [`QUANTITY must be a positive integer`]);
    return null;
  }
  try {
    // Search queries: contract-smoke's, plus the stock name for overrides.
    const queries = ['croquetas 18', 'croquetas', 'croqueta'];
    if (process.env.PRODUCT_ID) {
      const stock = await client.getStock(productId);
      queries.unshift(stock.name);
    }
    let product: CatalogItemResponse | undefined;
    for (const q of queries) {
      const items = await client.searchCatalog(q, 20);
      product = items.find((item) => item.productId === productId);
      line(step, 'search', { q, results: items.length, found: !!product });
      if (product) break;
    }
    if (!product) {
      record(step, [`BACKEND_DATA: ${productId} not found in search`]);
      return null;
    }
    const variant = variantId
      ? product.variants.find((v) => v.variantId === variantId)
      : undefined;
    if (variantId && !variant) {
      record(step, [`VARIANT_ID ${variantId} not on product ${productId}`]);
      return null;
    }
    if (!variantId && product.variants.length > 0) {
      record(step, ['product has variants: set VARIANT_ID']);
      return null;
    }
    const price = variant ? variant.priceCents : product.price.priceCents;
    const stock = (variant ?? product).stock;
    line(step, 'pick', {
      productId,
      variantId,
      name: product.name,
      priceCents: price,
      stock,
      quantity,
    });
    const problems: string[] = [];
    if (price === null) problems.push('BACKEND_DATA: no catalog price');
    if (!sellable(stock)) problems.push('BACKEND_DATA: no sellable stock');
    if (problems.length > 0) {
      record(step, problems);
      return null;
    }
    const evaluation: CartEvaluationResult = await client.evaluateCart(
      [
        {
          productId,
          ...(variantId ? { variantId } : {}),
          quantity,
          unitPriceCents: price as number,
        },
      ],
      { phoneCountryCode, phone },
    );
    const merchandiseTotal = evaluation.items.reduce(
      (sum, i) => sum + i.finalPriceCents,
      0,
    );
    line(step, 'evaluateCart', {
      promotionEvaluationStatus: evaluation.promotionEvaluationStatus,
      merchandiseTotal,
    });
    record(step, []);
    return {
      productId,
      variantId,
      name: product.name,
      quantity,
      merchandiseTotal,
    };
  } catch (error) {
    record(step, [describeError(error)]);
    return null;
  }
}

/** Step 2: the quote must be the review variant (phase 1 S3). */
async function quoteReview(
  client: ChatbotApiHttpClient,
  input: CreateShippingQuoteInput,
): Promise<boolean> {
  const step = '2.quote(review)';
  try {
    const quote = await client.createShippingQuote(input);
    line(step, 'answer', {
      zoneStatus: quote.zoneStatus,
      quoteId: quote.quoteId,
      customerChargeCents: quote.customerChargeCents,
      option: quote.option,
      review: 'review' in quote ? quote.review : '(absent)',
      support: 'support' in quote ? quote.support : '(absent)',
    });
    const review = 'review' in quote ? quote.review : undefined;
    return record(step, [
      ...diff('review.type', 'SHIPPING_CHARGE', review?.type ?? null),
      ...diff(
        'review.reasonCode',
        'ORDER_OVER_LIMIT',
        review?.reasonCode ?? null,
      ),
      ...diff('quoteId', null, quote.quoteId),
      ...diff('option', null, quote.option),
      ...diff('support', null, 'support' in quote ? quote.support : '(absent)'),
    ]);
  } catch (error) {
    return record(step, [describeError(error)]);
  }
}

interface Created {
  requestId: string | null;
  decisionId: string;
}

function okResult(
  result: CreateHumanRequestResult,
): Extract<CreateHumanRequestResult, { kind: 'ok' }> | string {
  if (result.kind !== 'ok') return `result.kind=${JSON.stringify(result)}`;
  if (!result.shippingChargeDecision) return 'no shippingChargeDecision';
  return result;
}

/** Step 3: CREATED with the legacy review PENDING. */
async function intake(
  client: ChatbotApiHttpClient,
  input: CreateHumanRequestInput,
): Promise<Created | null> {
  const step = '3.intake(CREATED)';
  try {
    const result = okResult(await client.createHumanRequest(input));
    if (typeof result === 'string') {
      record(step, [result]);
      return null;
    }
    const decision = result.shippingChargeDecision as ShippingChargeDecision;
    const r = result.response;
    line(step, 'answer', {
      httpStatus: result.status,
      outcome: r.outcome,
      requestId: r.id,
      folio: r.folio,
      status: r.status,
      decisionId: decision.id,
      decisionStatus: decision.status,
      reasonCode: decision.snapshot.reasonCode,
    });
    process.stdout.write(
      `\n==================================================\n` +
        `  RESOLVE THIS REVIEW: ${decision.id}\n` +
        `  inbox request id: ${r.id} folio: ${r.folio}\n` +
        `==================================================\n\n`,
    );
    record(step, [
      ...diff('httpStatus', 201, result.status),
      ...diff('outcome', 'CREATED', r.outcome),
      ...diff('mergedIntoId', null, r.mergedIntoId),
      ...diff('legacy.status', 'PENDING', decision.status),
      ...diff('legacy.version', 1, decision.version),
      ...diff(
        'legacy.sourceRequestId',
        input.sourceRequestId,
        decision.sourceRequestId,
      ),
      ...diff(
        'legacy.snapshot.reasonCode',
        'ORDER_OVER_LIMIT',
        decision.snapshot.reasonCode,
      ),
      ...(r.id === null ? ['requestId: expected a request id, got null'] : []),
    ]);
    return { requestId: r.id, decisionId: decision.id };
  } catch (error) {
    record(step, [describeError(error)]);
    return null;
  }
}

/** Step 4a/4b: same key → REPLAYED; new key, same pins → MERGED. */
async function intakeAgain(
  client: ChatbotApiHttpClient,
  step: string,
  input: CreateHumanRequestInput,
  expectedOutcome: 'REPLAYED' | 'MERGED',
  created: Created,
): Promise<void> {
  try {
    const result = okResult(await client.createHumanRequest(input));
    if (typeof result === 'string') {
      record(step, [result]);
      return;
    }
    const decision = result.shippingChargeDecision as ShippingChargeDecision;
    const r = result.response;
    line(step, 'answer', {
      httpStatus: result.status,
      outcome: r.outcome,
      requestId: r.id,
      mergedIntoId: r.mergedIntoId,
      decisionId: decision.id,
      decisionStatus: decision.status,
    });
    record(step, [
      ...diff('httpStatus', 200, result.status),
      ...diff('outcome', expectedOutcome, r.outcome),
      ...diff('requestId', created.requestId, r.id),
      ...diff('legacy.id', created.decisionId, decision.id),
      ...(expectedOutcome === 'MERGED'
        ? diff('mergedIntoId', created.requestId, r.mergedIntoId)
        : diff('mergedIntoId', null, r.mergedIntoId)),
    ]);
  } catch (error) {
    record(step, [describeError(error)]);
  }
}

/** Step 5: poll until RESOLVED or the wait runs out. */
async function poll(
  client: ChatbotApiHttpClient,
  decisionId: string,
  waitMinutes: number,
  requirePending = true,
): Promise<ShippingChargeDecision | null> {
  const step = '5.poll';
  const deadline = Date.now() + waitMinutes * 60_000;
  let last: string | null = null;
  let errors = 0;
  let sawPending = !requirePending;
  for (;;) {
    try {
      const decision = await client.getShippingChargeDecision(decisionId);
      const state =
        decision.status === 'RESOLVED'
          ? `RESOLVED ${decision.resolution.outcome}`
          : decision.status;
      if (decision.status === 'PENDING') sawPending = true;
      if (state !== last) {
        line(step, 'status', {
          state,
          version: decision.version,
          applyBefore: decision.applyBefore,
        });
        last = state;
      }
      if (decision.status === 'RESOLVED') {
        record(
          step,
          sawPending ? [] : ['never observed PENDING before RESOLVED'],
        );
        return decision;
      }
    } catch (error) {
      errors += 1;
      line(step, 'poll error', { detail: describeError(error), errors });
      if (
        error instanceof ChatbotApiError &&
        /response was invalid/.test(error.message)
      ) {
        record(step, [describeError(error)]);
        return null;
      }
      if (errors >= 5) {
        record(step, ['5 poll errors']);
        return null;
      }
    }
    if (Date.now() + POLL_INTERVAL_MS > deadline) {
      record(step, [
        `not RESOLVED within ${waitMinutes} min (last state ${last ?? 'none'})`,
      ]);
      return null;
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

const APPROVED_KEYS = [
  'source',
  'outcome',
  'resolvedAt',
  'zoneStatus',
  'quoteId',
  'expiresAt',
  'costCents',
  'creditCents',
  'customerChargeCents',
  'currency',
  'option',
  'eta',
  'support',
];
const REJECTED_KEYS = ['source', 'outcome', 'resolvedAt'];

/** Step 6: the resolution shape (and, when APPROVED, the quote and re-quote). */
async function checkResolution(
  client: ChatbotApiHttpClient,
  decision: Extract<ShippingChargeDecision, { status: 'RESOLVED' }>,
  quoteInput: CreateShippingQuoteInput,
): Promise<void> {
  const resolution = decision.resolution;
  const windowDiff = diff(
    'applyBefore',
    new Date(
      Date.parse(resolution.resolvedAt) + SHIPPING_CHARGE_ACK_WINDOW_MS,
    ).toISOString(),
    decision.applyBefore,
  );
  if (resolution.outcome === 'REJECTED') {
    line('6.resolution(REJECTED)', 'answer', { resolution });
    record('6.resolution(REJECTED)', [
      ...keysDiff('resolution', REJECTED_KEYS, resolution),
      ...diff('resolution.source', 'REVIEW', resolution.source),
      ...diff('version', 2, decision.version),
      ...windowDiff,
    ]);
    skip('6.requote', 'REJECTED: no approved charge to re-quote');
    return;
  }

  const step = '6.resolution(APPROVED)';
  line(step, 'answer', {
    zoneStatus: resolution.zoneStatus,
    quoteId: resolution.quoteId,
    expiresAt: resolution.expiresAt,
    costCents: resolution.costCents,
    creditCents: resolution.creditCents,
    customerChargeCents: resolution.customerChargeCents,
    option: resolution.option,
    eta: resolution.eta,
    support: resolution.support,
  });
  const deviations = [
    ...keysDiff('resolution', APPROVED_KEYS, resolution),
    ...diff('resolution.source', 'REVIEW', resolution.source),
    ...diff('resolution.support', null, resolution.support),
    ...diff('resolution.currency', 'MXN', resolution.currency),
    ...diff('version', 2, decision.version),
    ...windowDiff,
  ];
  if (resolution.zoneStatus === 'CARRIER_ONLY') {
    if (resolution.option === null)
      deviations.push('resolution.option: expected an option for CARRIER_ONLY');
  } else deviations.push(...diff('resolution.option', null, resolution.option));
  const quote = toApprovedShippingQuote(resolution);
  const reparsed: ShippingQuoteResponse | null =
    quote === null ? null : normalizeShippingQuoteResponse(quote);
  if (quote === null || reparsed === null)
    deviations.push('toApprovedShippingQuote: phase-1 parser rejected it');
  else {
    if (isShippingQuoteReview(reparsed))
      deviations.push('approved quote: parsed as the review variant');
    deviations.push(
      ...diff('approvedQuote.quoteId', resolution.quoteId, reparsed.quoteId),
      ...diff(
        'approvedQuote.customerChargeCents',
        resolution.customerChargeCents,
        reparsed.customerChargeCents,
      ),
      ...diff(
        'approvedQuote.review',
        null,
        'review' in reparsed ? reparsed.review : '(absent)',
      ),
    );
    line(step, 'approved quote parsed', {
      deliverable: reparsed.quoteId !== null,
      customerChargeCents: reparsed.customerChargeCents,
    });
  }
  record(step, deviations);

  // S5 re-quote rule: same pins → a deliverable quote, review null, approved charge.
  const requote = '6.requote';
  try {
    const fresh = await client.createShippingQuote(quoteInput);
    line(requote, 'answer', {
      zoneStatus: fresh.zoneStatus,
      quoteId: fresh.quoteId,
      expiresAt: fresh.expiresAt,
      customerChargeCents: fresh.customerChargeCents,
      review: 'review' in fresh ? fresh.review : '(absent)',
      support: 'support' in fresh ? fresh.support : '(absent)',
    });
    record(requote, [
      ...(fresh.quoteId === null
        ? ['quoteId: expected a deliverable quote, got null']
        : []),
      ...diff('review', null, 'review' in fresh ? fresh.review : '(absent)'),
      ...diff(
        'customerChargeCents',
        resolution.customerChargeCents,
        fresh.customerChargeCents,
      ),
      ...diff('zoneStatus', resolution.zoneStatus, fresh.zoneStatus),
    ]);
  } catch (error) {
    record(requote, [describeError(error)]);
  }
}

/** Step 7: ACK PROVIDER_ACCEPTED (the zone evidence shape) and its replay. */
async function ack(
  client: ChatbotApiHttpClient,
  decisionId: string,
  runId: number,
): Promise<void> {
  const now = new Date().toISOString();
  const request: RestockApplicationOutcomeRequest = {
    attemptId: randomUUID(),
    expectedResolutionVersion: 2,
    outcome: 'PROVIDER_ACCEPTED',
    attemptedAt: now,
    providerMessageId: `wamid.e2e-shipping-charge-${runId}`,
    providerAcceptedObservedAt: now,
  };
  let first: RestockApplicationOutcomeAck;
  try {
    first = await client.recordRestockApplicationOutcome(decisionId, request);
    line('7.ack', 'answer', { ...first });
    record('7.ack', [
      ...diff('id', decisionId, first.id),
      ...diff('attemptId', request.attemptId, first.attemptId),
      ...diff('outcome', 'PROVIDER_ACCEPTED', first.outcome),
    ]);
  } catch (error) {
    record('7.ack', [describeError(error)]);
    skip('7.ack(replay)', 'first ACK failed');
    return;
  }
  try {
    const replay = await client.recordRestockApplicationOutcome(
      decisionId,
      request,
    );
    line('7.ack(replay)', 'answer', { ...replay });
    record('7.ack(replay)', [
      ...diff('id', first.id, replay.id),
      ...diff('version', first.version, replay.version),
      ...diff('attemptId', first.attemptId, replay.attemptId),
      ...diff('outcome', first.outcome, replay.outcome),
      ...diff('ackReceivedAt', first.ackReceivedAt, replay.ackReceivedAt),
    ]);
  } catch (error) {
    record('7.ack(replay)', [describeError(error)]);
  }
}

function printTable(): void {
  const width = Math.max(...results.map((r) => r.step.length), 4);
  process.stdout.write(`\n${'STEP'.padEnd(width)}  RESULT  DEVIATIONS\n`);
  for (const r of results)
    process.stdout.write(
      `${r.step.padEnd(width)}  ${r.status.padEnd(6)}  ${r.deviations.join(' | ')}\n`,
    );
}

async function main(): Promise<void> {
  const missing = REQUIRED_ENV.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    process.stderr.write(`missing env: ${missing.join(', ')}\n`);
    process.exitCode = 2;
    return;
  }
  const waitMinutes = Number(process.env.SMOKE_WAIT_MINUTES ?? '20');
  if (!Number.isFinite(waitMinutes) || waitMinutes < 0) {
    process.stderr.write('SMOKE_WAIT_MINUTES must be a number >= 0\n');
    process.exitCode = 2;
    return;
  }
  // Same config shape the Nest module reads (src/config/configuration.ts).
  const config = new ConfigService({
    chatbotApi: {
      baseUrl: process.env.CHATBOT_API_BASE_URL,
      serviceKey: process.env.SERVICE_KEY,
      branchId: process.env.CHATBOT_API_BRANCH_ID,
      cashierUserId: process.env.CHATBOT_API_CASHIER_USER_ID,
    },
  });
  // HttpModule's default provider is the global axios instance.
  const client = new ChatbotApiHttpClient(new HttpService(axios), config);

  // contract-smoke's delivery phone scheme (changes every minute).
  // Resume mode: RESUME_RUN_ID (the earlier run's runId, which fixes the
  // phone) + RESUME_DECISION_ID skip steps 2-4 and poll that review.
  const resumeDecisionId = process.env.RESUME_DECISION_ID;
  const runId = Number(process.env.RESUME_RUN_ID ?? Date.now());
  const phoneCountryCode = '52';
  const suffix = String(Math.floor(runId / 60_000) % 10_000).padStart(4, '0');
  const phone = `551000${suffix}`;
  const destination = {
    zipCode: '04000',
    state: 'Ciudad de México',
    municipality: 'Coyoacán',
    neighborhood: process.env.NEIGHBORHOOD ?? DEFAULT_NEIGHBORHOOD,
  };
  line('setup', 'ok', {
    runId,
    phone: `${phoneCountryCode} ******${phone.slice(-2)}`,
    destination,
    waitMinutes,
  });

  const cart = await pickCart(client, phoneCountryCode, phone);
  if (!cart) return;
  const items = [
    {
      productId: cart.productId,
      ...(cart.variantId ? { variantId: cart.variantId } : {}),
      quantity: cart.quantity,
    },
  ];
  const quoteInput: CreateShippingQuoteInput = {
    items,
    phoneCountryCode,
    phone,
    destination,
  };
  if (resumeDecisionId !== undefined) {
    skip('2-4', `resume: polling ${resumeDecisionId}`);
    const resumed = await poll(client, resumeDecisionId, waitMinutes, false);
    if (!resumed || resumed.status !== 'RESOLVED') {
      skip('6-7', 'review not RESOLVED');
      return;
    }
    await checkResolution(client, resumed, quoteInput);
    await ack(client, resumed.id, runId);
    return;
  }
  if (!(await quoteReview(client, quoteInput))) {
    skip('3-7', 'the quote is not the review variant');
    return;
  }

  const lastCustomerMessageAt = new Date().toISOString();
  const summary =
    `E2E smoke: ${cart.quantity} x ${cart.name} a CP ${destination.zipCode}, ${destination.neighborhood}`.slice(
      0,
      HUMAN_REQUEST_SUMMARY_MAX_LENGTH,
    );
  const intakeInput = (sourceRequestId: string): CreateHumanRequestInput => {
    const detail: ShippingChargeIntakeInput = {
      sourceRequestId,
      type: 'SHIPPING_CHARGE',
      phoneCountryCode,
      phone,
      conversationRef: `e2e:shipping-charge-smoke-${runId}`,
      lastCustomerMessageAt,
      items,
      destination,
      expectedTotalCents: cart.merchandiseTotal,
    };
    return {
      sourceRequestId,
      subtype: 'SHIPPING_CHARGE',
      customer: { phoneCountryCode, phone },
      summary,
      detail,
    };
  };

  const first = intakeInput(randomUUID());
  const created = await intake(client, first);
  if (!created) {
    skip('4-7', 'intake failed');
    return;
  }
  await intakeAgain(client, '4.intake(REPLAYED)', first, 'REPLAYED', created);
  await intakeAgain(
    client,
    '4.intake(MERGED)',
    intakeInput(randomUUID()),
    'MERGED',
    created,
  );

  const decision = await poll(client, created.decisionId, waitMinutes);
  if (!decision || decision.status !== 'RESOLVED') {
    skip('6-7', 'review not RESOLVED');
    return;
  }
  await checkResolution(client, decision, quoteInput);
  await ack(client, decision.id, runId);
}

main()
  .catch((error: unknown) => {
    results.push({
      step: 'runtime',
      status: 'FAIL',
      deviations: [describeError(error)],
    });
  })
  .finally(() => {
    if (results.length > 0) printTable();
    if (results.some((r) => r.status === 'FAIL')) process.exitCode = 1;
  });
