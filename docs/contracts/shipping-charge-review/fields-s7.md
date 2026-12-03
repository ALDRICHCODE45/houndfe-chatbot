<!-- Verbatim snapshot from houndfe-backend main bd4a47cb (relayed 2026-12-03). Do not edit; the backend doc is authoritative. -->
## 7. The `SHIPPING_CHARGE` decision (T5, contract §10.1, §10.2, §10.4; inbox wrapper T5b)

Same routes, scopes, envelope and conventions as `DELIVERY_ZONE`. Since T5b (chatbot decision of 2026-12-03, task log L21) it is a **wrapped subtype of the unified human-requests inbox, exactly like `DELIVERY_ZONE`**: the bot creates it through `POST /chatbot-api/requests` (§7.0), staff resolve it from the inbox, and the answer also reaches the feed (§7.4). The bot still polls `GET /chatbot-api/human-decisions/:id` (§7.2) with the `legacy.id` of the create answer.

### 7.0 Create through the inbox — `POST /chatbot-api/requests` (`requests:create`) — preferred

The same call as a `DELIVERY_ZONE` (docs/chatbot-handoff/chatbot-requests-bot-contract.md, `POST /chatbot-api/requests`): the common envelope with `subtype: "SHIPPING_CHARGE"` and `detail` = **exactly the body of §7.1** (including its own `sourceRequestId`, which must equal the envelope's and the `X-Idempotency-Key`, and `type: "SHIPPING_CHARGE"`), validated by the same parser. A `customer` in the envelope must be the same number as the detail's phone (else `400`). `summary` defaults to «Revisión de cobro de envío».

```json
{
  "sourceRequestId": "5d0c4c3e-8a43-4d52-9f6a-2c1b7e9a1f10",
  "subtype": "SHIPPING_CHARGE",
  "customer": { "phoneCountryCode": "52", "phone": "5512345678" },
  "triggerWaMessageId": "wamid.…",
  "detail": {
    "sourceRequestId": "5d0c4c3e-8a43-4d52-9f6a-2c1b7e9a1f10",
    "type": "SHIPPING_CHARGE",
    "phoneCountryCode": "52",
    "phone": "5512345678",
    "conversationRef": "wa:5215512345678",
    "lastCustomerMessageAt": "2026-12-03T17:30:00.000Z",
    "items": [{ "productId": "uuid", "quantity": 2 }],
    "destination": {
      "zipCode": "64000",
      "state": "Nuevo León",
      "municipality": "Monterrey",
      "neighborhood": "Centro"
    },
    "expectedTotalCents": 120000
  }
}
```

The review row and its inbox request are created in **one transaction** (a rejected request leaves neither). Answer:

| Answer                                                                                                | When                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `201 {id, folio, status: "NEW", outcome: "CREATED", mergedIntoId: null, businessHours: null, legacy}` | created; `legacy` = the §7.2 body (poll `legacy.id`)                                                                                                                                                                                                                                                |
| `200 … outcome: "REPLAYED"`                                                                           | same key, same body                                                                                                                                                                                                                                                                                 |
| `200 … outcome: "MERGED", mergedIntoId: <request id>, legacy`                                         | another PENDING review has the same phone and pins (contract §10.2 «200 with the existing one»): nothing new is created, the answer is **that review's request** and `legacy` is **that review** (poll its id). Stored by key: a retry answers the same, another body is `409 IDEMPOTENCY_CONFLICT` |
| `200 {id: null, folio: null, status: "RESOLVED", outcome: "CREATED", legacy}`                         | rare: that existing review's request was already cancelled by the customer while the review stays PENDING; there is no request to merge into, poll `legacy.id`                                                                                                                                      |

Errors use the **request envelope** `{statusCode, code, message, ...details}` (same field set as every `POST /chatbot-api/requests` error):

- the wrapper's own, identical to `DELIVERY_ZONE`: `400 VALIDATION_ERROR` (envelope, detail or a key mismatch), `409 IDEMPOTENCY_CONFLICT`, `409 CUSTOMER_OPEN_LIMIT {limit, open}`, `429 CUSTOMER_RATE_LIMITED {limit}` + `Retry-After`, `409 VERSION_CONFLICT`, `429 RATE_LIMITED`, `401` / `403 INSUFFICIENT_SCOPE` / `403 FORBIDDEN`;
- the T5 codes of §7.1 with the **same HTTP status and details**, under `code`: `422 SHIPPING_CHARGE_REVIEW_NOT_REQUIRED`, `422 EXPECTED_TOTAL_MISMATCH {currentTotalCents}`, `422 DELIVERY_ZONE_DENIED`, `404 PRODUCT_NOT_FOUND`, `404 VARIANT_NOT_FOUND`, `404 SHIPPING_ADDRESS_NOT_FOUND`, `409 CUSTOMER_PHONE_AMBIGUOUS`, `422 SHIPPING_ADDRESS_INCOMPLETE`, `422 SHIPPING_ORIGIN_NOT_CONFIGURED`, `422 PACKAGING_DATA_MISSING`, `422 NO_SHIPPING_BOX_FITS`, `503 SHIPPING_QUOTE_UNAVAILABLE`. Example: `{"statusCode":422,"code":"EXPECTED_TOTAL_MISMATCH","message":"The merchandise total changed","currentTotalCents":118000}`.

Cancel: `POST /chatbot-api/requests/:id/cancel` closes only the request, like every wrapped decision; the review stays PENDING and the staff may still resolve it (then drop your tracking of `legacy.id` and ignore its later outcome).

### 7.1 Create — `POST /chatbot-api/human-decisions` (`human-decisions:create`) — still accepted

Unchanged; since T5b the review it creates is also wrapped in an inbox request (without the bot envelope's customer/summary), so staff see it in the inbox either way.

`X-Idempotency-Key` must equal `sourceRequestId` (raw bytes). Body, exactly these keys:

```json
{
  "sourceRequestId": "uuid",
  "type": "SHIPPING_CHARGE",
  "phoneCountryCode": "52",
  "phone": "5512345678",
  "conversationRef": "wa:…",
  "lastCustomerMessageAt": "2026-12-03T17:30:00.000Z",
  "items": [
    { "productId": "uuid", "variantId": "uuid|null (optional)", "quantity": 2 }
  ],
  "destination": {
    "zipCode": "64000",
    "state": "Nuevo León",
    "municipality": "Monterrey",
    "neighborhood": "Centro"
  },
  "expectedTotalCents": 120000
}
```

`destination` is `{shippingAddressId}` **or** the four place fields, as in the quote request. `items` as in the quote (one line per product/variant). `expectedTotalCents` = the merchandise total the bot saw (not the shipping).

| Answer                                            | When                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `201` + decision (PENDING)                        | created                                                                                                                                                                                                                                                                                 |
| `200` + the same decision                         | same `sourceRequestId` and same body                                                                                                                                                                                                                                                    |
| `200` + **the existing** decision                 | another PENDING decision has the same phone and pins (no 409)                                                                                                                                                                                                                           |
| `409 IDEMPOTENCY_CONFLICT`                        | same `sourceRequestId`, different body                                                                                                                                                                                                                                                  |
| `400 VALIDATION_ERROR`                            | body or header invalid (also a repeated product/variant line or a mixed destination)                                                                                                                                                                                                    |
| `422 SHIPPING_CHARGE_REVIEW_NOT_REQUIRED`         | the pins no longer cross a limit, a reusable approval for them is live (cost ≤ approved cost), the shipment costs 0 (FREE) or the zone is PENDING — quote normally                                                                                                                      |
| `422 EXPECTED_TOTAL_MISMATCH {currentTotalCents}` | the cart total changed                                                                                                                                                                                                                                                                  |
| `422 DELIVERY_ZONE_DENIED`                        | the zone is DENIED                                                                                                                                                                                                                                                                      |
| quote codes, same meaning                         | `404 PRODUCT_NOT_FOUND`, `404 VARIANT_NOT_FOUND`, `404 SHIPPING_ADDRESS_NOT_FOUND`, `409 CUSTOMER_PHONE_AMBIGUOUS`, `422 SHIPPING_ADDRESS_INCOMPLETE`, `422 SHIPPING_ORIGIN_NOT_CONFIGURED`, `422 PACKAGING_DATA_MISSING`, `422 NO_SHIPPING_BOX_FITS`, `503 SHIPPING_QUOTE_UNAVAILABLE` |

Errors use the **shipping envelope** of the quote route: `{statusCode, error, message, ...details}` (e.g. `{"statusCode":422,"error":"EXPECTED_TOTAL_MISMATCH","message":"…","currentTotalCents":118000}`). Auth errors before the body is read (401/403/429) keep the human-decision envelope.

### 7.2 Read — `GET /chatbot-api/human-decisions/:id` (`human-decisions:read`)

`Cache-Control: no-store`. Phone, conversation reference, reviewer and credentials never appear. The create answers the same body.

```json
{
  "id": "uuid",
  "sourceRequestId": "uuid",
  "type": "SHIPPING_CHARGE",
  "status": "PENDING",
  "version": 1,
  "createdAt": "…",
  "decisionId": "uuid (= id)",
  "snapshot": {
    "branchName": "Sucursal Centro",
    "reasonCode": "ORDER_OVER_LIMIT",
    "expectedTotalCents": 120000,
    "items": [{ "productId": "uuid", "variantId": null, "quantity": 2 }],
    "destination": {
      "zipCode": "64000",
      "state": "Nuevo León",
      "municipality": "Monterrey",
      "neighborhood": "Centro"
    }
  },
  "resolution": null,
  "applyBefore": null
}
```

RESOLVED (`version: 2`, `applyBefore = resolvedAt + 24 h`):

```json
{
  "source": "REVIEW",
  "outcome": "APPROVED",
  "resolvedAt": "…",
  "zoneStatus": "CARRIER_ONLY",
  "quoteId": "shq_…",
  "expiresAt": "…",
  "costCents": 30000,
  "creditCents": 25000,
  "customerChargeCents": 5000,
  "currency": "MXN",
  "option": { "carrier": "Alpha", "service": "standard", "etaDays": 4 },
  "eta": { "days": 4, "reason": null },
  "support": null
}
```

```json
{ "source": "REVIEW", "outcome": "REJECTED", "resolvedAt": "…" }
```

- APPROVED: `quoteId` is a real bot quote bound to the phone and pins; use it at checkout like any quote (`shippingQuote.quoteId`). `option` is `null` in FREE / SURCHARGE and present in CARRIER_ONLY. `support` is `null` (a person decided the amount, no policy label applies). The quote may expire before `applyBefore` (carrier rate validity): re-quote with the same pins (§6) to get a fresh one.
- REJECTED: money and quote keys are **omitted**. Offer store pickup or a human.

### 7.3 ACK — `POST /chatbot-api/human-decisions/:id/application-outcome` (`human-decisions:ack`)

Identical to `DELIVERY_ZONE`: `expectedResolutionVersion: 2`, `attemptId`, outcome `PROVIDER_ACCEPTED` | `PROVIDER_ACCEPTED_LATE` | `DELIVERY_UNKNOWN` | `STALE` (+ evidence), window `[resolvedAt, resolvedAt + 24 h)`, one terminal outcome per decision, exact replay 200, another attempt `409 OUTCOME_ALREADY_RECORDED`, changed evidence `409 IDEMPOTENCY_CONFLICT`. `STALE` covers a changed cart that could not resume.

### 7.4 Inbox and feed (T5b)

Staff resolve the review from the unified inbox (`APPROVE_SHIPPING_CHARGE` with the approved amount / `REJECT_SHIPPING_CHARGE`) or from the T5 screen (`/shipping-charge-decisions`, frontend handoff 42). Both run the **same** resolve: §7.2 then reads `RESOLVED`, `version: 2`, the same `resolution` and `applyBefore = resolvedAt + 24 h`, whichever screen was used.

Each resolution also writes one feed item, like every wrapped decision (`request.answered`, `kind: "DECISION"`):

```json
{
  "kind": "DECISION",
  "subtype": "SHIPPING_CHARGE",
  "action": "APPROVE_SHIPPING_CHARGE",
  "legacyId": "<review id>",
  "text": "Revisamos el envío de su pedido: el cargo de envío es de $90.00 MXN.",
  "prefix": null,
  "customerChargeCents": 9000
}
```

```json
{
  "kind": "DECISION",
  "subtype": "SHIPPING_CHARGE",
  "action": "REJECT_SHIPPING_CHARGE",
  "legacyId": "<review id>",
  "text": "Revisamos el envío de su pedido y por ahora no podemos ajustar el cargo de envío.",
  "prefix": null
}
```

`customerChargeCents` is present only on an approval (`0` = free shipping; the text then never shows `$0.00`). The quote itself (`quoteId`, option, ETA) is **not** in the item: read it from §7.2. As agreed (L21), the bot treats §7.2 as the source of truth; a parser that does not handle this subtype/action closes the delivery as `STALE` without messaging the customer, which is fine.
