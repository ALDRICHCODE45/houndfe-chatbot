/**
 * Simulator scenarios (scripts/sim/README.md): a typed list of steps a
 * customer takes, with expectations on what the bot sends back.
 *
 * Steps
 *   { send: 'texto' }                         customer text
 *   { tap: 'id o título' }                    tap a button / list row of the
 *                                             latest interactive message
 *   { template: { payload, text } }           tap a template quick reply
 *   { image: 'producto.png', caption? }       photo from scripts/sim/fixtures
 *   { document: 'comprobante.pdf', filename?, caption? }
 *   { location: { latitude, longitude, name?, address? } }
 *   { wait: { pattern, timeoutMs?, ops? } }   wait for an outbound message
 *                                             (feed-driven notices)
 *   { expect: { contains?, regex?, not?, buttons?, ops?, location?, scope? } }
 *   { note: 'texto' }                         printed in the transcript
 *   { run: { label, fn } }                    TS scenarios only: an async
 *                                             side step (e.g. a staff CLI
 *                                             action, a read-only DB check);
 *                                             a throw fails the step, a
 *                                             returned string is printed
 *
 * Patterns: a plain string matches as a case-insensitive substring; a string
 * shaped like `/.../flags` (or a RegExp) is a regular expression.
 */
import type { FakeGraph } from './fake-graph';
import {
  formatEvent,
  isCustomerMessage,
  readableText,
  type GraphEvent,
} from './lib/events';
import {
  fixtureMediaRef,
  type TurnResult,
  type WebhookClient,
} from './webhook-client';

export type Pattern = string | RegExp;

export interface Expectation {
  /** Every string must appear (case-insensitive). */
  contains?: string | string[];
  /** Every pattern must match. */
  regex?: Pattern | Pattern[];
  /** No pattern may match. */
  not?: Pattern | Pattern[];
  /** Each id or title must be offered as a button or list row. */
  buttons?: string[];
  /** Pattern that must match a message sent to the ops phone. */
  ops?: Pattern;
  /** T18: `true` a store pin (location message) was sent; `false` none. */
  location?: boolean;
  /** `turn` (default): messages since the last customer step. */
  scope?: 'turn' | 'scenario';
}

export type Step =
  | { send: string }
  | { tap: string }
  | { template: { payload: string; text: string } }
  | { image: string; caption?: string }
  | { document: string; filename?: string; caption?: string }
  | {
      location: {
        latitude: number;
        longitude: number;
        name?: string;
        address?: string;
      };
    }
  | { wait: { pattern: Pattern; timeoutMs?: number; ops?: boolean } }
  | { expect: Expectation }
  | { note: string }
  | { run: { label: string; fn: (context: RunContext) => Promise<unknown> } };

/** What a `run` step sees (natural-language T7: staff CLI + DB checks). */
export interface RunContext {
  /** The simulated customer's wa_id of this scenario. */
  waId: string;
  /** Outbound events since the scenario started. */
  events: () => GraphEvent[];
  log: (line: string) => void;
}

export type Requirement = 'backend-seed' | 'openai';

export interface Scenario {
  name: string;
  description?: string;
  /** `backend-seed`: needs the local backend with the T15 seed (SIM_SEEDED=1). */
  requires?: Requirement[];
  /** Customer wa_id; `fresh` = a new random wa_id (no history). */
  customer?: { waId?: string; name?: string; fresh?: boolean };
  steps: Step[];
  /**
   * natural-language T19e (TS scenarios only): runs after the steps, also
   * when a step failed (e.g. restore the branch's cancel mode). Reported as
   * a `teardown` step; a throw fails the scenario.
   */
  teardown?: (context: RunContext) => Promise<unknown>;
  /** T19e (TS scenarios only): an extra skip reason (`null` = run), checked
   *  after `requires` (e.g. a feature flag or a staff CLI command). */
  skipIf?: (env: NodeJS.ProcessEnv) => string | null;
}

export function defineScenario(scenario: Scenario): Scenario {
  return parseScenario(scenario);
}

// ───────────────────────────── parsing ─────────────────────────────

