/**
 * natural-language T19e: keep the smoke-only stub backend away from the
 * shared sim database. A sim app pointed at the stub stores the stub's
 * fake feed cursor («sim-cursor-0»); the real backend answers 400 to it and
 * every feed notice of the real sim stalls. So: the stub answers a marker
 * route, and an app pointed at it must use SIM_STUB_DATABASE_URL (another
 * database), never the real sim DATABASE_URL.
 */

/** The marker route only the stub backend answers (200 `{simStub:true}`). */
export const SIM_STUB_MARKER_PATH = '/__sim-stub';

/** True when `baseUrl` is the stub backend (answers the marker). */
export async function isStubBackend(baseUrl: string): Promise<boolean> {
  try {
    const res = await fetch(
      `${baseUrl.replace(/\/+$/, '')}${SIM_STUB_MARKER_PATH}`,
      {
        signal: AbortSignal.timeout(2000),
      },
    );
    if (!res.ok) return false;
    const body = (await res.json()) as { simStub?: unknown };
    return body.simStub === true;
  } catch {
    return false;
  }
}

/**
 * The database the sim app must use: DATABASE_URL against a real backend;
 * SIM_STUB_DATABASE_URL against the stub (required, and different from
 * DATABASE_URL). Throws otherwise.
 */
export function stubDatabaseUrl(input: {
  isStub: boolean;
  databaseUrl: string;
  stubDatabaseUrl: string;
}): string {
  if (!input.isStub) return input.databaseUrl;
  const stub = input.stubDatabaseUrl.trim();
  if (stub === '')
    throw new Error(
      'sim: CHATBOT_API_BASE_URL is the stub backend; set SIM_STUB_DATABASE_URL to a separate database (the stub would poison the shared sim feed cursor)',
    );
  if (stub === input.databaseUrl.trim())
    throw new Error(
      'sim: SIM_STUB_DATABASE_URL must differ from DATABASE_URL (the shared sim database)',
    );
  return stub;
}
