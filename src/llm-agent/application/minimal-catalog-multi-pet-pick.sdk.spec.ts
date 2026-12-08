import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import { ConversationGates } from '../../conversation-gates/application/conversation-gates';
import { InMemoryConversationGateStore } from '../../conversation-gates/infrastructure/in-memory-conversation-gate.store';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import { CustomerProfileService } from '../../customer-profile/application/customer-profile.service';
import type {
  CustomerPetsService,
  KnownPet,
} from '../../customer-profile/application/customer-pets.service';
import { InMemoryCustomerProfileStore } from '../../customer-profile/infrastructure/in-memory-customer-profile.store';
import {
  toCatalogItem,
  toStockCheck,
  type FixtureProduct,
} from '../../../scripts/eval/fixtures/catalog';
import type { CustomerReplyInteractive } from '../domain/customer-reply';
import { MinimalCartSelections } from '../domain/minimal-cart-selections';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { CostGuardService } from './cost-guard.service';
import { MinimalCartService } from './minimal-cart.service';
import { MinimalCatalogAgentService } from './minimal-catalog-agent.service';

/**
 * odd/tasks/audit-fixes.md T17 (S19), live 2026-12-08: after «*Para Max:*»
 * (one product) and «*Para Luna:*» (two products, one with three
 * presentations) + «¿Cuáles te gustaría llevar?», the customer wrote «Me
 * gustaria llevar las dos por favor.» and got the generic «No pude confirmar
 * esa operación…». «Las dos» after per-pet sections is one item per pet:
 * the unambiguous pet is added (for that pet), the other one is asked.
 */
const SENDER = '5215550009999';
const NOW = new Date('2026-12-08T17:00:00.000Z');
const MAX_ID = 'a0000000-0000-4000-8000-0000000009a1';
const LUNA_ID = 'a0000000-0000-4000-8000-0000000009a2';
const GRANDE = 'a0000000-0000-4000-8000-000000000911';
const CHICA = 'a0000000-0000-4000-8000-000000000912';
const PROPLAN = 'a0000000-0000-4000-8000-000000000913';
const PROPLAN_1 = 'b0000000-0000-4000-8000-000000091301';
const PROPLAN_3 = 'b0000000-0000-4000-8000-000000091302';
const PROPLAN_7 = 'b0000000-0000-4000-8000-000000091303';
const GATO = 'a0000000-0000-4000-8000-000000000914';
const ARENA = 'a0000000-0000-4000-8000-000000000915';

