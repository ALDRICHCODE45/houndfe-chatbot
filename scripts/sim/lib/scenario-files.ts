/** Scenario discovery and requirement gating (scripts/sim/run.ts). */
import { readFileSync, readdirSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { parseScenario, type Scenario } from '../scenario';

export const SCENARIOS_DIR = resolve(__dirname, '..', 'scenarios');
export const OUT_DIR = resolve(__dirname, '..', 'out');

export function loadScenarioFile(path: string): Scenario {
  if (extname(path) === '.json') {
    return parseScenario(
      JSON.parse(readFileSync(path, 'utf8')) as unknown,
      basename(path),
    );
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(path) as { default?: unknown };
  return parseScenario(mod.default ?? mod, basename(path));
}

export function resolveScenarioPaths(
  args: string[],
  dir = SCENARIOS_DIR,
): string[] {
  const all = readdirSync(dir)
    .filter((f) => /\.(ts|json)$/.test(f) && !f.endsWith('.d.ts'))
    .sort()
    .map((f) => join(dir, f));
  if (args.length === 0) return all;
  return args.map((arg) => {
    if (/[\\/]/.test(arg) || /\.(ts|json)$/.test(arg)) return resolve(arg);
    // `00-greeting.ts` answers to `00-greeting` and `greeting`.
    const stem = (p: string) => basename(p).replace(/\.(ts|json)$/, '');
    const hit = all.find(
      (p) => stem(p) === arg || stem(p).replace(/^\d+[a-z]?-/, '') === arg,
    );
    if (!hit) throw new Error(`sim: no scenario named ${arg} in ${dir}`);
    return hit;
  });
}

export function skipReason(
  scenario: Scenario,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const requires = scenario.requires ?? [];
  if (requires.includes('backend-seed') && env.SIM_SEEDED !== '1') {
    return 'needs the local backend seed (set SIM_SEEDED=1 once it is loaded)';
  }
  if (requires.includes('openai') && (env.OPENAI_API_KEY ?? '') === '') {
    return 'needs OPENAI_API_KEY';
  }
  return scenario.skipIf?.(env) ?? null;
}