export class ScenarioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScenarioError';
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** `/.../flags` → RegExp; anything else stays a substring pattern. */
export function toPattern(value: unknown, path: string): Pattern {
  if (value instanceof RegExp) return value;
  if (typeof value !== 'string' || value === '') {
    throw new ScenarioError(`${path}: expected a non-empty string or RegExp`);
  }
  const m = /^\/(.+)\/([dgimsuy]*)$/s.exec(value);
  if (!m) return value;
  try {
    return new RegExp(m[1], m[2]);
  } catch (error) {
    throw new ScenarioError(
      `${path}: invalid regex ${value} (${String(error)})`,
    );
  }
}

function patterns(value: unknown, path: string): Pattern[] {
  const list = Array.isArray(value) ? value : [value];
  return list.map((v, i) => toPattern(v, `${path}[${i}]`));
}

const STEP_KEYS = [
  'send',
  'tap',
  'template',
  'image',
  'document',
  'location',
  'wait',
  'expect',
  'note',
  'run',
] as const;

function parseStep(raw: unknown, path: string): Step {
  if (!isObject(raw))
    throw new ScenarioError(`${path}: step must be an object`);
  const keys = STEP_KEYS.filter((k) => k in raw);
  if (keys.length !== 1) {
    throw new ScenarioError(
      `${path}: exactly one of ${STEP_KEYS.join(', ')} expected (got ${Object.keys(raw).join(', ') || 'none'})`,
    );
  }
  const key = keys[0];
  const value = raw[key];
  const nonEmpty = (v: unknown, p: string): string => {
    if (typeof v !== 'string' || v.trim() === '') {
      throw new ScenarioError(`${p}: expected a non-empty string`);
    }
    return v;
  };
  const optString = (v: unknown, p: string): string | undefined =>
    v === undefined ? undefined : nonEmpty(v, p);
  switch (key) {
    case 'send':
      return { send: nonEmpty(value, `${path}.send`) };
    case 'tap':
      return { tap: nonEmpty(value, `${path}.tap`) };
    case 'note':
      return { note: nonEmpty(value, `${path}.note`) };
    case 'run': {
      if (!isObject(value) || typeof value.fn !== 'function')
        throw new ScenarioError(`${path}.run: { label, fn } expected`);
      return {
        run: {
          label: nonEmpty(value.label, `${path}.run.label`),
          fn: value.fn as (context: RunContext) => Promise<unknown>,
        },
      };
    }
    case 'template': {
      if (!isObject(value))
        throw new ScenarioError(`${path}.template: object expected`);
      return {
        template: {
          payload: nonEmpty(value.payload, `${path}.template.payload`),
          text: nonEmpty(value.text, `${path}.template.text`),
        },
      };
    }
    case 'image': {
      const caption = optString(raw.caption, `${path}.caption`);
      return {
        image: fixtureName(value, `${path}.image`),
        ...(caption === undefined ? {} : { caption }),
      };
    }
    case 'document': {
      const filename = optString(raw.filename, `${path}.filename`);
      const caption = optString(raw.caption, `${path}.caption`);
      return {
        document: fixtureName(value, `${path}.document`),
        ...(filename === undefined ? {} : { filename }),
        ...(caption === undefined ? {} : { caption }),
      };
    }
    case 'location': {
      if (!isObject(value))
        throw new ScenarioError(`${path}.location: object expected`);
      const coord = (v: unknown, max: number, p: string): number => {
        if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > max) {
          throw new ScenarioError(`${p}: number within ±${max} expected`);
        }
        return v;
      };
      const name = optString(value.name, `${path}.location.name`);
      const address = optString(value.address, `${path}.location.address`);
      return {
        location: {
          latitude: coord(value.latitude, 90, `${path}.location.latitude`),
          longitude: coord(value.longitude, 180, `${path}.location.longitude`),
          ...(name === undefined ? {} : { name }),
          ...(address === undefined ? {} : { address }),
        },
      };
    }
    case 'wait': {
      if (!isObject(value))
        throw new ScenarioError(`${path}.wait: object expected`);
      const timeoutMs = value.timeoutMs;
      if (
        timeoutMs !== undefined &&
        (typeof timeoutMs !== 'number' ||
          !Number.isInteger(timeoutMs) ||
          timeoutMs <= 0)
      ) {
        throw new ScenarioError(
          `${path}.wait.timeoutMs: positive integer expected`,
        );
      }
      if (value.ops !== undefined && typeof value.ops !== 'boolean') {
        throw new ScenarioError(`${path}.wait.ops: boolean expected`);
      }
      return {
        wait: {
          pattern: toPattern(value.pattern, `${path}.wait.pattern`),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
          ...(value.ops === undefined ? {} : { ops: value.ops }),
        },
      };
    }
    case 'expect': {
      if (!isObject(value))
        throw new ScenarioError(`${path}.expect: object expected`);
      const known = [
        'contains',
        'regex',
        'not',
        'buttons',
        'ops',
        'location',
        'scope',
      ];
      const unknown = Object.keys(value).filter((k) => !known.includes(k));
      if (unknown.length > 0) {
        throw new ScenarioError(
          `${path}.expect: unknown key(s) ${unknown.join(', ')}`,
        );
      }
      const e: Expectation = {};
      if (value.contains !== undefined) {
        const list = Array.isArray(value.contains)
          ? value.contains
          : [value.contains];
        e.contains = list.map((c, i) =>
          nonEmpty(c, `${path}.expect.contains[${i}]`),
        );
      }
      if (value.regex !== undefined) {
        e.regex = patterns(value.regex, `${path}.expect.regex`).map((p) =>
          typeof p === 'string' ? new RegExp(p) : p,
        );
      }
      if (value.not !== undefined)
        e.not = patterns(value.not, `${path}.expect.not`);
      if (value.buttons !== undefined) {
        if (!Array.isArray(value.buttons) || value.buttons.length === 0) {
          throw new ScenarioError(
            `${path}.expect.buttons: non-empty array expected`,
          );
        }
        e.buttons = value.buttons.map((b, i) =>
          nonEmpty(b, `${path}.expect.buttons[${i}]`),
        );
      }
      if (value.ops !== undefined)
        e.ops = toPattern(value.ops, `${path}.expect.ops`);
      if (value.location !== undefined) {
        if (typeof value.location !== 'boolean')
          throw new ScenarioError(`${path}.expect.location: boolean expected`);
        e.location = value.location;
      }
      if (value.scope !== undefined) {
        if (value.scope !== 'turn' && value.scope !== 'scenario') {
          throw new ScenarioError(
            `${path}.expect.scope: 'turn' or 'scenario' expected`,
          );
        }
        e.scope = value.scope;
      }
      if (Object.keys(e).filter((k) => k !== 'scope').length === 0) {
        throw new ScenarioError(`${path}.expect: at least one check expected`);
      }
      return { expect: e };
    }
  }
}