const simple = (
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
const P_GRANDE = simple(
  GRANDE,
  '[PRUEBA] Croquetas Naturales Sin Grano de Salmón y Camote para Perros Adultos de Raza Grande 18 kg',
  159900,
);
const P_CHICA = simple(
  CHICA,
  '[PRUEBA] Croquetas Naturales Sin Grano de Salmón y Camote para Perros Adultos de Raza Chica 18 kg',
  19900,
);
const variant = (variantId: string, value: string, priceCents: number) => ({
  variantId,
  option: 'Presentación',
  value,
  priceCents,
  status: 'available' as const,
  quantity: 10,
});
const P_PROPLAN: FixtureProduct = {
  productId: PROPLAN,
  name: 'Pro Plan Adulto Razas Pequeñas',
  brand: 'Pro Plan',
  description: 'Croquetas para perro adulto de raza chica.',
  priceCents: null,
  status: 'available',
  quantity: 30,
  variants: [
    variant(PROPLAN_1, '1 kg', 27900),
    variant(PROPLAN_3, '3 kg', 71900),
    variant(PROPLAN_7, '7.5 kg', 152900),
  ],
};
const P_GATO = simple(
  GATO,
  'Croquetas Naturales para Gato Adulto Raza Chica 2 kg',
  29900,
);
const P_ARENA: FixtureProduct = {
  ...simple(ARENA, 'Arena Aglutinante para Gato 10 kg', 24900),
  description: 'Arena aglutinante.',
};
const PRODUCTS = [P_GRANDE, P_CHICA, P_PROPLAN, P_GATO, P_ARENA];
const unitPrice = (productId: string, variantId?: string | null): number => {
  const product = PRODUCTS.find((p) => p.productId === productId);
  if (product === undefined) return 0;
  return (
    product.variants.find((v) => v.variantId === variantId)?.priceCents ??
    product.priceCents ??
    0
  );
};

const registry = new MinimalCartSelections(SENDER);
const ref = (productId: string, variantId?: string): string => {
  const reference = registry.register({
    productId,
    productName: 'Fixture',
    ...(variantId === undefined
      ? {}
      : { variantId, variantName: 'Fixture variant' }),
  });
  if (reference === null) throw new Error('fixture ref');
  return reference;
};

const step = (content: unknown[], finish = 'tool-calls') => ({
  content,
  finishReason: { unified: finish, raw: undefined },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  warnings: [],
});
const toolCall = (toolName: string, input: unknown) => ({
  type: 'tool-call',
  toolCallId: `${toolName}-${Math.random()}`,
  toolName,
  input: JSON.stringify(input),
});
const call = (toolName: string, input: unknown = {}) =>
  step([toolCall(toolName, input)]);
const search = (q: string, forPet?: string) =>
  toolCall('searchCatalog', forPet === undefined ? { q } : { q, forPet });
const say = (text = 'ok') => step([{ type: 'text', text }], 'stop');
const adjust = (
  selectionRef: string,
  delta: number | null = null,
  quantityText: string | null = null,
) =>
  call('adjustCartItem', {
    selectionRef,
    delta,
    quantityText,
    continuation: false,
  });

const backend = (id: string, name: string): KnownPet => ({
  ref: `backend:${id}`,
  name,
  source: 'backend',
});

/** Pets loaded this turn: the customer's two backend pets (or local ones). */
function petsStub(known: KnownPet[]): CustomerPetsService {
  return {
    prepare: jest.fn().mockResolvedValue(undefined),
    capture: jest.fn().mockResolvedValue(undefined),
    promptLines: jest.fn().mockReturnValue([]),
    afterCheckout: jest.fn().mockResolvedValue(undefined),
    knownPets: jest.fn().mockReturnValue(known),
    knownPetsByRecency: jest.fn().mockReturnValue(known),
    chosenPetPromptLine: jest.fn().mockReturnValue(null),
    ambiguousEntries: jest.fn().mockReturnValue([]),
    petsLoaded: jest.fn().mockReturnValue(true),
  } as unknown as CustomerPetsService;
}

type Line = {
  productId: string;
  variantId?: string;
  quantity: number;
  pet?: { id: string; name: string };
};

function harness(
  known: KnownPet[] = [backend(MAX_ID, 'Max'), backend(LUNA_ID, 'Luna')],
  find: (q: string) => FixtureProduct[] = (q) =>
    /grande/i.test(q)
      ? [P_GRANDE]
      : /gato|arena/i.test(q)
        ? [P_GATO, P_ARENA]
        : [P_CHICA, P_PROPLAN],
) {
  const store = new InMemoryConversationStore();
  const api = {
    searchCatalog: jest.fn(async (q: string) => find(q).map(toCatalogItem)),
    getStock: jest.fn(async (productId: string) => {
      const found = PRODUCTS.find((p) => p.productId === productId);
      if (found === undefined) throw new Error('404');
      return toStockCheck(found);
    }),
    evaluateCart: jest.fn(
      async (
        items: Array<{
          productId: string;
          variantId?: string;
          quantity: number;
        }>,
      ) => ({
        items: items.map((item) => {
          const unit = unitPrice(item.productId, item.variantId);
          return {
            productId: item.productId,
            variantId: item.variantId ?? null,
            quantity: item.quantity,
            unitPriceCents: unit,
            originalPriceCents: unit * item.quantity,
            finalPriceCents: unit * item.quantity,
            discountAmountCents: 0,
            appliedPromotionTitle: null,
          };
        }),
        promotionEvaluationStatus: 'fully_evaluated',
      }),
    ),
  };
  const client = api as unknown as ChatbotApiClient;
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId'
        ? ''
        : { model: 'm', maxSteps: 6, historyTurns: 12 },
  } as unknown as ConfigService;
  let script: unknown[] = [];
  const generate: GenerateTextFn = async (input) =>
    generateText({
      ...input,
      model: new MockLanguageModelV4({ doGenerate: script } as never),
    });
  const profiles = new CustomerProfileService(
    new InMemoryCustomerProfileStore(),
    () => NOW,
  );
  const agent = new MinimalCatalogAgentService(
    client,
    generate,
    new CostGuardService(100000),
    config,
    new InMemoryMinimalCatalogSessionStore(),
    undefined,
    undefined,
    new MinimalCartService(client, store),
    undefined,
    undefined,
    undefined,
    profiles,
    new ConversationGates(new InMemoryConversationGateStore(() => NOW), () =>
      NOW.getTime(),
    ),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    petsStub(known),
  );
  let n = 0;
  const send = async (
    text: string,
    steps: unknown[] = [say()],
    interactiveReplyId?: string,
  ) => {
    script = steps;
    const result = await agent.tryHandle({
      senderId: SENDER,
      text,
      inboundEvent: {
        senderId: SENDER,
        messageId: `wamid.${(n += 1)}`,
        receivingPhoneNumberId: '123456789012345',
      },
      ...(interactiveReplyId === undefined ? {} : { interactiveReplyId }),
    });
    if (result.kind !== 'handled') throw new Error('reply');
    result.onSent?.();
    return result as {
      reply: string;
      interactive?: CustomerReplyInteractive;
    };
  };
  const cart = async () =>
    (await store.get(SENDER))?.data.minimalCart as
      | { items: Line[]; currentPet?: { id: string; name: string } }
      | undefined;
  const lines = async () =>
    ((await cart())?.items ?? []).map((item) => ({
      productId: item.productId,
      variantId: item.variantId ?? null,
      quantity: item.quantity,
      pet: item.pet?.name ?? null,
    }));
  return { send, cart, lines, api };
}

