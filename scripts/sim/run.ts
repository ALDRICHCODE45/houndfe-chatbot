/**
 * Scenario runner (scripts/sim/README.md).
 *
 *   pnpm sim:run                         every scenario in scripts/sim/scenarios
 *   pnpm sim:run owed-list greeting      by name (file stem)
 *   pnpm sim:run path/to/scenario.json   by path (.ts default export or .json)
 *   pnpm sim:run --list                  list scenarios and their requirements
 *
 * Scenarios marked `requires: ['backend-seed']` are skipped unless
 * SIM_SEEDED=1 (the local backend has the T15 seed loaded).
 * Reports: scripts/sim/out/<timestamp>-<name>.{md,json}. Exit code 1 when
 * any scenario fails (or the app cannot boot).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { startSim } from './bootstrap';
import { loadSimEnv } from './lib/env';
import {
  OUT_DIR,
  loadScenarioFile,
  resolveScenarioPaths,
  skipReason,
} from './lib/scenario-files';
import { CostGuardService } from '../../src/llm-agent/application/cost-guard.service';
import {
  formatCacheRatio,
  reportMarkdown,
  runScenario,
  type LlmTokenUsage,
  type ScenarioReport,
} from './scenario';

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const list = argv.includes('--list');
  const quiet = argv.includes('--quiet');
  // llm-cost-caching S3: per-turn cached/input lines in the transcript.
  const printUsage = argv.includes('--cache') || process.env.SIM_LOG === '1';
  const names = argv.filter((a) => !a.startsWith('--'));
  loadSimEnv();

  const scenarios = resolveScenarioPaths(names).map((path) => ({
    path,
    scenario: loadScenarioFile(path),
  }));

  if (list) {
    for (const { path, scenario } of scenarios) {
      const skip = skipReason(scenario);
      console.log(
        `${basename(path).padEnd(32)} ${scenario.name.padEnd(28)} requires=[${(scenario.requires ?? []).join(',')}]${skip ? `  (skip: ${skip})` : ''}`,
      );
    }
    return 0;
  }

  const runnable = scenarios.filter(
    ({ scenario }) => skipReason(scenario) === null,
  );
  const reports: ScenarioReport[] = scenarios
    .filter(({ scenario }) => skipReason(scenario) !== null)
    .map(({ scenario }) => ({
      name: scenario.name,
      status: 'skipped' as const,
      skipReason: skipReason(scenario) ?? '',
      startedAt: new Date().toISOString(),
      durationMs: 0,
      steps: [],
      transcript: [],
      events: [],
    }));
  for (const r of reports) console.log(`SKIP ${r.name}: ${r.skipReason}`);

  if (runnable.length > 0) {
    const sim = await startSim({ print: false });
    console.log(
      `sim: app ${sim.appUrl}, fake Graph ${process.env.META_GRAPH_API_BASE_URL}`,
    );
    const llmUsage = simLlmUsage(sim.app);
    try {
      for (const { scenario } of runnable) {
        const report = await runScenario(
          {
            client: sim.client,
            graph: sim.graph,
            defaultWaId: sim.settings.customerWaId,
            defaultName: sim.settings.customerName,
            log: quiet ? undefined : (line) => console.log(line),
            ...(llmUsage === undefined ? {} : { llmUsage, printUsage }),
          },
          scenario,
        );
        reports.push(report);
        console.log(
          `${report.status.toUpperCase()} ${report.name} (${report.durationMs} ms)${report.llmUsage ? `; LLM ${formatCacheRatio(report.llmUsage)}` : ''}`,
        );
      }
    } finally {
      await sim.close();
    }
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const runStamp = stamp();
  for (const report of reports) {
    const base = join(OUT_DIR, `${runStamp}-${report.name}`);
    writeFileSync(`${base}.md`, reportMarkdown(report));
    writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
  }
  const failed = reports.filter((r) => r.status === 'fail');
  const measured = reports.filter((r) => r.llmUsage !== undefined);
  if (measured.length > 0)
    console.log(
      `LLM prompt cache (all scenarios): ${formatCacheRatio(
        measured.reduce<LlmTokenUsage>(
          (sum, r) => ({
            inputTokens: sum.inputTokens + (r.llmUsage?.inputTokens ?? 0),
            cachedInputTokens:
              sum.cachedInputTokens + (r.llmUsage?.cachedInputTokens ?? 0),
          }),
          { inputTokens: 0, cachedInputTokens: 0 },
        ),
      )}`,
    );
  console.log(
    `\n${reports.length} scenario(s): ${reports.filter((r) => r.status === 'pass').length} pass, ${failed.length} fail, ${reports.filter((r) => r.status === 'skipped').length} skipped. Reports: ${OUT_DIR}/${runStamp}-*`,
  );
  return failed.length > 0 ? 1 : 0;
}

/**
 * llm-cost-caching S3: the app's LLM input tokens so far (every call
 * source), from the in-process cost guard; `undefined` when absent.
 */
function simLlmUsage(app: {
  get: (token: unknown, options: { strict: false }) => unknown;
}): (() => LlmTokenUsage) | undefined {
  let guard: CostGuardService | undefined;
  try {
    guard = app.get(CostGuardService, { strict: false }) as CostGuardService;
  } catch {
    return undefined;
  }
  if (typeof guard?.usageTotals !== 'function') return undefined;
  const g = guard;
  return () =>
    Object.values(g.usageTotals()).reduce<LlmTokenUsage>(
      (sum, totals) => ({
        inputTokens: sum.inputTokens + (totals?.inputTokens ?? 0),
        cachedInputTokens:
          sum.cachedInputTokens + (totals?.cachedInputTokens ?? 0),
      }),
      { inputTokens: 0, cachedInputTokens: 0 },
    );
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
