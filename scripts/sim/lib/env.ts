/**
 * Simulator env loading (scripts/sim/README.md). `.env.sim` (never committed)
 * holds fake Meta secrets plus the local backend coordinates. dotenv rules:
 * a variable already set (non-empty) in the shell wins, so one-off overrides
 * (`DATABASE_URL=... pnpm sim:run`) and OPENAI_API_KEY from the developer env
 * work; empty values in the file are ignored.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const DEFAULT_ENV_FILE = '.env.sim';

/** Minimal dotenv parser: `KEY=value`, `#` comments, optional quotes. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(
      line,
    );
    if (!match) continue;
    let value = match[2];
    const quoted = /^(['"])(.*)\1$/.exec(value);
    if (quoted) {
      value = quoted[2];
    } else {
      // Inline comment only when preceded by whitespace.
      value = value.replace(/\s+#.*$/, '').trim();
    }
    out[match[1]] = value;
  }
  return out;
}

export interface LoadedSimEnv {
  file: string;
  loaded: boolean;
  keys: string[];
}

export function loadSimEnv(
  file = process.env.SIM_ENV_FILE ?? DEFAULT_ENV_FILE,
  target: NodeJS.ProcessEnv = process.env,
): LoadedSimEnv {
  const path = resolve(file);
  if (!existsSync(path)) return { file: path, loaded: false, keys: [] };
  const parsed = parseEnvFile(readFileSync(path, 'utf8'));
  const keys: string[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (value === '' || (target[key] ?? '') !== '') continue;
    target[key] = value;
    keys.push(key);
  }
  // The svc_ key may live in a file (same convention as scripts/e2e:
  // /tmp/houndfe-dev-bot-token.txt) so it never sits in .env.sim.
  const keyFile = target.SIM_SERVICE_KEY_FILE;
  if ((target.SERVICE_KEY ?? '') === '' && keyFile && existsSync(keyFile)) {
    target.SERVICE_KEY = readFileSync(keyFile, 'utf8').trim();
  }
  return { file: path, loaded: true, keys };
}

/** Simulator knobs that are not app config. */
export interface SimSettings {
  appPort: number;
  graphPort: number;
  customerWaId: string;
  customerName: string;
  quietMs: number;
  maxTurnMs: number;
  statusWebhooks: boolean;
}

const intOf = (value: string | undefined, fallback: number): number => {
  const n = value === undefined || value === '' ? NaN : Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
};

export function simSettings(env: NodeJS.ProcessEnv = process.env): SimSettings {
  return {
    appPort: intOf(env.SIM_APP_PORT, 3900),
    graphPort: intOf(env.SIM_GRAPH_PORT, 3901),
    customerWaId: env.SIM_CUSTOMER_WA_ID || '5215550001111',
    customerName: env.SIM_CUSTOMER_NAME || 'Cliente Simulado',
    quietMs: intOf(env.SIM_QUIET_MS, 1500),
    maxTurnMs: intOf(env.SIM_MAX_TURN_MS, 90_000),
    statusWebhooks: env.SIM_STATUS_WEBHOOKS === '1',
  };
}
