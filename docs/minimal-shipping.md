# Minimal home-delivery shipping

This minimal SDK capability is **always on** (no feature flag). The backend quotes shipping
(`POST /chatbot-api/shipping/quotes`): it picks the cheapest carrier, applies
the shipping credit and signs a `quoteId` that expires. The chatbot shows the
backend's amounts verbatim and sends that `quoteId` on checkout. There is no
per-quote human approval. The customer can also choose store pickup.

## Configuration

Nothing to enable. The minimal route and order capability are always on (see [minimal order placement](minimal-order-placement.md)) and need the bot cashier; the minimal tools (`requestShippingQuote`, `chooseStorePickup`) are exposed whenever the order capability is available. The chatbot holds no carrier credentials: `SHIPPING_QUOTES_ENABLED`, `MINIMAL_CATALOG_SHIPPING_ENABLED`, `SHIPPING_DEMO_PARCEL_PROFILE_JSON` and every `SKYDROPX_*` variable were removed and have no effect if still set.

The service credential needs the `shipping:quote` scope for `POST /chatbot-api/shipping/quotes` (contract: [docs/contracts/shipping-quotes.md](contracts/shipping-quotes.md)); preflight lists the route with that scope.

## Customer flow

1. Build a verified cart, select a saved address or give a new one, and confirm delivery data through the [checkout coordinator](minimal-checkout-coordinator.md). Orders to a new address go through the [atomic checkout](minimal-order-placement.md#atomic-checkout).
2. Ask for home delivery. The model calls `requestShippingQuote({})`; the server uses only the trusted sender and the confirmed address: the saved-address snapshot, or the exact confirmed destination of a new or corrected saved address (editing street, exterior or interior number, ZIP code, neighborhood, municipality, city or state makes the quote stale; label, visual references and carrier phone do not). Arguments containing identity or amounts are rejected.
3. The server makes one backend quote call with the cart lines (product, variant, quantity), the customer phone and the destination: `{shippingAddressId}` for a saved address, or exactly `{zipCode, state, municipality, neighborhood}` for a new or corrected one (`municipality` falls back to `city`; street and numbers are not sent). A loose destination missing any of the four fields is refused before the call. The answer is stored verbatim in `minimalCart.shipping` under one cart CAS, pinned to the cart lines and the confirmed destination. No order is created.
4. The application tells the customer the result in server-owned Spanish (the model never authors amounts, carriers, dates or order claims):

   | Result                                     | Customer reply                                                                                                                                                                                |
   | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `FREE`                                     | “Su envío al código postal {CP} no tiene costo.” + ETA line + next step                                                                                                                       |
   | `SURCHARGE` / `CARRIER_ONLY`               | carrier and service when present, cost, “Usted tiene un crédito de $X por sus productos” when the credit is above zero, “Usted paga $Y”, the ETA line, then «hacer pedido» to see the summary |
   | review variant (shipping support S3)       | review registered for the staff (phase 2, see [Shipping charge review](#shipping-charge-review-phase-2)): “El costo de envío de su pedido lo revisa nuestro equipo. Le escribo por aquí en cuanto esté listo.” When the registration fails: “El costo de envío de su pedido lo tiene que revisar una persona de nuestro equipo. Si quiere, dígame «hablar con una persona» y el equipo le ayuda; o, si prefiere, puede recoger su pedido en tienda sin costo de envío.” Nothing is stored (the cart and a `PENDING` zone quote stay as they were; an earlier deliverable quote is dropped so it cannot back an order the review limit now covers), no amount, carrier, reason code or date is shown, and no order is possible with it. |
   | `PENDING` (S5)                             | “Estamos validando la entrega a su código postal {CP}. Le avisamos por aquí en cuanto quede lista; mientras tanto, si prefiere, puede recoger su pedido en tienda.”                           |
   | `DENIED` (S4)                              | “Por ahora no tenemos entrega a su código postal {CP}. Puede recoger su pedido en tienda sin costo de envío. ¿Le parece?”                                                                     |
   | `PRICE_OUT_OF_DATE`                        | the cart prices changed: ask to see the cart for the updated prices, then quote again                                                                                                         |
   | `PRODUCT_NOT_FOUND` / `VARIANT_NOT_FOUND` / `DUPLICATE_CART_LINE` | a cart product is no longer available that way: fix the cart (choose the product or presentation again, or remove it) and ask for shipping again                         |
   | `SHIPPING_ADDRESS_NOT_FOUND` / `SHIPPING_ADDRESS_INCOMPLETE` / `INVALID_SHIPPING_DESTINATION` | ask the customer to confirm or correct the delivery address                                                                                       |
   | `CUSTOMER_PHONE_AMBIGUOUS`                 | the order phone-ambiguous reply (contact the store)                                                                                                                                           |
   | `PACKAGING_DATA_MISSING` / `NO_SHIPPING_BOX_FITS` / `SHIPPING_ORIGIN_NOT_CONFIGURED` / `SHIPPING_QUOTE_UNAVAILABLE` (503, also CARRIER_ONLY until the backend has the Skydropx adapter) / anything else | honest explanation without any amount; try again later or pick up in store |
   | refused (cart, address or order state)     | one customer sentence per reason (for example “Antes de cotizar el envío necesito que confirme sus datos de entrega.”); internal reason codes never reach the customer                        |

   The backend always sends `eta: {days, reason}` with `reason` null or `STOCK_PENDING`. `FREE` and `SURCHARGE` have `option: null`; `CARRIER_ONLY` has a carrier option. `PENDING` and `DENIED` carry `quoteId: null`, `expiresAt: null` and zero amounts (the backend stores nothing); any other shape fails closed. Internal codes never reach the customer.

   **Shipping support policy (phase 1).** The quote answer may carry `review`, `support` and `freeShippingRemainingCents` (contract: [shipping quotes](contracts/shipping-quotes.md#shipping-support-policy-fields-phase-1)); an answer without them works exactly as before. `support` and `freeShippingRemainingCents` are stored with the quote in `minimalCart.shipping` (optional; quotes stored before them stay valid). When `support` is non-null and the credit is above zero, the credit sentence is replaced by `support.label` verbatim, in the quote reply and in the order summary (which keeps “(ya descontado del envío)”); with `support` null the text is unchanged. When `freeShippingRemainingCents` is present, the quote reply and the order summary add “Le faltan $X para envío gratis.” (tú: “Te faltan…”). The review variant (`review` non-null) gets the reply in the table above; the SHIPPING_CHARGE review cycle (phase 2) is described in [Shipping charge review](#shipping-charge-review-phase-2). A zone-approval resume whose re-quote comes back as the review variant sends the plain notice without a summary. **Deploy order:** this chatbot first, then the backend starts emitting the fields.

   ETA line: “Llega en aproximadamente N días hábiles” from the backend `eta.days` (or `option.etaDays`); with `eta.reason = STOCK_PENDING` (S7): “La fecha de entrega depende de la reposición de existencias; se la confirmamos en cuanto la tengamos.” No line when the backend gives no ETA.

5. The customer requests the order summary (`prepareOrder`). Its server-owned summary shows the carrier when present, the customer charge (“sin costo para usted” at zero), the credit when above zero, the ETA line and, as its last line before the `SÍ` prompt, `Total a pagar: $X MXN` (products + customer charge; also shown for free shipping and pickup). When the quote is followed by the summary in the same reply (the normal case), the quote sentence of step 4 is **not** sent before it, so the cost and the ETA appear once; if no summary can be presented, the quote sentence is sent alone.
6. A single order-summary `SÍ`, as the next reply after the summary was sent, consents to the entire order including shipping. There is no separate shipping-acceptance `SÍ`. Delivery-data confirmation earlier is distinct from order consent.

## Store pickup (S4)

The customer can choose store pickup at any time, and the bot offers it when the zone is `PENDING` or `DENIED`. The model calls `chooseStorePickup({})`; the server verifies the cart with fresh prices and stores `minimalCart.shipping = {mode: "pickup", cartPin}` under one cart CAS (no backend call, replaces any stored quote). It refuses an unresolved earlier order, an empty cart, promotions under review, drifted prices or a concurrent cart edit. A change of products or quantities drops the choice. A price or promotion change keeps it (pickup has no price-dependent charge): the order re-presents the updated summary with “Su pedido cambió desde el último resumen …” for a fresh `SÍ`.

### Delivery or pickup at checkout start (retest 2026-11-18 S4, N15)

When checkout starts — a bare typed request to buy (`quiero comprar`, `Seguir con la compra`, `quiero hacer mi pedido`, `terminar mi compra`, `terminar la compra`, `terminamos`, optionally with a leading `sí/ok` and a trailing `por favor`; the whole message must be the request, so `terminamos mañana` or `no terminamos` do not count; `isCheckoutStartRequest` in `src/llm-agent/domain/minimal-checkout-start.ts`) or a tap on the cart summary's [Terminar mi compra] — and store pickup is available (shipping and orders enabled), the cart has lines, no delivery/pickup choice is stored yet and no delivery-data or order summary is pending, the bot first asks, without the model:

- usted: `¿Se lo enviamos a su dirección o prefiere recogerlo en tienda?`
- tú: `¿Te lo enviamos a tu dirección o prefieres recogerlo en tienda?`

with two reply buttons, `Envío a domicilio` (`fulfil_delivery:<cartRef>`) and `Recoger en tienda` (`fulfil_pickup:<cartRef>`), bound to the cart fingerprint like the cart-summary buttons. `Recoger en tienda` records pickup exactly like `chooseStorePickup` and continues to the pickup order summary in the same reply (no model run). `Envío a domicilio` is answered by the server when nothing is left to choose (audit 2026-12 T3, S5): confirmed delivery data continue to the order summary; a ready draft, or with no draft the customer's only saved address (selected now), gets the delivery-data summary with its armed SÍ gate and [✅ Sí, son correctos] [✏️ Corregir datos], without a model run. If the server summary cannot be offered (missing fields, revalidation failure), its server message is sent instead. With several or no saved addresses, partly captured data, a pickup already stored, or a lookup failure, the turn continues with the text `Envío a domicilio` through the model delivery-data flow (the model looks up the saved addresses, `selectCheckoutAddress` + `confirmCheckoutDetails`, or captures a new address). A button from a cart that changed since the question is stale: the current cart is shown again with fresh buttons and nothing is recorded. A typed answer (`a domicilio porfa`, `prefiero recogerlo`) goes to the model as before. A customer who already said how they want it (`quiero comprar para recoger en tienda`, `envíamelo a mi casa`, `quiero comprar croquetas`) is not a bare request and skips the question. Without pickup (no shipping capability), with an empty cart, or with a choice already stored, the flow is unchanged.

The pickup order summary does not show the store name, address and hours yet (retest S6, N16, deferred): they come only from the backend's checkout response after the sale is created, and the bot needs a backend read (e.g. `GET /chatbot-api/pickup-location`) before it can print them in the summary. The order-created reply keeps showing them.

Choosing pickup dismisses a delivery-data summary still waiting for `SÍ` (retest 2026-11-18 S2, N17: «Confirma tus datos de entrega…» was pending when the customer wrote «prefiero recogerlo en tienda»). The pickup order summary is then the current question: the first tap on ✅ Confirmar pedido (or a typed `SÍ`) creates the order, and pickup never replies «datos de entrega quedaron confirmados». A later tap on the old ✅ Sí, son correctos button is a stale button (the current order summary is shown again; nothing is confirmed). As a second guard, while both summaries are pending, a `SÍ` / confirm tap goes to the order summary when it was presented after the delivery-data summary; only the delivery summary's own button answers it.

A pickup order sends `sale.shipping = {mode: "pickup"}` with `expectedTotalCents` = products only, and the summary says “Recoge en tienda (sin costo de envío)”, shows `Total a pagar` (= products) and lists the customer data as “Datos del cliente” instead of “Entrega a”. A pickup order needs **no delivery data**: no address and no delivery confirmation. The summary only needs the customer identity, read by a fresh sender-bound `GET /customers/checkout-context`: a unique registered customer is sent as `customer: {mode: "existing", customerId}`; with no registered customer, the name from the local checkout draft (the model saves it with `updateCheckoutDetails`, `firstName`/`lastName` only) is sent as `customer: {mode: "createIfAbsent", firstName, lastName?}` with the top-level `phoneCountryCode`/`phone`. The checkout never carries `deliveryAddress` for pickup. Without a name the bot asks only for the name; an ambiguous phone gets the contact-the-store reply; a failed lookup asks to retry.

After a pickup order is created, the order-created message adds the backend `pickupLocation`: “Recójalo en {name}: {address.formatted}.” and, when hours are configured, “Horario: {hours.summary}”. A null address prints only “Recójalo en {name}.”; null hours or a missing `pickupLocation` omit those parts (nothing is invented). The same applies to an order recovered through `GET /checkouts/status`, which returns the cached checkout body.

When the checkout `pickupLocation` has coordinates (`location: {latitude, longitude}`, see [branch location](contracts/branch-location.md)), the order-created reply also carries the store pin: a WhatsApp location message sent right after the text (and its payment buttons), labelled with the branch name and address. A missing or null `location` sends no pin and leaves the text byte-identical. A failed or timed-out pin send is only logged (the pin goes after the inbound is marked seen, so the text is never repeated). The customer can ask where the store is or its hours at any time, a checkout step pending or not: the `getStoreInfo` tool appends the same store block and pin from `GET /chatbot-api/branch` to the turn's reply. While delivery or pickup is being chosen, «paso a recoger» / «lo recojo» still choose pickup (`chooseStorePickup`, the prompt says so), byte-identical to before (see [branch location](contracts/branch-location.md)).

A `savedCorrected` draft quotes the corrected ZIP and other location fields,
never its stale base snapshot. Its quote destination is a location fingerprint
(`kind: 'new'`), just like a confirmed new address. Changes require delivery
reconfirmation and, when location fields change, a new quote.
Orders with corrections go through the atomic checkout; the original
saved id/version is still revalidated before quoting and ordering.

Shipping shares the one-presentation-per-SDK-run slot with delivery confirmation and order summaries: the first attempt wins, including a refusal. Reply priority remains EXPIRATION > RESTOCK > checkout/order/shipping presentation (after any cart acknowledgement) > cart reply > model text. An unsent summary remains unarmed.

## Quote validity

- The backend computes the credit ($120 MXN per unit whose discounted price is above $500; credits sum) and `customerChargeCents = max(0, cost − credit)`. The chatbot never recomputes it.
- A delivery order needs a stored quote with zone `FREE`, `SURCHARGE` or `CARRIER_ONLY`, a non-null `quoteId`, `expiresAt` still in the future, and cart and destination pins matching the current cart (including prices, since the credit depends on them) and confirmed address. Otherwise the customer is asked to quote shipping again.
- The checkout sends `sale.shipping = {quoteId}` and `expectedTotalCents = products + customerChargeCents`; the quote id and charge are part of the order fingerprint, so a requote spends consent and re-presents the summary.
- Checkout rejections (S6) create nothing and rotate the key on a first attempt. `SHIPPING_QUOTE_EXPIRED`, `SHIPPING_QUOTE_MISMATCH` (when `mismatches[]` has only `LINES`/`DESTINATION`) and `SHIPPING_QUOTE_ALREADY_USED` trigger one automatic re-quote and present the updated summary for a fresh `SÍ` (if the re-quote is not deliverable, the customer is asked to quote shipping again). `SHIPPING_QUOTE_NOT_FOUND`, `PACKAGING_DATA_MISSING` and a 4xx `SHIPPING_QUOTE_UNAVAILABLE` get their own replies; a 5xx stays an uncertain outcome that keeps the key. `SHIPPING_QUOTE_ALREADY_USED` (no `saleId`) first reads `GET /checkouts/status` with the stored key: if it shows a sale, that is our own order and it is completed like a normal success; otherwise the re-quote runs. `SHIPPING_QUOTE_MISMATCH` with `CUSTOMER` in `mismatches[]` clears the saved-address selection and asks the customer whether to review their delivery data (no typed command) instead of re-quoting. A 400 `INVALID_CHECKOUT_REQUEST` is logged and answered with the generic “No se pudo crear el pedido…” reply.
- A delivery order without a current quote or pickup choice gets: “Antes del resumen necesito saber cómo recibirá su pedido: dígame «cotizar envío» … o «recoger en tienda» …”.

## Zone validation (S5, S8)

When a quote comes back `zoneStatus: PENDING`, the customer gets the PENDING reply above and the bot registers them for the backend DELIVERY_ZONE decision (contract: `docs/contracts/delivery-zone-bot-cycle.md`). A staff user validates or denies the ZIP in the backend; the bot learns the outcome and tells the customer.

**Flow**

1. **Intake.** `MinimalShippingService` calls the zone intake with the same destination it quoted: the saved address fields, or the confirmed new/corrected fields (`municipality` falls back to `city`). The request is `POST /chatbot-api/human-decisions` with `type: "DELIVERY_ZONE"`, `X-Idempotency-Key` = `sourceRequestId`, the sender phone, `conversationRef = "wa:" + sender`, and `lastCustomerMessageAt` (provider time of the latest verified inbound, or now).
   - One open requester per sender + ZIP. A repeated PENDING quote for that ZIP reuses the open requester and re-sends the stored body byte for byte, so the backend replays it instead of creating a new requester.
   - An intake failure never changes the customer reply. A transient failure (network, 5xx, 429) is retried by the poller with the same `sourceRequestId`. A 400/404/409/422 closes the requester as `FAILED`.
   - If the ZIP already has an active zone, the backend resolves the intake at once (`EXISTING_ZONE`). The bot stores it as resolved and the poller delivers it on its next tick, like any poll result.
2. **Poll.** The poller runs on boot and every 60 s (`DeliveryZonePoller` option `intervalMs`). Each tick reads a batch of up to 20 due requesters from the database and calls `GET /chatbot-api/human-decisions/:id` with the requester id. A requester is polled at most once per minute during its first hour, then every 5 minutes. There is no time horizon: a validation can stay pending for days.
3. **Notify.** On `RESOLVED` the bot sends the notice:
   - **Inside the customer's 24 h WhatsApp window** (latest verified inbound less than 24 h old), it sends a text:
     - `FREE` or `SURCHARGE`, when the checkout can resume (see below): “¡Listo! Ya tenemos entrega a su código postal {CP}: {frase de envío}.” followed by the order summary with the ✅ Confirmar pedido / ✏️ Cambiar algo buttons. The shipping sentence comes from a fresh backend quote: “el envío no tiene costo” or “el envío cuesta $X MXN” (what the customer pays after the credit), plus “y llega en aproximadamente N días hábiles” (or “…depende de la reposición de existencias”) when the quote has an ETA. Styled tú/usted like the other notices.
     - `FREE` or `SURCHARGE` when the checkout cannot resume, and always for `CARRIER_ONLY`: “¡Listo! Ya tenemos entrega a su código postal {CP}. Pídame de nuevo el envío y le muestro el costo actualizado.” The surcharge is not quoted here, because the backend quote applies the product credit; only a quote shows what the customer pays.
     - `DENIED`: “Revisamos su código postal {CP} y por ahora no tenemos entrega ahí. Puede recoger su pedido en tienda sin costo de envío.”
   - **Outside that window, or with no inbound evidence,** it sends the utility template `zona_entrega_revisada` (`es_MX`) with one body parameter, the ZIP. The checkout is never resumed there.
   - A stored PENDING-zone quote for that sender is then removed (a no-op after a resume, which already replaced it), so the next shipping request re-quotes.

   **Checkout resume (N4).** For `FREE` / `SURCHARGE` inside the window, after the `SEND_STARTED` marker and before the text, the notifier asks the checkout resume capability (`MinimalZoneResumeService`, registered by the LLM agent module in `DeliveryZoneResumeRegistry`) to prepare it. It resumes only when all of this still holds, read from the stored state:
   - the cart is non-empty and has no unresolved order attempt;
   - the cart still holds the PENDING quote that registered the zone request, pinned to the same products, variants and quantities and to the same confirmed destination;
   - the confirmed delivery data still have that ZIP.

   It then re-quotes through `MinimalShippingService` (one cart CAS; the answer must be a deliverable `FREE` / `SURCHARGE`) and prepares the order summary through `MinimalOrderService`, with the same pending-summary gate as a summary sent in a turn: the pending summary is **armed only after Meta accepts the summary message**, so a later «SÍ» or a tap on ✅ Confirmar pedido creates the order. Any failed precondition (cart empty or changed, ZIP changed, no confirmed delivery data, store pickup chosen, quote failed or not deliverable, cart write lost, no capability) sends the plain notice with no summary. After the notice the summary is sent as buttons (plain text if buttons fail or are unsupported); if the conversation turned HUMAN in between, or the summary cannot be sent, it is dropped without arming and the notice outcome stands. The two messages belong to the same requester row, so a redelivered row sends neither again.

4. **ACK.** `POST /chatbot-api/human-decisions/:id/application-outcome`, with the same body as the RESTOCK ACK (the same client call):
   - `PROVIDER_ACCEPTED` when Meta accepted the text or template before `applyBefore` (`resolvedAt + 24 h`).
   - `DELIVERY_UNKNOWN` when the send failed (for example, the template is not approved yet) or the bot crashed mid-send.
   - Acceptance after `applyBefore` is recorded locally as `PROVIDER_ACCEPTED_LATE` with no ACK, because the backend rejects ACKs outside the window.
   - A transient ACK failure is retried on the next tick with the same `attemptId` and evidence. A 4xx closes the requester locally.

**Durability.** Each requester is a row in `delivery_zone_requesters` (migration `3200000000000_delivery_zone_requesters.js`, required by preflight). The row holds the stored intake body, the requester id, the status, the last poll time, the resolution, and the delivery and ACK evidence. Status moves `INTAKE_PENDING → PENDING → RESOLVED → SEND_STARTED → NOTIFIED → CLOSED`, and every step is a status compare-and-set. `SEND_STARTED` is written before the provider call, so a restart never sends twice: a row found in `SEND_STARTED` is recorded as `DELIVERY_UNKNOWN`. A restart resumes from the table.

**Template dependency.** The owner must create the utility template `zona_entrega_revisada` (`es_MX`, body “Hola, ya revisamos la entrega a su código postal {{1}}. Responda a este mensaje para continuar con su pedido.”) and Meta must approve it. Until then, late notices fail and are recorded once as `DELIVERY_UNKNOWN`. In-window texts are unaffected.

## Shipping charge review (phase 2)

When a quote comes back as the review variant, the bot registers a `SHIPPING_CHARGE` review for the staff, polls the decision, tells the customer the outcome and resumes the checkout. It mirrors the [zone validation](#zone-validation-s5-s8) cycle. Contract (verbatim backend snapshots): [docs/contracts/shipping-charge-review/](contracts/shipping-charge-review/) — `fields-s7.md` (§7.0 intake through the inbox wrapper, §7.2 decision, §7.3 ACK, §7.4 inbox and feed), `contract-requests.md`, `contract-feed.md`. Code: `src/shipping-charge-reviews/`.

**Flow**

1. **Intake.** `MinimalShippingService` calls the intake with the cart lines, the destination it quoted (`{shippingAddressId}` or the four place fields) and the merchandise total. The request is `POST /chatbot-api/requests` with `subtype: "SHIPPING_CHARGE"`, `detail` = the full §7.1 body (its own `sourceRequestId` = the envelope's = `X-Idempotency-Key`, `type: "SHIPPING_CHARGE"`), the customer, `conversationRef = "wa:" + sender`, `lastCustomerMessageAt` and a staff `summary` («2 productos · CP 06700, Roma Norte»: units, ZIP and neighborhood only). One review per sender + pins (items, destination, expected total); a repeated review answer reuses the open requester, and the backend answers `MERGED` for another key with the same pins. The requester row is stored only after the backend answered with a review to poll (`legacy.id`).
   - Registered or merged: “El costo de envío de su pedido lo revisa nuestro equipo. Le escribo por aquí en cuanto esté listo.” (tú: “…de tu pedido… Te escribo por aquí…”). No amount, carrier, reason code or promised time.
   - Any error (including `SHIPPING_CHARGE_REVIEW_NOT_REQUIRED`, `EXPECTED_TOTAL_MISMATCH`, `CUSTOMER_OPEN_LIMIT`, rate limits): the phase-1 reply (a person or store pickup). Registration never blocks the reply.
2. **Poll.** `ShippingChargeReviewPoller` runs on boot and every 60 s, reads a batch of up to 20 due requesters from the database and calls `GET /chatbot-api/human-decisions/:id` with the review id (`SHIPPING_CHARGE_DECISIONS_CLIENT`). Same cadence as DELIVERY_ZONE: at most once per minute during the first hour, then every 5 minutes, no horizon. `PENDING` (or a failed poll) keeps waiting.
3. **Notify.** On `RESOLVED`:
   - **Inside the customer's 24 h WhatsApp window**, a text:
     - `APPROVED`, before `applyBefore`, when the checkout can resume (see below): “¡Listo! Nuestro equipo revisó el costo de envío de su pedido.” followed by the order summary with the ✅ Confirmar pedido / ✏️ Cambiar algo buttons.
     - `APPROVED` when the checkout cannot resume (or `applyBefore` already passed): “¡Listo! Nuestro equipo revisó el costo de envío de su pedido. Pídame de nuevo el envío y le muestro el costo.”
     - `REJECTED`: “Nuestro equipo revisó su pedido y no podemos enviarlo con ese costo. Si quiere, puede recogerlo en tienda sin costo de envío, o dígame «hablar con una persona» y el equipo le ayuda.”
     - tú customers get the tú form: “…de tu pedido.”, “…Pídeme de nuevo el envío y te muestro el costo.”, “Nuestro equipo revisó tu pedido… Si quieres, puedes recogerlo… o dime «hablar con una persona» y el equipo te ayuda.”
   - **Outside that window, or with no inbound evidence,** the utility template `envio_revisado` (`es_MX`, no parameters). The checkout is never resumed there.
   - Nothing is sent while the conversation is HUMAN (the row stays `RESOLVED` and is retried).

   **Checkout resume.** For `APPROVED` inside the window, after the `SEND_STARTED` marker and before the text, the notifier asks `MinimalShippingReviewResumeService` (registered by the LLM agent module in `ShippingChargeReviewResumeRegistry`). It resumes only when, read from the stored state:
   - the sender is the review's customer (same phone);
   - the cart is non-empty, has no unresolved order attempt, and has no store-pickup choice or deliverable quote made since the review;
   - the cart lines (products, variants, quantities and prices) and the merchandise total equal the review pins;
   - the confirmed delivery data still give the pinned destination (saved address id/version or the confirmed new-address fingerprint).

   It then stores the approved quote from the resolution (`quoteId`, amounts, option, ETA, `support: null`) in `minimalCart.shipping` like a normal quote, under one cart CAS, with no backend call. If the approved quote's `expiresAt` already passed, it re-quotes once with the same pins through the quote route; only a deliverable, non-review, unexpired answer is stored. The order summary is prepared through `MinimalOrderService` with the same pending-summary gate as the zone resume: **armed only after Meta accepts the summary message**, so a later «SÍ» or a tap on ✅ Confirmar pedido creates the order with that quote. The summary goes as buttons (plain text if buttons fail or are unsupported); if the conversation turned HUMAN in between, or the summary cannot be sent, it is dropped without arming.

   A changed cart (lines, prices, total, destination, customer, or a pickup/deliverable choice since the review) is **stale**; any other miss (order in flight, re-quote not deliverable or failed, cart write lost, no capability) is **unavailable**. Both send the “Pídame de nuevo el envío…” notice.

4. **ACK.** `POST /chatbot-api/human-decisions/:id/application-outcome`, identical to DELIVERY_ZONE (`expectedResolutionVersion: 2`, `attemptId`):
   - `PROVIDER_ACCEPTED` when Meta accepted the text or template before `applyBefore`.
   - `STALE` (no send evidence) when the approval notice was accepted but the cart was stale (§7.3: “STALE covers a changed cart that could not resume”). The planned STALE is stored on the row (`ack_outcome = 'STALE'` with `acked_at` null while `NOTIFIED`) so a retry sends the same body.
   - `DELIVERY_UNKNOWN` when the send failed (for example, the template is not approved yet) or the bot crashed mid-send.
   - Acceptance after `applyBefore` is recorded locally as `PROVIDER_ACCEPTED_LATE` with no ACK.
   - A transient ACK failure is retried on the next tick with the same `attemptId` and body; a 4xx closes the requester locally.

**Feed.** The staff resolution also writes a `request.answered` `DECISION` item with `subtype: "SHIPPING_CHARGE"` (`APPROVE_SHIPPING_CHARGE` with `customerChargeCents` / `REJECT_SHIPPING_CHARGE`). The parser knows these actions; the delivery closes the item `STALE` as `LEGACY_PATH_DELIVERS` without a warning and sends nothing: the poller above (reading §7.2) is the only path that messages the customer.

**Durability.** Each requester is a row in `shipping_charge_review_requesters` (migration `6000000000000_shipping_charge_review_requesters.js`, required by preflight). Status moves `PENDING → RESOLVED → SEND_STARTED → NOTIFIED → CLOSED`, every step a status compare-and-set: two workers never both send, and a row found in `SEND_STARTED` after a restart is recorded `DELIVERY_UNKNOWN`, never resent. A restart resumes from the table.

**Template dependency (runbook).** The owner must create the utility template `envio_revisado` in Meta (`es_MX`, category utility, no variables) with this body and Meta must approve it:

> Hola, nuestro equipo ya revisó el costo de envío de su pedido. Escríbanos por aquí y le mostramos cómo continuar.

Until then, late notices fail and are recorded once as `DELIVERY_UNKNOWN`. In-window texts are unaffected. The name and language are fixed in code (`SHIPPING_CHARGE_REVIEW_TEMPLATE`), like `zona_entrega_revisada`; no environment variable is needed.

## Not ready for production

- **Zone template:** late zone notices need the `zona_entrega_revisada` template approved by Meta (see Zone validation).
- **Shipping charge template:** late shipping-charge review notices need the `envio_revisado` template approved by Meta (see [Shipping charge review](#shipping-charge-review-phase-2)).
- **Zone backend:** the DELIVERY_ZONE routes live on backend branch `feat/shipping-zones`, not yet in `main`.
- Cart CAS and WhatsApp delivery are not one transaction; partial failures may require reconciliation.

No live backend/WhatsApp calls are needed for validation:

```sh
pnpm test --runTestsByPath src/llm-agent/application/minimal-shipping.sdk.spec.ts
```