function fixtureName(value: unknown, path: string): string {
  if (
    typeof value !== 'string' ||
    value === '' ||
    /[\\/]/.test(value) ||
    value.startsWith('.')
  ) {
    throw new ScenarioError(
      `${path}: a file name under scripts/sim/fixtures expected`,
    );
  }
  return value;
}

/** Validates a scenario (TS module default export or parsed JSON). */
export function parseScenario(input: unknown, source = 'scenario'): Scenario {
  if (!isObject(input)) throw new ScenarioError(`${source}: object expected`);
  if (
    typeof input.name !== 'string' ||
    !/^[a-z0-9][a-z0-9._-]*$/i.test(input.name)
  ) {
    throw new ScenarioError(`${source}.name: [a-z0-9._-] name expected`);
  }
  if (
    input.description !== undefined &&
    typeof input.description !== 'string'
  ) {
    throw new ScenarioError(`${source}.description: string expected`);
  }
  let requires: Requirement[] | undefined;
  if (input.requires !== undefined) {
    if (
      !Array.isArray(input.requires) ||
      !input.requires.every((r) => r === 'backend-seed' || r === 'openai')
    ) {
      throw new ScenarioError(
        `${source}.requires: subset of ['backend-seed','openai'] expected`,
      );
    }
    requires = input.requires as Requirement[];
  }
  let customer: Scenario['customer'];
  if (input.customer !== undefined) {
    const c = input.customer;
    if (!isObject(c))
      throw new ScenarioError(`${source}.customer: object expected`);
    if (
      c.waId !== undefined &&
      (typeof c.waId !== 'string' || !/^\d{10,15}$/.test(c.waId))
    ) {
      throw new ScenarioError(`${source}.customer.waId: 10-15 digits expected`);
    }
    if (c.name !== undefined && typeof c.name !== 'string') {
      throw new ScenarioError(`${source}.customer.name: string expected`);
    }
    if (c.fresh !== undefined && typeof c.fresh !== 'boolean') {
      throw new ScenarioError(`${source}.customer.fresh: boolean expected`);
    }
    customer = {
      ...(c.waId === undefined ? {} : { waId: c.waId }),
      ...(c.name === undefined ? {} : { name: c.name }),
      ...(c.fresh === undefined ? {} : { fresh: c.fresh }),
    };
  }
  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    throw new ScenarioError(`${source}.steps: non-empty array expected`);
  }
  const steps = input.steps.map((s, i) =>
    parseStep(s, `${source}.steps[${i}]`),
  );
  for (const key of ['teardown', 'skipIf'] as const)
    if (input[key] !== undefined && typeof input[key] !== 'function')
      throw new ScenarioError(`${source}.${key}: function expected`);
  return {
    name: input.name,
    ...(input.description === undefined
      ? {}
      : { description: input.description }),
    ...(requires === undefined ? {} : { requires }),
    ...(customer === undefined ? {} : { customer }),
    steps,
    ...(input.teardown === undefined
      ? {}
      : { teardown: input.teardown as Scenario['teardown'] }),
    ...(input.skipIf === undefined
      ? {}
      : { skipIf: input.skipIf as Scenario['skipIf'] }),
  };
}

