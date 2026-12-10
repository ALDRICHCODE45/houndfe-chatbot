# Design exploration: card payment link and cash on delivery
Status: exploration only (natural-language.md S23 / T20). No code. Prepared 2026-12-10 from repository evidence and web research (provider facts checked 2026-12-09; verify before contracting).

Owner request (verbatim): «Exploremos todas excepto oxxo y tiendas de conveniencia, cuando digo explorar me refiero a explorar como se implemntaria, cual seria el diseno de la feature, como se haria, que hay que contemplar, etc..»

Not confirmed: Skydropx Mexico COD details (page 403), whether IVA is on top of each fee unless stated, 3-D Secure for providers other than Openpay (inferred from hosted checkouts), EVO details beyond docs/payment-links-backlog.md (2026-11-05).

## Today
- Methods: transfer (receipt photo → human review) and pay in store for pickup orders (`src/llm-agent/domain/payment-methods.ts:29-44`, `MinimalPaymentService`). A new method = one entry + its handler; button ids `pay:<id>:<saleId>`.
- Pattern to copy: pay in store = `PATCH /chatbot-api/sales/:id/payment-intent` + feed items (`sale.pickup_*`) ACKed by the bot, Utility templates outside the 24 h window, `sale.payment_reminder`.
- Zones: FREE/SURCHARGE = own delivery; CARRIER_ONLY = carrier (`docs/minimal-shipping.md:36`) → natural COD eligibility rule.
- Backend has CARD_CREDIT/CARD_DEBIT methods but no provider.

## 1. Card payment link

### Providers (Mexico)
| Provider | Card fee | Money available | API / confirmation | Notes |
|---|---|---|---|---|
| Mercado Pago (Checkout Pro / Link) | 3.49% + $4 immediate; 3.19% + $4 at 14 d; 2.95% + $4 at 30 d — https://vendedores.mercadopago.com.mx/pasarela-de-pagos-b | Chosen delay | `POST /checkout/preferences` (external_reference, notification_url, expiration) — https://www.mercadopago.com.mx/developers/es/reference/online-payments/checkout-pro-preferences/create-preference/post ; signed webhook `x-signature` | Seller protection for physical goods, MSI, known brand |
| Stripe MX | 3.6% + MXN 3 — https://stripe.com/mx/pricing | First payout 7–14 d — https://docs.stripe.com/payouts | Checkout Session `expires_at` 30 min–24 h — https://docs.stripe.com/api/checkout/sessions/create | Best DX, most expensive |
| Conekta | 3.4% + $3 + IVA (API); promo 2.9% with Checkout/Link for accounts approved 2026-11-24..2027-01-15 — https://www.conekta.com/pricing | Next business day (promo) | `POST /checkouts` — https://developers.conekta.com/docs/generar-link-de-pago-v%C3%ADa-api | Intl chargeback $7.50 USD + IVA |
| Clip | Link 2.99% + $1 + IVA — https://www.clip.mx/soluciones/pagos-con-link ; remote 3.6% + IVA | Not verified | `POST /v2/checkout` with webhook_url — https://developer.clip.mx/llms.txt | Fits if a Clip terminal is already used |
| Openpay (BBVA) | 2.25% («oferta») — https://www.bbva.mx/empresas/landings/pago-electronico-.html | Not verified | API + webhooks | Needs persona moral / PFAE with a BBVA account; 3DS stated |
| EVO (R16) | Not verified | — | `INITIATE_CHECKOUT` PAYMENT_LINK; webhooks not guaranteed → poll | E-commerce annex; no Node SDK |

All: RFC, owner ID, CLABE in the business's name, KYC. 2026 platform withholdings apply to intermediated marketplace sales; MP says payment-tool use does not automatically trigger them (https://www.mercadopago.com.mx/blog/nuevas-retenciones-ventas-en-plataformas) — confirm with an accountant.

Recommendation: Mercado Pago (easy integration, trust, MSI, protection, immediate funds). Openpay if HoundFe banks with BBVA (lowest fee). Provider behind a backend `PaymentLinkProvider` port.

### Customer flow (WhatsApp)
1. After the order: [Transferencia] [Tarjeta] (+ [Pagar en tienda] for pickup; >3 methods → list).
2. [Tarjeta] → CTA URL interactive message (https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-cta-url-messages/): «Pedido *A-…* · Total $X. Pague con tarjeta aquí (vence {hora CDMX}):» [Pagar con tarjeta]; «nunca le pediremos datos de su tarjeta por chat».
3. Webhook confirmed → «✅ Recibimos su pago de $X del pedido *A-…*.» → normal paid flow.
4. Expired/failed → «El enlace venció/no se completó. ¿Le genero uno nuevo o prefiere transferencia?» [Nuevo enlace] [Transferencia]; ~3 links per sale.
5. «Ya pagué» → read status from the backend, never trust a screenshot.
6. Outside 24 h → Utility template with a URL button (e.g. `pago_pendiente_tarjeta`).

