/**
 * T15 simulator: scenario parsing, matching, the example scenario files and
 * an end-to-end run of the runner against a toy bot (signature-checked
 * webhook in, real MetaWhatsappSender out to the fake Graph API).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { MetaWhatsappSender } from '../../src/whatsapp/infrastructure/meta-whatsapp.sender';
import { FakeGraph } from './fake-graph';
import { loadSimEnv, parseEnvFile } from './lib/env';
import type { GraphEvent } from './lib/events';
import {
  loadScenarioFile,
  resolveScenarioPaths,
  skipReason,
} from './lib/scenario-files';
import {
  ScenarioError,
  checkExpectation,
  findTapTarget,
  formatCacheRatio,
  matches,
  parseScenario,
  reportMarkdown,
  runScenario,
  toPattern,
} from './scenario';
import { signBody, WebhookClient } from './webhook-client';

const CUSTOMER = '5215550001111';

describe('sim scenario parser', () => {
  it('accepts every step kind and compiles /regex/ strings', () => {
    const s = parseScenario({
      name: 'all-steps',
      requires: ['backend-seed'],
      customer: { waId: CUSTOMER },
      steps: [
        { send: 'hola' },
        { tap: 'No' },
        { template: { payload: 'p', text: 'Sí' } },
        { image: 'producto.png', caption: 'este' },
        { document: 'comprobante.pdf' },
        { location: { latitude: 19.4, longitude: -99.1 } },
        { wait: { pattern: '/llegó/i', timeoutMs: 1000 } },
        {
          expect: {
            contains: 'BO-',
            regex: '/\\d+/',
            not: ['x'],
            buttons: ['No'],
          },
        },
        { note: 'fin' },
      ],
    });
    expect(s.steps).toHaveLength(9);
    const wait = s.steps[6] as { wait: { pattern: unknown } };
    expect(wait.wait.pattern).toEqual(/llegó/i);
  });

  it.each([
    [{ steps: [{ send: 'x' }] }, /name/],
    [{ name: 'x', steps: [] }, /steps/],
    [{ name: 'x', steps: [{ send: 'a', tap: 'b' }] }, /exactly one/],
    [{ name: 'x', steps: [{ image: '../secret.png' }] }, /fixtures/],
    [{ name: 'x', steps: [{ expect: {} }] }, /at least one check/],
    [{ name: 'x', steps: [{ expect: { contain: 'a' } }] }, /unknown key/],
    [
      { name: 'x', steps: [{ wait: { pattern: 'a', timeoutMs: -1 } }] },
      /timeoutMs/,
    ],
    [{ name: 'x', requires: ['prod'], steps: [{ send: 'a' }] }, /requires/],
    [{ name: 'x', steps: [{ expect: { regex: '/(/' } }] }, /invalid regex/],
  ])('rejects %j', (input, message) => {
    expect(() => parseScenario(input)).toThrow(ScenarioError);
    expect(() => parseScenario(input)).toThrow(message);
  });

  it('T7: a run step needs a label and a function (TS scenarios only)', () => {
    const fn = () => Promise.resolve('ok');
    const s = parseScenario({
      name: 'run-step',
      steps: [{ run: { label: 'staff resolve', fn } }],
    });
    expect(s.steps[0]).toEqual({ run: { label: 'staff resolve', fn } });
    expect(() =>
      parseScenario({ name: 'x', steps: [{ run: { label: 'no fn' } }] }),
    ).toThrow(/run: \{ label, fn \} expected/);
    expect(() =>
      parseScenario({ name: 'x', steps: [{ run: { label: '', fn } }] }),
    ).toThrow(/run\.label/);
  });

  it('plain strings match case- and accent-insensitively; /re/ is a RegExp', () => {
    expect(matches('NO BORRE', 'Listo, no borré nada.')).toBe(true);
    expect(matches(toPattern('/BO-\\d{6}/', 'p'), 'Su pedido BO-000002')).toBe(
      true,
    );
    expect(matches(toPattern('/bo-/', 'p'), 'BO-1')).toBe(false);
  });
});

describe('sim example scenarios', () => {
  const paths = resolveScenarioPaths([]);

  it('every file under scenarios/ parses; seeded ones are clearly marked', () => {
    expect(paths.length).toBeGreaterThanOrEqual(5);
    const loaded = paths.map((p) => loadScenarioFile(p));
    const seeded = loaded.filter((s) => s.requires?.includes('backend-seed'));
    expect(seeded.map((s) => s.name).sort()).toEqual([
      'backorder-status',
      'cancel-approval',
      'cancel-approval-reject',
      'cancel-approval-remind',
      'cancel-approval-withdraw',
      'cancel-by-staff',
      'cancel-paid',
      'cancel-stale-question',
      'cancel-to-store-credit',
      'cancel-unpaid',
      'clear-cart',
      'forget-data-no',
      'location-pin',
      'owed-list',
      'owed-yes',
      'partial-stock',
      'refund-settled',
      'reserved-status',
      'slot-then-new-intent',
      'store-hours',
      'talk-to-human',
      'use-store-credit',
      'variant-restock',
    ]);
    for (const s of seeded) {
      expect(skipReason(s, { OPENAI_API_KEY: 'k' })).toMatch(/SIM_SEEDED=1/);
      // T19e: the approval scenarios also need the flag (checked before the
      // staff CLI is asked for its commands).
      if (s.skipIf !== undefined) {
        expect(skipReason(s, { OPENAI_API_KEY: 'k', SIM_SEEDED: '1' })).toMatch(
          /CHATBOT_API_CANCEL_V2=true/,
        );
        continue;
      }
      expect(
        skipReason(s, { OPENAI_API_KEY: 'k', SIM_SEEDED: '1' }),
      ).toBeNull();
    }
  });

  it('resolves by name and refuses unknown names', () => {
    expect(resolveScenarioPaths(['greeting'])[0]).toMatch(/00-greeting\.ts$/);
    // T19e: a letter after the number (99b-…) is part of the prefix.
    expect(resolveScenarioPaths(['cancel-approval-reject'])[0]).toMatch(
      /99b-cancel-approval-reject\.ts$/,
    );
    expect(() => resolveScenarioPaths(['nope'])).toThrow(
      /no scenario named nope/,
    );
  });
});

describe('sim expectations', () => {
  const event = (partial: Partial<GraphEvent>): GraphEvent => ({
    seq: 1,
    turn: 1,
    at: '',
    kind: 'message',
    to: CUSTOMER,
    ops: false,
    type: 'interactive',
    ...partial,
  });
  const events = [
    event({
      seq: 1,
      text: 'Tiene 2 pedidos pendientes de pago',
      buttons: [{ id: 'pay_a', title: 'Pagar A' }],
    }),
    event({
      seq: 2,
      list: { button: 'Ver', rows: [{ id: 'slot_1', title: 'Lunes 10:00' }] },
    }),
    event({
      seq: 3,
      ops: true,
      to: '5215550009999',
      type: 'text',
      text: 'Nueva solicitud S-1',
    }),
  ];

  it('contains / regex / not / buttons / ops', () => {
    expect(
      checkExpectation(
        {
          contains: 'pendientes de pago',
          regex: [/\d pedidos/],
          not: ['ya está pagado'],
          buttons: ['pay_a', 'lunes 10:00'],
          ops: 'S-1',
        },
        events,
        CUSTOMER,
      ),
    ).toEqual({ ok: true, failures: [] });
    const bad = checkExpectation(
      { contains: 'S-1', not: 'pago', buttons: ['Nope'] },
      events,
      CUSTOMER,
    );
    expect(bad.ok).toBe(false);
    expect(bad.failures).toEqual([
      'missing "S-1"',
      'unexpected "pago"',
      expect.stringContaining('button/row "Nope" not offered'),
    ]);
    expect(checkExpectation({ regex: /x/ }, [], CUSTOMER).failures).toContain(
      'the bot sent no customer message in scope',
    );
  });

  it('location: true needs a pin in scope, false forbids one (T18)', () => {
    const pin = event({
      seq: 4,
      type: 'location',
      location: { latitude: 19.37, longitude: -99.17, name: 'Sucursal' },
    });
    expect(checkExpectation({ location: true }, [pin], CUSTOMER)).toEqual({
      ok: true,
      failures: [],
    });
    expect(checkExpectation({ location: false }, events, CUSTOMER).ok).toBe(
      true,
    );
    expect(
      checkExpectation({ location: true }, events, CUSTOMER).failures,
    ).toEqual(['no store pin (location message) sent']);
    expect(
      checkExpectation({ location: false }, [...events, pin], CUSTOMER)
        .failures,
    ).toEqual(['unexpected store pin (location message)']);
    expect(
      parseScenario({
        name: 'x',
        steps: [{ send: 'hola' }, { expect: { location: true } }],
      }).steps[1],
    ).toEqual({ expect: { location: true } });
    expect(() =>
      parseScenario({
        name: 'x',
        steps: [{ expect: { location: 'yes' } }],
      }),
    ).toThrow(/location: boolean expected/);
  });

  it('tap finds the latest button or row by id or title', () => {
    expect(findTapTarget(events, 'pagar a', CUSTOMER)).toMatchObject({
      kind: 'button',
      id: 'pay_a',
    });
    expect(findTapTarget(events, 'slot_1', CUSTOMER)).toMatchObject({
      kind: 'row',
      title: 'Lunes 10:00',
    });
    expect(findTapTarget(events, 'Nueva', CUSTOMER)).toBeNull();
  });
});

describe('sim env file', () => {
  it('loadSimEnv: shell values win, empty file values are ignored, key file fills SERVICE_KEY', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sim-env-spec-'));
    try {
      const file = join(dir, 'sim-env');
      const keyFile = join(dir, 'key.txt');
      writeFileSync(keyFile, 'svc_from_file\n');
      writeFileSync(
        file,
        `META_APP_SECRET=file-secret\nDATABASE_URL=postgres://file\nOPENAI_API_KEY=\nSERVICE_KEY=\nSIM_SERVICE_KEY_FILE=${keyFile}\n`,
      );
      const target: NodeJS.ProcessEnv = {
        DATABASE_URL: 'postgres://shell',
        OPENAI_API_KEY: 'sk-shell',
      };
      expect(loadSimEnv(file, target).loaded).toBe(true);
      expect(target).toMatchObject({
        META_APP_SECRET: 'file-secret',
        DATABASE_URL: 'postgres://shell',
        OPENAI_API_KEY: 'sk-shell',
        SERVICE_KEY: 'svc_from_file',
      });
      expect(loadSimEnv(join(dir, 'missing'), {}).loaded).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses KEY=value, quotes, comments and export', () => {
    expect(
      parseEnvFile(
        '# c\nA=1\nexport B="two words"\nC=x # note\nD=\nE=\'q#r\'\nbad line\n',
      ),
    ).toEqual({ A: '1', B: 'two words', C: 'x', D: '', E: 'q#r' });
  });
});

describe('sim runner end to end (toy bot)', () => {
  const SECRET = 'sim-secret';
  const PHONE_ID = '100000000000001';
  let graph: FakeGraph;
  let bot: Server;
  let botUrl: string;
  let rejectedSignatures = 0;

  beforeAll(async () => {
    graph = new FakeGraph({ phoneNumberId: PHONE_ID });
    const { url } = await graph.start();
    const sender = new MetaWhatsappSender(
      new HttpService(axios.create()),
      new ConfigService({
        meta: {
          graphApiBaseUrl: `${url}/v23.0`,
          phoneNumberId: PHONE_ID,
          accessToken: 't',
        },
      }),
    );
    // A tiny "bot": checks the signature like SignatureGuard, answers inline
    // and sends one late (async) message to exercise the quiet window.
    bot = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        void (async () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (req.headers['x-hub-signature-256'] !== signBody(raw, SECRET)) {
            rejectedSignatures += 1;
            res.writeHead(401).end();
            return;
          }
          const event = JSON.parse(raw) as {
            entry: Array<{
              changes: Array<{
                value: {
                  messages: Array<{
                    from: string;
                    type: string;
                    text?: { body?: string };
                  }>;
                };
              }>;
            }>;
          };
          const message = event.entry[0].changes[0].value.messages[0];
          const to = message.from;
          if (
            message.type === 'text' &&
            /borra/i.test(String(message.text?.body))
          ) {
            await sender.sendInteractive({
              to,
              body: '¿Seguro? Esto no se podrá deshacer.',
              interactive: {
                type: 'buttons',
                buttons: [
                  { id: 'forget_yes', title: 'Sí, borrar' },
                  { id: 'forget_no', title: 'No' },
                ],
              },
            });
          } else if (message.type === 'interactive') {
            await sender.sendText({ to, text: 'Listo, no borré nada.' });
            setTimeout(
              () => void sender.sendText({ to, text: 'Aviso tardío' }),
              200,
            );
          } else {
            await sender.sendText({ to, text: 'Hola' });
          }
          res
            .writeHead(200, { 'content-type': 'application/json' })
            .end('{"received":true}');
        })();
      });
    });
    await new Promise<void>((r) => bot.listen(0, '127.0.0.1', () => r()));
    botUrl = `http://127.0.0.1:${(bot.address() as AddressInfo).port}/webhook`;
  });

  afterAll(async () => {
    await graph.stop();
    await new Promise<void>((r) => bot.close(() => r()));
  });

  const client = () =>
    new WebhookClient({
      webhookUrl: botUrl,
      appSecret: SECRET,
      phoneNumberId: PHONE_ID,
      waId: CUSTOMER,
      outbound: graph,
      quietMs: 400,
    });

  it('runs send → expect buttons → tap → expect, collecting the late send', async () => {
    const report = await runScenario(
      { client: client(), graph, defaultWaId: CUSTOMER },
      parseScenario({
        name: 'forget-no',
        steps: [
          { send: 'borra mis datos' },
          { expect: { contains: 'no se podrá deshacer', buttons: ['No'] } },
          { tap: 'No' },
          { expect: { contains: ['no borré nada', 'aviso tardío'] } },
          { wait: { pattern: 'tardío', timeoutMs: 1000 } },
        ],
      }),
    );
    expect(report.steps.map((s) => [s.step, s.status, s.detail ?? ''])).toEqual(
      [
        ['send "borra mis datos"', 'pass', expect.stringMatching(/ms$/)],
        [expect.stringContaining('expect'), 'pass', ''],
        ['tap "No"', 'pass', expect.stringMatching(/ms$/)],
        [expect.stringContaining('expect'), 'pass', ''],
        [expect.stringContaining('wait'), 'pass', ''],
      ],
    );
    expect(report.status).toBe('pass');
    expect(report.transcript.join('\n')).toContain('[tap No] ⟨forget_no⟩');
    expect(reportMarkdown(report)).toContain('# Scenario forget-no: PASS');
    expect(rejectedSignatures).toBe(0);
  });

  it('llm-cost-caching S3: reports the cached/input LLM tokens per turn and per scenario from the usage probe', async () => {
    const usage = { inputTokens: 0, cachedInputTokens: 0 };
    const probe = jest.fn(() => {
      // Each read after the first books one 1000-token call, 900 cached.
      const now = { ...usage };
      usage.inputTokens += 1000;
      usage.cachedInputTokens += 900;
      return now;
    });
    const lines: string[] = [];
    const report = await runScenario(
      {
        client: client(),
        graph,
        defaultWaId: CUSTOMER,
        llmUsage: probe,
        printUsage: true,
        log: (line) => lines.push(line),
      },
      parseScenario({ name: 'usage', steps: [{ send: 'hola' }] }),
    );
    expect(report.llmUsage?.turns).toEqual([
      { step: 1, inputTokens: 1000, cachedInputTokens: 900 },
    ]);
    expect(report.steps[0].detail).toMatch(
      /ms; cached 900\/1000 input tokens \(90\.0%\)$/,
    );
    expect(lines).toContain('   llm cached 900/1000 input tokens (90.0%)');
    expect(reportMarkdown(report)).toContain('- LLM prompt cache: cached ');
    expect(formatCacheRatio({ inputTokens: 0, cachedInputTokens: 0 })).toBe(
      'no LLM input',
    );
  });

  it('a failing expectation or a missing button fails the scenario', async () => {
    const report = await runScenario(
      { client: client(), graph, defaultWaId: CUSTOMER },
      parseScenario({
        name: 'fails',
        steps: [
          { send: 'hola' },
          { expect: { contains: 'adiós' } },
          { tap: 'Inexistente' },
          { send: 'never sent' },
        ],
      }),
    );
    expect(report.status).toBe('fail');
    expect(report.steps.map((s) => s.status)).toEqual(['pass', 'fail', 'fail']);
  });

  it('T7: a run step passes with its output and a throw fails and stops the scenario', async () => {
    const seen: string[] = [];
    const report = await runScenario(
      { client: client(), graph, defaultWaId: CUSTOMER },
      parseScenario({
        name: 'runs',
        steps: [
          {
            run: {
              label: 'reads the wa_id',
              fn: (context: { waId: string }) => {
                seen.push(context.waId);
                return Promise.resolve('decision D-1');
              },
            },
          },
          {
            run: {
              label: 'boom',
              fn: () => Promise.reject(new Error('staff CLI failed')),
            },
          },
          { send: 'never sent' },
        ],
      }),
    );
    expect(seen).toEqual([CUSTOMER]);
    expect(report.status).toBe('fail');
    expect(report.steps.map((s) => [s.step, s.status, s.detail ?? ''])).toEqual(
      [
        ['run reads the wa_id', 'pass', ''],
        ['run boom', 'fail', 'staff CLI failed'],
      ],
    );
    expect(report.transcript.join('\n')).toContain('decision D-1');
  });

  it('T19e: teardown runs after a failing step (and its output is kept); a teardown failure fails the scenario', async () => {
    const order: string[] = [];
    const report = await runScenario(
      { client: client(), graph, defaultWaId: CUSTOMER },
      parseScenario({
        name: 'restores',
        steps: [
          {
            run: {
              label: 'set mode',
              fn: () => {
                order.push('set');
                return Promise.resolve();
              },
            },
          },
          {
            run: {
              label: 'boom',
              fn: () => Promise.reject(new Error('approve failed')),
            },
          },
        ],
        teardown: () => {
          order.push('restore');
          return Promise.resolve('restored INSTANT');
        },
      }),
    );
    expect(order).toEqual(['set', 'restore']);
    expect(report.status).toBe('fail');
    expect(report.steps.at(-1)).toMatchObject({
      step: 'teardown',
      status: 'pass',
    });
    expect(report.transcript.join('\n')).toContain('restored INSTANT');

    const broken = await runScenario(
      { client: client(), graph, defaultWaId: CUSTOMER },
      parseScenario({
        name: 'restore-fails',
        steps: [{ note: 'nothing' }],
        teardown: () => Promise.reject(new Error('restore failed')),
      }),
    );
    expect(broken.status).toBe('fail');
    expect(broken.steps.at(-1)).toMatchObject({
      step: 'teardown',
      status: 'fail',
      detail: 'restore failed',
    });
  });

  it('T19e: skipIf adds a skip reason after the requirements', () => {
    const s = parseScenario({
      name: 'gated',
      steps: [{ note: 'x' }],
      skipIf: (env: NodeJS.ProcessEnv) =>
        env.FLAG === 'on' ? null : 'needs FLAG=on',
    });
    expect(skipReason(s, {})).toBe('needs FLAG=on');
    expect(skipReason(s, { FLAG: 'on' })).toBeNull();
  });

  it('a bad signature surfaces as a failed step (HTTP 401)', async () => {
    const bad = new WebhookClient({
      webhookUrl: botUrl,
      appSecret: 'wrong',
      phoneNumberId: PHONE_ID,
      waId: CUSTOMER,
      outbound: graph,
      quietMs: 50,
    });
    const report = await runScenario(
      { client: bad, graph, defaultWaId: CUSTOMER },
      parseScenario({ name: 'bad-sig', steps: [{ send: 'hola' }] }),
    );
    expect(report.status).toBe('fail');
    expect(report.steps[0].detail).toMatch(/HTTP 401/);
  });
});
