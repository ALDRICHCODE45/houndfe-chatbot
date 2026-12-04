<!-- Verbatim snapshot from houndfe-backend main bd4a47cb (relayed 2026-12-03). Do not edit; the backend doc is authoritative. -->

`conversationRef` is the request's (`null` when the request has none, e.g. a stock request created without one). `legacyId` is the id the bot already tracks from the create answer (`legacy.id`: the human decision, the zone requester, the shipping-charge review or the receipt).

**The bot composes the message; `text` is only a fallback.** Owner decision: the bot writes the wording with each customer's tú/usted register, **from the structured fields** of the payload. The backend `text`/`prefix` are an **usted fallback** for a bot that cannot compose (written in usted throughout, with the one exception noted below). `prefix` is `"Le comparto la respuesta del equipo:"` only when `text` is what staff wrote for the customer, else `null`.

Structured fields (always present unless marked): `kind`, `subtype`, `action`, `legacyId`, and per subtype:

| `subtype`          | `action`                                                           | Fields                                                                                                                     |
| ------------------ | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `RESTOCK`          | `PROVIDE_RESTOCK_ESTIMATE` / `REPORT_RESTOCK_ESTIMATE_UNAVAILABLE` | `productName`; `restockDays` only for the first                                                                            |
| `EXPIRATION`       | `PROVIDE_EXPIRATION_TEXT` / `REPORT_EXPIRATION_UNAVAILABLE`        | `productName`; `expirationText` and `staffText` (the same staff-written string) only for the first                         |
| `DELIVERY_ZONE`    | `APPROVE_DELIVERY_ZONE` / `REJECT_DELIVERY_ZONE`                   | `zipCode`, `zoneType` (`FREE`, `SURCHARGE`, `CARRIER_ONLY`, `DENIED`); `surchargeCents` and `etaDays` only when they apply |
| `TRANSFER_RECEIPT` | `CONFIRM_RECEIPT` / `REJECT_RECEIPT`                               | a rejection carries `customerReason`, `reasonSource` and, only for `STAFF`, `staffText`                                    |
| `SHIPPING_CHARGE`  | `APPROVE_SHIPPING_CHARGE` / `REJECT_SHIPPING_CHARGE`               | `customerChargeCents` (integer ≥ 0, `0` = free) only on an approval; the approved quote is read from `GET /chatbot-api/human-decisions/:legacyId` (T5b) |

```json
{ "kind": "DECISION", "subtype": "RESTOCK", "action": "REPORT_RESTOCK_ESTIMATE_UNAVAILABLE", "legacyId": "…", "text": "Por ahora no tenemos una fecha estimada de reposición para «Croquetas 20 kg».", "prefix": null, "productName": "Croquetas 20 kg" }
{ "kind": "DECISION", "subtype": "EXPIRATION", "action": "PROVIDE_EXPIRATION_TEXT", "legacyId": "…", "text": "Caduca en marzo 2027", "prefix": "Le comparto la respuesta del equipo:", "productName": "Leche", "expirationText": "Caduca en marzo 2027", "staffText": "Caduca en marzo 2027" }
{ "kind": "DECISION", "subtype": "DELIVERY_ZONE", "action": "APPROVE_DELIVERY_ZONE", "legacyId": "…", "text": "Sí entregamos en su código postal (64000) con un cargo de envío de $1,250.00 MXN. Tiempo estimado: 3 días.", "prefix": null, "zipCode": "64000", "zoneType": "SURCHARGE", "surchargeCents": 125000, "etaDays": 3 }
{ "kind": "DECISION", "subtype": "SHIPPING_CHARGE", "action": "APPROVE_SHIPPING_CHARGE", "legacyId": "…", "text": "Revisamos el envío de su pedido: el cargo de envío es de $90.00 MXN.", "prefix": null, "customerChargeCents": 9000 }
{ "kind": "DECISION", "subtype": "TRANSFER_RECEIPT", "action": "REJECT_RECEIPT", "legacyId": "…", "text": "El monto no coincide, envíenos otro comprobante.", "prefix": "Le comparto la respuesta del equipo:", "customerReason": "El monto no coincide, envíenos otro comprobante.", "reasonSource": "STAFF", "staffText": "El monto no coincide, envíenos otro comprobante." }
```

