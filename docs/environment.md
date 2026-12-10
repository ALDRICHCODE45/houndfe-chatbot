# Chatbot environment variables

This is the full list of environment variables that `houndfe-chatbot` reads (odd/tasks/env-cleanup.md). The bot reads nothing else (the OpenAI SDK also honors `OPENAI_BASE_URL` if set; leave it unset). Any other variable is ignored, and the known dead ones are named in a boot warning (see [Dead variables](#dead-variables)).

There are no feature flags left. These are always on: conversation mirror delivery, receipt destination fields, the backorder and pay-in-store Meta templates outside the 24 h window, and pay in store itself («Pagar en tienda» on pickup orders, plus the `sale.pickup_*` feed notices).

Values are read at boot. Restart the bot after any change. `pnpm preflight:launch` checks the required names, reports the sandbox switch, and lists the migrations. It never prints values.

## Required (12)

The bot refuses to boot if any of these is missing or malformed.

| Variable                      | Purpose                                                                                                                          |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `META_VERIFY_TOKEN`           | Webhook challenge token. Must be the same value registered in the Meta webhook settings.                                         |
| `META_APP_SECRET`             | Meta app secret, used to verify the `X-Hub-Signature-256` signature of each webhook.                                             |
| `META_ACCESS_TOKEN`           | Graph API token for sending messages. The temporary one lasts 24 h; a System User token is permanent.                            |
| `META_PHONE_NUMBER_ID`        | Phone Number ID of the bot's WhatsApp number (the test number or the real one).                                                  |
| `CHATBOT_API_BASE_URL`        | Base URL of the backend `chatbot-api`.                                                                                           |
| `SERVICE_KEY`                 | Raw `svc_...` ServiceCredential key. Must start with `svc_`.                                                                     |
| `CHATBOT_API_BRANCH_ID`       | Branch (tenant) id bound to the credential, sent as `X-Branch-Id`.                                                               |
| `CHATBOT_API_CASHIER_USER_ID` | UUID of the bot cashier user. It must be a member of that branch.                                                                |
| `OPENAI_API_KEY`              | OpenAI API key.                                                                                                                  |
| `LLM_MODEL`                   | OpenAI model id (production: `gpt-4o-mini`). If you change it, update the `LLM_PRICE_*` overrides too.                           |
| `DATABASE_URL`                | The chatbot's own Postgres.                                                                                                      |
| `OPS_CHANNEL_PHONE`           | WhatsApp id (`wa_id`, 10–15 digits, no `+`) that receives human-attention notices. With the test number it must be a verified recipient. |

## Sandbox switch

| Variable                               | Default | Purpose                                                                                                                                                                                             |
| -------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `META_SANDBOX_RECIPIENT_NORMALIZATION` | `false` | `true` while the bot uses the **Meta test number**: Mexican `521` + 10 digits recipients are rewritten to `52` + 10 digits. Set `false`, or delete it, for the **real number**. The preflight reports the value as info (`test_number` / `real_number`); neither value is a failure. |

## Optional overrides

Every variable here has a working default. Leave it unset unless you need a different value.

| Variable                             | Default                                 | Purpose                                                                                                     |
| ------------------------------------ | --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `PORT`                               | `3000`                                  | HTTP port.                                                                                                  |
| `META_GRAPH_API_BASE_URL`            | `https://graph.facebook.com/v23.0`      | Graph API base URL, which includes the API version.                                                         |
| `LLM_MAX_STEPS`                      | `4`                                     | Maximum tool steps per agent turn.                                                                          |
| `LLM_HISTORY_TURNS`                  | `12`                                    | Conversation turns sent to the model.                                                                       |
| `LLM_IDLE_TIMEOUT_MS`                | `10800000` (3 h)                        | Idle time after which the next message starts a fresh agent session (earlier history is not sent).        |
| `LLM_PRICE_INPUT_USD_PER_MTOK`       | `0.15`                                  | USD per million input tokens (gpt-4o-mini list price), used for the spend cap.                              |
| `LLM_PRICE_CACHED_INPUT_USD_PER_MTOK` | `0.075`                                 | USD per million cached input tokens (gpt-4o-mini), used for the spend cap so it matches the bill.         |
| `LLM_PRICE_OUTPUT_USD_PER_MTOK`      | `0.6`                                   | USD per million output tokens (gpt-4o-mini list price).                                                     |
| `LLM_DAILY_BUDGET_USD`               | `10`                                    | LLM spend cap per calendar day (America/Mexico_City).                                                       |
| `LLM_MONTHLY_BUDGET_USD`             | `200`                                   | LLM spend cap per calendar month (America/Mexico_City).                                                     |
| `LLM_MAX_OUTPUT_TOKENS`              | `600`                                   | Output token cap of every LLM call.                                                                         |
| `INBOUND_TEXT_MAX_CHARS`             | `1000`                                  | Customer text is cut to this length before any LLM use. The transcript keeps the full text.                 |
| `SENDER_LLM_LIMIT_PER_HOUR`          | `40`                                    | LLM-using turns allowed per WhatsApp number in a rolling hour.                                              |
| `SENDER_LLM_LIMIT_PER_DAY`           | `120`                                   | LLM-using turns allowed per WhatsApp number in a rolling 24 h.                                              |
| `DB_POOL_MAX`                        | `5`                                     | Postgres pool size.                                                                                         |
| `RECEIPT_MEDIA_MAX_BYTES`            | `10485760`                              | Maximum receipt file size. `10485760` is the only accepted value.                                           |
| `META_MEDIA_ALLOWED_HOSTS`           | `lookaside.fbsbx.com`                   | Hosts the bot may download WhatsApp media from (comma-separated).                                           |
| `META_MEDIA_METADATA_TIMEOUT_MS`     | `10000`                                 | Timeout for the Meta media metadata call (must be under 60000).                                             |
| `META_MEDIA_DOWNLOAD_TIMEOUT_MS`     | `30000`                                 | Timeout for the Meta media download (must be at least the metadata timeout and under 60000).                |
| `RECEIPT_MEDIA_WORKER_CONCURRENCY`   | `2`                                     | Receipt worker concurrency (1–8).                                                                           |
| `RECEIPT_MEDIA_WORKER_LEASE_MS`      | `60000`                                 | Receipt worker lease. `60000` is the only accepted value.                                                   |
| `RECEIPT_MEDIA_WORKER_POLL_MS`       | `5000`                                  | Receipt worker poll interval (under 60000).                                                                 |
| `RECEIPT_MEDIA_METRICS_TOKEN`        | unset (no metrics endpoint)             | When set (exactly 64 hex characters), serves the receipt metrics endpoint behind this Bearer token.        |
| `BACKORDER_TEMPLATE_RESERVED`        | `pedido_reposicion_llego`               | Meta template name for "your backorder arrived". Set it only if Meta approved the template under another name. |
| `BACKORDER_TEMPLATE_REMINDER`        | `pedido_reposicion_recordatorio`        | Template name for the backorder reminder.                                                                   |
| `BACKORDER_TEMPLATE_EXPIRED`         | `pedido_reposicion_vencido`             | Template name for an expired backorder.                                                                     |
| `BACKORDER_TEMPLATE_LOST`            | `pedido_reposicion_lote`                | Template name for a lost batch.                                                                             |
| `BACKORDER_TEMPLATE_ETA_UPDATED`     | `pedido_reposicion_fecha`               | Template name for a new estimated date.                                                                     |
| `BACKORDER_TEMPLATE_ETA_UNAVAILABLE` | `pedido_reposicion_sin_fecha`           | Template name for "no date yet".                                                                            |

The backorder and pay-in-store templates are always attempted when the 24 h window is closed. If Meta refuses a template (for example, it is not approved yet), the notice falls back as before: reserved / reminder are `PROVIDER_REJECTED` (staff calls the customer), and the rest are `STALE`. See [minimal backorder](minimal-backorder.md) and [minimal order placement](minimal-order-placement.md), "Pay in store".

## Dead variables

Nothing reads these any more. If one is left set, the bot still boots, but it logs one warning at startup that names the dead variables it found (names only, never values):

```
Estas variables de entorno ya no se usan y se pueden borrar: BACKORDER_TEMPLATES_ENABLED, PAY_IN_STORE_ENABLED, RECEIPT_STORAGE_BUCKET
```

The list lives in `src/config/dead-env-vars.ts` (`DEAD_ENV_VARS`):

- Removed always-on flags: `CONVERSATION_MIRROR_DELIVERY_ENABLED`, `RECEIPT_DESTINATION_FIELDS_ENABLED`, `BACKORDER_TEMPLATES_ENABLED`, `PAY_IN_STORE_TEMPLATES_ENABLED`, `PAY_IN_STORE_ENABLED`.
- Chatbot-side shipping: `SHIPPING_QUOTES_ENABLED`, `MINIMAL_CATALOG_SHIPPING_ENABLED`, `SHIPPING_DEMO_PARCEL_PROFILE_JSON`, `SKYDROPX_BASE_URL`, `SKYDROPX_CLIENT_ID`, `SKYDROPX_CLIENT_SECRET`, `SKYDROPX_ORIGIN_POSTAL_CODE`, `SKYDROPX_ORIGIN_STATE`, `SKYDROPX_ORIGIN_MUNICIPALITY`, `SKYDROPX_ORIGIN_NEIGHBORHOOD`.
- Minimal catalog route: `MINIMAL_CATALOG_AGENT_ENABLED`, `MINIMAL_CATALOG_AGENT_ALLOWED_SENDERS`, `MINIMAL_CATALOG_ORDER_ENABLED`, `MINIMAL_CATALOG_ATOMIC_CHECKOUT_ENABLED`.
- Human handoff and human decisions: `HUMAN_HANDOFF_ENABLED`, `HUMAN_DECISIONS_RESTOCK_ENABLED`, `HUMAN_DECISIONS_EXPIRATION_ENABLED`, `HUMAN_DECISIONS_CUSTOMER_INBOUND_ENABLED`.
- Receipts: `RECEIPT_MEDIA_ENABLED`, `RECEIPT_MEDIA_INGESTION_ENABLED`, `RECEIPT_MEDIA_METRICS_ENABLED`, `RECEIPT_MEDIA_PUBLIC_BASE_URL`, `CHATBOT_API_ATTACH_TIMEOUT_MS`, and every `RECEIPT_STORAGE_*` and `RECEIPT_CAPABILITY_*` variable.
- Others: `LLM_MONTHLY_TOKEN_CEILING`, `AI_GATEWAY_API_KEY`, `META_WABA_ID`, `META_API_VERSION`.

## Dokploy cleanup checklist

Open the chatbot application's environment in Dokploy and go through it once:

1. **Delete** every variable listed under [Dead variables](#dead-variables), and any other variable that is not in this document. The dead ones include the five former flags `CONVERSATION_MIRROR_DELIVERY_ENABLED`, `RECEIPT_DESTINATION_FIELDS_ENABLED`, `BACKORDER_TEMPLATES_ENABLED`, `PAY_IN_STORE_TEMPLATES_ENABLED` and `PAY_IN_STORE_ENABLED`. Their features stay on without them.
2. **Keep** the 12 required variables with their current values (see [Required](#required-12)).
3. **Set the value** of `META_SANDBOX_RECIPIENT_NORMALIZATION`: `true` while the bot uses the Meta test number; delete it (or set `false`) when you move to the real number.
4. **Optional overrides:** keep one only if you deliberately set a non-default value, such as `LLM_PRICE_*` for a model other than gpt-4o-mini, or a `BACKORDER_TEMPLATE_*` name Meta approved differently. A variable set to its default can be deleted.
5. Redeploy or restart, then check the boot log. It must not contain «Estas variables de entorno ya no se usan…». If it does, delete the names it lists and restart again.
6. Run `pnpm preflight:launch` on the VPS. `ok` must be `true`, and `info` shows `META_SANDBOX_RECIPIENT_NORMALIZATION` as `test_number` or `real_number`.
