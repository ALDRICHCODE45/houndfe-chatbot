/**
 * natural-language T4 (S5): the paraphrase corpus through the real agent
 * with the real model, on demand (owner: «Sí, a demanda»), never in CI.
 * See scripts/eval/README.md («Natural-language eval»).
 *
 *   pnpm eval:nl --dry-run              # canned model, no network, no cost
 *   pnpm eval:nl --dry-run=oracle       # canned model calling the expected tool
 *   pnpm eval:nl                        # live: needs OPENAI_API_KEY, asks first
 *   pnpm eval:nl --intent=backorder.status,talk_to_human --limit=20 --yes
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Logger } from '@nestjs/common';
import { generateText } from 'ai';
import type { GenerateTextFn } from '../../src/llm-agent/infrastructure/generate-text.provider';
import { NL_CORPUS, NL_INTENTS, selectCases } from './nl-corpus';
import {
  buildNlWorld,
  cannedGenerate,
  runNlCase,
  expectedTools,
  type NlTurnResult,
} from './nl-corpus/harness';
import { judgeLive, type NlVerdict } from './nl-corpus/judge';
import type { NlCase } from './nl-corpus/types';
import { priceFor, usdOf, type TokenUsage } from './pricing';

// ---------------------------------------------------------------- options

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (hit === undefined) return undefined;
  const eq = hit.indexOf('=');
  return eq === -1 ? '' : hit.slice(eq + 1);
};

const dryFlag = flag('dry-run');
const dryRun: 'text' | 'oracle' | null =
  dryFlag === undefined ? null : dryFlag === 'oracle' ? 'oracle' : 'text';
const assumeYes = flag('yes') !== undefined;
const intents = (flag('intent') ?? process.env.EVAL_NL_INTENTS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const limitRaw = flag('limit') ?? process.env.EVAL_NL_LIMIT;
const limit =
  limitRaw === undefined || limitRaw === '' ? undefined : Number(limitRaw);
const model = (
  process.env.EVAL_MODEL ??
  process.env.LLM_MODEL ??
  'gpt-4.1-mini'
).replace(/^openai\//, '');
const maxUsd = Number(process.env.EVAL_MAX_USD ?? '5.00');
const llm = {
  model,
  maxSteps: Number(process.env.LLM_MAX_STEPS ?? '4'),
  historyTurns: Number(process.env.LLM_HISTORY_TURNS ?? '12'),
};
const price = priceFor(model);

/**
 * Estimate per case that reaches the model: its measured first-call prompt
 * times the expected calls (a tool call, then the final text), plus output.
 */
const EST_CALLS_PER_MODEL_CASE = 2.5;
const EST_OUTPUT_PER_CALL = 150;

// ------------------------------------------------------------------ types

interface CaseRecord {
  c: NlCase;
  result: NlTurnResult;
  verdict: NlVerdict;
  usd: number;
}

const zero = (): TokenUsage => ({ input: 0, cached: 0, output: 0 });
const add = (a: TokenUsage, b: TokenUsage): TokenUsage => ({
  input: a.input + b.input,
  cached: a.cached + b.cached,
  output: a.output + b.output,
});

class BudgetStop extends Error {}

// ----------------------------------------------------------------- phases

/**
 * Offline pass (canned text model, no network): which cases reach the model
 * and how big their first prompt is. Drives the cost estimate.
 */
async function measure(
  cases: readonly NlCase[],
): Promise<{ modelCases: number; promptTokens: number[] }> {
  const promptTokens: number[] = [];
  let modelCases = 0;
  for (const c of cases) {
    const chars: number[] = [];
    const world = await buildNlWorld(
      c.state,
      cannedGenerate('text', [], c.text, chars),
      llm,
    );
    const result = await runNlCase(world, c);
    if (result.model) {
      modelCases += 1;
      promptTokens.push(Math.ceil((chars[0] ?? 0) / 4));
    }
  }
  return { modelCases, promptTokens };
}

