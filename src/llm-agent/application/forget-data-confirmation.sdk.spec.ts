import type { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import { CustomerProfileService } from '../../customer-profile/application/customer-profile.service';
import type { CustomerPetsService } from '../../customer-profile/application/customer-pets.service';
import { InMemoryCustomerProfileStore } from '../../customer-profile/infrastructure/in-memory-customer-profile.store';
import { EvalFakeApi } from '../../../scripts/eval/fixtures/fake-api';
import { applyCustomerStyle } from '../domain/customer-style';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { CostGuardService } from './cost-guard.service';
import { MinimalCartService } from './minimal-cart.service';
import {
  FORGET_MY_DATA_CONFIRM_PROMPT,
  FORGET_MY_DATA_CONFIRM_TTL_MS,
  FORGET_MY_DATA_KEPT_REPLY,
  FORGET_MY_DATA_REPLY,
  MinimalCatalogAgentService,
} from './minimal-catalog-agent.service';

/**
 * natural-language T1 S4(a): «borra mis datos» (or any forget-data request,
 * including «borra mis datos de la tarjeta») asks a confirmation with
 * buttons first; only a clear yes deletes the profile and the pets. The
 * pending confirmation is process-local with a short TTL and fails closed:
 * without it (restart, expiry, another message) a «sí» deletes nothing.
 */
const SENDER = '5215550001111';
const T0 = Date.parse('2026-11-07T12:00:00.000Z');
const USTED = { register: 'usted', emojis: false, tone: 'neutral' } as const;
const TU = { register: 'tu', emojis: false, tone: 'casual' } as const;
const YES_ID = 'forget_data:yes';
const NO_ID = 'forget_data:no';

const step = (content: unknown[], finish = 'tool-calls') => ({
  content,
  finishReason: { unified: finish, raw: undefined },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  warnings: [],
});
const say = (text = 'Texto del modelo.') =>
  step([{ type: 'text', text }], 'stop');

function harness() {
  let now = T0;
  const api = new EvalFakeApi({ kind: 'new' });
  const profileStore = new InMemoryCustomerProfileStore();
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId'
        ? ''
        : { model: 'm', maxSteps: 6, historyTurns: 12 },
  } as unknown as ConfigService;
  const seen: unknown[] = [];
  const generate: GenerateTextFn = async (input) => {
    seen.push(input);
    return generateText({
      ...input,
      model: new MockLanguageModelV4({ doGenerate: [say()] } as never),
    });
  };
  const profiles = new CustomerProfileService(
    profileStore,
    () => new Date(now),
  );
  const pets = {
    prepare: jest.fn(() => Promise.resolve()),
    capture: jest.fn(() => Promise.resolve()),
    promptLines: jest.fn(() => null),
    afterCheckout: jest.fn(() => Promise.resolve()),
    forgetAll: jest.fn(() => Promise.resolve()),
  };
  const agent = new MinimalCatalogAgentService(
    api,
    generate,
    new CostGuardService(100000),
    config,
    new InMemoryMinimalCatalogSessionStore(),
    undefined,
    undefined,
    new MinimalCartService(api, new InMemoryConversationStore()),
    undefined,
    undefined,
    undefined,
    profiles,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    pets as unknown as CustomerPetsService,
  );
  const turn = (text: string, interactiveReplyId?: string) =>
    agent.tryHandle({
      senderId: SENDER,
      text,
      ...(interactiveReplyId === undefined ? {} : { interactiveReplyId }),
    });
  const seed = () =>
    profileStore.upsert(SENDER, { preferredName: 'Anita' }, new Date(now));
  return {
    agent,
    profileStore,
    pets,
    seen,
    seed,
    turn,
    advance: (ms: number) => {
      now += ms;
    },
    forgotten: async () =>
      (await profileStore.read(SENDER)) === null &&
      pets.forgetAll.mock.calls.length > 0,
  };
}

const confirmPrompt = applyCustomerStyle(FORGET_MY_DATA_CONFIRM_PROMPT, USTED);

describe('S4a: a forget-data request asks a confirmation first', () => {
  it.each([
    'olvida mis datos',
    'borra mis datos de la tarjeta',
    'elimina mis datos de facturación',
    'Hola, quiero que borren mis datos',
    'oye eliminen mis datos por favor',
    'olvidate de mis datos',
    '¿puedes borrar mis datos?',
    'bórrame mis datos porfa',
    'buenas tardes, borren toda mi información',
    'elimina mi informacion',
  ])('%j deletes nothing and asks with [Sí, borrar] [No]', async (text) => {
    const h = harness();
    await h.seed();
    const asked = await h.turn(text);
    // Usted or tú (per the message), never a mixed register.
    const style = asked.reply === confirmPrompt ? USTED : TU;
    expect(asked.reply).toBe(
      applyCustomerStyle(FORGET_MY_DATA_CONFIRM_PROMPT, style),
    );
    expect(asked.interactive).toEqual({
      type: 'buttons',
      buttons: [
        { id: YES_ID, title: 'Sí, borrar' },
        { id: NO_ID, title: 'No' },
      ],
      prompt: applyCustomerStyle('¿Borro sus datos?', style),
    });
    expect(h.seen).toHaveLength(0);
    await expect(h.profileStore.read(SENDER)).resolves.not.toBeNull();
    expect(h.pets.forgetAll).not.toHaveBeenCalled();
  });

  it('the prompt names what is deleted and says it cannot be undone', () => {
    expect(FORGET_MY_DATA_CONFIRM_PROMPT).toContain('nombre');
    expect(FORGET_MY_DATA_CONFIRM_PROMPT).toContain('mascotas');
    expect(FORGET_MY_DATA_CONFIRM_PROMPT).toContain('no se podrá deshacer');
  });
});

