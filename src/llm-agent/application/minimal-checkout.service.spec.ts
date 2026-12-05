import { applyCustomerStyle } from '../domain/customer-style';
import { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import type {
  CheckoutContextAddress,
  CustomerCheckoutContext,
} from '../../chatbot-api/domain/dtos/checkout-context.dto';
import { InMemoryConversationStore } from '../../conversation/infrastructure/in-memory-conversation.store';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import {
  MINIMAL_CHECKOUT_AMBIGUOUS_REPLY,
  MINIMAL_CHECKOUT_CHANGED_REPLY,
  MINIMAL_CHECKOUT_CONFIRMED_REPLY,
  MINIMAL_CHECKOUT_DECLINED_REPLY,
  MINIMAL_CHECKOUT_NOT_CONFIRMED_REPLY,
} from '../domain/minimal-checkout-confirmation';
import { CostGuardService } from './cost-guard.service';
import { CART_OPERATION_CLARIFICATION } from './minimal-cart-conversation';
import {
  CHECKOUT_TOOL_CLARIFICATION,
  MinimalCatalogAgentService,
} from './minimal-catalog-agent.service';
import { MinimalCartService } from './minimal-cart.service';
import {
  MINIMAL_CHECKOUT_ADDRESS_REQUIRED_REPLY,
  MINIMAL_CHECKOUT_INCOMPLETE_REPLY,
  MINIMAL_CHECKOUT_LOOKUP_UNAVAILABLE_REPLY,
  MINIMAL_CHECKOUT_RESELECT_REPLY,
  MinimalCheckoutService,
  type MinimalCheckoutDetailsPatch,
} from './minimal-checkout.service';
import type { MinimalExpirationRequestService } from './minimal-expiration-request.service';
import type { MinimalRestockRequestService } from './minimal-restock-request.service';

const SENDER = '5215550001111';
const OTHER = '5215550002222';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const ADDRESS = '33333333-3333-4333-8333-333333333333';
const ADDRESS_2 = '44444444-4444-4444-8444-444444444444';
const VERSION = '2026-10-01T00:00:00.000Z';
const EVENT = (messageId: string, senderId = SENDER) => ({
  receivingPhoneNumberId: '123456789012345',
  senderId,
  messageId,
});

const savedAddress = (
  overrides: Partial<CheckoutContextAddress> = {},
): CheckoutContextAddress => ({
  id: ADDRESS,
  version: VERSION,
  label: 'Casa',
  street: 'Av. Juárez',
  exteriorNumber: '10',
  interiorNumber: null,
  zipCode: '06000',
  neighborhood: 'Centro',
  municipality: 'Cuauhtémoc',
  city: null,
  state: 'Ciudad de México',
  visualReferences: null,
  carrierPhone: null,
  ...overrides,
});
const unique = (
  addresses: CheckoutContextAddress[] = [savedAddress()],
  nextAfterAddressId: string | null = null,
): CustomerCheckoutContext => ({
  status: 'unique',
  customer: { customerId: CUSTOMER, firstName: 'Ana', lastName: null },
  addresses,
  nextAfterAddressId,
});
const absent = (
  status: 'not_found' | 'ambiguous',
): CustomerCheckoutContext => ({
  status,
  customer: null,
  addresses: [],
  nextAfterAddressId: null,
});

const DETAILS_KEYS = [
  'firstName',
  'lastName',
  'label',
  'street',
  'exteriorNumber',
  'interiorNumber',
  'zipCode',
  'neighborhood',
  'municipality',
  'city',
  'state',
  'visualReferences',
  'carrierPhone',
] as const;
const details = (
  values: Partial<Record<(typeof DETAILS_KEYS)[number], string>>,
  useNewAddress = true,
): MinimalCheckoutDetailsPatch =>
  ({
    ...Object.fromEntries(
      DETAILS_KEYS.map((key) => [key, values[key] ?? null]),
    ),
    useNewAddress,
  }) as MinimalCheckoutDetailsPatch;
const COMPLETE = {
  firstName: 'Ana',
  street: 'Calle 5',
  exteriorNumber: 'S/N',
  neighborhood: 'Roma',
  zipCode: '06700',
  city: 'CDMX',
  state: 'Ciudad de México',
};

const step = (content: unknown[], finish = 'tool-calls') => ({
  content,
  finishReason: { unified: finish, raw: undefined },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  warnings: [],
});
const call = (name: string, input: unknown = {}) =>
  step([
    {
      type: 'tool-call',
      toolCallId: `${name}-${Math.random()}`,
      toolName: name,
      input: JSON.stringify(input),
    },
  ]);
const say = (text = 'Listo.') => step([{ type: 'text', text }], 'stop');

function setup(
  options: {
    checkout?: boolean;
    context?: () => Promise<unknown>;
    restock?: MinimalRestockRequestService;
    expiration?: MinimalExpirationRequestService;
  } = {},
) {
  const store = new InMemoryConversationStore();
  const getCustomerCheckoutContext = jest.fn(
    options.context ?? (() => Promise.resolve(unique())),
  );
  const forbidden = {
    upsertCustomer: jest.fn(),
    createSale: jest.fn(),
    getPaymentDetails: jest.fn(),
    cancelSale: jest.fn(),
    updateDelivery: jest.fn(),
    evaluateCart: jest.fn(),
  };
  const api = {
    searchCatalog: jest.fn().mockResolvedValue([]),
    getStock: jest.fn(),
    getCustomerCheckoutContext,
    ...forbidden,
  } as unknown as jest.Mocked<ChatbotApiClient>;
  const config = {
    get: () => ({ model: 'm', maxSteps: 5, historyTurns: 12 }),
  } as unknown as ConfigService;
  let steps: unknown[] = [];
  const seen: Array<{ system?: unknown; tools?: Record<string, unknown> }> = [];
  const outputs: unknown[] = [];
  const generate: GenerateTextFn = async (input) => {
    seen.push(input);
    const result = await generateText({
      ...input,
      model: new MockLanguageModelV4({ doGenerate: steps } as never),
    });
    outputs.push(
      ...result.steps.flatMap((s) => s.toolResults.map((r) => r.output)),
    );
    return result;
  };
  let checkout = new MinimalCheckoutService(api, store);
  const build = () =>
    new MinimalCatalogAgentService(
      api,
      generate,
      new CostGuardService(100000),
      config,
      new InMemoryMinimalCatalogSessionStore(),
      options.restock,
      options.expiration,
      new MinimalCartService(api, store),
      options.checkout === false ? undefined : checkout,
    );
  let agent = build();
  return {
    store,
    api,
    checkout: () => checkout,
    forbidden,
    getCustomerCheckoutContext,
    seen,
    outputs,
    restart: () => {
      checkout = new MinimalCheckoutService(api, store);
      agent = build();
    },
    turn: async (text: string, script: unknown[], event?: unknown) => {
      steps = script;
      outputs.length = 0;
      return agent.tryHandle({
        senderId: SENDER,
        text,
        ...(event === undefined ? {} : { inboundEvent: event }),
      });
    },
    draft: async () =>
      (await store.get(SENDER))?.data.minimalCheckoutDraft as
        | Record<string, unknown>
        | undefined,
  };
}

const lookup = (nextPageRef: string | null = null) =>
  call('lookupCheckoutCustomer', { nextPageRef });
const firstRef = (output: unknown): string =>
  (output as { addresses: Array<{ addressRef: string }> }).addresses[0]
    .addressRef;

async function collectComplete(h: ReturnType<typeof setup>) {
  await h.turn('Mis datos', [
    call('updateCheckoutDetails', details(COMPLETE)),
    say(),
  ]);
}

describe('MinimalCheckoutService through the minimal SDK route', () => {
  it('looks up the trusted sender and offers opaque sender-owned address references', async () => {
    const h = setup();
    await h.turn('Quiero comprar', [lookup(), say()]);
    expect(h.getCustomerCheckoutContext).toHaveBeenCalledWith(
      '52',
      '5550001111',
      { limit: 10, afterAddressId: null },
    );
    const output = h.outputs[0] as Record<string, unknown>;
    expect(output).toMatchObject({
      ok: true,
      status: 'unique',
      customerFirstName: 'Ana',
      nextPageRef: null,
    });
    expect(JSON.stringify(output)).not.toContain(ADDRESS);
    expect(JSON.stringify(output)).not.toContain(CUSTOMER);
    expect(firstRef(output)).toEqual(expect.any(String));
    expect(await h.draft()).toBeUndefined();
  });

  it.each([
    ['not_found', () => Promise.resolve(absent('not_found'))],
    ['ambiguous', () => Promise.resolve(absent('ambiguous'))],
  ] as const)(
    'reports a distinct %s lookup without touching the draft',
    async (status, context) => {
      const h = setup({ context });
      await h.turn('Quiero comprar', [lookup(), say()]);
      expect(h.outputs[0]).toEqual({ ok: true, status, addresses: [] });
      expect(await h.draft()).toBeUndefined();
    },
  );

  it('reports a failed lookup as unavailable, never as absence', async () => {
    const h = setup({ context: () => Promise.reject(new Error('boom')) });
    await h.turn('Quiero comprar', [lookup(), say()]);
    expect(h.outputs[0]).toEqual({ ok: false, error: 'lookup_unavailable' });
    expect(await h.draft()).toBeUndefined();
  });

  it('follows only a server-issued next-page reference, one bounded page at a time', async () => {
    const h = setup({
      context: jest
        .fn()
        .mockResolvedValueOnce(unique([savedAddress()], ADDRESS))
        .mockResolvedValueOnce(
          unique([savedAddress({ id: ADDRESS_2, label: 'Trabajo' })]),
        ),
    });
    await h.turn('Mis direcciones', [lookup(), say()]);
    const next = (h.outputs[0] as { nextPageRef: string }).nextPageRef;
    expect(next).toEqual(expect.any(String));
    await h.turn('Más', [lookup(next), say()]);
    expect(h.getCustomerCheckoutContext).toHaveBeenLastCalledWith(
      '52',
      '5550001111',
      { limit: 10, afterAddressId: ADDRESS },
    );
    expect(h.outputs[0]).toMatchObject({ ok: true, status: 'unique' });
    await h.turn('Otra', [lookup('forged-ref'), say()]);
    expect(h.outputs[0]).toEqual({ ok: false, error: 'unknown_reference' });
    expect(h.getCustomerCheckoutContext).toHaveBeenCalledTimes(2);
  });

  it('selects a saved address only through a valid reference and stores an exact snapshot', async () => {
    const h = setup();
    await h.turn('Quiero comprar', [lookup(), say()]);
    const ref = firstRef(h.outputs[0]);
    await h.turn('La primera', [
      call('selectCheckoutAddress', { addressRef: 'forged' }),
      say(),
    ]);
    expect(h.outputs[0]).toEqual({ ok: false, error: 'unknown_reference' });
    expect(await h.draft()).toBeUndefined();

    await h.turn('La primera', [
      call('selectCheckoutAddress', { addressRef: ref }),
      say(),
    ]);
    expect(h.outputs[0]).toMatchObject({ ok: true, ready: true, missing: [] });
    expect(await h.draft()).toEqual({
      schemaVersion: 1,
      senderId: SENDER,
      revision: 0,
      sourceCustomerId: CUSTOMER,
      customer: { firstName: 'Ana', lastName: null },
      address: { kind: 'saved', snapshot: savedAddress() },
    });
  });

  it('collects new delivery data across turns and bumps the revision per change', async () => {
    const h = setup();
    await h.turn('Me llamo Ana', [
      call('updateCheckoutDetails', details({ firstName: 'Ana' })),
      say(),
    ]);
    expect(h.outputs[0]).toMatchObject({
      ok: true,
      ready: false,
      missing: [
        'street',
        'exteriorNumber',
        'neighborhood',
        'zipCode',
        'state',
        'cityOrMunicipality',
      ],
    });
    await h.turn('Calle 5 S/N', [
      call(
        'updateCheckoutDetails',
        details({ street: 'Calle 5', exteriorNumber: 'S/N' }),
      ),
      say(),
    ]);
    const draft = await h.draft();
    expect(draft).toMatchObject({
      revision: 1,
      customer: { firstName: 'Ana', lastName: null },
      address: {
        kind: 'new',
        fields: { street: 'Calle 5', exteriorNumber: 'S/N', city: null },
      },
    });
  });

  it('rejects malformed details without modifying the draft', async () => {
    const h = setup();
    await collectComplete(h);
    const before = await h.draft();
    await h.turn('Calle larga', [
      call('updateCheckoutDetails', details({ street: 'x'.repeat(201) })),
      say(),
    ]);
    expect(h.outputs[0]).toEqual({ ok: false, error: 'invalid_details' });
    expect(await h.draft()).toEqual(before);
  });

  it('accumulates corrections, preserves names, and returns to saved when restored', async () => {
    const h = setup();
    const service = h.checkout();
    const result = await service.lookup(SENDER, null);
    if (!result.ok || result.status !== 'unique') throw new Error('fixture');
    await service.selectAddress(SENDER, result.addresses[0].addressRef);
    await service.updateDetails(SENDER, details({ zipCode: '55635' }, false));
    const offer = await service.prepareConfirmation(SENDER, EVENT('first'));
    offer.onSent?.();
    await service.consume({
      senderId: SENDER,
      text: 'SÍ',
      inboundEvent: EVENT('first-yes'),
    });
    expect(await service.confirmedDraft(SENDER)).not.toBeNull();
    await service.updateDetails(
      SENDER,
      details({ interiorNumber: '130', firstName: 'Ana María' }, false),
    );
    expect(await service.confirmedDraft(SENDER)).toBeNull();
    expect(await h.draft()).toMatchObject({
      customer: { firstName: 'Ana María' },
      address: {
        kind: 'savedCorrected',
        fields: { zipCode: '55635', interiorNumber: '130' },
        snapshot: savedAddress(),
      },
    });
    await service.updateDetails(
      SENDER,
      details({ zipCode: '06000', interiorNumber: '130' }, false),
    );
    expect(await h.draft()).toMatchObject({
      address: { kind: 'savedCorrected' },
    });
    // Restore to the base with a non-null field; null patches intentionally mean no change.
    const base = savedAddress({ interiorNumber: '130' });
    const other = setup({ context: () => Promise.resolve(unique([base])) });
    const lookupResult = await other.checkout().lookup(SENDER, null);
    if (!lookupResult.ok || lookupResult.status !== 'unique')
      throw new Error('fixture');
    await other
      .checkout()
      .selectAddress(SENDER, lookupResult.addresses[0].addressRef);
    await other
      .checkout()
      .updateDetails(SENDER, details({ zipCode: '55635' }, false));
    await other
      .checkout()
      .updateDetails(SENDER, details({ zipCode: '06000' }, false));
    expect(await other.draft()).toMatchObject({
      address: { kind: 'saved', snapshot: base },
    });
  });

  it.each([
    ['version', { version: '2026-10-02T00:00:00.000Z', street: 'Av. Nueva' }],
    ['id', { id: ADDRESS_2, street: 'Av. Nueva' }],
  ] as const)(
    'T4 R1: re-selects the fresh saved address after the base %s changes and asks to confirm it again',
    async (_change, fresh) => {
      const h = setup();
      const service = h.checkout();
      const result = await service.lookup(SENDER, null);
      if (!result.ok || result.status !== 'unique') throw new Error('fixture');
      await service.selectAddress(SENDER, result.addresses[0].addressRef);
      await service.updateDetails(SENDER, details({ zipCode: '55635' }, false));
      h.getCustomerCheckoutContext.mockResolvedValue(
        unique([savedAddress(fresh)]),
      );
      const offer = await h
        .checkout()
        .prepareConfirmation(SENDER, EVENT('stale'));
      expect(offer.reply).toContain('Av. Nueva');
      expect(offer.onSent).toEqual(expect.any(Function));
      expect(await h.draft()).toMatchObject({
        address: { kind: 'saved', snapshot: savedAddress(fresh) },
      });
      expect(await h.checkout().confirmedDraft(SENDER)).toBeNull();
    },
  );

  it('T4 R1: keeps a corrected saved address after a restart when the base is unchanged', async () => {
    const h = setup();
    const service = h.checkout();
    const result = await service.lookup(SENDER, null);
    if (!result.ok || result.status !== 'unique') throw new Error('fixture');
    await service.selectAddress(SENDER, result.addresses[0].addressRef);
    await service.updateDetails(SENDER, details({ zipCode: '55635' }, false));
    const before = await h.draft();
    h.restart();
    const offer = await h.checkout().prepareConfirmation(SENDER, EVENT('a'));
    expect(offer.reply).toContain('55635');
    expect(offer.onSent).toEqual(expect.any(Function));
    expect(await h.draft()).toEqual(before);
    expect(await h.checkout().confirmedDraft(SENDER)).toBeNull();
  });

  it.each([
    [
      'several addresses without the old one',
      () =>
        unique([
          savedAddress({ id: ADDRESS_2 }),
          savedAddress({ id: CUSTOMER }),
        ]),
    ],
    [
      'the old one beyond the first page',
      () => unique([savedAddress({ id: ADDRESS_2 })], ADDRESS_2),
    ],
    [
      'another customer',
      () =>
        Promise.resolve({
          ...unique(),
          customer: { customerId: ADDRESS_2, firstName: 'Ana', lastName: null },
        }),
    ],
  ] as const)(
    'T4 R1d: keeps the re-select question with %s',
    async (_case, fresh) => {
      const h = setup();
      const result = await h.checkout().lookup(SENDER, null);
      if (!result.ok || result.status !== 'unique') throw new Error('fixture');
      await h.checkout().selectAddress(SENDER, result.addresses[0].addressRef);
      const before = await h.draft();
      h.restart();
      h.getCustomerCheckoutContext.mockImplementation(() =>
        Promise.resolve(fresh()),
      );
      expect(
        await h.checkout().prepareConfirmation(SENDER, EVENT('stale')),
      ).toEqual({ reply: MINIMAL_CHECKOUT_RESELECT_REPLY });
      expect(await h.draft()).toEqual(before);
    },
  );

  it.each([
    ['fails', () => Promise.reject(new Error('down'))],
    ['is ambiguous', () => Promise.resolve(absent('ambiguous'))],
  ] as const)(
    'T4 R3: the re-select lookup %s → the unavailable reply',
    async (_case, fresh) => {
      const h = setup();
      const result = await h.checkout().lookup(SENDER, null);
      if (!result.ok || result.status !== 'unique') throw new Error('fixture');
      await h.checkout().selectAddress(SENDER, result.addresses[0].addressRef);
      h.restart();
      h.getCustomerCheckoutContext.mockImplementation(fresh);
      expect(
        await h.checkout().prepareConfirmation(SENDER, EVENT('stale')),
      ).toEqual({ reply: MINIMAL_CHECKOUT_LOOKUP_UNAVAILABLE_REPLY });
      expect(h.checkout().confirmationStatus(SENDER)).toBeNull();
    },
  );

  it('T4 R2: the re-select and address-required copy never asks for a command', () => {
    const tu = { register: 'tu', emojis: false, tone: 'neutral' } as const;
    expect(MINIMAL_CHECKOUT_RESELECT_REPLY).toBe(
      'Necesito confirmar de nuevo su dirección de entrega: ¿enviamos su pedido a una de sus direcciones guardadas o prefiere darme una nueva?',
    );
    expect(applyCustomerStyle(MINIMAL_CHECKOUT_RESELECT_REPLY, tu)).toBe(
      'Necesito confirmar de nuevo tu dirección de entrega: ¿enviamos tu pedido a una de tus direcciones guardadas o prefieres darme una nueva?',
    );
    expect(MINIMAL_CHECKOUT_ADDRESS_REQUIRED_REPLY).toBe(
      'Para crear su pedido primero necesito su dirección de entrega: ¿lo enviamos a una de sus direcciones guardadas o prefiere escribirme una dirección nueva?',
    );
    expect(
      applyCustomerStyle(MINIMAL_CHECKOUT_ADDRESS_REQUIRED_REPLY, tu),
    ).toBe(
      'Para crear tu pedido primero necesito tu dirección de entrega: ¿lo enviamos a una de tus direcciones guardadas o prefieres escribirme una dirección nueva?',
    );
    for (const text of [
      MINIMAL_CHECKOUT_RESELECT_REPLY,
      MINIMAL_CHECKOUT_ADDRESS_REQUIRED_REPLY,
    ])
      expect(text).not.toContain('quiero comprar');
  });

  it('corrects the production saved ZIP case and confirms only the corrected server summary', async () => {
    const snapshot = savedAddress({ zipCode: '05635' });
    const h = setup({ context: () => Promise.resolve(unique([snapshot])) });
    await h.turn('Quiero comprar', [lookup(), say()]);
    await h.turn('La primera', [
      call('selectCheckoutAddress', { addressRef: firstRef(h.outputs[0]) }),
      say(),
    ]);
    const oldOffer = await h
      .checkout()
      .prepareConfirmation(SENDER, EVENT('old'));
    oldOffer.onSent?.();
    const corrected = await h.turn(
      'el codigo postal esta mal, el correcto es: 55635',
      [
        call('updateCheckoutDetails', details({ zipCode: '55635' }, false)),
        call('confirmCheckoutDetails'),
        say('Confirme los datos anteriores'),
      ],
      EVENT('correction'),
    );
    expect(h.outputs[0]).toEqual({ ok: true, ready: true, missing: [] });
    expect((corrected as { reply: string }).reply).toContain(
      '*Código postal:* 55635',
    );
    expect((corrected as { reply: string }).reply).toMatch(
      /^\*Confirme sus datos de entrega\*/,
    );
    expect((corrected as { reply: string }).reply).toContain(
      '*Calle:* Av. Juárez 10',
    );
    expect((corrected as { reply: string }).reply).not.toContain('05635');
    const { id: _id, version: _version, ...fields } = snapshot;
    void _id;
    void _version;
    expect(await h.draft()).toMatchObject({
      address: {
        kind: 'savedCorrected',
        snapshot,
        fields: { ...fields, zipCode: '55635' },
      },
    });
    expect(await h.checkout().confirmedDraft(SENDER)).toBeNull();
    (corrected as { onSent: () => void }).onSent();
    expect(await h.turn('SÍ', [say()], EVENT('corrected-yes'))).toEqual({
      kind: 'handled',
      reply: MINIMAL_CHECKOUT_CONFIRMED_REPLY,
    });
    expect((await h.checkout().confirmedDraft(SENDER))?.address.kind).toBe(
      'savedCorrected',
    );
    for (const fn of Object.values(h.forbidden))
      expect(fn).not.toHaveBeenCalled();
    expect(h.seen[0].system).not.toContain(
      'Las direcciones guardadas no se editan aquí',
    );
    expect(h.seen[0].system).toContain('useNewAddress: false');
    expect(h.seen[0].system).toContain(
      'Nunca pida confirmar datos que el cliente dijo que están mal',
    );
  });

  it('blocks confirmation with the missing-data reply while the draft is incomplete', async () => {
    const h = setup();
    const result = await h.turn(
      'Me llamo Ana',
      [
        call('updateCheckoutDetails', details({ firstName: 'Ana' })),
        call('confirmCheckoutDetails'),
        say('Su pedido quedó confirmado.'),
      ],
      EVENT('wamid.1'),
    );
    expect(result).toEqual({
      kind: 'handled',
      reply:
        MINIMAL_CHECKOUT_INCOMPLETE_REPLY +
        ' calle, número exterior o S/N, colonia, código postal, estado, ciudad o municipio.',
    });
  });

  it('presents a server-owned summary and confirms only a strict armed SÍ through the CAS checkpoint', async () => {
    const h = setup();
    await collectComplete(h);
    const offer = await h.turn(
      'Ya están mis datos',
      [call('confirmCheckoutDetails'), say('Su pedido quedó confirmado.')],
      EVENT('wamid.offer'),
    );
    expect(offer).toMatchObject({ kind: 'handled' });
    const reply = (offer as { reply: string }).reply;
    expect(reply).toContain('Calle 5');
    expect(reply).not.toContain('Su pedido quedó confirmado.');
    const before = await h.draft();

    const unarmed = await h.turn('SÍ', [say()], EVENT('wamid.early'));
    expect(unarmed).toEqual({
      kind: 'handled',
      reply: MINIMAL_CHECKOUT_AMBIGUOUS_REPLY,
    });

    (offer as { onSent: () => void }).onSent();
    const confirmed = await h.turn('Sí.', [say()], EVENT('wamid.yes'));
    expect(confirmed).toEqual({
      kind: 'handled',
      reply: MINIMAL_CHECKOUT_CONFIRMED_REPLY,
    });
    expect(await h.draft()).toEqual(before);
    for (const fn of Object.values(h.forbidden))
      expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    ['claro', MINIMAL_CHECKOUT_CONFIRMED_REPLY],
    ['no gracias', MINIMAL_CHECKOUT_DECLINED_REPLY],
  ])(
    '[S3] answers %j to the delivery summary deterministically',
    async (text, expected) => {
      const h = setup();
      await collectComplete(h);
      const offer = await h.turn(
        'Listo',
        [call('confirmCheckoutDetails'), say()],
        EVENT('wamid.offer'),
      );
      (offer as { onSent: () => void }).onSent();
      // The model would loop with a new summary; the gate answers first.
      const reply = await h.turn(
        text,
        [call('confirmCheckoutDetails'), say('LLM')],
        EVENT('wamid.reply'),
      );
      expect(reply).toEqual({ kind: 'handled', reply: expected });
    },
  );

  it('lets a mixed correction reach the model instead of confirming', async () => {
    const h = setup();
    await collectComplete(h);
    const offer = await h.turn(
      'Listo',
      [call('confirmCheckoutDetails'), say()],
      EVENT('wamid.offer'),
    );
    (offer as { onSent: () => void }).onSent();
    const mixed = await h.turn(
      'Sí, pero cambie la calle',
      [say('¿Cuál es la calle correcta?')],
      EVENT('wamid.mixed'),
    );
    expect(mixed).toEqual({
      kind: 'handled',
      reply: '¿Cuál es la calle correcta?',
    });
  });

  it('invalidates a presented summary when the draft changes and presents the updated one', async () => {
    const h = setup();
    await collectComplete(h);
    const offer = await h.turn(
      'Listo',
      [call('confirmCheckoutDetails'), say()],
      EVENT('wamid.offer'),
    );
    (offer as { onSent: () => void }).onSent();
    await h.turn('Mejor calle 6', [
      call('updateCheckoutDetails', details({ street: 'Calle 6' })),
      say(),
    ]);
    const changed = await h.turn('SÍ', [say()], EVENT('wamid.yes'));
    const reply = (changed as { reply: string }).reply;
    expect(reply.startsWith(`${MINIMAL_CHECKOUT_CHANGED_REPLY}\n\n`)).toBe(
      true,
    );
    expect(reply).toContain('*Calle:* Calle 6 S/N');
    expect(h.checkout().confirmationStatus(SENDER)).toMatchObject({
      stage: 'pending',
      armed: false,
    });
    (changed as { onSent: () => void }).onSent();
    expect(await h.turn('SÍ', [say()], EVENT('wamid.yes2'))).toEqual({
      kind: 'handled',
      reply: MINIMAL_CHECKOUT_CONFIRMED_REPLY,
    });
  });

  it('revokes a local confirmation when the draft really changes, not on a no-op update', async () => {
    const h = setup();
    await collectComplete(h);
    const offer = await h.turn(
      'Listo',
      [call('confirmCheckoutDetails'), say()],
      EVENT('wamid.offer'),
    );
    (offer as { onSent: () => void }).onSent();
    await h.turn('SÍ', [say()], EVENT('wamid.yes'));
    expect(h.checkout().confirmationStatus(SENDER)).toMatchObject({
      stage: 'confirmed',
    });

    await h.turn('Me llamo Ana', [
      call('updateCheckoutDetails', details({ firstName: 'Ana' })),
      say(),
    ]);
    expect(h.checkout().confirmationStatus(SENDER)).toMatchObject({
      stage: 'confirmed',
    });

    await h.turn('Mejor calle 6', [
      call('updateCheckoutDetails', details({ street: 'Calle 6' })),
      say(),
    ]);
    expect(h.checkout().confirmationStatus(SENDER)).toBeNull();
  });

  // F3: the model copied the rendered "Calle: Av. Juárez 10" line back into
  // `street`; the exterior number must not be duplicated into the street.
  it.each([
    ['street already carrying the number', { street: 'Av. Juárez 10' }],
    ['number sign variant', { street: 'Av. Juárez #10' }],
    [
      'street and the same exterior number',
      { street: 'Av. Juárez 10', exteriorNumber: '10' },
    ],
  ])(
    '[F3] a %s keeps the confirmed saved address unchanged',
    async (_name, patch) => {
      const h = setup();
      await h.turn('Quiero comprar', [lookup(), say()]);
      const ref = firstRef(h.outputs[0]);
      const offer = await h.turn(
        'La primera',
        [
          call('selectCheckoutAddress', { addressRef: ref }),
          call('confirmCheckoutDetails'),
          say(),
        ],
        EVENT('wamid.offer'),
      );
      (offer as { onSent: () => void }).onSent();
      await h.turn('Sí, por favor 🙏', [say()], EVENT('wamid.yes'));
      const before = await h.draft();
      await h.checkout().updateDetails(SENDER, details(patch, false));
      expect(await h.draft()).toEqual(before);
      expect(h.checkout().confirmationStatus(SENDER)).toMatchObject({
        stage: 'confirmed',
      });
      expect(await h.checkout().confirmedDraft(SENDER)).not.toBeNull();
    },
  );

  it('[F3] a pending summary survives a no-op street echo, so the next SÍ confirms it', async () => {
    const h = setup();
    await h.turn('Quiero comprar', [lookup(), say()]);
    const ref = firstRef(h.outputs[0]);
    const offer = await h.turn(
      'La primera',
      [
        call('selectCheckoutAddress', { addressRef: ref }),
        call('confirmCheckoutDetails'),
        say(),
      ],
      EVENT('wamid.offer'),
    );
    (offer as { onSent: () => void }).onSent();
    await h
      .checkout()
      .updateDetails(SENDER, details({ street: 'Av. Juárez 10' }, false));
    expect(await h.turn('ok', [say()], EVENT('wamid.ok'))).toEqual({
      kind: 'handled',
      reply: MINIMAL_CHECKOUT_CONFIRMED_REPLY,
    });
  });

  it('[F3] an affirmative message never applies model-invented checkout details', async () => {
    const h = setup();
    await collectComplete(h);
    const before = await h.draft();
    await h.turn('va', [
      call('updateCheckoutDetails', details({ street: 'Calle 5 5' })),
      say(),
    ]);
    expect(await h.draft()).toEqual(before);
    expect(h.outputs[0]).toMatchObject({ ok: false });
  });

  it('does not confirm, and re-presents the summary, when the acceptance CAS loses', async () => {
    const h = setup();
    await collectComplete(h);
    const offer = await h.turn(
      'Listo',
      [call('confirmCheckoutDetails'), say()],
      EVENT('wamid.offer'),
    );
    (offer as { onSent: () => void }).onSent();
    const before = await h.draft();
    jest
      .spyOn(h.store, 'commitMinimalCheckoutDraft')
      .mockResolvedValueOnce(false);
    const lost = await h.turn('SÍ', [say()], EVENT('wamid.yes'));
    const reply = (lost as { reply: string }).reply;
    expect(
      reply.startsWith(`${MINIMAL_CHECKOUT_NOT_CONFIRMED_REPLY}\n\n`),
    ).toBe(true);
    expect(reply).toContain('*Calle:* Calle 5 S/N');
    expect(await h.draft()).toEqual(before);
    expect(h.checkout().confirmationStatus(SENDER)).toMatchObject({
      stage: 'pending',
      armed: false,
    });
  });

  it('reports a lost write CAS as draft_changed without retrying or changing the draft', async () => {
    const h = setup();
    await collectComplete(h);
    const before = await h.draft();
    const cas = jest
      .spyOn(h.store, 'commitMinimalCheckoutDraft')
      .mockResolvedValueOnce(false);
    await h.turn('Mejor calle 6', [
      call('updateCheckoutDetails', details({ street: 'Calle 6' })),
      say(),
    ]);
    expect(h.outputs[0]).toEqual({ ok: false, error: 'draft_changed' });
    expect(cas).toHaveBeenCalledTimes(1);
    expect(await h.draft()).toEqual(before);
  });

  it('fails closed with a server clarification for a malformed checkout tool call', async () => {
    const h = setup();
    const result = await h.turn('La primera', [
      call('selectCheckoutAddress', {}),
      say('Listo, elegí su dirección.'),
    ]);
    expect(result).toEqual({
      kind: 'handled',
      reply: CHECKOUT_TOOL_CLARIFICATION,
    });
    expect(await h.draft()).toBeUndefined();
  });

  it('keeps the invalid-cart clarification ahead of a checkout presentation', async () => {
    const h = setup();
    await collectComplete(h);
    const result = await h.turn(
      'Agrega y confirma',
      [call('setCartItem', {}), call('confirmCheckoutDetails'), say('Listo.')],
      EVENT('wamid.offer'),
    );
    const reply = (result as { reply: string }).reply;
    // S2: "Agrega y confirma" tutea, so the fixed copy comes back in tú.
    const clarification = applyCustomerStyle(CART_OPERATION_CLARIFICATION, {
      register: 'tu',
      emojis: false,
      tone: 'neutral',
    });
    expect(reply.startsWith(`${clarification}\n\n`)).toBe(true);
    expect(reply).toContain('*Calle:* Calle 5 S/N');
    expect(typeof (result as { onSent?: unknown }).onSent).toBe('function');
  });

  it.each([
    [
      'unavailable',
      () => Promise.reject(new Error('down')),
      MINIMAL_CHECKOUT_LOOKUP_UNAVAILABLE_REPLY,
    ],
    [
      'changed and the re-select lookup fails',
      () =>
        Promise.resolve(
          unique([savedAddress({ version: '2026-10-02T00:00:00.000Z' })]),
        ),
      MINIMAL_CHECKOUT_LOOKUP_UNAVAILABLE_REPLY,
    ],
  ] as const)(
    'blocks the summary when the saved address revalidation is %s',
    async (_case, fresh, expected) => {
      const context = jest
        .fn()
        .mockResolvedValueOnce(unique())
        .mockImplementationOnce(fresh)
        .mockRejectedValue(new Error('down'));
      const h = setup({ context });
      await h.turn('Quiero comprar', [lookup(), say()]);
      await h.turn('La primera', [
        call('selectCheckoutAddress', { addressRef: firstRef(h.outputs[0]) }),
        say(),
      ]);
      expect(
        await h.turn(
          'Confirmo',
          [call('confirmCheckoutDetails'), say()],
          EVENT('wamid.offer'),
        ),
      ).toEqual({ kind: 'handled', reply: expected });
      expect(h.checkout().confirmationStatus(SENDER)).toBeNull();
    },
  );

  it('rejects an address reference issued to another sender', async () => {
    const h = setup();
    await h.turn('Quiero comprar', [lookup(), say()]);
    const ref = firstRef(h.outputs[0]);
    await expect(h.checkout().selectAddress(OTHER, ref)).resolves.toEqual({
      ok: false,
      error: 'unknown_reference',
    });
    expect(await h.store.get(OTHER)).toBeNull();
    expect(await h.draft()).toBeUndefined();
  });

  it('treats a store read failure as unavailable and never writes', async () => {
    const h = setup();
    await collectComplete(h);
    const before = await h.draft();
    const cas = jest.spyOn(h.store, 'commitMinimalCheckoutDraft');
    jest.spyOn(h.store, 'get').mockRejectedValueOnce(new Error('db down'));
    await expect(
      h.checkout().updateDetails(SENDER, details({ street: 'Calle 6' })),
    ).resolves.toEqual({ ok: false, error: 'draft_unavailable' });
    jest.spyOn(h.store, 'get').mockRejectedValueOnce(new Error('db down'));
    await expect(
      h.checkout().prepareConfirmation(SENDER, EVENT('wamid.offer')),
    ).resolves.toEqual({ reply: MINIMAL_CHECKOUT_AMBIGUOUS_REPLY });
    expect(cas).not.toHaveBeenCalled();
    expect(await h.draft()).toEqual(before);
  });

  it('lets a RESTOCK offer win over a checkout presentation and leaves the summary unarmed', async () => {
    const restockSent = jest.fn();
    const restock = {
      prepare: jest.fn(async () => ({
        kind: 'offer',
        reply: '¿Consulto la reposición?',
        onSent: restockSent,
      })),
      consume: jest.fn(async () => null),
    } as unknown as MinimalRestockRequestService;
    const h = setup({ restock });
    await collectComplete(h);
    const result = await h.turn(
      'Avísenme y confirmo',
      [
        call('prepareRestock', { productId: CUSTOMER }),
        call('confirmCheckoutDetails'),
        say(),
      ],
      EVENT('wamid.offer'),
    );
    expect(result).toEqual({
      kind: 'handled',
      reply: '¿Consulto la reposición?',
      onSent: restockSent,
    });
    expect(h.checkout().confirmationStatus(SENDER)).toMatchObject({
      stage: 'pending',
      armed: false,
    });
  });

  it('lets an EXPIRATION reply win over a checkout presentation', async () => {
    const expiration = {
      prepare: jest.fn(async () => ({
        kind: 'registered',
        reply: 'Consulté la caducidad con el equipo.',
      })),
    } as unknown as MinimalExpirationRequestService;
    const h = setup({ expiration });
    await collectComplete(h);
    const result = await h.turn(
      '¿Caducidad? y confirmo',
      [
        call('prepareExpiration', { productId: CUSTOMER }),
        call('confirmCheckoutDetails'),
        say(),
      ],
      EVENT('wamid.offer'),
    );
    expect(result).toEqual({
      kind: 'handled',
      reply: 'Consulté la caducidad con el equipo.',
    });
  });

  it('rejects a SÍ from a foreign receiving phone', async () => {
    const h = setup();
    await collectComplete(h);
    const offer = await h.turn(
      'Listo',
      [call('confirmCheckoutDetails'), say()],
      EVENT('wamid.offer'),
    );
    (offer as { onSent: () => void }).onSent();
    expect(
      await h.turn('SÍ', [say()], {
        ...EVENT('wamid.yes'),
        receivingPhoneNumberId: '999999999999999',
      }),
    ).toEqual({ kind: 'handled', reply: MINIMAL_CHECKOUT_AMBIGUOUS_REPLY });
  });

  it('does not confirm when the saved address changed upstream before acceptance; shows the fresh data instead', async () => {
    const changed = savedAddress({
      version: '2026-10-02T00:00:00.000Z',
      street: 'Av. Nueva',
    });
    const context = jest
      .fn()
      .mockResolvedValueOnce(unique())
      .mockResolvedValueOnce(unique())
      .mockResolvedValue(unique([changed]));
    const h = setup({ context });
    await h.turn('Quiero comprar', [lookup(), say()]);
    await h.turn('La primera', [
      call('selectCheckoutAddress', { addressRef: firstRef(h.outputs[0]) }),
      say(),
    ]);
    const offer = await h.turn(
      'Confirmo',
      [call('confirmCheckoutDetails'), say()],
      EVENT('wamid.offer'),
    );
    expect((offer as { reply: string }).reply).toContain('Av. Juárez');
    (offer as { onSent: () => void }).onSent();
    const accepted = (await h.turn('SÍ', [say()], EVENT('wamid.yes'))) as {
      reply: string;
      onSent?: () => void;
    };
    expect(
      accepted.reply.startsWith(`${MINIMAL_CHECKOUT_CHANGED_REPLY}\n\n`),
    ).toBe(true);
    expect(accepted.reply).toContain('Av. Nueva');
    expect(accepted.onSent).toEqual(expect.any(Function));
    expect(await h.checkout().confirmedDraft(SENDER)).toBeNull();
    expect(await h.draft()).toMatchObject({
      address: { kind: 'saved', snapshot: changed },
    });
  });

  it('T4 R1: re-finds a saved address after a restart with a fresh lookup instead of trusting cached data', async () => {
    const h = setup();
    await h.turn('Quiero comprar', [lookup(), say()]);
    await h.turn('La primera', [
      call('selectCheckoutAddress', { addressRef: firstRef(h.outputs[0]) }),
      say(),
    ]);
    const before = await h.draft();
    h.restart();
    expect(await h.draft()).toEqual(before);
    const calls = h.getCustomerCheckoutContext.mock.calls.length;
    const result = await h.turn(
      'Confirmo',
      [call('confirmCheckoutDetails'), say()],
      EVENT('wamid.offer'),
    );
    expect(h.getCustomerCheckoutContext.mock.calls.length).toBe(calls + 1);
    expect((result as { reply: string }).reply).toContain('Av. Juárez');
    expect(typeof (result as { onSent?: unknown }).onSent).toBe('function');
    expect(await h.draft()).toEqual(before);
  });

  it('keeps the durable new-address draft across a restart but requires a fresh presentation', async () => {
    const h = setup();
    await collectComplete(h);
    const offer = await h.turn(
      'Listo',
      [call('confirmCheckoutDetails'), say()],
      EVENT('wamid.offer'),
    );
    (offer as { onSent: () => void }).onSent();
    const before = await h.draft();
    h.restart();
    expect(await h.draft()).toEqual(before);
    expect(
      await h.turn('SÍ', [say('¿En qué le ayudo?')], EVENT('wamid.yes')),
    ).toEqual({ kind: 'handled', reply: '¿En qué le ayudo?' });
  });

  it('preserves cart and sibling state and never calls forbidden business endpoints', async () => {
    const h = setup();
    await h.store.create(SENDER, {
      lastMessageAt: '2026-10-10T00:00:00.000Z',
      data: {
        minimalCart: { items: [], idempotencyKey: '', expectedTotalCents: 0 },
        cart: { legacy: 'preserved' },
      },
    });
    await collectComplete(h);
    const data = (await h.store.get(SENDER))?.data;
    expect(data?.minimalCart).toEqual({
      items: [],
      idempotencyKey: '',
      expectedTotalCents: 0,
    });
    expect(data?.cart).toEqual({ legacy: 'preserved' });
    for (const fn of Object.values(h.forbidden))
      expect(fn).not.toHaveBeenCalled();
  });

  it('routes a purchase request to the address lookup, not the cart review', async () => {
    const h = setup();
    await h.turn('Quiero comprarlo', [say()]);
    const system = String(h.seen[0].system);
    expect(system).toContain(
      'Si el cliente quiere comprar o continuar con la compra, NO llame reviewCheckout: llame lookupCheckoutCustomer',
    );
    expect(system).not.toContain(
      'Cuando el cliente quiera comprar, continuar o revisar su compra, llame reviewCheckout',
    );
  });

  it('keeps routing purchases to the cart review without the checkout capability', async () => {
    const h = setup({ checkout: false });
    await h.turn('Quiero comprarlo', [say()]);
    expect(String(h.seen[0].system)).toContain(
      'Cuando el cliente quiera comprar, continuar o revisar su compra, llame reviewCheckout',
    );
  });

  it('exposes no checkout tools without the checkout capability', async () => {
    const h = setup({ checkout: false });
    await h.turn('Hola', [say()]);
    const tools = Object.keys(h.seen[0].tools ?? {});
    expect(tools).not.toContain('lookupCheckoutCustomer');
    expect(tools).not.toContain('confirmCheckoutDetails');
    expect(tools).toContain('reviewCheckout');
  });
});
