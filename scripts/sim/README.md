# Local WhatsApp simulator (natural-language T15 / S19)

The simulator runs the **real chatbot** on your machine: signature check, dispatcher, agent, real LLM, tools, Postgres and workers. It talks to a **local houndfe-backend**. Two things are replaced:

- **Meta Graph API** → `fake-graph.ts`, a local HTTP server. `META_GRAPH_API_BASE_URL` points at it, so the real `MetaWhatsappSender` sends there. Transcript, mirror outbox and the other send side effects stay real. Every send is recorded and printed WhatsApp-style, with the button and list row ids so you can tap them.
- **Meta media downloads** → `fake-media.ts`. The real client pins public DNS and refuses local hosts, so the sim overrides `META_MEDIA`, `ProductImageRecognitionService` and `MIRROR_META_DOWNLOADER`. An inbound media id `sim-media.<file>` resolves to `scripts/sim/fixtures/<file>`.

Inbound messages are Meta-shaped webhooks signed with `X-Hub-Signature-256` (`webhook-client.ts`) and POSTed to `/webhook`, the same as Meta does. A turn ends when the POST returns (the app processes the webhook inline), plus a quiet window (default 1.5 s) to catch async sends.

What still needs real WhatsApp: approved templates, real media delivery and rendering on the phone, delivery outside the 24 h window. The owner only needs a final smoke test on the test number.

## Setup

1. **Chatbot Postgres**

   ```sh
   docker compose up -d postgres
   DATABASE_URL=postgres://houndfe:houndfe@localhost:5432/houndfe_chatbot pnpm migrate
   ```

   If port 5432 is already taken, run a separate container and use its port in `DATABASE_URL`:

   ```sh
   docker run -d --name houndfe-chatbot-sim-pg -p 55432:5432 \
     -e POSTGRES_USER=houndfe -e POSTGRES_PASSWORD=houndfe -e POSTGRES_DB=houndfe_chatbot postgres:16-alpine
   DATABASE_URL=postgres://houndfe:houndfe@localhost:55432/houndfe_chatbot pnpm migrate
   ```

2. **Local backend + seed** (houndfe-backend session): run the backend locally (default `http://localhost:3003`), load the T15 seed, and get a local `svc_` key with every chatbot scope. Write the key to `/tmp/houndfe-dev-bot-token.txt`, the same convention as `scripts/e2e`. You also need the branch id and the bot cashier user id.

