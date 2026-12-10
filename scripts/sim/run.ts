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
import { reportMarkdown, runScenario, type ScenarioReport } from './scenario';

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const list = argv.includes('--list');
  const quiet = argv.includes('--quiet');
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
    try {
      for (const { scenario } of runnable) {
        const report = await runScenario(
          {
            client: sim.client,
            graph: sim.graph,
            defaultWaId: sim.settings.customerWaId,
            defaultName: sim.settings.customerName,
            log: quiet ? undefined : (line) => console.log(line),
          },
          scenario,
        );
        reports.push(report);
        console.log(
          `${report.status.toUpperCase()} ${report.name} (${report.durationMs} ms)`,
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
  console.log(
    `\n${reports.length} scenario(s): ${reports.filter((r) => r.status === 'pass').length} pass, ${failed.length} fail, ${reports.filter((r) => r.status === 'skipped').length} skipped. Reports: ${OUT_DIR}/${runStamp}-*`,
  );
  return failed.length > 0 ? 1 : 0;
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
