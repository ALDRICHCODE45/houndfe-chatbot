import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import {
  toCatalogItem,
  toStockCheck,
  type FixtureProduct,
} from '../../../scripts/eval/fixtures/catalog';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { CostGuardService } from './cost-guard.service';
import { MinimalCartService } from './minimal-cart.service';
import {
  MULTI_PET_CATALOG_INSTRUCTION,
  MinimalCatalogAgentService,
  traceQuery,
} from './minimal-catalog-agent.service';

/**
 * odd/tasks/audit-fixes.md T15 (S17, S17b, S17c), live E exploration
 * 2026-12-07: «Hola, tengo dos perritos, Max y Luna. ¿Me ayudas a comprarles
 * croquetas?» → «Max es grande y Luna es chiquita» → the bot offered ONE
 * «Raza Grande» option with «¿Te lo agrego al carrito?» (Luna ignored, no age
 * asked). Owner chose «Pregunta primero, después recomienda»: one short
 * question for both, then one labeled section per pet.
 */
const SENDER = '5215550007777';
const GRANDE = 'a0000000-0000-4000-8000-000000000901';
const CHICA = 'a0000000-0000-4000-8000-000000000902';
const CACHORRO = 'a0000000-0000-4000-8000-000000000903';

const product = (
  productId: string,
  name: string,
  priceCents: number,
): FixtureProduct => ({
  productId,
  name,
  brand: 'Naturales',
  description: 'Croquetas naturales sin grano.',
  priceCents,
  status: 'available',
  quantity: 10,
  variants: [],
});
const PRODUCTS: FixtureProduct[] = [
  product(
    GRANDE,
    '[PRUEBA] Croquetas Naturales Sin Grano de Salmón y Camote para Perros Adultos de Raza Grande 18 kg',
    159900,
  ),
  product(
    CHICA,
    '[PRUEBA] Croquetas Naturales Sin Grano de Salmón y Camote para Perros Adultos de Raza Chica 18 kg',
    19900,
  ),
  product(
    CACHORRO,
    '[PRUEBA] Croquetas Naturales para Perros Cachorros de Raza Chica 4 kg',
    39900,
  ),
];

const QUESTION =
  '¡Perfecto! Para recomendarte bien: ¿Max y Luna son adultos o alguno es cachorro?';

const step = (content: unknown[], finish = 'tool-calls') => ({
  content,
  finishReason: { unified: finish, raw: undefined },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  warnings: [],
});
const search = (q: string, forPet?: string) => ({
  type: 'tool-call',
  toolCallId: `searchCatalog-${Math.random()}`,
  toolName: 'searchCatalog',
  input: JSON.stringify(forPet === undefined ? { q } : { q, forPet }),
});
const say = (text = 'ok') => step([{ type: 'text', text }], 'stop');

function harness(
  products: FixtureProduct[] = PRODUCTS,
  // The default backend search is fuzzy: every croqueta for any query.
  search: (q: string) => FixtureProduct[] = () => products,
) {
  const store = new InMemoryConversationStore();
  const api = {
    searchCatalog: jest.fn(async (q: string) => search(q).map(toCatalogItem)),
    getStock: jest.fn(async (productId: string) => {
      const found = products.find((p) => p.productId === productId);
      if (found === undefined) throw new Error('404');
      return toStockCheck(found);
    }),
  };
  const client = api as unknown as ChatbotApiClient;
  const config = {
    get: () => ({ model: 'm', maxSteps: 6, historyTurns: 12 }),
  } as unknown as ConfigService;
  let script: unknown[] = [];
  const systems: string[] = [];
  const generate: GenerateTextFn = async (input) => {
    if (typeof input.system === 'string') systems.push(input.system);
    return generateText({
      ...input,
      model: new MockLanguageModelV4({ doGenerate: script } as never),
    });
  };
  const agent = new MinimalCatalogAgentService(
    client,
    generate,
    new CostGuardService(100000),
    config,
    new InMemoryMinimalCatalogSessionStore(),
    undefined,
    undefined,
    new MinimalCartService(client, store),
  );
  let n = 0;
  const send = async (text: string, steps: unknown[]) => {
    script = steps;
    const result = await agent.tryHandle({
      senderId: SENDER,
      text,
      inboundEvent: {
        senderId: SENDER,
        messageId: `wamid.${(n += 1)}`,
        receivingPhoneNumberId: '123456789012345',
      },
    });
    if (result.kind !== 'handled') throw new Error('reply');
    result.onSent?.();
    return result as { reply: string };
  };
  return { send, api, systems };
}

