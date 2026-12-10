# Sale cancel v2 — forward-compatible bot client (T19a, S23)

Backend contract: `houndfe-backend/docs/chatbot-handoff/sale-cancel-bot-contract.md` (branch `feat/bot-sale-cancel`). Task log: `odd/tasks/natural-language.md` L39-L41, L46, L47. Full cancel UX (CLABE, store credit, feed notices) is T19; this note covers only what ships now.

## 1. Callers of `POST /chatbot-api/sales/:saleId/cancel`

| Caller | Path | Notes |
| --- | --- | --- |
| `ChatbotApiHttpClient.cancelSale` | `src/chatbot-api/infrastructure/chatbot-api-http.client.ts` | the only HTTP call site |
| legacy sale-flow tool `cancelSale` | `src/sale-flow/application/tools/cancel-sale.tool.ts` | the only runtime caller (model tool; cancels only this session's `placedSaleId`) |
| e2e cleanup | `scripts/e2e/pets-e2e.ts` (`cleanup`) | test script; sends no phone. With the flag on it fails locally (`CANCEL_CUSTOMER_PHONE_REQUIRED`) and falls back to the staff cancel it already has |

`src/preflight/launch-preflight.ts` only lists the route + scope (`sales:write`, unchanged).

## 2. Request: `CHATBOT_API_CANCEL_V2`

Optional boolean env var (Joi `boolean`, default `false`; `src/config/env.validation.ts`). Needed because today's backend rejects unknown body keys (`forbidNonWhitelisted` → `400`) and the v2 backend requires the phone fields.

| Flag | Body | Header |
| --- | --- | --- |
| `false` / absent (default) | exactly today's `{ "reason", "cashierUserId" }` | no `X-Idempotency-Key` (backend derives `sale:cancel:<saleId>`) |
| `true` | `{ "phoneCountryCode", "phone", "reason", "cashierUserId" }` | `X-Idempotency-Key: <key>` |

- `reason` stays `CUSTOMER_REQUEST` and `cashierUserId` stays `CHATBOT_API_CASHIER_USER_ID` (unchanged). No `refundDestination` yet (T19).
- **Phone**: the customer's, from the sender wa_id with `parseMexicanWhatsAppPhone` (`52` + ten digits; the legacy `521` form normalizes to the same pair). A wa_id that is not Mexican yields no phone: with the flag on the client sends nothing and throws `ChatbotApiError` `CANCEL_CUSTOMER_PHONE_REQUIRED` (status `null`); the tool answers `saleNotCancellable` (derive to a human).
- **Idempotency key**: `saleCancelIdempotencyKey({saleId, reason, senderId})` (`src/chatbot-api/domain/sale-cancel-idempotency.ts`) = lowercase UUIDv5 of `sale-cancel\n<saleId>\n<reason>\n<senderId>` under the fixed namespace `uuidV5('houndfe-chatbot:sale-cancel-idempotency', URL)`. Deterministic: a retry of the same cancel by the same customer replays the backend's stored `200`/`202`. A UUID, so the backend reuses it as the `CANCELLATION` request's `sourceRequestId`. The phone is never readable from the key. Caveat for T19: after `sale.cancel_rejected` a new attempt for the same sale must use a new (attempt-scoped) key, or it replays the old `202`.

## 3. Response (tolerant whatever the flag says)

`parseCancelSaleResponse` (`src/chatbot-api/domain/dtos/sales.dto.ts`):

| Backend answer | Client result | Legacy tool |
| --- | --- | --- |
| today's `200` `{saleId, status: CANCELED, refundedCents, restockedItems, canceledAt}` | as received | `{ ok: true, ...result }`, clears `placedSaleId` (unchanged) |
| v2 `200` `outcome: CANCELED` (+ `folio`, `canceledVia`, `refund`) | as received (additive keys pass through) | same as above |
| v2 `202` / `outcome: PENDING_APPROVAL` | `{outcome, saleId, folio, requestId, requestFolio, requestedAt, refundPreview}` | `{ ok: true, outcome: 'PENDING_APPROVAL', folio, requestFolio, customerReply: «Su solicitud de cancelación quedó en revisión con el equipo; le aviso por aquí.» }`; `placedSaleId` **kept** (sale still active); the prompt (step 14) says to send `customerReply` verbatim and never say «cancelado» |
| `202` without `saleId` / `requestId` | `UpstreamError` (status 202) | `{upstream, true}`, id kept (a retry replays the same key) |

## 4. Error codes

All pass through verbatim as `ChatbotApiError.errorCode`; the tool logs every failure as `cancelSale failed: code=<code> status=<status>` (never the phone or the wa_id).

| Code | Tool result | `placedSaleId` |
| --- | --- | --- |
| `SALE_NOT_FOUND` (404; v2 also = other customer) | `saleNotFound` (unchanged) | cleared |
| `SALE_NOT_CANCELLABLE`, `SALE_DELIVERED_CANNOT_CANCEL` | `saleNotCancellable` (unchanged) | cleared |
| `REFUND_DESTINATION_REQUIRED`, `CLABE_INVALID`, `STORE_CREDIT_NOT_AVAILABLE` (422) | `saleNotCancellable` (a human takes it; the legacy tool collects no destination) | kept |
| `CANCEL_CUSTOMER_PHONE_REQUIRED` (local) | `saleNotCancellable` | kept |
| `IDEMPOTENCY_KEY_IN_FLIGHT` / `_CONFLICT`, others | unchanged | unchanged |

## 5. Feed items of the cancel contract

`sale.cancel_approved`, `sale.cancel_rejected`, `sale.cancel_still_pending`, `sale.canceled_by_staff`, `refund.settled` are not handled yet (T19). Today they parse as `unknown` (`parseFeedItem`: every type that is not a known request/live/scheduled/sale-pickup/payment-reminder/backorder type) and the delivery service ACKs them `STALE` with decision `UNKNOWN_TYPE`, nothing sent, one warning naming the type only (no payload, no phone). The cursor advances and a redelivered `deliveryId` is not ACKed twice. `STALE` is an allowed outcome for sale items (backend contract §7.6). Pinned in `src/human-requests/application/sale-feed-items.spec.ts` («cancel contract v2 feed items»).

## 6. Deploy order

1. Deploy this bot with `CHATBOT_API_CANCEL_V2` unset/`false`: identical requests to today; v2 responses and codes already read safely.
2. In the same window: deploy the backend that requires `phoneCountryCode` + `phone`, then set `CHATBOT_API_CANCEL_V2=true` and restart the bot.
3. Between steps 2a and 2b the legacy cancel gets `400` from the new backend (tool → `validation`, no crash; legacy path only). Rollback = flag back to `false` with the old backend.
