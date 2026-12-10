/**
 * SMOKE-ONLY stub of the houndfe-backend chatbot-api (and, optionally, of the
 * OpenAI Responses API) so the simulator can boot and run a greeting turn
 * without the local backend seed. It is NOT a backend fake for real tests:
 * every unknown route answers 404 and is logged so you can see what a turn
 * needs.
 *
 *   pnpm exec ts-node scripts/sim/stub-backend.ts [port]   (default 3950)
 *
 *   CHATBOT_API_BASE_URL=http://127.0.0.1:3950
 *   OPENAI_BASE_URL=http://127.0.0.1:3950/v1   (only for an offline LLM stub)
 *   SIM_STUB_DATABASE_URL=postgres://…/houndfe_chatbot_stub   (REQUIRED, T19e)
 *
 * T19e: the sim app refuses to start against this stub unless
 * SIM_STUB_DATABASE_URL names another database than DATABASE_URL: its fake
 * feed cursor would otherwise stall the real sim's feed (backend 400).
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StubCall {
  method: string;
  path: string;
  status: number;
}

type Handler = (
  req: IncomingMessage,
  url: URL,
) => Promise<[number, unknown]> | [number, unknown];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the bot reads on boot and on a greeting turn of an unknown customer. */
const ROUTES: Array<[string, RegExp, Handler]> = [
  // T19e: the marker the sim bootstrap probes (stub → its own database).
  ['GET', /^\/__sim-stub$/, () => [200, { simStub: true }]],
  // Feed long-poll: an empty page after a short wait (no busy loop).
  [
    'GET',
    /^\/chatbot-api\/feed$/,
    async (_req, url) => {
      const wait = Math.min(
        Number(url.searchParams.get('waitSeconds') ?? '0') || 0,
        2,
      );
      await sleep(wait * 1000);
      return [
        200,
        {
          items: [],
          nextCursor: url.searchParams.get('after') ?? 'sim-cursor-0',
        },
      ];
    },
  ],
  [
    'GET',
    /^\/chatbot-api\/requests\/pending-deliveries$/,
    () => [200, { items: [] }],
  ],
  [
    'GET',
    /^\/chatbot-api\/conversations\/state$/,
    () => [200, { items: [], nextCursor: null }],
  ],
  [
    'GET',
    /^\/chatbot-api\/customers\/by-phone$/,
    () => [200, { found: false, customer: null }],
  ],
  [
    'GET',
    /^\/chatbot-api\/customers\/by-phone\/[^/]+\/orders$/,
    () => [200, []],
  ],
  [
    'POST',
    /^\/v1\/responses$/,
    () => [
      200,
      {
        id: `resp_sim_${Date.now()}`,
        created_at: Math.floor(Date.now() / 1000),
        model: 'sim-stub',
        output: [
          {
            type: 'message',
            role: 'assistant',
            id: 'msg_sim',
            content: [
              {
                type: 'output_text',
                text: '¡Hola! (respuesta del LLM simulado) ¿En qué le puedo ayudar?',
                annotations: [],
              },
            ],
          },
        ],
        usage: { input_tokens: 100, output_tokens: 12 },
      },
    ],
  ],
];

export async function startStubBackend(
  port = 0,
  log: (line: string) => void = console.log,
): Promise<{ url: string; server: Server; calls: StubCall[] }> {
  const calls: StubCall[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const url = new URL(req.url ?? '/', 'http://stub.local');
        const route = ROUTES.find(
          ([m, re]) => m === req.method && re.test(url.pathname),
        );
        const [status, body] = route
          ? await route[2](req, url)
          : [
              404,
              {
                statusCode: 404,
                code: 'NOT_FOUND',
                message: 'sim stub: route not stubbed',
              },
            ];
        calls.push({ method: req.method ?? '?', path: url.pathname, status });
        if (url.pathname !== '/chatbot-api/feed') {
          log(
            `[stub-backend] ${req.method} ${url.pathname}${url.search} → ${status}`,
          );
        }
        const raw = JSON.stringify(body);
        res.writeHead(status, {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(raw),
        });
        res.end(raw);
      })();
    });
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', () => r()));
  const actual = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${actual}`, server, calls };
}

if (require.main === module) {
  const port = Number(process.argv[2] ?? '3950');
  startStubBackend(port)
    .then(({ url }) =>
      console.log(
        `sim stub backend on ${url} (smoke only; unknown routes → 404)`,
      ),
    )
    .catch((error: unknown) => {
      console.error(error);
      process.exit(1);
    });
}
