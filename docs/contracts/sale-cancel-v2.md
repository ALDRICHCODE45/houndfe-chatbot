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

## 7. T19b — cancel from the minimal agent (phase 1, backend T1)

Only with `CHATBOT_API_CANCEL_V2=true` (off: no route, no tool, no staff notice, today's behaviour; a stale `sale_cancel:*` tap answers the stale-button text).

| Piece | Where |
| --- | --- |
| Order history parses `cancellable`, `cancelBlockReason` (incl. T2 `CANCEL_PENDING_APPROVAL`), `pendingCancellation` (tolerant: malformed → absent) | `src/chatbot-api/domain/dtos/sales.dto.ts` |
| Deterministic request («cancela mi pedido A-…», «ya no quiero el pedido», «cancela el otro / el de 459»): never a question about cancelling, never backorder wording (BO-, «por reposición», «lo que aparté»); generic wording with an active backorder → the model | `src/llm-agent/domain/sale-cancel-request.ts`, agent `answerSaleCancelRequest` (after the backorder route) |
| Model tool `cancelMyOrder` (offered only with a placed order / non-empty history) + prompt rule with the cancel policy; guards: policy question, «no lo cancelen», BO- folio | agent `actionTools`, `CANCEL_ORDER_RULE` |
| `MinimalSaleCancelService`: resolves the order (folio, T17 `referencedOrder`, only open order, else pick), asks «¿Cancelo su pedido *A-…* ($X)?» (+ «Le reembolsamos $Y.» from `paidCents`) with `sale_cancel:yes:<saleId>:<attempt>` / `sale_cancel:no:<saleId>`; never cancels on the request | `src/llm-agent/application/minimal-sale-cancel.service.ts` |
| Not cancellable (`cancellable:false`; older backend: SHIPPED/DELIVERED) → explanation + askTeam (UNKNOWN_QUESTION with the folio in the summary); open request → «ya está en revisión» | same |
| POST on an explicit yes (typed while live, or the tap even after a restart): `reason CUSTOMER_REQUEST`, phone fields, `X-Idempotency-Key = saleCancelIdempotencyKey(sale, reason, sender, attempt)`; a redelivered tap replays, a new question = new key | same; key in `src/chatbot-api/domain/sale-cancel-idempotency.ts` (legacy tool: attempt = tool call id) |
| 200 → «Listo, cancelé su pedido *A-…*.» (+ «El equipo le reembolsa $Y; le aviso cuando quede.» from `refund.refundPendingCents`); placed sale forgotten (`MinimalPaymentService.forgetPlacedSale`). 202 → in review. 404/409/422 codes → safe copy, logged by code; SHIPPED/SHIPMENT_ACTIVE/refund codes → team | same |
| `sale.canceled_by_staff` → «El equipo canceló su pedido *A-…*.» (+ refund line when `refund.refundPendingCents > 0`), recorded in the agent session; closed window / no conversation / HUMAN → STALE; decision `CANCEL_NOTICE` (no migration) | `src/human-requests/application/sale-cancel-notice.service.ts` |
| `request.cancelled` `cancelledBy: SYSTEM` (`SALE_CANCELED`, receipt auto-rejected): before T19b it failed the parser and **rejected the whole feed page**; now parsed, registry closed, nothing sent, ACK STALE (`REQUEST_CLOSED`) | `human-requests.dto.ts`, delivery service |

The question is process-local (5 min, no gate kind): a restart loses only the typed yes; the tap still works. `sale.cancel_*` are handled since T19e (§9); `refund.settled` since T19f (§10).

## 8. T19c / T19d — when a reply answers the question (L53, L55)

**Guarantee (T19d, B2).** A *typed* reply («sí», «cancélalo», «no», a folio for the pick list) answers «¿Cancelo su pedido *A-…*?» only when ALL hold:

1. the question is still open (5 min, process-local) and no other turn has spent it (T19c below);
2. Meta accepted the question: the dispatcher calls the decision's `onSent(providerMessageIds)` after the send, and the service binds the question to those wamids (text + buttons when the body is long). A question whose send failed, or a stale `onSent` of an older question, binds nothing;
3. the **newest outbound row** for that sender in the conversation transcript (`conversation_messages`, `newestOutboundId` over `listRecent(sender, 20)`) is one of those wamids.

Anything else → the question is spent and the message routes on as if there was no question (e.g. to the backorder confirm route after a «¿Lo confirmamos?» notice). Fail closed: no transcript wired, no `OUT` row in the window, or a read error → never cancels.

Why the transcript: `MetaWhatsappSender.send` records EVERY message Meta accepted to a customer before the send resolves — texts, buttons, lists, images, documents, locations, templates, staff relays — whoever sent it: customer turns, feed notices (backorder, sale cancel, request answers, reminders), `recordAssistantNotice` paths (handoff farewell, staff-cancel notice, payment resume) and dispatcher replies outside the agent (talk-to-human, scheduling, pending marker, audio, receipts, photo). Only sends to the ops phone are not recorded (not a customer chat).

**Taps are unchanged:** [Sí, cancelar] carries `sale + attempt`, so it cancels even after other messages or a restart (re-reading the history when no question is open, T19c).

**Residual gap:** the outbound transcript write is best effort (a failed write only warns). If the row of a message sent AFTER the question fails to be written, the question still looks newest and a typed yes would cancel (the c28fc081 per-turn dismiss and the `recordAssistantNotice` dismiss still apply). If the question's own row fails, the typed yes fails closed. `scripts/eval` calls `onSent()` without ids, so a typed yes never cancels there (no corpus case uses it).

| Fix | Behaviour |
| --- | --- |
| B2 newest outbound (T19d) | As above. Also `recordAssistantNotice` dismisses the question (defence in depth). |
| B1 stale question | The «¿Cancelo su pedido *A-…*?» question lives only until the next turn. Any turn not answered by the sale-cancel flow (another button, an earlier route such as forget-data or cart, the model, a 📍 pin, a failed turn) dismisses it (per-turn flag set by `presentSaleCancelTurn`; a non-cancel tap also dismisses explicitly). A later «sí» never cancels (sim `98-cancel-stale-question`). |
| «¿cancelar?» | A bare cancel verb counts as yes only without `?` / `¿`. |
| Unknown folio | A named sale folio that is not in the customer's history → «No encuentro ese pedido a su nombre. ¿Me dice el folio?» (never «the only open order»). |
| Replay by others | A `200` with `canceledVia` `POS` or `SYSTEM` → «Su pedido *A-…* ya está cancelado.» (never «Listo, cancelé…»); the placed sale is still forgotten. |
| `CASHIER_NOT_FOUND` | Contract §4.9 («omitir el campo»): the same attempt (same key) is retried once without `cashierUserId` (backend uses the sale's cashier); logged by code. `cashierUserId` is optional in `CancelSaleInput` for v2 only; with the flag off the client refuses to send without it (`CANCEL_CASHIER_REQUIRED`, no HTTP). |
| Stale yes tap | A [Sí, cancelar] tap with no live question for that sale re-reads the history first: not cancellable / in review / cancelled → the explanation (team when blocked), no POST. Gone from the history (already cancelled) or unreadable history → the POST (it replays). |

## 9. T19e — approval flow, feed notices, deductions, withdraw (backend T2, L57)

Only with `CHATBOT_API_CANCEL_V2=true` (off: no withdraw route/tool, no decision notices — the three `sale.cancel_*` items are typed but ACKed STALE `UNKNOWN_TYPE` without a handler, as before). The T19c/T19d guarantees are unchanged (a turn not answered by the flow dismisses the question; a typed answer needs the question to be the last outbound).

| Piece | Behaviour | Where |
| --- | --- | --- |
| Question | «¿Cancelo su pedido *A-…* ($X)? Le reembolsamos **hasta** $Y.» — the history has no deduction data and `refundPreview` only exists in the 202, so the expected net is unknown before the POST (never overstated) | `saleCancelQuestion` |
| `202 PENDING_APPROVAL` | «Su solicitud de cancelación del pedido *A-…* quedó en revisión con el equipo (folio S-…); le aviso por aquí.» + «Si la aprueban, le reembolsamos $net» when `refundPreview.expectedNetCents > 0` (+ «(se descuenta el envío, $99.00)» / «(se descuenta el 10%, $89.80)» from `expectedDeductions`). Placed sale kept | `saleCancelPendingReply`, service `cancel` |
| `200 CANCELED` with deductions | «El equipo le reembolsa $net (se descontó el envío, $99.00); le aviso cuando quede.» (`refund.deductions`, `refundPendingCents`) | `saleRefundLine` |
| In review (history `pendingCancellation` or `cancelBlockReason: CANCEL_PENDING_APPROVAL`) | a new cancel request → «… ya está en revisión con el equipo; le aviso por aquí.» (no question, no POST); status answers add «Su solicitud de cancelación de este pedido está en revisión con el equipo; le aviso por aquí.» (detail) / «; cancelación en revisión» (bullet); the model snapshot says «cancelación solicitada, en revisión con el equipo (solicitud S-…)» and the cancel rule says not to ask again | `customer-state.ts`, `CANCEL_ORDER_RULE` |
| Withdraw | «ya no quiero cancelarlo», «déjalo así», «mejor no lo cancelen», «retira mi solicitud de cancelación», «siempre sí lo quiero» (deterministic, only while something is in review; nothing in review → routes on) or the model tool `withdrawMyCancelRequest` (offered only while the snapshot shows a request in review; refused on a clear cancel request) → `POST /chatbot-api/requests/:requestId/cancel` `{reason: CUSTOMER_WITHDREW, triggerWaMessageId}` with `X-Idempotency-Key = saleCancelWithdrawKey(requestId, sender)` (UUIDv5; a redelivered message replays) → «Listo, retiré su solicitud; su pedido *A-…* sigue en curso.» `409 ALREADY_RESOLVED` → «El equipo ya había aprobado la cancelación…, así que ya está cancelado.» / «El equipo ya había revisado su solicitud: su pedido *A-…* sigue en curso.»; `REQUEST_CLOSED` → history re-read (withdrawn → same «Listo…»; gone → «ya está cancelado»); other failures → «No pude retirar su solicitud…». Several in review and no folio → «Tiene varias solicitudes… ¿Cuál retiro?». Spends any open cancel question | `MinimalSaleCancelService.withdraw`, agent `answerSaleCancelWithdraw`, `classifySaleCancelWithdraw` |
| `sale.cancel_approved` | «El equipo aprobó la cancelación de su pedido *A-…*.» + refund line (with applied deductions) | `SaleCancelNoticeService` |
| `sale.cancel_rejected` | «El equipo no aprobó la cancelación de su pedido *A-…*: {customerReason}. Su pedido sigue en curso.» — the staff reason is inserted after styling (never restyled to tú) | same |
| `sale.cancel_still_pending` | «Su solicitud de cancelación del pedido *A-…* sigue en revisión; le aviso en cuanto el equipo responda.» only while the history still shows the request open (contract §7.3); not open → STALE `REQUEST_CLOSED`; unreadable → STALE `LOCAL_FAILURE` (never a wrong «sigue en revisión») | same, `cancellationStillPending` |
| ACK | as `sale.canceled_by_staff`: sent → `PROVIDER_ACCEPTED` (decision `CANCEL_NOTICE`, no migration); closed window / HUMAN / no conversation → STALE, never deferred. Every sent notice is recorded with `recordAssistantNotice` (the agent knows it; it dismisses an open cancel question) | delivery service |

**Hardening (re-verify of T19d).** `MetaWhatsappSender` writes the last Meta-accepted provider id per recipient into an in-process `LastOutboundRegistry` (`LAST_OUTBOUND_REGISTRY`, provided once by `WhatsappSenderModule`) right after Meta accepts and BEFORE the transcript write, for every send type (ops phone excluded; keyed by the raw wa_id; bounded at 10 000 recipients). The sale-cancel `lastOutboundId` = `lastOutboundFirst(registry, newestOutboundId(transcript))`: the registry first, the transcript when the registry has nothing for the sender (after a restart). This closes the T19d residual where a later notice's transcript write failed.

**Not in T19e (done in T19f, §10):** the refund destination (`refundDestination`, CLABE capture, `REFUND_DESTINATION_REQUIRED` → today «Para cancelar su pedido *A-…*, el equipo tiene que revisar el reembolso.» + team request) is T19f; with backend T3 every paid cancel needs it, so the paid 200/202 paths are reachable on the backend only after T19f. `refund.settled` is T19f too.

## 10. T19f — refund account (BANK_TRANSFER) and `refund.settled` (backend T3, L61)

Only with `CHATBOT_API_CANCEL_V2=true` (off: no capture, no redaction, `refund.settled` ACKed STALE `UNKNOWN_TYPE` without a handler; today's behaviour). T19c/T19d/T19e guarantees unchanged.

| Piece | Behaviour | Where |
| --- | --- | --- |
| When it is asked | After a yes, the POST goes out WITHOUT a destination (unpaid orders, a branch deducting 100 %, an already open request and a pre-T3 backend all answer as before). `422 REFUND_DESTINATION_REQUIRED` → the same attempt (its key was released by the 422) asks «Para el reembolso necesito una cuenta: mándeme la CLABE (18 dígitos) y el nombre del titular.» (no team request any more) | service `failure` → `askAccount` |
| Destination choice | `REFUND_DESTINATIONS = ['BANK_TRANSFER']`: with one option the choice step is skipped. STORE_CREDIT (backend T4, `422 STORE_CREDIT_NOT_AVAILABLE` until then; still → team) plugs in as a choice step before the account question | service |
| Capture | Deterministic, before every other route and the model (`answerRefundAccount`, first route of the turn). CLABE + holder in one or two messages, either order; T19g: any separator inside the number (spaces incl. double / NBSP / thin / narrow NBSP, tab, newline, dot, dash incl. « - » / en / em, slash, underscore; up to 3 in a row); two+ phones (10) / bare folios (12) in a row stay separate numbers. Local check: 18 digits (else «La CLABE tiene 18 dígitos (no es el número de tarjeta ni de cuenta)…») and the check digit (weights 3, 7, 1; else «Esa CLABE no es válida…»; never POSTed). Holder: «a nombre de X», «el titular es X», «titular: X», or a bare 2–8-word name (stop words reject «déjeme buscarla», «no tengo clabe»…). «déjeme buscarla» / «un momento» → «Claro, aquí espero…» (step kept); «mejor no» → kept order; «no tengo clabe» → team (`REFUND_REVIEW`); anything else → step spent, the turn routes on | `src/llm-agent/domain/refund-account.ts`, service `answerAccount` |
| Read-back | «La cuenta para su reembolso es la CLABE con terminación 1234, a nombre de X. ¿Es correcta?» [Sí, es correcta] (`sale_cancel:account_ok:<saleId>:<attempt>:<readBack>`) [Corregir] (`account_fix`, same tail). T19g: every read-back has its own `readBack` id; a tap under an older read-back (e.g. before [Corregir]) or a T19f id without one never POSTs — it re-shows the current read-back (or asks again for what is missing). The holder is inserted after styling (`slots`, never restyled). A typed yes counts only while the read-back is the last outbound (T19d rule); the tap is bound by sale + attempt + read-back. «no» / [Corregir] → asked again, account forgotten | service, `refundAccountButtons` |
| POST | `refundDestination: {type: 'BANK_TRANSFER', clabe, holderName}` (v2 body only; the flag-off body never has it), same `X-Idempotency-Key` as the attempt; the `CASHIER_NOT_FOUND` retry keeps it. `422 CLABE_INVALID` → «Esa CLABE no es válida…» and the step reopens | client, service `cancel` |
| Replies | 200: «Listo, cancelé su pedido *A-…*. El equipo le reembolsa $X[ (deducción)] a la cuenta terminación 1234; le aviso cuando quede.» 202: «… Si la aprueban, le reembolsamos $X[ (deducción)] a la cuenta terminación 1234.» `sale.cancel_approved` with a BANK_TRANSFER destination: same account part. Last four from the backend's masked `clabeLast4`, else the captured CLABE's | `accountPart`, `maskedClabeLast4` |
| `refund.settled` | Typed (`RefundSettledItem`: saleId, folio, refundId, amountCents, clabeLast4 — no holder, bank, reference or phone kept) → «Listo, el equipo ya le reembolsó $X de su pedido *A-…* a la cuenta terminación 1234.» (no account part when the destination is null / store credit); same ACK rules as the other sale items (PROVIDER_ACCEPTED; closed window / HUMAN / no conversation → STALE, never deferred); malformed → unknown STALE | dto, `SaleCancelNoticeService` |

**Where the CLABE can be (and cannot).**

- *Memory only*, in `MinimalSaleCancelService.pending` (the refund step) for at most `SALE_CANCEL_REFUND_TTL_MS` (10 min after the bot's last message about it; an unref'd timer wipes it — T19g: matched by the step number, since `onSent` replaces the entry; the T19f identity check never wiped), and dropped earlier on the POST, a dismiss (another flow / turn), a non-cancel tap or a new request. Never persisted by the bot, never in a button id, never in a reply (only the last four).
- *Never the model / session / profile*: with the flag on, a message meant as an account becomes `[CLABE capturada]` for the whole turn (routes, model, session history, profile capture); only the capture reads the raw text (`accountTexts`, this turn). T19g: «meant as an account» = the step is open and the message has a 10+ digit number, OR a 15+ digit number next to «clabe» / «interbancaria» / «reembolso», OR an 18-digit number with a valid check digit not next to a reference word («referencia», «folio», «operación», «guía», «rastreo»…). «cuenta» alone and «deposito» are not cues. With no step open it gets «Por seguridad no guardé ese número de cuenta…». Other 15+ digit numbers (payment references, operation folios, tracking numbers) become `[número omitido]` and the turn routes on; phones and folios are untouched. Redaction runs BEFORE the 1000-char inbound cap; the session records the redacted text on every sale-cancel path.
- *Team requests* (T19g, always on): TALK_TO_HUMAN runs before the agent turn with the raw text; `buildTalkToHumanRequest` (`needs`) and `buildUnknownQuestionRequest` (`needs`, `summary`, dedup key) apply the transcript mask below before their length cap. Scheduling bookings send no customer text; receipts send only the parsed amount.
- *Never logged*: the service logs codes and stages only («clabe bad_check», «account read back (masked)»); the HTTP client never attaches the request body to errors; a malformed CLABE fails the Zod parse without echoing it.
- *Transcript + mirror* (T19g, always on, not behind the flag): `TranscriptRecorder.recordInbound` masks the text ONCE before `store.append`, so `conversation_messages` (IN) and its `MESSAGE_MIRROR` to the backend POS hold «CLABE •••• 1234» instead of every 18-digit number with a valid check digit and every 15+ digit number next to «clabe» / «cuenta» / «interbancaria» / «reembolso» (`src/conversation-transcript/domain/clabe-mask.ts`). Other long numbers stay visible to staff. Rows stored before T19g are not rewritten (one-off cleanup is the owner's call). The bot's own messages never contain it (sim check in `96-cancel-paid`).

## 11. T19i — store credit (backend T4, L71; owner L40-L41)

All behind `CHATBOT_API_CANCEL_V2` (off = nothing below exists; checkout, balance and cancel unchanged).

| Piece | Behaviour | Where |
| --- | --- | --- |
| Destination choice | `422 REFUND_DESTINATION_REQUIRED` (no destination sent) → «¿Cómo prefiere su reembolso de $X?» [Transferencia] (`sale_cancel:dest_bank:<saleId>:<attempt>`) [Saldo a favor] (`dest_credit`, same tail). `$X` = `paidCents` − the history's `STORE_CREDIT` payments (that part always returns to the balance). Typed answers count only while the question is the last outbound (T19d rule); «saldo / a favor / próxima compra» → credit, «transferencia / cuenta / CLABE / depósito» → bank, a CLABE typed here = bank + the account, «mejor no» / «ya no lo cancele» keep the order, anything else spends it. A tap with no live question re-reads the history (not cancellable → explanation; gone → «ya está cancelado»). The question counts as the refund step for the CLABE capture (`hasRefundStep`) | `MinimalSaleCancelService`, `refundDestinationButtons` |
| Saldo a favor | same attempt (key) POSTs `refundDestination: {type: 'STORE_CREDIT'}` → «Listo, cancelé su pedido *A-…*. Le abonamos $X como saldo a favor; lo puede usar en su próxima compra.» (`refund.storeCreditedCents`); 202 → «… Si la aprueban, le abonamos $X como saldo a favor.» | service, `refundOutcomeLine` |
| Transferencia | the T19f CLABE flow, unchanged | service |
| `STORE_CREDIT_NOT_AVAILABLE` | (older backend) → «Por ahora no puedo abonarlo como saldo a favor.» + the CLABE question, same attempt. `REFUND_DESTINATION_REQUIRED` after a destination was sent → team (no loop) | service |
| Paid partly with credit | «Le regresamos $S a su saldo a favor y el equipo le reembolsa $P (deducciones) a la cuenta terminación 1234; le aviso cuando quede.» (`storeCreditedCents` / `refundPendingCents`); only credit → «Le abonamos $S como saldo a favor; …». Same line in `sale.cancel_approved` / `sale.canceled_by_staff` (payload `storeCreditedCents`, present only when > 0); `refund.settled` with method or destination `STORE_CREDIT` → «Listo, el equipo le abonó $X de su pedido *A-…* como saldo a favor; …» (`toStoreCredit`) | copy, feed parser |
| Balance | `customer.storeCreditBalanceCents` from by-phone (tolerant: malformed → absent, warned; absent = unknown, never 0). The history carries no balance in backend T4 (checked on :3013). «¿tengo saldo a favor?» / «¿cuánto saldo tengo?» → «Tiene $X de saldo a favor.» / «No tiene saldo a favor por ahora.» (no model; debt words — «pendiente», «debo», «por pagar» — and other balances — tarjeta, celular — are not this question; unknown balance → the model; failed read → «No pude revisar su saldo a favor por ahora…»). Snapshot fact «- Saldo a favor: $X (lo puede usar en sus pedidos).» / «- Sin saldo a favor.» (+1 by-phone GET per model turn, flag on only) | agent route, `CustomerStateReader` |
| Checkout offer | existing customer + balance > 0 + no answer yet for this order → before the summary «Tiene $X de saldo a favor. ¿Lo usamos en este pedido?» [Sí, usar saldo] (`store_credit:yes:<offerRef>`) [No] (`store_credit:no:<offerRef>`); the buttons are added on every path that presents it (`withConfirmationButtons`). Typed «sí / úsalo / no» only once the offer was sent. The answer is kept 30 min for this order (re-presented summaries reuse it) and cleared when the order is placed | `MinimalOrderService` |
| Apply | yes → `snapshot.storeCreditCents = min(balance re-read, products + shipping)`; the summary adds «*Saldo a favor:* -$C» and «*Resta por pagar: $R*» (0 → «(se paga completo con su saldo a favor)»); the SÍ sends `sale.storeCreditCents` (only when present: it joins the idempotency fingerprint/hash only then); the durable order gate stores it. Response `sale.storeCreditAppliedCents` / `storeCreditBalanceCents` are accepted by the strict checkout parse (absent → today's shape) | order service, checkout DTO, gate |
| Fully covered | «¡Pedido registrado!» + credit lines + «Su pedido quedó pagado con su saldo a favor.»: no payment question, no buttons, no payment offer, no pay-in-store hold; `placedSale.paid = true`, `storeCreditCents` | `completeSale` |
| Partly covered | the payment step as today; transfer details say «Resta por pagar: $R (ya se aplicaron $C de su saldo a favor).» | `MinimalPaymentService` |
| Errors | `STORE_CREDIT_INSUFFICIENT {availableCents}` (root or `details`) → nothing created; «Su saldo a favor cambió; no se creó ningún pedido.» + the offer with the available amount (0 → the summary without credit). `STORE_CREDIT_EXCEEDS_TOTAL` → «Su pedido cambió desde el último resumen…» + the updated summary | order service |

Simulator (flag on, :3013): 100-cancel-to-store-credit, 101-use-store-credit (fully covered → cancel of a credit-paid order back to the balance → partly covered), 99f-refund-settled (staff `settle-refund`).

## 12. T19j — store credit verify fixes (backend «Adiciones T4.1»)

Verify of 59d98d71 (odd/tasks/natural-language.md L73). Backend T4.1 (owner relay 2026-12-10): `/checkouts/status` `succeeded` carries the exact creation response (`sale.paymentStatus`, `paidCents`, `debtCents` always; `storeCreditAppliedCents` / `storeCreditBalanceCents` when credit was sent; checkout-time values, live state in `paymentState` / `paymentDueAt` / `hold`); `succeeded_unverified` is never returned (the bot keeps it safe, never depends on it); `refund.settled.amountCents` = the whole net including the balance part, `settlements[].method` tells `STORE_CREDIT` (automatic, `reference: null`) from `BANK_TRANSFER`; the 202 `refundPreview` adds `expectedStoreCreditedCents` + `expectedRefundPendingCents` (sum = `expectedNetCents`; optional on an older replayed 202).

| Piece | Behaviour | Where |
| --- | --- | --- |
| B1 paid / amount due | Every completion (201, next-turn recovery, in-place status read after an uncertain 201) decides from the backend: paid = `paymentStatus === 'PAID'`, `debtCents === 0` or a live status `paymentState === 'PAID'` (the sale fields are checkout-time); what is left = `debtCents` (stored as `placedSale.amountDueCents` when credit is involved or it differs from the total). Absent (`succeeded_unverified`): the status `paymentState` (`PAID` → paid), then the credit SENT under the key (`minimalCart.idempotencyStoreCreditCents`, written with the key, cleared with it): what is left = total − sent. No credit known but `PARTIAL` / `PARTIALLY_PAID` without amounts → «Su pedido quedó registrado con su saldo a favor; le confirmo el monto restante por aquí.» (`amountDueUnknown`): no «Total a pagar», no buttons, no bank details; asking to pay reads the order history once (`debtCents`) and continues with the right amount. Without credit: unchanged | `completeSale` / `placedSettlement`, `MinimalPaymentService.knownDue`, checkout DTO (tolerant optional facts in the recovered status) |
| W1 offer binding | The answer is recorded only for the live offer's reference and bound to its cart lines (product / presentation / quantity); a tap on an older offer re-shows the live one (same reference) or, with none live, asks again; a changed cart is offered again | `answerStoreCredit`, `creditCartKey` |
| W2 typed answer | «sí / no» to the offer counts only while the offer is the newest outbound (T19d rule: ids Meta accepted via `onSent`, `MINIMAL_ORDER_LAST_OUTBOUND` = in-process record then transcript); otherwise spent (fails closed) | `MinimalOrderService.consume` |
| W3 refund.settled | With `settlements[]`: money line = Σ non-`STORE_CREDIT` (account «terminación 1234» only for `BANK_TRANSFER`; T19l below), balance part apart: «Listo, el equipo ya le reembolsó $P de su pedido *A-…* a la cuenta terminación 1234; además, $S volvieron a su saldo a favor.»; only `STORE_CREDIT` → «el equipo le abonó $S … como saldo a favor; …». Without usable settlements (absent, empty, malformed) → «Listo, el equipo ya liquidó el reembolso de su pedido *A-…*.» (balance destination: «Listo, el equipo abonó a su saldo a favor el reembolso de su pedido *A-…*; …») | feed parser (`parts`), `refundSettledNotice` |
| W4 202 copy | Preview split → «Si la aprueban, le regresamos $S a su saldo a favor y le reembolsamos $P (deducciones) a la cuenta terminación 1234.» (S = 0 → today's line with P). No split and the history shows a `STORE_CREDIT` payment → «Si la aprueban, lo que pagó con saldo a favor vuelve a su saldo y le reembolsamos el resto (deducciones) a la cuenta …» (no amount). No split and no credit payment → today's line with `expectedNetCents` | `saleCancelPendingReply`, `readRefundPreviewSplit`, `creditPaid` carried through the cancel steps |
| W5 snapshot | Balance wired but unreadable → «- No se pudo consultar: …, saldo a favor.» (the model never says there is none) | `customerStateContext` |

### T19l — generic `TRANSFER` in `refund.settled` (backend answer, odd/tasks/natural-language.md L80)

A generic `TRANSFER` settlement is money refunded, but only `BANK_TRANSFER` guarantees the account the customer gave. `parts` = `bankCents` (`BANK_TRANSFER`), `transferCents` (`TRANSFER`), `creditCents` (`STORE_CREDIT`), `otherCents` (cash, card, …).

| Settlements | Copy (usted; tú via the style pass) |
|---|---|
| only `BANK_TRANSFER` / only `STORE_CREDIT` / only other | unchanged (T19f / T19i / T19j) |
| only `TRANSFER` | «Listo, el equipo ya le reembolsó $X de su pedido *A-…* por transferencia.» (never the account digits) |
| several money parts | «Listo, el equipo ya le reembolsó $T de su pedido *A-…*: $a a la cuenta terminación 1234, $b por transferencia y $c por otro medio.» (only the non-zero parts) |
| + balance part | «…; además, $S volvieron a su saldo a favor.» |
| account digits unknown | the `BANK_TRANSFER` part is told «por transferencia» (merged with `TRANSFER`) |

A full return to the balance emits no `refund.settled` (the amount comes in the 200 / `sale.cancel_approved` / `sale.canceled_by_staff`): those say «Le abonamos $S como saldo a favor; …» without «le aviso cuando quede» (pinned in `sale-cancel-refund-copy.spec.ts`).
