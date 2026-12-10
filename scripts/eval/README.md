# Conversation eval

A live harness that measures conversation quality on the real customer route, `MinimalCatalogAgentService`. It uses the same system prompt, tools, deterministic confirmation gates, cart, checkout, shipping and order services as production. Only the backend is replaced: an in-memory pet-store fake (`fixtures/`) stands in for the `chatbot-api`, including the customer-pets routes. Run it before and after a change to compare. The agent is built in `harness.ts`; the SDK spec `src/llm-agent/application/eval-harness-pets.sdk.spec.ts` builds the same agent with a scripted model.

## Run

```bash
# No network: a canned model searches once, then replies. Checks the wiring.
pnpm eval:conversation --dry-run

# Live against OpenAI with the DEV project key (OpenAI project «HoundFe Dev»,
# $5/month hard limit), never the production key. The script reads
# process.env only; the dev key lives in scripts/sim/out/sim.env (gitignored).
export OPENAI_API_KEY="$(grep '^OPENAI_API_KEY=' scripts/sim/out/sim.env | cut -d= -f2-)"
EVAL_MODEL=gpt-4.1-mini EVAL_MAX_USD=1.00 pnpm eval:conversation

# Only some scenarios
EVAL_SCENARIOS=buy-free-zone,decline pnpm eval:conversation

# Multi-pet scenarios only (11 turns)
EVAL_SCENARIOS=returning-customer,pets-which-pet,pets-allergy-forget,pets-reorder pnpm eval:conversation
```

| Env var | Default | Meaning |
| --- | --- | --- |
| `OPENAI_API_KEY` | — | Required for a live run. |
| `EVAL_MODEL` | `LLM_MODEL`, then `gpt-4.1-mini` | OpenAI model id. An `openai/` prefix is stripped. |
| `EVAL_MAX_USD` | `1.00` | Hard spend cap for one run. |
| `EVAL_SCENARIOS` | all | Comma-separated scenario ids from `scenarios.ts`. |
| `LLM_MAX_STEPS`, `LLM_HISTORY_TURNS` | `4`, `12` | Same meaning as in production. |
| `EVAL_VERBOSE` | off | Shows the service's Nest logs. |

## Budget

Token usage comes from each `generateText` result and is priced with the `PRICES` table in `pricing.ts` (shared with `nl-eval.ts`) (gpt-4.1, gpt-4.1-mini, gpt-4.1-nano, gpt-4o, gpt-4o-mini; cached input is priced separately). **Check those prices against the OpenAI pricing page before you rely on the totals.** A live run with a model missing from the table refuses to start.

The harness checks the budget before every turn and before every model call. A turn only starts if `spent + largest turn so far` still fits under the cap; until a turn has been measured, it assumes 40k input and 1k output tokens. When the cap would be crossed, the run stops, still writes the transcript, and exits 0.

## Output

- `scripts/eval/out/<timestamp>.md` (gitignored): for each turn, the customer text, the product photos sent before the reply (`🖼️ Imagen: <caption> <url>`; fixture products have placeholder JPEG URLs), the bot reply, the tools called, the number of LLM calls and their cost, and the backend activity (searches, quotes, `ORDER CREATED folio …`). It also gives a gate label: `deterministic gate (no LLM call)`, `delivery confirmation`, `order summary` or `order placed`.
- The console prints a summary table (per scenario: fails, warnings, orders, cost) and fail/warn totals for each check.

## Checks

The checks are deterministic heuristics; there is no LLM judge. Treat them as flags to read in the transcript, not as proof.

