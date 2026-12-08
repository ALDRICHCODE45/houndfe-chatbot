/** MVP-3 offline, no-secret launch preflight: reads env NAMES/presence, the
 * sandbox switch (reported as info, normalized to true/false), and migration
 * NAMES only; never prints a raw env value. */
export type EnvRecord = Readonly<Record<string, string | undefined>>;
export type PresenceStatus = 'present' | 'missing';
export type InfoStatus = 'info' | 'invalid';
export type MigrationStatus = 'present_on_disk' | 'missing_on_disk';
export type ManualStatus = 'manual_external';

export type CoreConfigCheck = { name: string; status: PresenceStatus };
/** A setting with more than one valid value: reported, never a failure
 * unless the bot itself would refuse it at boot (`invalid`). */
export type InfoCheck =
  | {
      name: string;
      value: 'true' | 'false';
      mode: 'test_number' | 'real_number';
      status: 'info';
    }
  | { name: string; value: null; mode: null; status: 'invalid' };
export type MigrationCheck = { name: string; status: MigrationStatus };
export type ClientRouteCheck = {
  method: string;
  path: string;
  scope: string;
  status: ManualStatus;
};
export type ManualCheck = {
  id: string;
  description: string;
  status: ManualStatus;
};
export type PreflightFailure = {
  area: 'core_config' | 'config_value' | 'migration';
  name: string;
  status: PresenceStatus | InfoStatus | MigrationStatus;
};
export type LaunchPreflightReport = {
  schemaVersion: 1;
  ok: boolean;
  coreConfig: CoreConfigCheck[];
  info: InfoCheck[];
  migrations: MigrationCheck[];
  clientRoutes: ClientRouteCheck[];
  manualChecks: ManualCheck[];
  failures: PreflightFailure[];
};

export const CORE_CONFIG_NAMES = [
  'META_VERIFY_TOKEN',
  'META_APP_SECRET',
  'META_ACCESS_TOKEN',
  'META_PHONE_NUMBER_ID',
  'CHATBOT_API_BASE_URL',
  'SERVICE_KEY',
  'CHATBOT_API_BRANCH_ID',
  'CHATBOT_API_CASHIER_USER_ID',
  'OPENAI_API_KEY',
  'LLM_MODEL',
  'DATABASE_URL',
  'OPS_CHANNEL_PHONE',
] as const;

/** `true` for the Meta test number, `false` or absent for the real number
 * (odd/tasks/env-cleanup.md S3): both are valid, so it is only reported. */
export const SANDBOX_RECIPIENT_NORMALIZATION =
  'META_SANDBOX_RECIPIENT_NORMALIZATION';