const captureLogs = () => {
  const logs: string[] = [];
  jest.spyOn(Logger.prototype, 'log').mockImplementation((m: unknown) => {
    logs.push(String(m));
  });
  return logs;
};

afterEach(() => jest.restoreAllMocks());

describe('T15 two named pets: ask first, then one section per pet', () => {
  /** The live turns up to the multi-pet question (no search shown). */
  const askFirst = async (h: ReturnType<typeof harness>) => {
    const first = await h.send(
      'Hola, tengo dos perritos, Max y Luna. ¿Me ayudas a comprarles croquetas?',
      [say(QUESTION)],
    );
    expect(first.reply).toBe(QUESTION);
    expect(h.api.searchCatalog).not.toHaveBeenCalled();
    expect(h.systems.at(-1)).toContain(MULTI_PET_CATALOG_INSTRUCTION);
    expect(h.systems.at(-1)).toContain(
      '«¡Perfecto! Para recomendarte bien: ¿Max y Luna son adultos o alguno es cachorro?»',
    );
    // The «una sola pregunta» exception lives in PET_MEMORY_INSTRUCTIONS
    // (pinned in minimal-catalog-customer-memory.sdk.spec.ts).
  };

  it('both adults → «*Para Max:*» Raza Grande, «*Para Luna:*» Raza Chica, plural closing', async () => {
    const logs = captureLogs();
    const h = harness();
    await askFirst(h);
    const out = await h.send(
      'Los dos son adultos. Max es grande y Luna es chiquita',
      [
        step([
          search('croquetas perro adulto raza grande', 'Max'),
          search('croquetas perro adulto raza chica', 'Luna'),
        ]),
        say(),
      ],
    );
    const [max, luna, closing] = out.reply.split('\n\n');
    expect(max).toBe(
      `*Para Max:*\n• *${PRODUCTS[0].name}*: Croquetas naturales sin grano. $1,599.00`,
    );
    expect(luna).toBe(
      `*Para Luna:*\n• *${PRODUCTS[1].name}*: Croquetas naturales sin grano. $199.00`,
    );
    expect(closing).toBe('¿Cuáles te gustaría llevar?');
    expect(out.reply).not.toContain('¿Te lo agrego al carrito?');
    expect(out.reply).not.toContain('Cachorros');
    expect(
      logs.filter((l) => l.includes('tool searchCatalog result=ok')),
    ).toEqual([
      expect.stringContaining(
        'query="croquetas perro adulto raza grande" forPet=ok',
      ),
      expect.stringContaining(
        'query="croquetas perro adulto raza chica" forPet=ok',
      ),
    ]);
    expect(
      logs.some((l) =>
        l.includes('catalog_options rendered=application sections=2 shown=2'),
      ),
    ).toBe(true);
  });

  it('«Luna tiene 10 meses» → Luna gets the puppy small-breed food', async () => {
    const h = harness();
    await askFirst(h);
    const out = await h.send(
      'Max es adulto y grande, Luna tiene 10 meses y es chiquita',
      [
        step([
          search('croquetas perro adulto raza grande', 'Max'),
          search('croquetas perro cachorro raza chica', 'Luna'),
        ]),
        say(),
      ],
    );
    expect(out.reply).toContain(`*Para Max:*\n• *${PRODUCTS[0].name}*`);
    expect(out.reply).toContain(`*Para Luna:*\n• *${PRODUCTS[2].name}*`);
    expect(out.reply).not.toContain('Adultos de Raza Chica');
    expect(out.reply.endsWith('¿Cuáles te gustaría llevar?')).toBe(true);
  });

  it('a forPet the customer never said is ignored (no heading) and traced', async () => {
    const logs = captureLogs();
    const h = harness();
    const out = await h.send(
      '¿Tienes croquetas para perro adulto raza chica?',
      [step([search('croquetas perro adulto raza chica', 'Rocky')]), say()],
    );
    expect(out.reply).not.toContain('*Para ');
    expect(out.reply).toContain(PRODUCTS[1].name);
    // S17b: the small-breed query drops «Raza Grande».
    expect(out.reply).not.toContain('Raza Grande');
    expect(
      logs.some(
        (l) =>
          l.includes('tool searchCatalog result=ok') &&
          l.includes('forPet=ignored'),
      ),
    ).toBe(true);
  });
});