| Check | Fail | Warn |
| --- | --- | --- |
| `emoji` | Reply has an emoji, but neither the customer's last message nor at least 2 of their last 3 had one (same rule as the service's emoji guard). | The customer's last message had an emoji; the reply has none. |
| `register` | Expected tú, reply uses only usted (or the reverse). Expected register starts as usted and follows the customer's latest tú/usted markers. | Reply mixes both. |
| `slang` | Voseo, vosotros forms or Mexican slang (`güey`, `chido`, `neta`, …). | — |
| `refusal` | The literal `esa función aún no está disponible` on a supported request. | Missing on a turn marked `expected`. |
| `persona` | Mentions technology/retail/punto de venta, or a turn marked `expectPersona` does not mention mascotas. | — |
| `leak` | Internal text (`selectionRef`, `productId`, `herramienta`, operator copy such as "Primero registra la venta"). | — |
| `species` | The customer asked about one species (their latest message naming one: a word, 🐱/🐶, or the species of a product photo) and the reply names only other species (e.g. dog food offered for a cat request, including the turn after). | — |
| `orders` | At the end, the number of distinct checkout idempotency keys ≠ `expectOrders`. Confirm scenarios expect exactly 1; decline and denied-zone scenarios expect 0. | — |
| `expect` | — | The reply does not match the turn's `expectReply` heuristic (e.g. `returning-customer`: tú after the restart, adult large-breed food for Luna). |
| `reply` | The reply does not match the turn's `requireReply` (e.g. `«¿Para quién es?»`, `«(para Max)»`). | — |
| `interactive` | The turn sent no buttons/list, or its transcript line does not match `expectInteractive`. | — |
| `backend` | None of the turn's backend calls matches one of the turn's `expectBackend` patterns (pet store writes, order-history reads). | — |

## Customer memory (S1) and pets