export const REQUIRED_MIGRATIONS = [
  '1700000000000_create-conversation-state.js',
  '1800000000000_create-processed-webhook-messages.js',
  '1900000000000_human_handoff_requests.js',
  '2000000000000_receipt_media.js',
  '2100000000000_receipt_media_cancellation_commands.js',
  '2200000000000_receipt_media_capability_string_versions.js',
  // Human decisions are always on, so their ledgers are required.
  '2300000000000_human_decision_reservations.js',
  '2400000000000_restock_intake_post_ledger.js',
  '2500000000000_restock_application_ledger.js',
  '2600000000000_restock_inbound_evidence.js',
  '2700000000000_expiration_reservations.js',
  '2800000000000_expiration_post_ledger.js',
  '2900000000000_expiration_application_ledger.js',
  '3000000000000_expiration_application_ack.js',
  '3100000000000_customer_inbound_observations.js',
  // Durable DELIVERY_ZONE requesters (zone validation polling and notice).
  '3200000000000_delivery_zone_requesters.js',
  // Receipt payment flow (always on): backend upload, human outcome, and the
  // removal of the chatbot-owned storage schema.
  '3300000000000_receipt_media_backend_upload.js',
  '3400000000000_receipt_media_outcome.js',
  '3500000000000_receipt_media_backend_only.js',
  '3600000000000_receipt_media_upload_fields.js',
  '3700000000000_customer_profiles.js',
  // Human intervention prerequisites: durable transcript and backend outbox.
  '3800000000000_conversation_transcript.js',
  '3900000000000_backend_outbox.js',
  // Several open human requests per customer, one per topic.
  '4000000000000_human_decision_reservations_per_topic.js',
  // Durable 5-minute conversation gates (confirmations, address references).
  '4200000000000_conversation_gates.js',
  // Webhook dedup claims with a lease, recorded before replying (S6).
  '4100000000000_processed_webhook_messages_claims.js',
  // Human request feed consumer: cursor, delivery ledger, request registry.
  '4300000000000_human_request_feed.js',
  // Backend outbox ordering lanes (requests never wait behind mirror rows).
  '4400000000000_backend_outbox_lanes.js',
  // Feed ledger retention index and the LOCAL_FAILURE (poison item) decision.
  '4500000000000_human_request_feed_retention.js',
  // Every later migration too: the running bot reads all of them, and the
  // list is meant to be complete (the spec pins it to the files on disk).
  '4600000000000_human_request_feed_overdue_decisions.js',
  '4700000000000_human_request_feed_request_closed_decision.js',
  '4800000000000_mirror_media_cache.js',
  '4900000000000_human_request_feed_live_conversation.js',
  '5000000000000_human_request_feed_scheduling.js',
  '5100000000000_llm_cost_guard.js',
  '5200000000000_human_request_feed_pay_in_store.js',
  '5300000000000_human_request_feed_pay_in_store_templates.js',
  '5400000000000_conversation_gate_payment_offer.js',
  '5500000000000_conversation_gate_backorder_offer.js',
  '5600000000000_feed_backorder_outcomes.js',
  // Customer pets (T4b), the pet-choice gate, the legacy pet drop (T6d) and
  // the suggestions pause (T3-fix).
  '5700000000000_customer_profile_pets.js',
  '5800000000000_conversation_gate_pet_choice.js',
  '5900000000000_customer_profile_drop_legacy_pet.js',
  '5950000000000_customer_profile_last_suggestion.js',
  // Durable SHIPPING_CHARGE review requesters (phase 2 review cycle).
  '6000000000000_shipping_charge_review_requesters.js',
  // Payment reminder feed decisions (audit S25a).
  '6100000000000_human_request_feed_payment_reminder.js',
] as const;

export const CLIENT_ROUTES: readonly (readonly [string, string, string])[] = [
  ['GET', '/chatbot-api/catalog/search', 'catalog:read'],
  ['GET', '/chatbot-api/catalog/:productId/stock', 'catalog:read'],
  ['POST', '/chatbot-api/pricing/evaluate-cart', 'pricing:evaluate'],
  ['POST', '/chatbot-api/shipping/quotes', 'shipping:quote'],
  ['GET', '/chatbot-api/customers/by-phone', 'customers:read'],
  ['PUT', '/chatbot-api/customers/by-phone', 'customers:write'],
  ['POST', '/chatbot-api/sales', 'sales:create'],
  ['POST', '/chatbot-api/checkouts', 'customers:write sales:create'],
  ['GET', '/chatbot-api/checkouts/status', 'customers:write sales:create'],
  ['GET', '/chatbot-api/payment-details', 'payment-details:read'],
  ['POST', '/chatbot-api/sales/:saleId/cancel', 'sales:write'],
  // Multipart receipt upload (X-Idempotency-Key = WhatsApp media id).
  ['POST', '/chatbot-api/sales/:saleId/receipts', 'sales:write'],
  // Human receipt outcome (CONFIRMED / REJECTED) relayed to the customer.
  ['GET', '/chatbot-api/receipts/:receiptId', 'sales:read'],
  ['PATCH', '/chatbot-api/sales/:saleId/delivery', 'sales:write'],
  ['GET', '/chatbot-api/customers/by-phone/:phone/orders', 'customers:read'],
  // Human-decision bot cycle (RESTOCK, EXPIRATION and DELIVERY_ZONE).
  ['POST', '/chatbot-api/human-decisions', 'human-decisions:create'],
  ['GET', '/chatbot-api/human-decisions/:id', 'human-decisions:read'],
  [
    'POST',
    '/chatbot-api/human-decisions/:id/application-outcome',
    'human-decisions:ack',
  ],
];

