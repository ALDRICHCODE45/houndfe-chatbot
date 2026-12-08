import {
  isCreateHumanRequestInput,
  parseFeedItem,
  parseFeedPage,
  parseHumanRequestCreated,
  parseShippingChargeCreated,
  toCreateHumanRequestBody,
  type CreateHumanRequestInput,
  type HumanRequestCreated,
} from './human-requests.dto';

const SOURCE = '5d0c4c3e-8a43-4d52-9f6a-2c1b7e9a1f10';
const OTHER_SOURCE = '6f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b';
const REVIEW = 'c41b2c3d-1111-4222-8333-444455556666';
const REQUEST = '9a7e0000-1111-4222-8333-444455556666';
const PRODUCT = '11111111-1111-4111-8111-111111111111';

const detail = () => ({
  sourceRequestId: SOURCE,
  type: 'SHIPPING_CHARGE' as const,
  phoneCountryCode: '52',
  phone: '5512345678',
  conversationRef: 'wa:5215512345678',
  lastCustomerMessageAt: '2026-12-03T17:30:00.000Z',
  items: [{ productId: PRODUCT, quantity: 2 }],
  destination: {
    zipCode: '64000',
    state: 'Nuevo León',
    municipality: 'Monterrey',
    neighborhood: 'Centro',
  },
  expectedTotalCents: 120000,
});

/** fields-s7.md §7.0 example body. */
const shippingCharge = (): CreateHumanRequestInput => ({
  sourceRequestId: SOURCE,
  subtype: 'SHIPPING_CHARGE',
  customer: { phoneCountryCode: '52', phone: '5512345678' },
  triggerWaMessageId: 'wamid.1',
  detail: detail(),
});

const legacyPending = (sourceRequestId = SOURCE) => ({
  id: REVIEW,
  sourceRequestId,
  type: 'SHIPPING_CHARGE',
  status: 'PENDING',
  version: 1,
  createdAt: '2026-12-03T17:31:00.000Z',
  decisionId: REVIEW,
  snapshot: {
    branchName: 'Sucursal Centro',
    reasonCode: 'ORDER_OVER_LIMIT',
    expectedTotalCents: 120000,
    items: [{ productId: PRODUCT, variantId: null, quantity: 2 }],
    destination: detail().destination,
  },
  resolution: null,
  applyBefore: null,
});

describe('SHIPPING_CHARGE wrapped create input', () => {
  it('accepts the §7.0 envelope and sends exactly its keys', () => {
    const input = shippingCharge();
    expect(isCreateHumanRequestInput(input)).toBe(true);
    expect(toCreateHumanRequestBody(input)).toEqual({
      sourceRequestId: SOURCE,
      subtype: 'SHIPPING_CHARGE',
      customer: { phoneCountryCode: '52', phone: '5512345678' },
      triggerWaMessageId: 'wamid.1',
      detail: detail(),
    });
  });

  it('accepts the optional wrapper envelope (summary, conversation, needs)', () => {
    const input = {
      ...shippingCharge(),
      summary: '2 croquetas a Centro, Monterrey 64000',
      conversationRef: 'wa:5215512345678',
      lastCustomerMessageAt: '2026-12-03T17:30:00.000Z',
    };
    expect(isCreateHumanRequestInput(input)).toBe(true);
    expect(toCreateHumanRequestBody(input)).toMatchObject({
      summary: '2 croquetas a Centro, Monterrey 64000',
    });
  });

  it('never sends timeoutMs', () => {
    const body = toCreateHumanRequestBody({
      ...shippingCharge(),
      timeoutMs: 3000,
    });
    expect(body).not.toHaveProperty('timeoutMs');
  });

  it.each<[string, Record<string, unknown>]>([
    [
      'a detail sourceRequestId other than the envelope',
      { sourceRequestId: OTHER_SOURCE },
    ],
    ['a detail type other than the subtype', { type: 'DELIVERY_ZONE' }],
    ['a detail with an unknown key', { summary: 'x' }],
    ['a detail without expectedTotalCents', { expectedTotalCents: undefined }],
    [
      'a detail with a mixed destination',
      {
        destination: { ...detail().destination, shippingAddressId: PRODUCT },
      },
    ],
  ])('rejects %s locally', (_label, patch) => {
    const patched: Record<string, unknown> = { ...detail(), ...patch };
    for (const key of Object.keys(patched))
      if (patched[key] === undefined) delete patched[key];
    expect(
      isCreateHumanRequestInput({ ...shippingCharge(), detail: patched }),
    ).toBe(false);
  });

  it('rejects a missing detail or a summary over 140 chars', () => {
    const noDetail: Record<string, unknown> = { ...shippingCharge() };
    delete noDetail.detail;
    expect(isCreateHumanRequestInput(noDetail)).toBe(false);
    expect(
      isCreateHumanRequestInput({
        ...shippingCharge(),
        summary: 'x'.repeat(141),
      }),
    ).toBe(false);
  });
});