/**
 * T16 (S18, S18a-S18d), live retest 2026-12-07: after «Luna tiene 10 meses»
 * the bot sent «Para Luna: Croquetas perro cachorro raza pequeña no tengo.»
 * and «¿Te lo agrego al carrito?» although the catalog has «… Adultos de
 * Raza Chica 18 kg». Owner chose «Ofrece la alternativa aclarando».
 */
describe('T16 live retest: size synonym, stage alternative, per-pet closing', () => {
  const RETEST = [PRODUCTS[0], PRODUCTS[1]];
  // Backend substring search: every query word must be in the name.
  const substring = (q: string) =>
    RETEST.filter((p) =>
      q
        .toLowerCase()
        .split(/\s+/)
        .every((w) => p.name.toLowerCase().includes(w)),
    );

  it('Max adult grande + Luna cachorra chiquita → Luna gets the adult Raza Chica as the stated alternative', async () => {
    const h = harness(RETEST, substring);
    await h.send(
      'Hola, tengo dos perritos, Max y Luna. ¿Me ayudas a comprarles croquetas?',
      [say(QUESTION)],
    );
    const out = await h.send(
      'Max es adulto y grande, Luna tiene 10 meses y es chiquita',
      [
        step([
          search('croquetas perro adulto raza grande', 'Max'),
          search('croquetas perro cachorro raza pequeña', 'Luna'),
        ]),
        say(),
      ],
    );
    expect(out.reply).toBe(
      [
        `*Para Max:*\n• *${PRODUCTS[0].name}*: Croquetas naturales sin grano. $1,599.00`,
        `*Para Luna:*\nNo tengo croquetas de cachorro de raza chica. La más cercana es para adulto de raza chica:\n• *${PRODUCTS[1].name}*: Croquetas naturales sin grano. $199.00`,
        '¿Cuáles te gustaría llevar?',
      ].join('\n\n'),
    );
    expect(out.reply).not.toContain('raza pequeña');
    expect(out.reply).not.toContain('¿Te lo agrego al carrito?');
    // S18a: one synonym search, only for the query that found nothing.
    expect(h.api.searchCatalog.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      'croquetas perro adulto raza grande',
      'croquetas perro cachorro raza pequeña',
      'perro cachorro raza pequeña',
      'cachorro',
      'pequeña',
      'raza chica',
    ]);
  });
});

describe('T15 traceQuery', () => {
  it('JSON-quotes the query and keeps it at most 80 chars', () => {
    expect(traceQuery('croquetas  perro\nchica')).toBe(
      '"croquetas perro chica"',
    );
    const long = traceQuery(`croquetas "premium" ${'x'.repeat(200)}`);
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.startsWith('"croquetas \\"premium\\" x')).toBe(true);
    expect(JSON.parse(long)).toEqual(expect.any(String));
  });
});