const MANUAL_PREREQUISITES: readonly (readonly [string, string])[] = [
  ['backend_reachable', 'Backend reachable from the chatbot host (manual).'],
  ['bot_cashier_user', 'Bot cashier User matches CHATBOT_API_CASHIER_USER_ID.'],
  [
    'service_credential',
    'Twelve scopes including payment-details:read, shipping:quote, sales:read and human-decisions:create/read/ack.',
  ],
  ['active_payment_detail', 'An active PaymentDetail exists (no 404).'],
  ['populated_catalog', 'Catalog has products for search/stock/cart flows.'],
  // Carrier, credit and zone rules are backend-owned (signed quoteId); only
  // the backend side needs a human check before delivery orders.
  [
    'backend_shipping_quotes',
    'Backend serves POST /chatbot-api/shipping/quotes with packaging data.',
  ],
];

const presenceOf = (env: EnvRecord, name: string): PresenceStatus =>
  env[name] === undefined || env[name] === '' ? 'missing' : 'present';

const evaluateCoreConfig = (env: EnvRecord): CoreConfigCheck[] =>
  CORE_CONFIG_NAMES.map((name) => ({ name, status: presenceOf(env, name) }));

// Same reading as the boot (Joi.boolean): case-insensitive, surrounding
// spaces ignored; absent is the default `false`. A blank value is refused at
// boot, so it is `invalid` here too.
const evaluateSandbox = (env: EnvRecord): InfoCheck => {
  const name = SANDBOX_RECIPIENT_NORMALIZATION;
  const raw = env[name];
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'true')
    return { name, value: 'true', mode: 'test_number', status: 'info' };
  if (raw === undefined || normalized === 'false')
    return { name, value: 'false', mode: 'real_number', status: 'info' };
  return { name, value: null, mode: null, status: 'invalid' };
};

const evaluateMigrations = (filenames: readonly string[]): MigrationCheck[] => {
  const present = new Set(filenames);
  return REQUIRED_MIGRATIONS.map((name) => ({
    name,
    status: present.has(name) ? 'present_on_disk' : 'missing_on_disk',
  }));
};

export function runLaunchPreflight(input: {
  env: EnvRecord;
  migrationFilenames: readonly string[];
}): LaunchPreflightReport {
  const coreConfig = evaluateCoreConfig(input.env);
  const info = [evaluateSandbox(input.env)];
  const migrations = evaluateMigrations(input.migrationFilenames);
  const failures: PreflightFailure[] = [
    ...coreConfig.flatMap((c) =>
      c.status === 'missing'
        ? [{ area: 'core_config' as const, name: c.name, status: c.status }]
        : [],
    ),
    ...info.flatMap((c) =>
      c.status === 'invalid'
        ? [{ area: 'config_value' as const, name: c.name, status: c.status }]
        : [],
    ),
    ...migrations.flatMap((c) =>
      c.status === 'missing_on_disk'
        ? [{ area: 'migration' as const, name: c.name, status: c.status }]
        : [],
    ),
  ];
  return {
    schemaVersion: 1,
    ok: failures.length === 0,
    coreConfig,
    info,
    migrations,
    clientRoutes: CLIENT_ROUTES.map(([method, path, scope]) => ({
      method,
      path,
      scope,
      status: 'manual_external',
    })),
    manualChecks: MANUAL_PREREQUISITES.map(([id, description]) => ({
      id,
      description,
      status: 'manual_external',
    })),
    failures,
  };
}