describe('wrapped create input: existing subtypes are unchanged (regression)', () => {
  it.each(['RESTOCK', 'EXPIRATION', 'DELIVERY_ZONE'])(
    '%s still only needs a record detail and is sent as given',
    (subtype) => {
      const input = {
        sourceRequestId: SOURCE,
        subtype,
        detail: { sourceRequestId: SOURCE, type: subtype, anything: 1 },
      } as unknown as CreateHumanRequestInput;
      expect(isCreateHumanRequestInput(input)).toBe(true);
      expect(toCreateHumanRequestBody(input)).toEqual({
        sourceRequestId: SOURCE,
        subtype,
        detail: { sourceRequestId: SOURCE, type: subtype, anything: 1 },
      });
      expect(
        isCreateHumanRequestInput({ sourceRequestId: SOURCE, subtype }),
      ).toBe(false);
    },
  );
});

describe('parseShippingChargeCreated (201/200/MERGED + legacy)', () => {
  const created = (patch: Record<string, unknown>): HumanRequestCreated => {
    const parsed = parseHumanRequestCreated({
      id: REQUEST,
      folio: 'S-000123',
      status: 'NEW',
      outcome: 'CREATED',
      mergedIntoId: null,
      businessHours: null,
      legacy: legacyPending(),
      ...patch,
    });
    if (parsed === null) throw new Error('fixture');
    return parsed;
  };

  it('201 CREATED: legacy is our review', () => {
    expect(parseShippingChargeCreated(created({}), SOURCE)).toEqual(
      legacyPending(),
    );
  });

  it('200 REPLAYED: legacy is our review', () => {
    expect(
      parseShippingChargeCreated(created({ outcome: 'REPLAYED' }), SOURCE),
    ).toEqual(legacyPending());
  });

  it('200 MERGED: legacy is the existing review (other sourceRequestId)', () => {
    const merged = created({
      outcome: 'MERGED',
      mergedIntoId: REQUEST,
      status: 'IN_PROGRESS',
      legacy: legacyPending(OTHER_SOURCE),
    });
    expect(parseShippingChargeCreated(merged, SOURCE)).toEqual(
      legacyPending(OTHER_SOURCE),
    );
  });

  it('200 id null / RESOLVED / CREATED: legacy is the existing review to poll', () => {
    const orphan = created({
      id: null,
      folio: null,
      status: 'RESOLVED',
      legacy: legacyPending(OTHER_SOURCE),
    });
    expect(parseShippingChargeCreated(orphan, SOURCE)).toEqual(
      legacyPending(OTHER_SOURCE),
    );
  });

  it.each<[string, Record<string, unknown>]>([
    ['no legacy', { legacy: undefined }],
    ['a null legacy', { legacy: null }],
    [
      'a legacy that is not a SHIPPING_CHARGE decision',
      {
        legacy: { ...legacyPending(), type: 'DELIVERY_ZONE' },
      },
    ],
    [
      'a CREATED legacy bound to another sourceRequestId',
      {
        legacy: legacyPending(OTHER_SOURCE),
      },
    ],
    [
      'a MERGED answer whose mergedIntoId differs from id',
      {
        outcome: 'MERGED',
        mergedIntoId: REVIEW,
      },
    ],
    [
      'a MERGED answer without a request',
      {
        outcome: 'MERGED',
        id: null,
        folio: null,
        status: 'RESOLVED',
        mergedIntoId: null,
      },
    ],
    ['a CREATED answer with a mergedIntoId', { mergedIntoId: REQUEST }],
    [
      'an id-null answer that is not RESOLVED',
      {
        id: null,
        folio: null,
        status: 'NEW',
      },
    ],
  ])('fails closed on %s', (_label, patch) => {
    const body: Record<string, unknown> = {
      id: REQUEST,
      folio: 'S-000123',
      status: 'NEW',
      outcome: 'CREATED',
      mergedIntoId: null,
      businessHours: null,
      legacy: legacyPending(),
      ...patch,
    };
    if (body.legacy === undefined) delete body.legacy;
    const parsed = parseHumanRequestCreated(body);
    expect(
      parsed === null ? null : parseShippingChargeCreated(parsed, SOURCE),
    ).toBeNull();
  });
});