### Architecture (backend owns links and payments)
- `POST /chatbot-api/sales/:saleId/payment-links` (sales:write, X-Idempotency-Key) → `{linkId, url, amountCents, expiresAt, status, provider}`; returns the active link if one exists; amount = backend `debtCents`. Errors: 409 SALE_ALREADY_PAID, 409 RECEIPT_IN_REVIEW, 409 LINK_LIMIT, 422 SALE_NOT_PAYABLE. Optional `GET …/payment-links/current`.
- Provider webhook → backend verifies signature → re-fetches the payment → dedupes by provider payment id → `SalePayment` CARD (same domain path as receipts) → outbox `sale.payment_confirmed {saleId, folio, amountCents, method, paidCents, debtCents, conversationRef}` → feed → bot notice + ACK. Reconciliation cron for PENDING links. Also `sale.payment_link_expired`, `sale.payment_refunded`.
- Table `PaymentLink` (saleId, provider, providerRef, externalReference, amountCents, status, expiresAt).

### To consider
- Link expiry ≤ min(paymentDueAt, stock hold). Late payment after expiry/cancel → auto-refund or staff review, never silently revive the sale. Cancel active links on expiry/cancel.
- Partial payments: link = current debt; receipt in review blocks new links; no customer-chosen amounts.
- Refunds (ties to S23 cancel of paid not-shipped orders): provider refund API from the POS with permission; full refunds v1; chargeback webhook alerts staff.
- POS reconciliation: daily card payments view (gross, fee, net, payout date) + settlement import.
- Security/PCI: hosted page only (≈ SAQ-A); no card data in chat/LLM; secrets only in the backend.
- Cost: 3–4% per order (≈ $20 on $459 with MP immediate); Utility templates paid outside the window.

## 2. Cash on delivery (COD)
- Carriers: some collect cash (99minutos Cash99, payout < 7 business days, 2 attempts — https://www.99minutos.com/faqs/que-es-el-cobro-contra-entrega-y-como-funciona/ ; Skydropx MX COD page https://www.skydropx.com/pago-contra-entrega/ not fetched). Recommendation: v1 only on HoundFe's own routes (FREE/SURCHARGE zones); carrier COD later.
- Eligibility: delivery order, own-route zone, total ≤ cap (e.g. $2,000), customer not blocked (optionally trusted/repeat only).
- Bot: «Efectivo al recibir» only when eligible; «¿Con cuánto va a pagar, para llevarle cambio?» [Exacto] [$500] [$1,000]; carrier zone → explain transfer/card.
- Backend: `PATCH /chatbot-api/sales/:id/payment-intent {"method":"CASH_ON_DELIVERY","cashTenderedCents"}`; sale stays CREDIT with COD intent, delivery date set; feed `sale.cod_scheduled`, `sale.delivered_paid`, `sale.delivery_failed`.
- POS: route sheet per driver (amount to collect, change), "deliver + collect" action (today delivery PATCH needs PAID), end-of-day cash settlement with supervisor on differences.
- Fraud/no-shows: day-before confirmation; no answer → not loaded; 1–2 no-shows → COD blocked; deposit for big orders; limit driver cash.

## Owner decisions
1. Provider (MP / Openpay-BBVA / Clip / EVO).
2. Who pays the fee (absorb / surcharge / minimum ticket); MSI.
3. Link lifetime and regeneration cap.
4. Late payment after cancel: auto-refund or staff review.
5. Refund permissions and chargeback process.
6. COD: zones, max amount, which customers, driver change, no-show policy, route days and cutoff.
7. Carrier COD later or never.
8. Legal entity and CFDI for card payments.
9. Card for pickup orders too (recommended yes).

## Phased plan
- P0: decisions, provider account + KYC + sandbox, backend webhook domain.
- P1 MVP card link (MP): backend L (port/adapter, PaymentLink, endpoint, webhook + re-fetch, dedupe, payment, outbox, reconciliation, link cancel); bot M (card method, cardLink, CTA URL sender, feed handlers, «ya pagué», simulator scenarios); POS S–M (card payments + link status on the sale).
- P2: refunds (backend M, POS M), templates and refund notice (bot S).
- P3: COD own routes (backend M–L, POS L, bot M).
- P4: carrier COD, second provider.