describe('S4a: only a clear yes deletes', () => {
  it.each([
    ['the tapped [Sí, borrar]', 'SÍ', YES_ID],
    ['a bare «sí»', 'sí', undefined],
    ['«si»', 'si', undefined],
    ['«Sí, por favor»', 'Sí, por favor', undefined],
    ['«claro que sí»', 'claro que sí', undefined],
    ['«dale»', 'dale', undefined],
    ['«ok»', 'ok', undefined],
    ['«sí, bórralos»', 'sí, bórralos', undefined],
    ['«👍»', '👍', undefined],
  ])('%s deletes the profile and the pets', async (_label, text, id) => {
    const h = harness();
    await h.seed();
    await h.turn('borra mis datos');
    const done = await h.turn(text, id);
    expect(done.reply).toBe(applyCustomerStyle(FORGET_MY_DATA_REPLY, USTED));
    expect(await h.forgotten()).toBe(true);
    expect(h.seen).toHaveLength(0);
  });

  it.each([
    ['the tapped [No]', 'No', NO_ID],
    ['«no»', 'no', undefined],
    ['«mejor no»', 'mejor no', undefined],
    ['«no, gracias»', 'no, gracias', undefined],
    ['«nel»', 'nel', undefined],
    ['«ahorita no»', 'ahorita no', undefined],
    ['«todavía no»', 'todavía no', undefined],
    ['«no quiero»', 'no quiero', undefined],
  ])('%s keeps everything', async (_label, text, id) => {
    const h = harness();
    await h.seed();
    await h.turn('borra mis datos de la tarjeta');
    const kept = await h.turn(text, id);
    expect(kept.reply).toBe(
      applyCustomerStyle(FORGET_MY_DATA_KEPT_REPLY, USTED),
    );
    await expect(h.profileStore.read(SENDER)).resolves.not.toBeNull();
    expect(h.pets.forgetAll).not.toHaveBeenCalled();
  });

  it.each([
    '¿qué datos tienes de mí?',
    'solo los de la tarjeta',
    'sí pero solo la tarjeta',
    'espera',
    'quiero croquetas para perro',
    'hola',
    'sí, ¿y mis pedidos?',
    'mmm',
  ])(
    '%j is no answer: nothing is deleted and the turn goes on',
    async (text) => {
      const h = harness();
      await h.seed();
      await h.turn('borra mis datos');
      await h.turn(text);
      expect(h.seen).toHaveLength(1);
      await expect(h.profileStore.read(SENDER)).resolves.not.toBeNull();
      // The question is spent: a later «sí» deletes nothing.
      await h.turn('sí');
      await expect(h.profileStore.read(SENDER)).resolves.not.toBeNull();
      expect(h.pets.forgetAll).not.toHaveBeenCalled();
    },
  );

  it('a «sí» with no pending confirmation deletes nothing', async () => {
    const h = harness();
    await h.seed();
    await h.turn('sí');
    await h.turn('SÍ', YES_ID);
    await expect(h.profileStore.read(SENDER)).resolves.not.toBeNull();
    expect(h.pets.forgetAll).not.toHaveBeenCalled();
  });

  it('an expired pending confirmation deletes nothing', async () => {
    const h = harness();
    await h.seed();
    await h.turn('borra mis datos');
    h.advance(FORGET_MY_DATA_CONFIRM_TTL_MS);
    await h.turn('sí');
    await h.turn('SÍ', YES_ID);
    await expect(h.profileStore.read(SENDER)).resolves.not.toBeNull();
    expect(h.pets.forgetAll).not.toHaveBeenCalled();
  });

  it('a restart (new process) loses the pending confirmation: fails closed', async () => {
    const first = harness();
    await first.seed();
    await first.turn('borra mis datos');
    // Same stores, a fresh agent: nothing pending.
    const restarted = harness();
    await restarted.seed();
    await restarted.turn('sí');
    await expect(restarted.profileStore.read(SENDER)).resolves.not.toBeNull();
  });

  it('«mis datos de entrega» is still not a forget request (unchanged)', async () => {
    const h = harness();
    await h.seed();
    const result = await h.turn('borra mis datos de entrega');
    expect(result.reply).not.toBe(confirmPrompt);
    await expect(h.profileStore.read(SENDER)).resolves.not.toBeNull();
  });
});
