<!-- Verbatim snapshot from houndfe-backend main bd4a47cb (relayed 2026-12-03). Do not edit; the backend doc is authoritative. -->
  "summary": "¿El shampoo X sirve para cachorros de 2 meses?",
  "needs": "El cliente pregunta si el producto es apto para cachorros.",
  "context": { "cartRef": "cart-1", "productIds": ["7f3e…"], "quantity": 2 },
  "dedupKey": "UNKNOWN_QUESTION:product:7f3e",
  "triggerWaMessageId": "wamid.HBg…",
  "detail": {}
}
```

Unknown keys are `400`. Field rules:

| Field                                      | Rule                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sourceRequestId`                          | UUID.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `subtype`                                  | `UNKNOWN_QUESTION`, `TALK_TO_HUMAN`, `COMPLAINT` (created directly) or `RESTOCK`, `EXPIRATION`, `DELIVERY_ZONE`, `SHIPPING_CHARGE` (legacy intake; `SHIPPING_CHARGE` since shipping-support-policy T5b). `TRANSFER_RECEIPT` and `DISCOUNT` → `422 SUBTYPE_DISABLED` (receipts keep entering through `POST /chatbot-api/sales/:id/receipts`).                                                                                                                                      |
| `customer`                                 | `{phoneCountryCode, phone, displayName?}`. The backend computes `customerKey` with `canonicalPhone` (R1): Mexico's `521` + 10 digits and `52` + 10 digits are the same person. `displayName` is validated and **not stored**. A number with no canonical form is `400`. Required for the three direct subtypes; optional for the wrapped ones.                                                            |
| `conversationRef`, `lastCustomerMessageAt` | Required for the direct subtypes (≤ 200 chars; ISO-8601 with `Z` or an offset). The 24 h window closes at `lastCustomerMessageAt + 24 h`. `lastCustomerMessageAt` must be at most 5 minutes in the future and at most 30 days old, else `400 VALIDATION_ERROR` (also when the request merges).                                                                                                            |
| `summary`                                  | 1..140 chars, no control characters. Required for the direct subtypes; wrapped ones default to a short Spanish label.                                                                                                                                                                                                                                                                                     |
| `needs`                                    | ≤ 1000 chars, plain text.                                                                                                                                                                                                                                                                                                                                                                                 |
| `context`                                  | Only these keys: `cartRef`, `saleId`, `orderId` (id strings ≤ 100), `productIds`, `variantIds` (≤ 20 ids), `quantity` (integer 0..100000). Never prices.                                                                                                                                                                                                                                                  |
| `dedupKey`                                 | `[A-Za-z0-9:_.-]{1,200}`; needs `customer`.                                                                                                                                                                                                                                                                                                                                                               |
| `triggerWaMessageId`                       | The WhatsApp id of the message that triggered it; stored in the audit event only.                                                                                                                                                                                                                                                                                                                         |
| `scheduledFor`                             | Unit 14: an ISO-8601 instant that is the `startsAt` of a bookable block, `TALK_TO_HUMAN`/`COMPLAINT` only; see "Scheduled conversations (unit 14)" below. `422 SCHEDULING_DISABLED` when the branch's scheduling is off.                                                                                                                                                                                  |
| `detail`                                   | `{}` (or absent) for the direct subtypes. For `RESTOCK`, `EXPIRATION`, `DELIVERY_ZONE` and `SHIPPING_CHARGE` it is **exactly today's body** of `POST /chatbot-api/human-decisions` (including its own `sourceRequestId`, which must equal the envelope's, and `type`, which must equal `subtype`), validated by the same parsers. For `DELIVERY_ZONE` and `SHIPPING_CHARGE`, a `customer` in the envelope must be the same number as the detail's. |

### Answer

`201` when created; `200` for a replay or a merge.

```json
{
  "id": "…",
  "folio": "S-000123",
  "status": "NEW",
  "outcome": "CREATED",
  "mergedIntoId": null,
  "businessHours": null
}
```

- `outcome`: `CREATED`, `REPLAYED` (same key and hash again: the request that key created) or `MERGED`.
- `MERGED`: an open request of the same customer with the same `dedupKey` already exists. `id` and `mergedIntoId` are that request, `status` its current status (`NEW` or `IN_PROGRESS`). The repeated question is appended to its audit timeline (`MERGED` event) and a newer `lastCustomerMessageAt` reopens its 24 h window. The merge is stored by key: retrying it answers the same even after the request closed. A merge works at any open count (the open limit does not apply to it).
- `status` of `CREATED`/`REPLAYED` is the status at creation (`NEW`), not the current one.
- `businessHours` is `null` until unit 7 (the business calendar). Do not treat `null` as "closed".
- Wrapped subtypes add `legacy`: what the old route answers (`POST /chatbot-api/human-decisions`), because the bot still polls those rows by id until the feed carries the answers. A `DELIVERY_ZONE` requester that an already-approved zone answers immediately has no request: `id` and `folio` are `null`, `status` is `RESOLVED`, and `legacy` holds the answer. Its key is still idempotent: the same body replays (`200`, `outcome: REPLAYED`), another body is `409 IDEMPOTENCY_CONFLICT`.
- A wrapped replay whose envelope differs from the first one (other `customer`, `summary`, …) is `409 IDEMPOTENCY_CONFLICT`.
- `SHIPPING_CHARGE` (T5b): when another PENDING review has the same phone and pins, nothing is created: `200`, `outcome: MERGED`, `id`/`mergedIntoId` = that review's request, `legacy` = that review (poll its id); stored by key like every merge. If that request was already cancelled by the customer, the answer has no request (`id: null`, `status: RESOLVED`) and `legacy` is the review to poll. Its intake errors (`422 SHIPPING_CHARGE_REVIEW_NOT_REQUIRED`, `422 EXPECTED_TOTAL_MISMATCH {currentTotalCents}`, `404 PRODUCT_NOT_FOUND`, …) come in this route's envelope under `code`, with the same status and details as the old route: `docs/chatbot-handoff/shipping-support-fields.md` §7.0.