type Harness = ReturnType<typeof harness>;

/** The live per-pet options: Max one product, Luna two (Pro Plan × 3). */
const showPerPet = async (h: Harness) => {
  const out = await h.send(
    '¿Qué croquetas me recomiendas para Max y para Luna? Los dos son adultos, Max es grande y Luna chiquita.',
    [
      step([
        search('croquetas perro adulto raza grande', 'Max'),
        search('croquetas perro adulto raza chica', 'Luna'),
      ]),
      say(),
    ],
  );
  expect(out.reply).toContain(`*Para Max:*\n• *${P_GRANDE.name}*`);
  expect(out.reply).toContain(`*Para Luna:*\n• *${P_CHICA.name}*`);
  expect(out.reply).toContain(`• *${P_PROPLAN.name}*`);
  expect(out.reply.endsWith('¿Cuáles te gustaría llevar?')).toBe(true);
  return out;
};

const rows = (interactive: CustomerReplyInteractive | undefined) =>
  interactive?.type === 'list' ? interactive.rows : [];
const buttons = (interactive: CustomerReplyInteractive | undefined) =>
  interactive?.type === 'buttons'
    ? interactive.buttons.map((button) => button.id.split(':')[0])
    : [];

const GENERIC = /No pude confirmar esa operación/;
const TU_NEXT = '¿Quieres agregar algo más o seguimos con tu compra?';
const ASK_LUNA = `Listo, te agregué lo de Max. Para Luna tengo dos opciones: ${P_CHICA.name} o ${P_PROPLAN.name}. ¿Cuál prefieres?`;

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('T17 «las dos» after per-pet sections (S19)', () => {
  const MODEL_TURNS: Array<[string, unknown[]]> = [
    // Live: the model announced the add without a cart tool.
    ['claims without a tool', [say('¡Perfecto! Voy a agregar las dos.')]],
    ['plain text, no tool', [say('Claro.')]],
    // «las dos» read as a count on one product never writes two units.
    [
      'two units of one product',
      [adjust(ref(CHICA), 2, 'dos'), say('Listo, agregué las dos.')],
    ],
    // Production trace 7191c946: two denied checkStock, two ok, then four
    // adds rejected with citation_not_literal (paraphrased «las dos»).
    [
      'trace 7191c946: checkStock ×4 then adds rejected as citation_not_literal',
      [
        step([
          toolCall('checkStock', { productId: 'Max' }),
          toolCall('checkStock', { productId: 'Luna' }),
        ]),
        step([
          toolCall('checkStock', { productId: GRANDE }),
          toolCall('checkStock', { productId: CHICA }),
        ]),
        step([
          toolCall('adjustCartItem', {
            selectionRef: ref(GRANDE),
            delta: 1,
            quantityText: 'una de cada una',
            continuation: false,
          }),
          toolCall('adjustCartItem', {
            selectionRef: ref(CHICA),
            delta: 1,
            quantityText: 'una de cada una',
            continuation: false,
          }),
        ]),
        step([
          toolCall('adjustCartItem', {
            selectionRef: ref(GRANDE),
            delta: 1,
            quantityText: 'una para Max',
            continuation: false,
          }),
          toolCall('adjustCartItem', {
            selectionRef: ref(CHICA),
            delta: 1,
            quantityText: 'una para Luna',
            continuation: false,
          }),
        ]),
        say('Listo, agregué las dos.'),
      ],
    ],
    [
      'one cart call per pet',
      [
        step([
          toolCall('adjustCartItem', {
            selectionRef: ref(GRANDE),
            delta: null,
            quantityText: null,
            continuation: false,
          }),
          toolCall('adjustCartItem', {
            selectionRef: ref(CHICA),
            delta: null,
            quantityText: null,
            continuation: false,
          }),
        ]),
        say('Listo.'),
      ],
    ],
  ];

  it.each(MODEL_TURNS)(
    'model %s → Max added for Max, Luna asked with one row per option',
    async (_label, steps) => {
      const h = harness();
      await showPerPet(h);
      const out = await h.send('Me gustaria llevar las dos por favor.', steps);
      expect(out.reply).not.toMatch(GENERIC);
      expect(out.reply).toBe(ASK_LUNA);
      expect(rows(out.interactive).map((row) => row.id)).toEqual([
        `pick_product:${ref(CHICA)}`,
        `pick_product:${ref(PROPLAN)}`,
      ]);
      expect(await h.lines()).toEqual([
        { productId: GRANDE, variantId: null, quantity: 1, pet: 'Max' },
      ]);
    },
  );

  it('tapping Pro Plan asks its presentation; the presentation tap adds it for Luna with the cart and next step', async () => {
    const h = harness();
    await showPerPet(h);
    const asked = await h.send('Me gustaria llevar las dos por favor.', [
      say('¡Perfecto! Voy a agregar las dos.'),
    ]);
    const proPlan = rows(asked.interactive).find((row) =>
      row.id.endsWith(ref(PROPLAN)),
    );
    expect(proPlan).toBeDefined();
    const presentation = await h.send(
      proPlan!.title,
      [adjust(ref(PROPLAN)), say('Listo.')],
      proPlan!.id,
    );
    expect(presentation.reply).not.toMatch(GENERIC);
    expect(presentation.reply).toBe(
      '¿Qué presentación quieres agregar: 1 kg, 3 kg o 7.5 kg? No modifiqué el carrito.',
    );
    const three = rows(presentation.interactive).find(
      (row) => row.id === `pick_variant:${ref(PROPLAN, PROPLAN_3)}`,
    );
    expect(three).toBeDefined();
    const added = await h.send(
      three!.title,
      [adjust(ref(PROPLAN, PROPLAN_3)), say('Listo.')],
      three!.id,
    );
    expect(await h.lines()).toEqual([
      { productId: GRANDE, variantId: null, quantity: 1, pet: 'Max' },
      { productId: PROPLAN, variantId: PROPLAN_3, quantity: 1, pet: 'Luna' },
    ]);
    expect(added.reply).toContain('(para Max)');
    expect(added.reply).toContain('(para Luna)');
    expect(added.reply.endsWith(TU_NEXT)).toBe(true);
    expect(buttons(added.interactive)).toContain('cart_continue');
  });

  it('typing Luna’s single-presentation option adds it for Luna', async () => {
    const h = harness();
    await showPerPet(h);
    await h.send('Me gustaria llevar las dos por favor.', [say('Claro.')]);
    const added = await h.send('la de raza chica 18 kg', [say('Listo.')]);
    expect(added.reply).not.toMatch(GENERIC);
    expect(await h.lines()).toEqual([
      { productId: GRANDE, variantId: null, quantity: 1, pet: 'Max' },
      { productId: CHICA, variantId: null, quantity: 1, pet: 'Luna' },
    ]);
    expect(added.reply).toContain('(para Luna)');
    expect(added.reply.endsWith(TU_NEXT)).toBe(true);
  });

  it('each pet with exactly one single-presentation product: «ambas» adds both lines at once', async () => {
    const h = harness(undefined, (q) =>
      /grande/i.test(q) ? [P_GRANDE] : [P_CHICA],
    );
    const options = await h.send(
      '¿Qué croquetas me recomiendas para Max y para Luna?',
      [
        step([
          search('croquetas perro adulto raza grande', 'Max'),
          search('croquetas perro adulto raza chica', 'Luna'),
        ]),
        say(),
      ],
    );
    expect(options.reply).toContain('*Para Luna:*');
    const out = await h.send('ambas, por favor', [say('Claro.')]);
    expect(out.reply).not.toMatch(GENERIC);
    expect(
      out.reply.startsWith('Listo, te agregué lo de Max y lo de Luna.'),
    ).toBe(true);
    expect(out.reply).toContain('(para Max)');
    expect(out.reply).toContain('(para Luna)');
    expect(out.reply.endsWith(TU_NEXT)).toBe(true);
    expect(buttons(out.interactive)).toContain('cart_continue');
    expect(await h.lines()).toEqual([
      { productId: GRANDE, variantId: null, quantity: 1, pet: 'Max' },
      { productId: CHICA, variantId: null, quantity: 1, pet: 'Luna' },
    ]);
  });

  it('a pet label that maps to no backend pet still adds the item (no label)', async () => {
    const h = harness(
      [
        { ref: 'local:1', name: 'Max', source: 'local' },
        { ref: 'local:2', name: 'Luna', source: 'local' },
      ],
      (q) => (/grande/i.test(q) ? [P_GRANDE] : [P_CHICA]),
    );
    await h.send('¿Qué croquetas me recomiendas para Max y para Luna?', [
      step([
        search('croquetas perro adulto raza grande', 'Max'),
        search('croquetas perro adulto raza chica', 'Luna'),
      ]),
      say(),
    ]);
    const out = await h.send('una para cada uno', [say('Claro.')]);
    expect(out.reply).not.toMatch(GENERIC);
    expect(out.reply).not.toContain('(para');
    expect(await h.lines()).toEqual([
      { productId: GRANDE, variantId: null, quantity: 1, pet: null },
      { productId: CHICA, variantId: null, quantity: 1, pet: null },
    ]);
  });

  it('negative: «las dos» after a non-pet options list keeps today’s behaviour', async () => {
    const h = harness();
    const options = await h.send('¿Tienes cosas para gato?', [
      step([search('gato')]),
      say(),
    ]);
    expect(options.reply).not.toContain('*Para ');
    const out = await h.send('Me gustaria llevar las dos por favor.', [
      say('¿Cuántas de cada una quieres?'),
    ]);
    expect(out.reply).toBe('¿Cuántas de cada una quieres?');
    expect(await h.lines()).toEqual([]);
  });
});