function estimateUsd(promptTokens: number[]): number {
  return promptTokens.reduce(
    (sum, tokens) =>
      sum +
      usdOf(price, {
        input: tokens * EST_CALLS_PER_MODEL_CASE,
        cached: 0,
        output: EST_OUTPUT_PER_CALL * EST_CALLS_PER_MODEL_CASE,
      }),
    0,
  );
}

async function confirm(question: string): Promise<boolean> {
  if (assumeYes) return true;
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(question);
    return /^(?:y|yes|s|si|sí)$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

let spentUsd = 0;
let maxCaseUsd = 0;
/** A model call was refused by the cap (the agent may swallow the error). */
let budgetHit = false;

function generatorFor(c: NlCase): GenerateTextFn {
  if (dryRun !== null)
    return cannedGenerate(
      dryRun,
      expectedTools(c),
      c.text,
      undefined,
      c.oracleInput === undefined ? {} : { getMyOrders: c.oracleInput },
      // T14: the `before` turn's own oracle call (e.g. the owed list).
      c.beforeOracle,
    );
  const wrapped = (input: Parameters<GenerateTextFn>[0]) => {
    // Checked before every call: a run never crosses the cap by much.
    if (spentUsd >= maxUsd) {
      budgetHit = true;
      throw new BudgetStop('budget exhausted');
    }
    return generateText(input);
  };
  // SAFETY: forwards the input unchanged to the real generateText.
  return wrapped as unknown as GenerateTextFn;
}

async function runCase(c: NlCase): Promise<CaseRecord> {
  const world = await buildNlWorld(c.state, generatorFor(c), llm);
  // T11: a two-turn case sends its `before` message first (cost of both).
  const result = await runNlCase(world, c);
  const usd = usdOf(price, result.usage);
  spentUsd += usd;
  maxCaseUsd = Math.max(maxCaseUsd, usd);
  return { c, result, verdict: judgeLive(c, result), usd };
}

// ----------------------------------------------------------------- report

const pct = (pass: number, total: number) =>
  total === 0 ? '—' : `${((100 * pass) / total).toFixed(1)}%`;

function perIntent(records: readonly CaseRecord[]) {
  return NL_INTENTS.map((intent) => {
    const rows = records.filter((r) => r.c.intent === intent);
    const pass = rows.filter((r) => r.verdict.pass).length;
    const deterministic = rows.filter((r) => r.result.route !== null).length;
    const usd = rows.reduce((s, r) => s + r.usd, 0);
    return { intent, total: rows.length, pass, deterministic, usd };
  }).filter((row) => row.total > 0);
}

function table(rows: string[][]): string {
  const widths = rows[0].map((_, i) =>
    Math.max(...rows.map((r) => r[i].length)),
  );
  return rows
    .map((r) => r.map((cell, i) => cell.padEnd(widths[i])).join('  '))
    .join('\n');
}

function consoleSummary(records: readonly CaseRecord[]): string {
  const rows = perIntent(records);
  const pass = records.filter((r) => r.verdict.pass).length;
  return table([
    ['intent', 'pass', 'total', 'accuracy', 'deterministic', 'usd'],
    ...rows.map((r) => [
      r.intent,
      String(r.pass),
      String(r.total),
      pct(r.pass, r.total),
      String(r.deterministic),
      `$${r.usd.toFixed(4)}`,
    ]),
    [
      'TOTAL',
      String(pass),
      String(records.length),
      pct(pass, records.length),
      String(records.filter((r) => r.result.route !== null).length),
      `$${spentUsd.toFixed(4)}`,
    ],
  ]);
}

const oneLine = (text: string, max = 220) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

function markdown(
  records: readonly CaseRecord[],
  meta: {
    startedAt: string;
    estimate: number;
    stopped: boolean;
    usage: TokenUsage;
    skipped: number;
  },
): string {
  const failures = records.filter((r) => !r.verdict.pass);
  const lines = [
    `# Natural-language eval — ${meta.startedAt}`,
    '',
    `- Model: \`${model}\`${dryRun === null ? '' : ` (DRY RUN: canned model "${dryRun}", no OpenAI calls)`}`,
    `- Cases: ${records.length}${meta.skipped > 0 ? ` (${meta.skipped} not run: budget cap)` : ''}` +
      `${intents.length > 0 ? ` · intents: ${intents.join(', ')}` : ''}` +
      `${limit !== undefined ? ` · limit: ${limit}` : ''}`,
    `- Estimated cost: $${meta.estimate.toFixed(4)} · spent: $${spentUsd.toFixed(4)}${dryRun === null ? '' : ' (simulated)'} · cap: $${maxUsd.toFixed(2)}`,
    `- Tokens: input ${meta.usage.input} (cached ${meta.usage.cached}) · output ${meta.usage.output}`,
    meta.stopped ? '- **Stopped: budget cap reached.**' : '',
    '',
    '## Accuracy per intent',
    '',
    '| intent | pass | total | accuracy | deterministic | usd |',
    '| --- | --- | --- | --- | --- | --- |',
    ...perIntent(records).map(
      (r) =>
        `| ${r.intent} | ${r.pass} | ${r.total} | ${pct(r.pass, r.total)} | ${r.deterministic} | $${r.usd.toFixed(4)} |`,
    ),
    '',
    `## Failures (${failures.length})`,
    '',
  ];
  for (const r of failures) {
    lines.push(
      `### ${r.c.id} (${r.c.state})`,
      '',
      `- Cliente: ${r.c.text}`,
      `- Observed: ${r.verdict.observed.join(', ')}`,
      `- Why: ${r.verdict.reasons.join('; ')}`,
      ...(r.c.note === undefined ? [] : [`- Note: ${r.c.note}`]),
      `- Bot: ${oneLine(r.result.reply) || '_(no reply)_'}`,
      '',
    );
  }
  lines.push('## All cases', '');
  lines.push('| id | pass | observed | bot |', '| --- | --- | --- | --- |');
  for (const r of records)
    lines.push(
      `| ${r.c.id} | ${r.verdict.pass ? '✅' : '❌'} | ${r.verdict.observed.join(' ')} | ${oneLine(r.result.reply, 120).replace(/\|/g, '\\|')} |`,
    );
  return lines.join('\n');
}

// ------------------------------------------------------------------- main

async function main(): Promise<void> {
  if (dryRun === null && !process.env.OPENAI_API_KEY) {
    console.error(
      'OPENAI_API_KEY is not set (export the DEV key from scripts/sim/out/sim.env, see scripts/eval/README.md) or pass --dry-run.',
    );
    process.exit(1);
  }
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) {
    console.error(
      `EVAL_MAX_USD must be a positive number, got "${process.env.EVAL_MAX_USD}".`,
    );
    process.exit(1);
  }
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    console.error(`--limit must be a positive integer, got "${limitRaw}".`);
    process.exit(1);
  }
  if (dryRun === null && price === null) {
    console.error(
      `No price entry for model "${model}"; add it to PRICES in scripts/eval/pricing.ts so the estimate and the cap work.`,
    );
    process.exit(1);
  }
  const unknown = intents.filter(
    (i) =>
      !NL_INTENTS.some(
        (known) =>
          known === i ||
          ((i.endsWith('.') || i.endsWith('_')) && known.startsWith(i)),
      ),
  );
  if (unknown.length > 0) {
    console.error(
      `Unknown intent(s): ${unknown.join(', ')}. Known: ${NL_INTENTS.join(', ')}`,
    );
    process.exit(1);
  }
  if (!process.env.EVAL_VERBOSE) Logger.overrideLogger(['error']);

  const cases = selectCases(NL_CORPUS, { intents, limit });
  const startedAt = new Date().toISOString();
  console.log(
    `nl eval: model=${model} cases=${cases.length} cap=$${maxUsd.toFixed(2)}${dryRun === null ? '' : ` DRY-RUN(${dryRun})`}`,
  );

  const measured = await measure(cases);
  const estimate = estimateUsd(measured.promptTokens);
  const avgPrompt =
    measured.promptTokens.length === 0
      ? 0
      : Math.round(
          measured.promptTokens.reduce((s, t) => s + t, 0) /
            measured.promptTokens.length,
        );
  console.log(
    `estimate: ${measured.modelCases}/${cases.length} case(s) reach the model ` +
      `(the rest are answered by deterministic routes, free); ~${avgPrompt} prompt ` +
      `tokens per call × ${EST_CALLS_PER_MODEL_CASE} calls → ≈ $${estimate.toFixed(4)} ` +
      `USD with ${model}${price === null ? ' (no price entry: unknown)' : ''}.`,
  );
  if (dryRun === null) {
    if (estimate > maxUsd)
      console.log(
        `note: the estimate is above the cap ($${maxUsd.toFixed(2)}); the run stops at the cap.`,
      );
    const ok = await confirm(
      `Run ${cases.length} case(s) against OpenAI (≈ $${estimate.toFixed(2)})? [y/N] `,
    );
    if (!ok) {
      console.log(
        'not run (answer "y", or pass --yes when stdin is not a terminal).',
      );
      return;
    }
  }

  const records: CaseRecord[] = [];
  let usage = zero();
  let stopped = false;
  for (const [index, c] of cases.entries()) {
    if (dryRun === null && spentUsd + maxCaseUsd > maxUsd) {
      stopped = true;
      break;
    }
    let record: CaseRecord;
    try {
      record = await runCase(c);
    } catch (error) {
      if (error instanceof BudgetStop) {
        stopped = true;
        break;
      }
      throw error;
    }
    if (budgetHit) {
      stopped = true;
      break;
    }
    records.push(record);
    usage = add(usage, record.result.usage);
    if ((index + 1) % 25 === 0 || index === cases.length - 1)
      console.log(
        `  ${index + 1}/${cases.length} · pass ${records.filter((r) => r.verdict.pass).length} · $${spentUsd.toFixed(4)}`,
      );
  }

  const outDir = join(__dirname, 'out');
  mkdirSync(outDir, { recursive: true });
  const base = join(
    outDir,
    `nl-${startedAt.replace(/[:.]/g, '-')}${dryRun === null ? '' : `-dry-run-${dryRun}`}`,
  );
  const meta = {
    startedAt,
    estimate,
    stopped,
    usage,
    skipped: cases.length - records.length,
  };
  writeFileSync(`${base}.md`, markdown(records, meta));
  writeFileSync(
    `${base}.json`,
    JSON.stringify(
      {
        ...meta,
        model,
        dryRun,
        spentUsd,
        cases: records.map((r) => ({
          id: r.c.id,
          intent: r.c.intent,
          state: r.c.state,
          text: r.c.text,
          pass: r.verdict.pass,
          observed: r.verdict.observed,
          reasons: r.verdict.reasons,
          reply: r.result.reply,
          usage: r.result.usage,
          usd: r.usd,
        })),
      },
      null,
      2,
    ),
  );

  console.log('');
  console.log(consoleSummary(records));
  const failures = records.filter((r) => !r.verdict.pass);
  console.log('');
  console.log(`failures (${failures.length}):`);
  for (const r of failures.slice(0, 60))
    console.log(
      `  ✗ ${r.c.id} [${r.c.state}] «${oneLine(r.c.text, 90)}» → ${r.verdict.reasons.join('; ')}`,
    );
  if (failures.length > 60)
    console.log(`  … ${failures.length - 60} more in the report`);
  console.log('');
  console.log(
    `tokens: input ${usage.input} (cached ${usage.cached}) · output ${usage.output}`,
  );
  console.log(
    `spent: $${spentUsd.toFixed(4)} of $${maxUsd.toFixed(2)}${dryRun === null ? '' : ' (simulated)'} · estimate was $${estimate.toFixed(4)}${stopped ? ' · STOPPED at the cap' : ''}`,
  );
  console.log(`report: ${base}.md (+ .json)`);
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    console.error(err);
    process.exit(1);
  },
);