// ───────────────────────────── matching ────────────────────────────

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

export function matches(pattern: Pattern, text: string): boolean {
  if (pattern instanceof RegExp) {
    pattern.lastIndex = 0;
    return pattern.test(text);
  }
  return fold(text).includes(fold(pattern));
}

export const describePattern = (p: Pattern): string =>
  p instanceof RegExp ? String(p) : JSON.stringify(p);

/** Options of an interactive event (buttons and list rows). */
function optionsOf(event: GraphEvent) {
  return [
    ...(event.buttons ?? []).map((b) => ({ ...b, kind: 'button' as const })),
    ...(event.list?.rows ?? []).map((r) => ({ ...r, kind: 'row' as const })),
  ];
}

/** The latest button / row whose id or title equals `ref` (folded). */
export function findTapTarget(
  events: GraphEvent[],
  ref: string,
  waId?: string,
): {
  kind: 'button' | 'row';
  id: string;
  title: string;
  description?: string;
  event: GraphEvent;
} | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (!isCustomerMessage(event, waId)) continue;
    const options = optionsOf(event);
    const hit =
      options.find((o) => o.id === ref) ??
      options.find((o) => fold(o.title) === fold(ref));
    if (hit) return { ...hit, event };
  }
  return null;
}

export interface CheckResult {
  ok: boolean;
  failures: string[];
}

/** Evaluates one expectation against the outbound events in scope. */
export function checkExpectation(
  expectation: Expectation,
  events: GraphEvent[],
  waId?: string,
): CheckResult {
  const failures: string[] = [];
  const customer = events.filter((e) => isCustomerMessage(e, waId));
  const text = customer.map(readableText).join('\n');
  const contains =
    expectation.contains === undefined
      ? []
      : Array.isArray(expectation.contains)
        ? expectation.contains
        : [expectation.contains];
  for (const c of contains) {
    if (!matches(c, text)) failures.push(`missing ${JSON.stringify(c)}`);
  }
  const regex =
    expectation.regex === undefined
      ? []
      : Array.isArray(expectation.regex)
        ? expectation.regex
        : [expectation.regex];
  for (const r of regex) {
    if (!matches(r, text)) failures.push(`no match for ${describePattern(r)}`);
  }
  const not =
    expectation.not === undefined
      ? []
      : Array.isArray(expectation.not)
        ? expectation.not
        : [expectation.not];
  for (const n of not) {
    if (matches(n, text)) failures.push(`unexpected ${describePattern(n)}`);
  }
  for (const b of expectation.buttons ?? []) {
    const offered = customer.flatMap(optionsOf);
    if (!offered.some((o) => o.id === b || fold(o.title) === fold(b))) {
      failures.push(
        `button/row ${JSON.stringify(b)} not offered (offered: ${offered.map((o) => o.title).join(', ') || 'none'})`,
      );
    }
  }
  if (expectation.ops !== undefined) {
    const opsText = events
      .filter((e) => e.kind === 'message' && e.ops === true)
      .map(readableText)
      .join('\n');
    if (!matches(expectation.ops, opsText)) {
      failures.push(
        `no ops message matching ${describePattern(expectation.ops)}`,
      );
    }
  }
  if (expectation.location !== undefined) {
    const pinned = customer.some((e) => e.location !== undefined);
    if (expectation.location && !pinned)
      failures.push('no store pin (location message) sent');
    if (!expectation.location && pinned)
      failures.push('unexpected store pin (location message)');
  }
  if (
    customer.length === 0 &&
    (contains.length > 0 ||
      regex.length > 0 ||
      (expectation.buttons?.length ?? 0) > 0)
  ) {
    failures.push('the bot sent no customer message in scope');
  }
  return { ok: failures.length === 0, failures };
}

