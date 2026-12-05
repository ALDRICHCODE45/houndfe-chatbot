import { Logger, OnModuleInit } from '@nestjs/common';

/**
 * Known dead / ignored environment variables (odd/tasks/env-cleanup.md S4).
 * Nothing reads them any more; Joi's `allowUnknown` lets them through, so
 * the boot only warns (names, never values) that they can be deleted. One
 * source of truth for the warning, docs/environment.md and the tests.
 */
export const DEAD_ENV_VARS = {
  names: [
    // Always-on flags removed by env-cleanup S1/S2.
    'CONVERSATION_MIRROR_DELIVERY_ENABLED',
    'RECEIPT_DESTINATION_FIELDS_ENABLED',
    'BACKORDER_TEMPLATES_ENABLED',
    'PAY_IN_STORE_TEMPLATES_ENABLED',
    'PAY_IN_STORE_ENABLED',
    // Chatbot-side shipping quotes (the backend quotes carriers, U6).
    'SHIPPING_QUOTES_ENABLED',
    'MINIMAL_CATALOG_SHIPPING_ENABLED',
    'SHIPPING_DEMO_PARCEL_PROFILE_JSON',
    'SKYDROPX_BASE_URL',
    'SKYDROPX_CLIENT_ID',
    'SKYDROPX_CLIENT_SECRET',
    'SKYDROPX_ORIGIN_POSTAL_CODE',
    'SKYDROPX_ORIGIN_STATE',
    'SKYDROPX_ORIGIN_MUNICIPALITY',
    'SKYDROPX_ORIGIN_NEIGHBORHOOD',
    // Minimal catalog route (always on for every sender).
    'MINIMAL_CATALOG_AGENT_ENABLED',
    'MINIMAL_CATALOG_AGENT_ALLOWED_SENDERS',
    'MINIMAL_CATALOG_ORDER_ENABLED',
    'MINIMAL_CATALOG_ATOMIC_CHECKOUT_ENABLED',
    // Human handoff and human decisions (always on).
    'HUMAN_HANDOFF_ENABLED',
    'HUMAN_DECISIONS_RESTOCK_ENABLED',
    'HUMAN_DECISIONS_EXPIRATION_ENABLED',
    'HUMAN_DECISIONS_CUSTOMER_INBOUND_ENABLED',
    // Receipt media (always on; the backend stores the files).
    'RECEIPT_MEDIA_ENABLED',
    'RECEIPT_MEDIA_INGESTION_ENABLED',
    'RECEIPT_MEDIA_METRICS_ENABLED',
    'RECEIPT_MEDIA_PUBLIC_BASE_URL',
    'CHATBOT_API_ATTACH_TIMEOUT_MS',
    // Retired single names.
    'LLM_MONTHLY_TOKEN_CEILING',
    'AI_GATEWAY_API_KEY',
    'META_WABA_ID',
    'META_API_VERSION',
  ],
  /** Whole retired families: every name starting with one is dead. */
  prefixes: ['RECEIPT_STORAGE_', 'RECEIPT_CAPABILITY_'],
} as const satisfies {
  names: readonly string[];
  prefixes: readonly string[];
};

const DEAD_NAMES: ReadonlySet<string> = new Set(DEAD_ENV_VARS.names);

const isDead = (name: string): boolean =>
  DEAD_NAMES.has(name) ||
  DEAD_ENV_VARS.prefixes.some((prefix) => name.startsWith(prefix));

/** The dead names defined in `env` (an empty value still counts: the
 *  variable exists in the deployment), sorted; never their values. */
export function findDeadEnvVars(
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  return Object.keys(env)
    .filter((name) => env[name] !== undefined && isDead(name))
    .sort();
}

/** The boot warning, or `null` when there is nothing to delete. */
export function deadEnvVarsWarning(names: readonly string[]): string | null {
  return names.length === 0
    ? null
    : `Estas variables de entorno ya no se usan y se pueden borrar: ${names.join(', ')}`;
}

/** Logs the dead-var warning once, at module init (provided through a
 *  factory by AppConfigModule). */
export class DeadEnvVarsWarning implements OnModuleInit {
  private readonly logger = new Logger('Environment');

  constructor(
    private readonly env: Readonly<Record<string, string | undefined>>,
  ) {}

  onModuleInit(): void {
    const warning = deadEnvVarsWarning(findDeadEnvVars(this.env));
    if (warning !== null) this.logger.warn(warning);
  }
}
