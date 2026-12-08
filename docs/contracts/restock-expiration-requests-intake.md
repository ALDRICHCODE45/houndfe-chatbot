# RESTOCK and EXPIRATION intake through `POST /chatbot-api/requests` (bot usage)

Chatbot-side record of how the bot creates stock and expiration team requests since NL T5 (`odd/tasks/natural-language.md` S6; `odd/tasks/audit-fixes.md` S24, S24a, S28, T20; backend answer v0.2 in L30). The backend contract is `docs/contracts/shipping-charge-review/contract-requests.md` ("Create" field rules) and `docs/contracts/human-intervention-requests-5a.md`; this file adds no backend field.

## Why

Through the legacy `POST /chatbot-api/human-decisions` the POS showed bot requests as «Cliente sin vincular / Sin teléfono», «Todavía no hay mensajes» and «El bot no dejó más detalles» (S-000011, S-000013, S-000016): the legacy bodies have no customer or conversation fields (EXPIRATION: exact 4 keys; RESTOCK: exact 10 keys). `POST /chatbot-api/requests` with the wrapped subtypes takes the same body as `detail` plus an optional envelope that links the request.

## What the bot sends

`POST /chatbot-api/requests` (scope `requests:create`), `X-Idempotency-Key` = `sourceRequestId` = `detail.sourceRequestId`, exactly one attempt:

| Key | RESTOCK | EXPIRATION |
| --- | --- | --- |
| `subtype` | `RESTOCK` | `EXPIRATION` |
| `detail` | today's exact 10-key RESTOCK body (with `requestedQuantity` when the customer stated a count, else `null`) | today's exact 4-key body |
| `customer` | `{phoneCountryCode: "52", phone}` from the WhatsApp sender (omitted if the sender is not a Mexican WhatsApp number) | same |
| `conversationRef` | `wa:<wa_id>` (≤ 200 chars) | same |
| `lastCustomerMessageAt` | the turn's time (the customer's message is the one being handled) | same |
| `needs` | `El cliente pregunta cuándo vuelve a haber «<productName>».` + ` Quiere N unidades.` when a count was stated | `El cliente pregunta la fecha de caducidad de «<product> (<variant>)».` |
| `context` | `{productIds: [productId], variantIds?: [variantId], quantity?: requestedQuantity}` | `{productIds, variantIds?}` |
| `triggerWaMessageId` | not sent (see Gaps) | the WhatsApp id of the triggering message |
| `summary` | not sent: the backend's default label stays the title | not sent |

## Answer handling (unchanged semantics)

- Only a `201`/`200` whose `legacy` (the old route's receipt) binds to the sent intake resolves; `legacy.id` stays the historical poll key, polled on `GET /chatbot-api/human-decisions/:id` (`human-decisions:read`) and ACKed as before.
- Every documented error (`409 CUSTOMER_OPEN_LIMIT`, `429 CUSTOMER_RATE_LIMITED`, `400`, `404`, `409 IDEMPOTENCY_CONFLICT`, …), any other status, a missing or unbound `legacy` and transport failures reject, exactly like the legacy intake did, so the ledgers keep their fail-closed holds (`UNKNOWN`, never resent).
- Idempotency: keys are the same deterministic per-message UUIDv5 as before; each key is POSTed at most once by the reservation/ledger state machine (`RESERVED → POST_IN_FLIGHT` happens once). A key used on the legacy route before this change is never re-posted to `/requests`, so the two routes never share a key.
- The legacy client methods `submitRestockIntake` / `submitExpirationIntake` remain in the HTTP client but the runtime no longer calls them.

## Gaps

- RESTOCK `triggerWaMessageId`: the intake coordinator only receives `{senderId, intake}` from `runRestockRoute` (`src/sale-flow/application/tools/request-human-assistance.tool.ts`); passing the inbound message id needs that caller to forward it. Optional field, stored in the backend audit event only.
