import type { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import { EvalFakeApi } from '../../../scripts/eval/fixtures/fake-api';
import { applyCustomerStyle } from '../domain/customer-style';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { CostGuardService } from './cost-guard.service';
import { MinimalCartService } from './minimal-cart.service';
import {
  LOCATION_PIN_ATTACHED_ASK_REPLY,
  LOCATION_PIN_CART_REPLY,
  LOCATION_PIN_DELIVERY_KNOWN_REPLY,
  LOCATION_PIN_GENERIC_REPLY,
  MinimalCatalogAgentService,
} from './minimal-catalog-agent.service';
import {
  MinimalCheckoutService,
  type MinimalCheckoutDetailsPatch,
} from './minimal-checkout.service';

/**
 * natural-language T21 (S24a): a 📍 location pin gets a reply instead of
 * silence. While delivery data are being collected (a new address still
 * missing fields) it becomes the address's visual reference (a Google Maps
 * link: the backend address has no coordinate fields) and the bot asks the
 * written address; otherwise a thanks and the written-address question.
 */
const SENDER = '5215550001111';
const LAT = 19.432608;
const LNG = -99.133209;
const MAPS = 'https://maps.google.com/?q=19.432608,-99.133209';

const patch = (
  fields: Partial<MinimalCheckoutDetailsPatch>,
): MinimalCheckoutDetailsPatch => ({
  firstName: null,
  lastName: null,
  label: null,
  street: null,
  exteriorNumber: null,
  interiorNumber: null,
  zipCode: null,
  neighborhood: null,
  municipality: null,
  city: null,
  state: null,
  visualReferences: null,
  carrierPhone: null,
  useNewAddress: true,
  ...fields,
});

function harness() {
  const api = new EvalFakeApi({ kind: 'new' });
  const store = new InMemoryConversationStore();
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId'
        ? ''
        : { model: 'm', maxSteps: 6, historyTurns: 12 },
  } as unknown as ConfigService;
  const cart = new MinimalCartService(api, store);
  const checkout = new MinimalCheckoutService(api, store);
  const seen: unknown[] = [];
  const generate: GenerateTextFn = async (input) => {
    seen.push(input);
    return generateText({
      ...input,
      model: new MockLanguageModelV4({
        doGenerate: [
          {
            content: [{ type: 'text', text: 'ok' }],
            finishReason: { unified: 'stop', raw: undefined },
            usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
            warnings: [],
          },
        ],
      } as never),
    });
  };
  const agent = new MinimalCatalogAgentService(
    api,
    generate,
    new CostGuardService(100000),
    config,
    new InMemoryMinimalCatalogSessionStore(),
    undefined,
    undefined,
    cart,
    checkout,
  );
  const draft = async () =>
    (await store.get(SENDER))?.data.minimalCheckoutDraft as
      | { address: { kind: string; fields?: Record<string, unknown> } }
      | undefined;
  const pin = (latitude = LAT, longitude = LNG) =>
    agent.answerLocationPin({ senderId: SENDER, latitude, longitude });
  return { agent, cart, checkout, draft, pin, seen };
}

describe('S24a: a location pin gets a reply', () => {
  it('no purchase in progress: the thanks and the written-address question', async () => {
    const h = harness();
    expect(await h.pin()).toBe(LOCATION_PIN_GENERIC_REPLY);
    expect(LOCATION_PIN_GENERIC_REPLY).toBe(
      'Gracias por su ubicación. ¿Es para un envío? Me ayuda con la dirección escrita (calle, número, colonia y CP).',
    );
    expect(h.seen).toHaveLength(0);
  });

  it('a new address still being collected: attached as visual reference (maps link), asks the written address', async () => {
    const h = harness();
    await h.checkout.updateDetails(SENDER, patch({ firstName: 'Ana' }));
    expect(await h.pin()).toBe(LOCATION_PIN_ATTACHED_ASK_REPLY);
    const stored = await h.draft();
    expect(stored?.address.kind).toBe('new');
    expect(stored?.address.fields?.visualReferences).toBe(
      `Ubicación compartida por WhatsApp: ${MAPS}`,
    );
  });

  it('keeps the visual references the customer already gave, and a second pin replaces the old link', async () => {
    const h = harness();
    await h.checkout.updateDetails(
      SENDER,
      patch({ firstName: 'Ana', visualReferences: 'Portón negro' }),
    );
    await h.pin(19.5, -99.2);
    await h.pin();
    expect((await h.draft())?.address.fields?.visualReferences).toBe(
      `Portón negro · Ubicación compartida por WhatsApp: ${MAPS}`,
    );
  });

  it('a complete written address is never changed by a pin', async () => {
    const h = harness();
    await h.checkout.updateDetails(
      SENDER,
      patch({
        firstName: 'Ana',
        street: 'Av. Juárez',
        exteriorNumber: '10',
        neighborhood: 'Centro',
        zipCode: '06000',
        state: 'Ciudad de México',
        municipality: 'Cuauhtémoc',
      }),
    );
    const before = JSON.stringify(await h.draft());
    expect(await h.pin()).toBe(LOCATION_PIN_DELIVERY_KNOWN_REPLY);
    expect(JSON.stringify(await h.draft())).toBe(before);
  });

  it('a cart and no delivery data yet: thanks as a reference and asks the written address', async () => {
    const h = harness();
    const product = 'a0000000-0000-4000-8000-000000000001';
    await h.cart.setItem(
      SENDER,
      { productId: product, quantity: 1 },
      new Set([product]),
    );
    expect(await h.pin()).toBe(LOCATION_PIN_CART_REPLY);
    expect(await h.draft()).toBeUndefined();
  });

  it('a pin without coordinates still gets the generic reply', async () => {
    const h = harness();
    await h.checkout.updateDetails(SENDER, patch({ firstName: 'Ana' }));
    expect(await h.agent.answerLocationPin({ senderId: SENDER })).toBe(
      LOCATION_PIN_GENERIC_REPLY,
    );
    expect((await h.draft())?.address.fields?.visualReferences).toBeNull();
  });

  it('tú customers get the tú copy', () => {
    const tu = { register: 'tu', emojis: false, tone: 'casual' } as const;
    for (const copy of [
      LOCATION_PIN_GENERIC_REPLY,
      LOCATION_PIN_ATTACHED_ASK_REPLY,
      LOCATION_PIN_CART_REPLY,
      LOCATION_PIN_DELIVERY_KNOWN_REPLY,
    ])
      expect(applyCustomerStyle(copy, tu)).not.toMatch(
        /\b(?:su|usted|Me ayuda|escríbamela)\b/,
      );
  });
});