describe('feed: SHIPPING_CHARGE decisions are known actions (T3 S9; closed STALE as LEGACY_PATH_DELIVERS downstream)', () => {
  const item = (payload: Record<string, unknown>) => ({
    cursor: '000000000010',
    deliveryId: 'b1c00000-1111-4222-8333-444455556666',
    type: 'request.answered',
    requestId: REQUEST,
    conversationRef: 'wa:5215512345678',
    notBefore: null,
    expiresAt: null,
    payload,
  });
  const approve = {
    kind: 'DECISION',
    subtype: 'SHIPPING_CHARGE',
    action: 'APPROVE_SHIPPING_CHARGE',
    legacyId: REVIEW,
    text: 'Revisamos el envío de su pedido: el cargo de envío es de $90.00 MXN.',
    prefix: null,
    customerChargeCents: 9000,
  };
  const reject = {
    kind: 'DECISION',
    subtype: 'SHIPPING_CHARGE',
    action: 'REJECT_SHIPPING_CHARGE',
    legacyId: REVIEW,
    text: 'Revisamos el envío de su pedido y por ahora no podemos ajustar el cargo de envío.',
    prefix: null,
  };
  const parse = (payload: Record<string, unknown>) =>
    parseFeedPage({ items: [item(payload)], nextCursor: '000000000010' });

  it('parses APPROVE_SHIPPING_CHARGE with its customer charge', () => {
    expect(parse(approve)!.items[0]).toMatchObject({
      type: 'request.answered',
      payload: {
        kind: 'DECISION',
        subtype: 'SHIPPING_CHARGE',
        action: 'APPROVE_SHIPPING_CHARGE',
        legacyId: REVIEW,
        text: approve.text,
        prefix: null,
        customerChargeCents: 9000,
      },
    });
  });

  it('parses a free approval (charge 0)', () => {
    expect(
      parse({ ...approve, customerChargeCents: 0 })!.items[0],
    ).toMatchObject({ payload: { kind: 'DECISION', customerChargeCents: 0 } });
  });

  it('parses REJECT_SHIPPING_CHARGE without money', () => {
    const payload = (parse(reject)!.items[0] as { payload: object }).payload;
    expect(payload).toEqual({
      kind: 'DECISION',
      subtype: 'SHIPPING_CHARGE',
      action: 'REJECT_SHIPPING_CHARGE',
      legacyId: REVIEW,
      text: reject.text,
      prefix: null,
    });
  });

  it.each([
    [
      'an approval without a charge',
      { ...approve, customerChargeCents: undefined },
    ],
    ['a negative charge', { ...approve, customerChargeCents: -1 }],
    ['a fractional charge', { ...approve, customerChargeCents: 1.5 }],
    ['an approval without text', { ...approve, text: undefined }],
    ['a rejection with a numeric legacyId', { ...reject, legacyId: 7 }],
  ])(
    '%s is tolerated as unrecognized: the page still parses (the bot reads the decision by GET)',
    (_label, payload) => {
      const page = parse(payload);
      expect(page).not.toBeNull();
      expect(page!.items[0]).toMatchObject({
        type: 'request.answered',
        payload: { kind: 'unrecognized', raw: payload },
      });
    },
  );
});