// ───────────────────────────── running ─────────────────────────────

export interface StepReport {
  index: number;
  step: string;
  status: 'pass' | 'fail';
  detail?: string;
  durationMs: number;
}

export interface ScenarioReport {
  name: string;
  description?: string;
  status: 'pass' | 'fail' | 'skipped';
  skipReason?: string;
  waId?: string;
  startedAt: string;
  durationMs: number;
  steps: StepReport[];
  transcript: string[];
  events: GraphEvent[];
  /**
   * llm-cost-caching S3: LLM input / cached input tokens booked by the app
   * during this scenario (only when the runtime has a usage probe).
   */
  llmUsage?: LlmTokenUsage & { turns: Array<LlmTokenUsage & { step: number }> };
}

/** llm-cost-caching S3: input tokens and the cached part of them. */
export interface LlmTokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
}

/** `cached/input (ratio%)`, or `-` without input. */
export function formatCacheRatio(usage: LlmTokenUsage): string {
  if (usage.inputTokens <= 0) return 'no LLM input';
  const ratio = (100 * usage.cachedInputTokens) / usage.inputTokens;
  return `cached ${usage.cachedInputTokens}/${usage.inputTokens} input tokens (${ratio.toFixed(1)}%)`;
}

export interface ScenarioRuntime {
  client: WebhookClient;
  graph: FakeGraph;
  /** Default wa_id when the scenario names none. */
  defaultWaId: string;
  defaultName?: string;
  /** Default `wait` timeout. */
  waitTimeoutMs?: number;
  log?: (line: string) => void;
  /**
   * llm-cost-caching S3: running totals of the app's LLM input tokens
   * (CostGuardService.usageTotals summed); per-turn deltas go to the
   * report, and to the transcript when `printUsage` is set.
   */
  llmUsage?: () => LlmTokenUsage;
  printUsage?: boolean;
}

export function stepLabel(step: Step): string {
  if ('send' in step) return `send ${JSON.stringify(step.send)}`;
  if ('tap' in step) return `tap ${JSON.stringify(step.tap)}`;
  if ('template' in step)
    return `template ${JSON.stringify(step.template.text)}`;
  if ('image' in step) return `image ${step.image}`;
  if ('document' in step) return `document ${step.document}`;
  if ('location' in step)
    return `location ${step.location.latitude},${step.location.longitude}`;
  if ('wait' in step) return `wait ${describePattern(step.wait.pattern)}`;
  if ('note' in step) return `note`;
  if ('run' in step) return `run ${step.run.label}`;
  const e = step.expect;
  const parts: string[] = [];
  if (e.contains) parts.push(`contains ${JSON.stringify(e.contains)}`);
  if (e.regex)
    parts.push(`regex ${[e.regex].flat().map(describePattern).join(' ')}`);
  if (e.not) parts.push(`not ${[e.not].flat().map(describePattern).join(' ')}`);
  if (e.buttons) parts.push(`buttons ${JSON.stringify(e.buttons)}`);
  if (e.ops) parts.push(`ops ${describePattern(e.ops)}`);
  if (e.location !== undefined) parts.push(`location ${e.location}`);
  return `expect ${parts.join('; ')}`;
}

