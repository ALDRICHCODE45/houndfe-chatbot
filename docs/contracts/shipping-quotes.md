# Shipping quotes (backend contract summary)

Relayed by the houndfe-backend agent on 2026-11-05 (branch `feat/shipping-zones`, not in backend `main` yet). The backend is the source of truth; update this file when the backend contract changes.

## POST /chatbot-api/shipping/quotes

Scope: `shipping:quote`.

Request:

```json
{
  "phoneCountryCode": "52",
  "phone": "5512345678",
  "items": [
    { "productId": "<uuid>", "variantId": "<uuid, optional>", "quantity": 1 }
  ],
  "destination": {
    "zipCode": "06700",
    "state": "...",
    "municipality": "...",
    "neighborhood": "..."
  }
}
```

`destination` is either the four loose fields above or `{ "shippingAddressId": "<uuid>" }`.

201 response:

```json
{
  "quoteId": "shq_...",
  "expiresAt": "<ISO>",
  "zoneStatus": "FREE | SURCHARGE | CARRIER_ONLY | DENIED | PENDING",
  "option": { "carrier": "...", "service": "...", "etaDays": 2 },
  "eta": { "days": 2, "reason": null },
  "costCents": 0,
  "creditCents": 0,
  "customerChargeCents": 0,
  "currency": "MXN"
}
```

- FREE and SURCHARGE: `option` is null.
- DENIED and PENDING: `quoteId` and `expiresAt` are null, amounts are 0, nothing is stored.
- PENDING does not open the zone validation: the chatbot opens it with the DELIVERY_ZONE intake (docs/contracts/delivery-zone-bot-cycle.md).
- `eta.reason` is null or `"STOCK_PENDING"`.
- Until the Skydropx adapter exists, a CARRIER_ONLY zone answers 503.

### Shipping support policy fields (phase 1)

Relayed by the backend session (backend `docs/proposals/shipping-support-policy.md` §10, v0.2, unchanged in v1 §11). Every quote answer gains:

```json
{
  "review": { "type": "SHIPPING_CHARGE", "reasonCode": "ORDER_OVER_LIMIT | SUPPORT_OVER_LIMIT" },
  "support": { "policy": "PER_UNIT | FREE_OVER_TOTAL | PERCENT_OF_SHIPPING | FIXED_PER_ORDER", "label": "..." },
  "freeShippingRemainingCents": 25000
}
```

- `review` and `support` come in **every** answer, also PENDING/DENIED, `null` when they do not apply. PENDING/DENIED never carry a non-null `review`.
- `freeShippingRemainingCents` is optional: an integer > 0, only on a deliverable quote with an unmet `FREE_OVER_TOTAL` rule, with `support` null (the usual case: no support applied yet) or `support.policy` `FREE_OVER_TOTAL`; omitted when another policy wins.
- **Review variant**: `zoneStatus` FREE, SURCHARGE or CARRIER_ONLY with `quoteId: null`, `expiresAt: null`, zero amounts, `option: null` (also for CARRIER_ONLY, as in PENDING), a non-null `review` and `support: null`. Nothing is stored by the backend; it cannot back a checkout. Phase 2: the chatbot registers it as a `SHIPPING_CHARGE` review for the staff, polls the decision and resumes the checkout with the approved quote. Contract snapshots: [docs/contracts/shipping-charge-review/](shipping-charge-review/) (`fields-s7.md` §7.0 intake, §7.2 decision, §7.3 ACK, §7.4 feed; `contract-requests.md`; `contract-feed.md`); behaviour: [minimal shipping, shipping charge review](../minimal-shipping.md#shipping-charge-review-phase-2).
- The chatbot parser (`src/chatbot-api/domain/dtos/shipping-quote.dto.ts`) accepts answers **without** these keys exactly as before (absent = null), so it works before and after the backend emits them. Any other unknown key or value still fails closed, as do `freeShippingRemainingCents` outside a deliverable `FREE_OVER_TOTAL` quote, ≤ 0 or fractional, and a review variant with any amount, quote id, option or support.
- **Deploy order (mandatory):** deploy the chatbot that accepts the new fields first, then let the backend emit them. A backend that emits them to an older chatbot makes every quote fail closed (the customer is told the shipping could not be calculated).

Errors (`body.error`):

| Status | Codes                                                                                                             |
| ------ | ----------------------------------------------------------------------------------------------------------------- |
| 400    | validation, `INVALID_SHIPPING_DESTINATION`, `DUPLICATE_CART_LINE`                                                 |
| 404    | `PRODUCT_NOT_FOUND`, `VARIANT_NOT_FOUND`, `SHIPPING_ADDRESS_NOT_FOUND`                                            |
| 409    | `CUSTOMER_PHONE_AMBIGUOUS`, `PRICE_OUT_OF_DATE`                                                                   |
| 422    | `SHIPPING_ADDRESS_INCOMPLETE`, `PACKAGING_DATA_MISSING`, `NO_SHIPPING_BOX_FITS`, `SHIPPING_ORIGIN_NOT_CONFIGURED` |
| 503    | `SHIPPING_QUOTE_UNAVAILABLE`                                                                                      |

## Checkout (in progress on the backend, T7)

`POST /chatbot-api/checkouts` and `/sales` accept `shipping: { "quoteId": "..." } | { "mode": "pickup" }`; the response adds `pickupLocation { name, address, hours }`. The old `chargeCents`/`approvalId` format still works, deprecated.

## Checkout update (2026-11-05, backend local main merge e89cf14)

- `POST /chatbot-api/checkouts` and `/sales` accept `shipping: { "quoteId": "..." } | { "mode": "pickup" }`.
- Errors: 404 `SHIPPING_QUOTE_NOT_FOUND`; 409 `SHIPPING_QUOTE_EXPIRED`; 409 `SHIPPING_QUOTE_MISMATCH` with `"mismatches": ["CUSTOMER" | "LINES" | "DESTINATION"]`; 409 `SHIPPING_QUOTE_ALREADY_USED`.
- With pickup the response has `address: null` and `pickupLocation { name, address { …, formatted } | null, hours { timeZone, days, summary } | null }`.
- The old `{ chargeCents, approvalId }` shape still works, deprecated.
- Credential scopes needed: `shipping:quote` and `sales:read`.
- Without Skydropx credentials in the backend, CARRIER_ONLY answers 503 `SHIPPING_QUOTE_UNAVAILABLE`.
- Exact request/response JSON examples requested from the backend.