describe('feed: sale.payment_reminder (audit S25a, contract L30 v0.3)', () => {
  const SALE_ID = '8c1d0000-1111-4222-8333-444455556666';
  const wire = (
    patch: Record<string, unknown> = {},
    payload: Record<string, unknown> = {},
  ) => ({
    cursor: '000000000001',
    deliveryId: 'pr-1',
    type: 'sale.payment_reminder',
    requestId: null,
    saleId: SALE_ID,
    conversationRef: 'wa:5215550001111',
    notBefore: null,
    expiresAt: null,
    ...patch,
    payload: {
      saleId: SALE_ID,
      folio: 'A-202612-000003',
      totalCents: 71900,
      dueAt: '2026-12-10T18:30:00.000Z',
      conversationRef: 'wa:5215550001111',
      kind: 'AFTER_ORDER',
      ...payload,
    },
  });

  it.each(['AFTER_ORDER', 'BEFORE_DUE'])(
    'a valid %s item parses as a typed sale item',
    (kind) => {
      expect(parseFeedItem(wire({}, { kind }))).toEqual({
        type: 'sale.payment_reminder',
        cursor: '000000000001',
        deliveryId: 'pr-1',
        requestId: null,
        saleId: SALE_ID,
        conversationRef: 'wa:5215550001111',
        notBefore: null,
        expiresAt: null,
        payload: {
          saleId: SALE_ID,
          folio: 'A-202612-000003',
          totalCents: 71900,
          dueAt: '2026-12-10T18:30:00.000Z',
          kind,
        },
      });
    },
  );

  it('a null folio and a null conversationRef still parse (no chat → ACK later)', () => {
    const item = parseFeedItem(
      wire({ conversationRef: null }, { folio: null, conversationRef: null }),
    );
    expect(item).toMatchObject({
      type: 'sale.payment_reminder',
      conversationRef: null,
      payload: { folio: null },
    });
  });

  it('the payload conversationRef is used when the envelope has none', () => {
    expect(parseFeedItem(wire({ conversationRef: undefined }))).toMatchObject({
      conversationRef: 'wa:5215550001111',
    });
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['an unknown kind', {}, { kind: 'LATER' }],
    ['a missing dueAt', {}, { dueAt: undefined }],
    ['a null dueAt', {}, { dueAt: null }],
    ['a non-date dueAt', {}, { dueAt: 'mañana' }],
    ['a fractional total', {}, { totalCents: 10.5 }],
    ['a negative total', {}, { totalCents: -1 }],
    ['a payload saleId of another sale', {}, { saleId: 'other' }],
    ['a requestId', { requestId: 'r-1' }, {}],
    ['no envelope saleId', { saleId: undefined }, {}],
  ])(
    '%s → unknown (ACKed STALE), never a rejected page',
    (_name, patch, payload) => {
      const item = parseFeedItem(wire(patch, payload));
      expect(item).toMatchObject({
        type: 'unknown',
        rawType: 'sale.payment_reminder',
        deliveryId: 'pr-1',
      });
      expect(
        parseFeedPage({ items: [wire(patch, payload)], nextCursor: 'c' }),
      ).not.toBeNull();
    },
  );
});