### Errors

| Status / code                                    | When                                                                                                  | Extra fields                                                                       |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `400 VALIDATION_ERROR`                           | bad body, bad key, key ≠ `sourceRequestId` (cancel: also an `:id` that is not a UUID)                 | —                                                                                  |
| `401`, `403 INSUFFICIENT_SCOPE`, `403 FORBIDDEN` | credential, scope, branch                                                                             | —                                                                                  |
| `404 NOT_FOUND`                                  | a wrapped `detail` refers to a missing product (as the old route)                                     | —                                                                                  |
| `400`/`404`/`409`/`422`/`503` shipping codes      | `SHIPPING_CHARGE` only: the quote engine's codes (`SHIPPING_CHARGE_REVIEW_NOT_REQUIRED`, `EXPECTED_TOTAL_MISMATCH`, `PRODUCT_NOT_FOUND`, `DELIVERY_ZONE_DENIED`, …), same status as the old route | the old route's details (`currentTotalCents`, …)                                   |
| `409 IDEMPOTENCY_CONFLICT`                       | same key, other body                                                                                  | —                                                                                  |
| `409 CUSTOMER_OPEN_LIMIT`                        | the customer already has 20 open requests, all subtypes together                                      | `limit: 20`, `open: 20`                                                            |
| `429 CUSTOMER_RATE_LIMITED`                      | 10 requests created for this customer in the last hour (counted in the database; merges do not count) | `limit: 10`; `Retry-After` header: seconds until the count is back under the limit |
| `422 SUBTYPE_DISABLED`                           | `TRANSFER_RECEIPT`, `DISCOUNT`                                                                        | —                                                                                  |
| `422 SCHEDULING_DISABLED`                        | `scheduledFor` sent                                                                                   | —                                                                                  |
| `409 VERSION_CONFLICT`                           | the open request kept opening and closing across three attempts (practically never); retry            | —                                                                                  |
| `429 RATE_LIMITED`                               | the credential's `write` budget                                                                       | `Retry-After` header                                                               |

`CUSTOMER_RATE_LIMITED` is not in the proposal's error list; it is a different code from `RATE_LIMITED` on purpose: retrying a credential-limited call later is right, retrying a per-customer one is not.

## `POST /chatbot-api/requests/:id/cancel`

Scope `requests:cancel`, class `write`. Body `{ "reason": "CUSTOMER_WITHDREW" | "AUTO_RESOLVED", "triggerWaMessageId": "wamid.…" }`, `X-Idempotency-Key` required.

`200`:

```json
{
  "id": "…",
  "status": "CANCELLED",
  "reason": "CUSTOMER_WITHDREW",
  "cancelledAt": "2026-11-10T16:20:00.000Z"
}
```

| Status / code                                      | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `404 NOT_FOUND`                                    | unknown id, or an id of another branch                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `409 ALREADY_RESOLVED`                             | the request is `RESOLVED`; the body carries `resolution` (what staff decided, e.g. `{"action":"PROVIDE_RESTOCK_ESTIMATE","restockDays":7,"via":"LEGACY_ROUTE"}` for a stock decision) so the bot delivers it instead of saying "cancelled". For a clarification answered by staff (unit 10) it is `{"action":"REPLY","replyId":"…","text":"…"}`: deliver `text` (the reply may not have reached the customer yet, e.g. a deferred delivery) instead of saying "cancelled" |
| `409 REQUEST_CLOSED`                               | already `CANCELLED` (with another key)                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `409 CANCEL_NOT_ALLOWED`                           | a live conversation (`STARTING`/`ACTIVE`/`ENDING`); the customer's words go to the attendant (§4). Live sessions arrive with unit 11, so no request is live yet                                                                                                                                                                                                                                                                                                           |
| `409 IDEMPOTENCY_CONFLICT`, `400 VALIDATION_ERROR` | as above                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Notes:

- Works on `NEW` and `IN_PROGRESS` requests, every kind, including a conversation that has not started (`WAITING`).
- For a wrapped decision (`RESTOCK`, `EXPIRATION`, `DELIVERY_ZONE`, `SHIPPING_CHARGE`) only the request closes; the legacy row stays `PENDING` and the old routes still work on it (see `docs/chatbot-requests-model.md`, "Customer cancel of a wrapped decision"). **After a successful cancel the bot must drop its own pending record of the legacy row for that decision and ignore any later outcome of `GET /chatbot-api/human-decisions/:id` for it.** Staff may still resolve the legacy row afterwards (a stock decision, or a zone resolved for other customers), and that poll then answers `RESOLVED`; the customer withdrew, so the bot sends nothing. Example: the customer asks for stock of croquetas, the bot creates the request (`legacy.id = "hd-1"`), the customer says "ya no", the bot cancels (`200`) and deletes its `hd-1` tracking; ten minutes later staff answers `hd-1` and the poll returns `RESOLVED`; the bot ignores it and does not call `application-outcome` for it.
- A cancelled request leaves the inbox group and sends no message to the customer.

## Route budgets (R2)

Counters live in PostgreSQL (`service_rate_buckets`), so every replica shares them: one counter per (credential, class), a window of 60 s that opens at its first request.

| Class            | Used by                                                                                                                                                                                                                          | Default per minute                | Override                                      |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------- |