3. **Env file**

   ```sh
   cp scripts/sim/sim-env.example .env.sim   # .env.sim is gitignored
   ```

   Fill `CHATBOT_API_BASE_URL`, `CHATBOT_API_BRANCH_ID`, `CHATBOT_API_CASHIER_USER_ID` and `SIM_CUSTOMER_WA_ID` (the seeded customer's phone as a wa_id, e.g. `521` + 10 digits). Leave `SERVICE_KEY` empty to read `SIM_SERVICE_KEY_FILE`. Leave `OPENAI_API_KEY` empty to use the one from your shell.

   Precedence: variables already set in the shell win, then `.env.sim`. The repo's `.env` is **never** read: AppModule is loaded with the cwd moved to `scripts/sim`, and its config module is swapped for the `ignoreEnvFile` variant. Another env file: `SIM_ENV_FILE=path`.

   All Meta values are fake. They only need to match between the sim client and the app. `OPS_CHANNEL_PHONE` must differ from the simulated customer.

## Run

```sh
pnpm sim:chat                 # interactive chat
pnpm sim:run                  # every scenario in scripts/sim/scenarios
pnpm sim:run greeting owed-list
pnpm sim:run path/to/x.json   # a scenario file by path (.ts or .json)
pnpm sim:run --list           # scenarios + requirements (+ why skipped)
pnpm sim:run --cache          # also print per-turn LLM cached/input tokens (on with SIM_LOG=1)
pnpm sim:graph                # fake Graph API alone (for a separately started app)
```

### Chat commands (`pnpm sim:chat`)

| input                                      | does                                                             |
| ------------------------------------------ | ---------------------------------------------------------------- |
| `texto`                                    | customer text                                                    |
| `/tap <id\|título>`                        | tap a button or list row of the bot's latest messages            |
| `/template <payload> <texto>`              | tap a template quick reply                                       |
| `/img <file> [caption]`                    | photo from `scripts/sim/fixtures`                                |
| `/doc <file> [caption]`                    | document from `scripts/sim/fixtures`                             |
| `/loc <lat> <lng>`                         | share a location                                                 |
| `/wait <pattern> [s]`                      | wait for an outbound message (feed-driven notices, default 30 s) |
| `/reset`                                   | new customer (fresh wa_id, no history)                           |
| `/whoami`, `/transcript`, `/help`, `/quit` |                                                                  |

On exit, the session is saved to `scripts/sim/out/chat-<timestamp>.txt`.

### Scenarios

A scenario is a TS file in `scripts/sim/scenarios/` that default-exports `defineScenario({...})`, or a JSON file with the same shape:

```ts
export default defineScenario({
  name: 'forget-data-no',
  requires: ['backend-seed', 'openai'], // backend-seed → skipped unless SIM_SEEDED=1
  customer: { fresh: true }, // or { waId: '521…' }; default SIM_CUSTOMER_WA_ID
  steps: [
    { send: 'borra mis datos de la tarjeta' },
    { expect: { contains: 'no se podrá deshacer', buttons: ['No'] } },
    { tap: 'No' }, // by button / row id or title
    { expect: { contains: 'no borré nada' } },
    { wait: { pattern: '/llegó/i', timeoutMs: 40000 } }, // feed notices (long-poll ~25 s)
  ],
});
```

Scenario-level (TS only, T19e): `teardown: async (ctx) => …` runs after the steps even when one failed (reported as a `teardown` step; a throw fails the scenario) — used to restore the branch's cancel mode; `skipIf: (env) => reason | null` adds a skip reason after `requires` (a feature flag, a staff CLI command).

Steps: `send`, `tap`, `template`, `image`, `document`, `location`, `wait`, `expect` (`contains`, `regex`, `not`, `buttons`, `ops`, `location: true | false` (a store pin was / was not sent), `scope: 'turn' | 'scenario'`), `note`. TS scenarios can also use `run: { label, fn }`: an async side step (a staff CLI action, a read-only chatbot-DB check, a backend read) that gets `{ waId, events, log }`; a throw fails the step and stops the scenario, a returned string goes to the transcript. A plain string pattern matches as a case- and accent-insensitive substring. `'/.../flags'` is a regex. By default, `expect` checks the messages sent since the last customer step.

Reports: `scripts/sim/out/<timestamp>-<name>.md` (steps + transcript) and `.json` (with every Graph event). Exit code is `1` if any scenario fails.

Prompt cache (llm-cost-caching S3): every scenario line, its report and the run summary show the cached share of the app's LLM input tokens (`cached N/M input tokens (x%)`), read from the in-process `CostGuardService` usage counters (all call sources). Each customer step's detail carries its own delta; `--cache` or `SIM_LOG=1` also prints it in the transcript. With `SIM_LOG=1` the app logs `llm_usage source=… input=… cached=… output=…` per call and `minimal_catalog prompt static_chars=… turn_chars=…` per agent turn (counts only).

| file                     | needs                     | what                                                                                           |
| ------------------------ | ------------------------- | ---------------------------------------------------------------------------------------------- |
| `00-greeting.ts`         | a reachable backend + LLM | a new customer greets (no seed)                                                                |
| `10-backorder-status.ts` | **backend seed**          | BO-000011 status + «¿qué productos son de ese pedido?» + the RESERVED BO-000010 (S11-S14)      |
| `20-owed-list.ts`        | **backend seed**          | owed list → «¿cómo le pago el primero?» → «y el otro, ¿lo puedo pagar en la tienda?» (S15-S20) |
| `30-talk-to-human.ts`    | **backend seed**          | «prefiero que me atienda alguien de la tienda, porfa»; accepts the in-hours request or the after-hours slot offer (strict per path, S25d), then an order question must be answered (S25a) |
| `40-forget-data-no.ts`   | **backend seed**          | forget my data → No (S4a)                                                                      |
| `50-store-hours.ts`      | **backend seed**          | hours first + «¿Le comparto la ubicación?» → «sí» → address + pin; «¿dónde están?»; both (S22a) |
| `60-owed-yes.ts`         | **backend seed**          | owed list → «sí» → which (buttons) → tap; «sí, el primero»; «el de 459» (S22b)                 |
| `70-reserved-status.ts`  | **backend seed**          | BO-000010 status with [Confirmar pedido] [Ya no lo quiero]; taps «Ya no lo quiero» → No (S22c); two more wordings must get the same copy and buttons (S25b; run it several times) |
| `80-variant-restock.ts`  | **backend seed** + houndfe-backend checkout (staff CLI) | fresh customer: «¿Me avisan cuando llegue el arnés reflejante mediano? Necesito 2» → consent for the Mediano (Chico/Grande in stock) → «sí» → per-variant intake checked in the chatbot DB → `pnpm chatbot-sim:staff resolve-restock <id> 5` → estimate notice «(Mediano)» → [Sí, apártamelo] → BO-… WAITING for the Mediano (checked on the backend) (T7/S8). Each run adds a backend customer, a resolved RESTOCK decision and a WAITING backorder for that fresh customer; Mariana is untouched. `SIM_BACKEND_DIR` overrides the backend checkout path |
| `90-location-pin.ts`    | **backend seed**          | fresh customer: 📍 pin → thanks + written-address question; cart → pin → «me sirve como referencia para la entrega»; both pins still mirrored as LOCATION (chatbot DB) (S24a) |
| `91-clear-cart.ts`       | **backend seed**          | fresh customer: cart → «guárdamelo para mañana» (no expiry, no stock reserved) → «vacíame el carrito» → [No] → «borra todo el carrito» → «sí» → empty → «ya está vacío» (S24b) |
| `92-partial-stock.ts`    | **backend seed**          | fresh customer: arnés reflejante Grande (5 in stock) «quiero 7» → «Solo tengo 5 de «…». ¿Le agrego las 5?» → [Sí, agregar 5] → 5 in the cart (S24c) |
| `93-slot-then-new-intent.ts` | **backend seed**      | fresh customer: talk to a person (either hours path) → «borra mis datos» gets its confirmation, never «no entendí qué horario» → again → a product question gets the catalog answer (S25a, S25d) |
| `95-cancel-unpaid.ts`    | **backend seed** + sale-cancel T1 backend + `CHATBOT_API_CANCEL_V2=true` | fresh customer places its own pickup order (1 × Croquetas Adulto Pollo 4 kg (sim)) → policy question never executes → «ya no quiero el pedido, cancélalo» → «¿Cancelo su pedido *A-…* ($459.00)?» [Sí, cancelar] [No] → [No] (still listed on the backend) → again (new attempt) → [Sí, cancelar] → «Listo, cancelé…» → the order left the backend history → a payment question offers nothing (T19b/S23). Each run adds a backend customer and one CANCELED sale |
| `96-cancel-paid.ts`      | **backend seed** + sale-cancel T1 backend + staff CLI + `CHATBOT_API_CANCEL_V2=true` | fresh customer orders, [Transferencia], sends `comprobante.pdf~<nonce>` (unique media id per run) → receipt id read from the chatbot DB → `pnpm chatbot-sim:staff confirm-receipt` → paid → cancel → «… Le reembolsamos hasta $459.00.» → «El equipo le reembolsa $459.00; le aviso cuando quede.» (T19b/S23) → T19g: the IN row and its MESSAGE_MIRROR hold «CLABE •••• 1234», never the CLABE (chatbot DB, read-only). Each run adds a backend customer, a confirmed payment and a CANCELED sale with a PENDING refund |
| `98-cancel-stale-question.ts` | **backend seed** + sale-cancel T1 backend + `CHATBOT_API_CANCEL_V2=true` | fresh customer places its own pickup order → «cancela mi pedido» → question → tap of an older [Terminar mi compra] → «sí» → nothing cancelled (backend: still listed, cancellable) → question → «vacía mi carrito» (cart route) → «sí» → nothing cancelled → question → «sí» → «Listo, cancelé…» → left the history (T19c/S23, verify B1). Each run adds a backend customer and one CANCELED sale |

| `99-cancel-approval.ts` | **backend seed** + sale-cancel T2 backend + staff CLI (`set-cancel-mode`, `approve-cancellation`) + `CHATBOT_API_CANCEL_V2=true` (else skipped) | fresh customer pays its pickup order (receipt confirmed) → branch Centro to ALWAYS_APPROVAL → cancel → «… Le reembolsamos hasta $459.00.» → [Sí, cancelar] → 202 «… quedó en revisión con el equipo (folio S-…); le aviso por aquí. Si la aprueban, le reembolsamos $…» → status «en revisión» → «cancela mi pedido» → «ya está en revisión» → staff approve → `sale.cancel_approved` notice → left the history (T19e/S23). Teardown restores the previous cancel mode |
| `99b-cancel-approval-reject.ts` | as 99 + `reject-cancellation` | … → staff reject with «Su pedido ya salió con el repartidor.» → «El equipo no aprobó la cancelación de su pedido *A-…*: Su pedido ya salió con el repartidor. Su pedido sigue en curso.» → still active, cancellable (T19e) |
| `99c-cancel-approval-withdraw.ts` | as 99 (`set-cancel-mode`) | … → «ya no quiero cancelarlo, mejor sí lo quiero» → «Listo, retiré su solicitud; su pedido *A-…* sigue en curso.» (requests cancel `CUSTOMER_WITHDREW`) → still active, cancellable (T19e) |
| `99d-cancel-approval-remind.ts` | as 99 + `remind-cancellation` | … → staff remind (backend sweep ≤30 s) → «Su solicitud de cancelación del pedido *A-…* sigue en revisión; le aviso en cuanto el equipo responda.» → withdraw (cleanup) (T19e) |
| `99e-cancel-by-staff.ts` | **backend seed** + staff CLI `cancel-sale` + `CHATBOT_API_CANCEL_V2=true` | fresh customer's unpaid order → staff POS cancel → «El equipo canceló su pedido *A-…*.» (`sale.canceled_by_staff`) → left the history (T19b/T19e) |

The 99* scenarios change ONLY branch «Centro» (the simulator's; never «Sucursal Norte», the frontend's) and always restore it in their teardown (INSTANT, threshold null, reminder 24 h as found; deductions are never changed). Feed notices need the chat DB's feed cursor to be a real backend cursor (see the stub section below).

### Smoke-only stub backend (`stub-backend.ts`)

`pnpm exec ts-node scripts/sim/stub-backend.ts [port]` answers the few routes a greeting needs. It is NOT a backend fake. **Never point a sim app at it with the shared sim database**: its fake feed cursor (`sim-cursor-0`) gets stored in `human_request_feed_cursor`, the real backend then answers `400` to it and every feed notice of the real sim stalls (seen 2026-12-10). The bootstrap probes `GET /__sim-stub` (only the stub answers it) and then requires `SIM_STUB_DATABASE_URL`, a separate database (e.g. `…/houndfe_chatbot_stub`, migrated with `pnpm migrate`), different from `DATABASE_URL`; otherwise it refuses to start.

Fixture media ids: `{ image | document: 'file~nonce' }` sends the fixture `file` with a unique media id (the receipt intake de-duplicates by media id, so a re-run with the bare id is ignored).