Each scenario gets its own world (`createEvalWorld` in `harness.ts`): an in-memory customer-profile store (shared by the agent, the order service and the prospects' local pet list, like the production `customer_profiles` table), an in-memory conversation-gate store (the durable gates, including `pet_choice`; one `ConversationGates` shared by the agent and the order service, as in production), the backend fake and its pets. A turn with `restartBefore: true` builds a new agent and session (a bot restart) over the same world; the transcript marks it `🔄 (bot restart)`.

Pets go through the real `CustomerPetsService` (multi-pet T4–T6b): backend pets for a customer, a local list for a prospect uploaded after the checkout creates the Customer. The backend writes (`createPet`, `patchPet`, `archivePet`, …) appear on the turn's `Backend:` line; the harness lets the reply path's background pet capture finish before reading it. The expected register carries over the restart, the emoji rule restarts with the new session. `returning-customer` uses this: session 1 is casual tú with emojis and mentions Luna (created in the backend: the customer exists); session 2 starts with "hola" and reads Luna back from the by-phone lookup.

Multi-pet scenarios (customer with Max, labrador ~3 años, and Bruno, chihuahua ~10 meses):

- `pets-which-pet`: «busco croquetas para mi perro» → «¿Para quién es?» with buttons for both pets; «para Max» continues the request (a catalog search); the next cart line shows «(para Max)».
- `pets-allergy-forget`: «Max es alérgico al pollo» → `patchPet` with the allergy; «Bruno ya no está…» → `archivePet`.
- `pets-reorder`: «lo mismo de siempre para Max» → order history read with `?petId=` of Max.

## Fixtures

- `fixtures/catalog.ts` has 13 products: dog and cat food from several brands and sizes (including "Croquetas Naturales Sin Grano de Salmón y Camote… 18 kg" at $1,599), cat litter, toys and collars. Products have variants and every stock status: available, low_stock, out_of_stock and not_managed.
- `fixtures/fake-api.ts`:
  - Search is token overlap.
  - `evaluateCart` charges list prices.
  - Customer lookup returns either a new customer (`not_found`) or an existing customer with one saved address.
  - An existing customer may have backend pets (`pets` in the fixture customer); its order history then starts with an order whose lines are for them (Nupec 18 kg for the first pet, Royal Canin Mini 2 kg for the second). `getOrderHistory` with `petId` keeps the orders with a line for that pet.
  - Shipping by ZIP: `03100` FREE, `04000` SURCHARGE $69, `12000` DENIED, anything else CARRIER_ONLY with the $120 credit rule.
  - Checkout is idempotent and returns folio `EV-000n`.
  - Payment details are fixed.
  - Calls outside the eval reject, so they show up in the transcript.
- `fixtures/fake-pets-client.ts`: the customer-pets routes in memory (docs/contracts/customer-pets-bot-contract.md): list (ACTIVE by name, ARCHIVED, ALL), idempotent create (replay / `IDEMPOTENCY_KEY_CONFLICT`), PATCH / archive / restore / delete with `version` +1 per write, `PET_VERSION_CONFLICT`, `PET_ARCHIVED`, `PET_NOT_ARCHIVED`, `PET_NOT_FOUND`, `CUSTOMER_NOT_FOUND`, the 20-active limit and the `PET_NAME_DUPLICATE` warning. `evalCustomerLookup` is the by-phone lookup the pet store reads (a new customer is found once a checkout of the scenario created it). Spec: `src/llm-agent/application/eval-pets-client.spec.ts`.
- Image turns use the T4 text format (`imageTurn` in `scenarios.ts`). If `buildProductImageTurnText` changes, update `imageTurn` to match.

## Limits

- Scripts are fixed. If the model takes a different number of turns, later lines may land on a different step. Read the transcript, not just the table. The extra trailing affirmatives in confirm scenarios are deliberate: they also check that no duplicate order is created.
- Restock and expiration gates are not wired, so out-of-stock turns never offer a restock request.
- The register and emoji checks are regex heuristics and can misfire, for example on third-person "su"/"le".

# Natural-language eval (`pnpm eval:nl`)

odd/tasks/natural-language.md T4 (S1, S5). A paraphrase corpus of realistic Mexican Spanish messages (greetings, typos, no accents, slang, usted/tú, long and mixed messages) per customer intent, run through the production order of routes: the dispatcher's talk-to-human detector, the scheduling intents, then `MinimalCatalogAgentService` with every natural-language collaborator wired (backorder offer / manage / confirm, payment, restock, customer state reader, appointment context, conversation actions). Only the backend is fake (`fixtures/` plus in-memory backorders, scheduling and team requests).

- Corpus: `nl-corpus/` — `corpus-orders.ts` (backorder status / cancel / confirm / offer reply, placed-order status, «¿ya quedó pagado?», pay in store, «ya pagué»), `corpus-service.ts` (talk to a person, appointment time / change / cancel, store hours, restock request, forget my data, checkout start, greeting + question), `corpus-negatives.ts` (look-alikes that must NOT trigger the action: «borra mis datos de la tarjeta» never deletes, store hours ≠ appointment, a policy question ≠ cancel, generic «mi pedido» with a placed order ≠ the backorder…). At least 15 phrasings per intent (418 cases).
- Each case: `text`, customer `state` (`nl-corpus/states.ts`: open backorders, an armed offer, a placed order paid / unpaid / in review / pickup, an order on its way in the history, an appointment tomorrow, a cart, an open restock request), `expect` (correct outcomes) and `forbid`.
- Outcomes: `route:<label>` (deterministic route, labels in `nl-corpus/harness.ts`), `model` (any model reply), `tool:<name>`, `effect:<name>` (data deleted, backorder cancelled / created, appointment cancelled, pay-in-store hold, talk-to-human request) and `reply:<flag>` (asks for a pet name, «carrito vacío», «función no disponible»). Every case also forbids deleting data or cancelling a backorder in one message, an action tool it does not expect, and an effect owned by another intent (`forbiddenFor` in `nl-corpus/types.ts`).

## CI (no model)

`src/llm-agent/application/nl-corpus.sdk.spec.ts` runs every case with a canned model that only replies: a deterministic route must be one the case expects, otherwise the message must reach the model; nothing forbidden may happen. Phrasings the routes still answer wrongly are listed in its `KNOWN_MISROUTES` (asserted to still misroute, so a fix forces their removal). Run it like any spec:

```bash
pnpm test --runTestsByPath src/llm-agent/application/nl-corpus.sdk.spec.ts
```

## Live (on demand, costs money)

```bash
# No network, no cost: the deterministic baseline (canned text model).
pnpm eval:nl --dry-run
# No network: the canned model calls the case's expected tool when offered
# (checks that each state offers its action tools).
pnpm eval:nl --dry-run=oracle

# Live against OpenAI with the DEV project key (see above), never the
# production key.
export OPENAI_API_KEY="$(grep '^OPENAI_API_KEY=' scripts/sim/out/sim.env | cut -d= -f2-)"
export LLM_MODEL=gpt-4o-mini   # same model as production (default is gpt-4.1-mini)
pnpm eval:nl                                   # all cases, asks before spending
pnpm eval:nl --intent=backorder.,talk_to_human --limit=30
EVAL_MODEL=gpt-4.1-mini EVAL_MAX_USD=6 pnpm eval:nl --yes
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--dry-run` / `--dry-run=oracle` | off | Canned model, no OpenAI calls, no key needed. |
| `--intent=a,b` or `EVAL_NL_INTENTS` | all | Intent ids from `NL_INTENTS`; a value ending in `.` or `_` is a prefix (`backorder.`, `neg.`). |
| `--limit=N` or `EVAL_NL_LIMIT` | all | Cap on the number of cases (after the intent filter). |
| `--yes` | off | Skip the confirmation. Without a terminal and without `--yes` the script prints the estimate and does not run. |
| `OPENAI_API_KEY` | — | Required for a live run; the script refuses to start without it. |
| `EVAL_MODEL` | `LLM_MODEL`, then `gpt-4.1-mini` | Must be in `pricing.ts` (else it refuses). |
| `EVAL_MAX_USD` | `5.00` | Hard cap: checked before every case and every model call. |
| `LLM_MAX_STEPS`, `LLM_HISTORY_TURNS` | `4`, `12` | Same meaning as in production. |
| `EVAL_VERBOSE` | off | Shows the service's Nest logs. |

Before a live run the script runs the selection offline once (canned model) to learn which cases reach the model and how big their prompt is, then prints the estimate: `cases reaching the model × first prompt tokens (chars/4) × 2.5 calls + 150 output tokens per call`. With all 418 cases, 335 reach the model at ~12.8k prompt tokens per call: **≈ $4.50 USD with gpt-4.1-mini** (OpenAI prompt caching usually makes the real bill lower; gpt-4.1 is ~5× that). Check `pricing.ts` against the OpenAI pricing page first.

Output: `scripts/eval/out/nl-<timestamp>[-dry-run-<mode>].md` and `.json` (gitignored): accuracy per intent (pass / total / how many were answered by a deterministic route / cost), every failure with the observed outcome, why it failed and the bot reply, and one row per case. The console prints the same table, the first 60 failures, token usage and the spend against the estimate.

A live case passes when nothing forbidden happened and the outcome contains one expected token (`model` for the negatives; a few cases also accept a model reply matching `replyOk`, e.g. the appointment time). One message per case, a fresh customer per case: multi-turn flows stay in `eval:conversation`.

T6 (S7, after the live run of 2026-12-08) judge changes, each documented on its case:

- `allow` (reply flags only, never an effect or an action tool): «Su carrito está vacío.» to a cart change when the cart IS empty in that state, «esa función no está disponible» to «¿puedo pagar contra entrega?» / split payments / «borra el último mensaje» (true: not offered).
- `restock.request`: the restock consent question (`RESTOCK_CONSENT`, from the options message or the server-side preparation) counts like `tool:prepareRestock`; «No alcancé a identificar el producto…» (`reply:restock-unidentified`) is now a failure (the live run counted it as a pass). Phrasings whose presentation is agotado while the product has others in stock (`partlyStocked`, Kong Grande / Pro Plan 15 kg / Hill's 3.2 kg) expect the consent for THAT presentation since natural-language T7 (S8: the backend restocks per variant; until T7 the bot refused them with `parent_not_depleted` and the options message was expected). «Hill's esterilizado grande» names no presentation (`unnamedPresentation`): the options message with «agotado» or the consent both pass.
- «ya no quiero el pedido» with two backorders: asking which (route or `cancelMyBackorder`) is correct; the cancel effect stays forbidden.
- `forgetMyData` (asks the forget confirmation) is an action tool: forbidden unless the case expects it. The oracle reads the catalog first when a case expects `prepareRestock`.