export const freshWaId = (): string =>
  `52155${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

export async function runScenario(
  runtime: ScenarioRuntime,
  scenario: Scenario,
): Promise<ScenarioReport> {
  const { client, graph } = runtime;
  const log = runtime.log ?? (() => undefined);
  const started = Date.now();
  const transcript: string[] = [];
  const say = (line: string) => {
    transcript.push(line);
    log(line);
  };
  const waId = scenario.customer?.fresh
    ? freshWaId()
    : (scenario.customer?.waId ?? runtime.defaultWaId);
  client.setCustomer(waId, scenario.customer?.name ?? runtime.defaultName);
  const scenarioStartSeq = graph.lastSeq();
  let turnStartSeq = scenarioStartSeq;
  const steps: StepReport[] = [];
  const probe = runtime.llmUsage;
  const usageStart = probe?.();
  let turnUsageStart = usageStart;
  const turnUsage: Array<LlmTokenUsage & { step: number }> = [];

  const off = graph.onEvent((e) => say(formatEvent(e)));
  say(`# ${scenario.name} (customer ${waId})`);
  try {
    for (const [index, step] of scenario.steps.entries()) {
      const t0 = Date.now();
      const label = stepLabel(step);
      const finish = (status: 'pass' | 'fail', detail?: string) => {
        steps.push({
          index,
          step: label,
          status,
          ...(detail ? { detail } : {}),
          durationMs: Date.now() - t0,
        });
        if (status === 'fail')
          say(`   ✗ step ${index + 1} ${label}: ${detail}`);
        else if (!('send' in step) && !('note' in step))
          say(`   ✓ step ${index + 1} ${label}`);
      };
      const delivered = (result: TurnResult) => {
        if (result.httpStatus !== 200) {
          finish(
            'fail',
            `webhook POST answered HTTP ${result.httpStatus}: ${result.responseBody.slice(0, 200)}`,
          );
          return false;
        }
        let usage = '';
        if (probe !== undefined && turnUsageStart !== undefined) {
          const now = probe();
          const delta = {
            step: index + 1,
            inputTokens: now.inputTokens - turnUsageStart.inputTokens,
            cachedInputTokens:
              now.cachedInputTokens - turnUsageStart.cachedInputTokens,
          };
          turnUsage.push(delta);
          if (delta.inputTokens > 0) usage = `; ${formatCacheRatio(delta)}`;
          if (runtime.printUsage && delta.inputTokens > 0)
            say(`   llm ${formatCacheRatio(delta)}`);
        }
        finish('pass', `${result.durationMs} ms${usage}`);
        return true;
      };
      const customerStep = (send: () => Promise<TurnResult>) => {
        turnStartSeq = graph.lastSeq();
        turnUsageStart = probe?.();
        return send();
      };

      if ('note' in step) {
        say(`-- ${step.note}`);
        finish('pass');
        continue;
      }
      if ('run' in step) {
        say(`-- run: ${step.run.label}`);
        try {
          const out = await step.run.fn({
            waId,
            events: () => graph.eventsSince(scenarioStartSeq),
            log: (line) => say(`   ${line}`),
          });
          if (typeof out === 'string' && out !== '') say(`   ${out}`);
          finish('pass');
        } catch (error) {
          finish(
            'fail',
            error instanceof Error ? error.message : String(error),
          );
          break;
        }
        continue;
      }
      if ('send' in step) {
        say(`👤 ${step.send}`);
        if (!delivered(await customerStep(() => client.text(step.send)))) break;
        continue;
      }
      if ('tap' in step) {
        const target = findTapTarget(
          graph.eventsSince(scenarioStartSeq),
          step.tap,
          waId,
        );
        if (!target) {
          finish(
            'fail',
            `no button or list row ${JSON.stringify(step.tap)} in the bot's messages`,
          );
          break;
        }
        say(`👤 [tap ${target.title}] ⟨${target.id}⟩`);
        const result = await customerStep(() =>
          target.kind === 'button'
            ? client.buttonReply(
                target.id,
                target.title,
                target.event.providerId,
              )
            : client.listReply(
                target.id,
                target.title,
                target.description,
                target.event.providerId,
              ),
        );
        if (!delivered(result)) break;
        continue;
      }
      if ('template' in step) {
        say(`👤 [template ${step.template.text}]`);
        if (
          !delivered(
            await customerStep(() =>
              client.templateButton(step.template.payload, step.template.text),
            ),
          )
        )
          break;
        continue;
      }
      if ('image' in step) {
        say(`👤 📷 ${step.image}${step.caption ? ` "${step.caption}"` : ''}`);
        const result = await customerStep(() =>
          client.image(fixtureMediaRef(step.image), step.caption),
        );
        if (!delivered(result)) break;
        continue;
      }
      if ('document' in step) {
        const filename = step.filename ?? step.document;
        say(`👤 📄 ${filename}`);
        const result = await customerStep(() =>
          client.document(
            fixtureMediaRef(step.document),
            filename,
            step.caption,
          ),
        );
        if (!delivered(result)) break;
        continue;
      }
      if ('location' in step) {
        const l = step.location;
        say(`👤 📍 ${l.latitude},${l.longitude}`);
        if (
          !delivered(
            await customerStep(() =>
              client.location(l.latitude, l.longitude, l.name, l.address),
            ),
          )
        )
          break;
        continue;
      }
      if ('wait' in step) {
        const { pattern, ops } = step.wait;
        const hit = await graph.waitFor(
          (e) =>
            e.kind === 'message' &&
            (ops ? e.ops === true : isCustomerMessage(e, waId)) &&
            matches(pattern, readableText(e)),
          {
            sinceSeq: turnStartSeq,
            timeoutMs: step.wait.timeoutMs ?? runtime.waitTimeoutMs ?? 30_000,
          },
        );
        if (hit) finish('pass');
        else
          finish(
            'fail',
            `timed out after ${step.wait.timeoutMs ?? runtime.waitTimeoutMs ?? 30_000} ms`,
          );
        continue;
      }
      const scopeStart =
        step.expect.scope === 'scenario' ? scenarioStartSeq : turnStartSeq;
      const check = checkExpectation(
        step.expect,
        graph.eventsSince(scopeStart),
        waId,
      );
      finish(
        check.ok ? 'pass' : 'fail',
        check.ok ? undefined : check.failures.join('; '),
      );
    }
  } finally {
    // T19e: the teardown runs whatever happened above.
    if (scenario.teardown !== undefined) {
      const t0 = Date.now();
      say('-- teardown');
      try {
        const out = await scenario.teardown({
          waId,
          events: () => graph.eventsSince(scenarioStartSeq),
          log: (line) => say(`   ${line}`),
        });
        if (typeof out === 'string' && out !== '') say(`   ${out}`);
        steps.push({
          index: scenario.steps.length,
          step: 'teardown',
          status: 'pass',
          durationMs: Date.now() - t0,
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        say(`   ✗ teardown: ${detail}`);
        steps.push({
          index: scenario.steps.length,
          step: 'teardown',
          status: 'fail',
          detail,
          durationMs: Date.now() - t0,
        });
      }
    }
    off();
  }
  const failed =
    steps.some((s) => s.status === 'fail') ||
    steps.filter((s) => s.step !== 'teardown').length < scenario.steps.length;
  return {
    name: scenario.name,
    ...(scenario.description === undefined
      ? {}
      : { description: scenario.description }),
    status: failed ? 'fail' : 'pass',
    waId,
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    steps,
    transcript,
    events: graph.eventsSince(scenarioStartSeq),
    ...(probe === undefined || usageStart === undefined
      ? {}
      : { llmUsage: usageSince(probe(), usageStart, turnUsage) }),
  };
}

function usageSince(
  now: LlmTokenUsage,
  start: LlmTokenUsage,
  turns: Array<LlmTokenUsage & { step: number }>,
): NonNullable<ScenarioReport['llmUsage']> {
  return {
    inputTokens: now.inputTokens - start.inputTokens,
    cachedInputTokens: now.cachedInputTokens - start.cachedInputTokens,
    turns,
  };
}

/** Markdown report written to scripts/sim/out/. */
export function reportMarkdown(report: ScenarioReport): string {
  const lines = [
    `# Scenario ${report.name}: ${report.status.toUpperCase()}`,
    '',
    ...(report.description ? [report.description, ''] : []),
    ...(report.skipReason ? [`Skipped: ${report.skipReason}`, ''] : []),
    `- started: ${report.startedAt}`,
    `- duration: ${report.durationMs} ms`,
    ...(report.waId ? [`- customer wa_id: ${report.waId}`] : []),
    ...(report.llmUsage
      ? [`- LLM prompt cache: ${formatCacheRatio(report.llmUsage)}`]
      : []),
    '',
    '## Steps',
    '',
    '| # | step | result | detail |',
    '|---|------|--------|--------|',
    ...report.steps.map(
      (s) =>
        `| ${s.index + 1} | ${s.step.replace(/\|/g, '\\|')} | ${s.status} | ${(s.detail ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`,
    ),
    '',
    '## Transcript',
    '',
    '```',
    ...report.transcript,
    '```',
    '',
  ];
  return lines.join('\n');
}
