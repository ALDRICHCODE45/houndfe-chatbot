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

## Update: one presentation at a time (natural-language T7 / S8, backend contract §1.1, backend main 8a86cf98)

The backend restocks and schedules backorders per variant (`houndfe-backend/docs/chatbot-handoff/restock-backorder-bot-contract.md` §1.1). Since T7 the bot sends the RESTOCK `detail` like this:

| `detail` key | product WITH presentations | product WITHOUT presentations (unchanged) |
| --- | --- | --- |
| `productId` | the parent product | the product |
| `variantId` | **always** the depleted presentation (a product-level RESTOCK on a product with presentations is never sent: it could never back a backorder) | `null` |
| `productName` | the presentation label from trusted catalog names, `«<product> (<presentation>)»` (option/value added when two presentations share a name; the backend name when the label cannot be built or exceeds 200 chars). The estimate notice, the backorder offer and the POS request show it. | the backend product name |
| `sku` | `null` (the bot catalog read exposes no SKU) | `null` |
| `observedStockAtRequest` / `stockObservedAt` | THAT presentation's figure at the fresh `GET /catalog/:id/stock` (`0`) and the read time (ISO UTC, ms), both set | both `null` |
| `requestedQuantity` | the count the customer stated, else `null` (unchanged) | same |

Subject rules (bot side, `restock-request-preflight.ts`, `minimal-restock-request.service.ts`): a presentation is judged on its own; the stock of its siblings and the product-level figure do not matter. It must be uniquely present and `out_of_stock` with quantity `0`; a presentation in stock is never a restock subject. The removed bot gate was `parent_not_depleted` for products with presentations (it now applies only to products without them). `unexpected_variant` (a variant sent for a product without presentations) and `variant_not_depleted` stay. The consent question names the presentation and, when there are any (≤ 3), the presentations of the same product in stock: «Por ahora no tenemos «Arnés Reflejante Ajustable (Mediano)» 😕; sí tengo Chico y Grande. ¿Quiere que consulte si hay una fecha estimada de reposición?».

New answer handling: `422` with `code` `PRODUCT_NOT_FOUND`, `VARIANT_NOT_FOUND` or `VARIANT_NOT_OF_PRODUCT` (catalog references refused; nothing stored) → the intake ledger is marked `UNKNOWN` like any failed POST, the coordinator returns `blocked: catalog_reference_rejected`, the service logs `restock_intake_rejected status=422 code=<CODE> variant=set|none` (no ids, no PII) and the customer gets «No pude registrar su consulta sobre «<label>» porque ese producto cambió en nuestro catálogo. ¿Me dice de nuevo qué presentación busca para revisarlo?». Any other status keeps the ambiguous hold and the cautious reply.

Backorders: the estimate's offer carries the decision snapshot's `variantId` and the decision id; `POST /chatbot-api/backorders` sends that `variantId` and `sourceDecisionId` (unchanged code, now reachable for presentations whose siblings are in stock). `SOURCE_DECISION_NOT_FOUND` / `VARIANT_REQUIRED` keep the generic «no pude registrar» reply (logged with status and code).

Bulk products (sold by kg): not changed. The bot does not sell bulk presentations; a restock for a bulk product goes to the parent (plus its variant when it has variants). The RESTOCK `requestedQuantity` / `observedStockAtRequest` of a bulk product are base units (grams) per the backend; since natural-language T23 (S25c) the bot reads `soldInBulk` / `quantityScale` / `displayUnit` from the fresh `GET /catalog/:id/stock` and, for a bulk product, sends `requestedQuantity` = the stated kilos × `quantityScale` («2.5 kilos» → `2500`, «medio kilo» → `500`, a bare count read as kilos) and `observedStockAtRequest` = the observed stock in grams with `stockObservedAt` (also for the product-level subject). The `needs` line says the kilos («Quiere 2.5 kg.») and `context.quantity` is omitted for bulk (a gram figure would read as units). Products sold by unit are unchanged.

Gap: the reservation of a 422-refused intake stays active with its ledger `UNKNOWN` (no release path in `SharedReservationPort`), so a second request for the same presentation in the same window gets the cautious reply; rare (the catalog changed between the read and the POST).

Notice delivery fix (found in the simulator, T7): the estimate notice's claim (`PostgresRestockClaimCollisionsStore`) held when the sender had **no** `conversation_state` row. The minimal agent writes that row only for carts, appointments, handoffs and similar flows, so a first-time customer who only asked for a restock never got the estimate notice (`restock notice held: reason=claim_hold`, forever). An absent row now counts as an empty bag (no conversation flow to collide with); the durable markers (own active RESTOCK, no legacy pending request) still decide, and any other malformed lock result still holds.