- **`reasonSource` (receipt rejection).** `STAFF`: a person typed the reason for the customer; relay `staffText` as written (the fallback `prefix` marks it as the team's). `DEFAULT`: staff rejected without a customer reason, and the old route stored its default text; that is **not** staff wording, so there is no `staffText` and `prefix` is `null`: compose your own "we could not validate your receipt, please send it again" in the customer's register. A staff reason that happens to equal the default text is reported as `DEFAULT`.
- **Fallback texts** (the full list, verbatim; `«…»` is `productName`, `N` the days, `$X` an es-MX amount such as `$1,250.00 MXN`, `Z` the postal code):
  - `RESTOCK` with estimate: `El producto «…» estará disponible en aproximadamente N días.` (`1 día` for one day); without: `Por ahora no tenemos una fecha estimada de reposición para «…».`
  - `EXPIRATION` with text: the staff text itself (with the team prefix); without: `Por ahora no tenemos la fecha de caducidad de «…».`
  - `FREE`: `Sí entregamos en su código postal (Z), sin costo de envío.` · `SURCHARGE`: `Sí entregamos en su código postal (Z) con un cargo de envío de $X.` (with no amount, or an amount of 0: `… con un cargo de envío adicional.`, never `$0.00`) · `CARRIER_ONLY`: `En su código postal (Z) el envío es solo por paquetería.` plus ` El cargo de envío es de $X.` when a surcharge is set · `DENIED`: `Por ahora no entregamos en su código postal (Z).` Every approval ends with ` Tiempo estimado: N días.` when `etaDays` is set.
  - `APPROVE_SHIPPING_CHARGE`: `Revisamos el envío de su pedido: el cargo de envío es de $X.` (charge 0: `Revisamos el envío de su pedido: el envío no tiene costo.`, never `$0.00`) · `REJECT_SHIPPING_CHARGE`: `Revisamos el envío de su pedido y por ahora no podemos ajustar el cargo de envío.`
  - `CONFIRM_RECEIPT`: `Le confirmamos la recepción de su comprobante de pago. ¡Gracias!`
  - `REJECT_RECEIPT` with a staff reason: that reason; by default: `No pudimos validar tu comprobante. Por favor envíanos uno nuevo o contáctanos.` (the old route's own default, kept **verbatim**, so it is in **tú**: the one fallback that is not usted).
- The structured fields are what the old poll returns, so you can map them yourself and ignore `text`. The fallback texts live in one place, `src/chatbot-requests/domain/chatbot-feed.ts`.
- **A zone answer is one item per customer** (R9): resolving one request settles every customer waiting on that postal code, and each gets its own item, with its own `conversationRef` and `deliveryId`.
- A customer who cancelled the request (`POST /requests/:id/cancel`) gets **no** item when staff later resolves the old row (the customer withdrew); drop your pending record, as the cancel section says.
- **`request.cancelled` (§12.14).** `reason` is `DUPLICATE`, `NOT_ACTIONABLE`, `CUSTOMER_UNREACHABLE` or `OTHER`. Forget the pending state of that request. `DUPLICATE`: send nothing, ACK `STALE`. The other reasons: send a short notice (`customerNote`, when present and the 24 h window is open, goes as written with the team prefix instead of the generic notice) and ACK `PROVIDER_ACCEPTED` with the `providerMessageId`; with the window closed send nothing and ACK `STALE`. **Never `DEFERRED_WINDOW_CLOSED` for this type**: it is refused with `422 OUTCOME_NOT_ALLOWED`.

