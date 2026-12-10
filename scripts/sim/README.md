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

Steps: `send`, `tap`, `template`, `image`, `document`, `location`, `wait`, `expect` (`contains`, `regex`, `not`, `buttons`, `ops`, `location: true | false` (a store pin was / was not sent), `scope: 'turn' | 'scenario'`), `note`. TS scenarios can also use `run: { label, fn }`: an async side step (a staff CLI action, a read-only chatbot-DB check, a backend read) that gets `{ waId, events, log }`; a throw fails the step and stops the scenario, a returned string goes to the transcript. A plain string pattern matches as a case- and accent-insensitive substring. `'/.../flags'` is a regex. By default, `expect` checks the messages sent since the last customer step.

Reports: `scripts/sim/out/<timestamp>-<name>.md` (steps + transcript) and `.json` (with every Graph event). Exit code is `1` if any scenario fails.

| file                     | needs                     | what                                                                                           |
| ------------------------ | ------------------------- | ---------------------------------------------------------------------------------------------- |
| `00-greeting.ts`         | a reachable backend + LLM | a new customer greets (no seed)                                                                |
| `10-backorder-status.ts` | **backend seed**          | BO-000011 status + «¿qué productos son de ese pedido?» + the RESERVED BO-000010 (S11-S14)      |
| `20-owed-list.ts`        | **backend seed**          | owed list → «¿cómo le pago el primero?» → «y el otro, ¿lo puedo pagar en la tienda?» (S15-S20) |
| `30-talk-to-human.ts`    | **backend seed**          | «prefiero que me atienda alguien de la tienda, porfa»                                          |
| `40-forget-data-no.ts`   | **backend seed**          | forget my data → No (S4a)                                                                      |
| `50-store-hours.ts`      | **backend seed**          | hours first + «¿Le comparto la ubicación?» → «sí» → address + pin; «¿dónde están?»; both (S22a) |
| `60-owed-yes.ts`         | **backend seed**          | owed list → «sí» → which (buttons) → tap; «sí, el primero»; «el de 459» (S22b)                 |
| `70-reserved-status.ts`  | **backend seed**          | BO-000010 status with [Confirmar pedido] [Ya no lo quiero]; taps «Ya no lo quiero» → No (S22c) |
| `80-variant-restock.ts`  | **backend seed** + houndfe-backend checkout (staff CLI) | fresh customer: «¿Me avisan cuando llegue el arnés reflejante mediano? Necesito 2» → consent for the Mediano (Chico/Grande in stock) → «sí» → per-variant intake checked in the chatbot DB → `pnpm chatbot-sim:staff resolve-restock <id> 5` → estimate notice «(Mediano)» → [Sí, apártamelo] → BO-… WAITING for the Mediano (checked on the backend) (T7/S8). Each run adds a backend customer, a resolved RESTOCK decision and a WAITING backorder for that fresh customer; Mariana is untouched. `SIM_BACKEND_DIR` overrides the backend checkout path |

The seeded scenarios use the houndfe-backend `pnpm seed:chatbot-sim` data (`houndfe-backend/.tmp/chatbot-sim.json`, read-only): customer Mariana, BO-000011 WAITING (3 × «Alimento Húmedo Gato Salmón 12 latas (sim)»), BO-000010 RESERVED (2 × «Arena Aglomerante Lavanda 10 kg (sim)»), and the latest 5 orders of the order history: A-202612-000046 and A-202612-000043 unpaid PICKUP ($459.00 each), A-202612-000047 with a receipt in review, two paid. The pay-in-store step needs a backend whose order history carries `fulfillmentMode` (houndfe-backend 8427c480+); an older build answers that it cannot tell pickup from delivery. Adjust the expectations if the seed changes (new sales push older ones out of the latest 5).

### Options (`.env.sim`)

`SIM_LOG=1` (also print the app's log lines: agent traces, tool calls, routes), `SIM_APP_PORT` (3900), `SIM_GRAPH_PORT` (3901), `SIM_CUSTOMER_WA_ID`, `SIM_CUSTOMER_NAME`, `SIM_QUIET_MS` (1500), `SIM_MAX_TURN_MS` (90000), `SIM_STATUS_WEBHOOKS=1` (the fake Graph posts signed sent/delivered/read webhooks back to the app), `SIM_SEEDED=1`.

## Smoke test without the backend

`stub-backend.ts` is a smoke-only stub. It answers what boot and a greeting turn of an unknown customer read; every other route returns 404 and is logged. It can also stub the OpenAI Responses API, for a fully offline turn:

```sh
pnpm exec ts-node scripts/sim/stub-backend.ts 3950 &
SIM_ENV_FILE=scripts/sim/sim-env.example \
CHATBOT_API_BASE_URL=http://127.0.0.1:3950 SERVICE_KEY=svc_sim_stub_not_real \
DATABASE_URL=postgres://houndfe:houndfe@localhost:55432/houndfe_chatbot \
OPENAI_API_KEY=sk-sim-stub-not-real OPENAI_BASE_URL=http://127.0.0.1:3950/v1 \
pnpm sim:run greeting
```

## Tests

```sh
pnpm test --runTestsByPath scripts/sim/webhook-client.spec.ts scripts/sim/fake-graph.spec.ts scripts/sim/fake-media.spec.ts scripts/sim/scenario.spec.ts
```

The specs need no backend, DB or LLM. They check that:

- the signature passes the real `SignatureGuard`;
- the payloads pass `WebhookEventDto`, `normalizeInboundMessages` and the customer-inbound capture;
- the real `MetaWhatsappSender` accepts the fake Graph's responses (text, buttons, list, long body, link/id media, upload, location, template, errors);
- status webhooks pass the status normalizer;
- the scenario parser and runner work end to end against a toy bot.
