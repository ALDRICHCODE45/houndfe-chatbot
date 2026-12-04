import { Logger } from '@nestjs/common';
import type {
  ShippingChargeApprovedResolution,
  ShippingChargeDecision,
  ShippingChargeRejectedResolution,
} from '../../chatbot-api/domain/dtos/human-decisions-shipping-charge.dto';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import { FakeShippingChargeClient } from '../../chatbot-api/infrastructure/fake-shipping-charge.client';
import type { CustomerStyle } from '../../customer-profile/domain/notice-style';
import type { ShippingChargeReviewRequesterRow } from '../domain/shipping-charge-review-requester';
import type {
  ShippingChargeCheckoutResume,
  ShippingChargeResumeResult,
  ShippingChargeReviewResumeInput,
} from '../domain/shipping-charge-review-resume';
import { InMemoryShippingChargeReviewRequesterStore } from '../infrastructure/in-memory-shipping-charge-review-requester.store';
import {
  ShippingChargeReviewNotifier,
  type ShippingChargeReviewNotifierPorts,
} from './shipping-charge-review-notifier';

const SOURCE = '6f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b';
const DECISION = 'a1b2c3d4-1111-4222-8333-444455556666';
const SENDER = '5215512345678';
const PHONE_ID = '123456789';
const PRODUCT = '11111111-1111-4111-8111-111111111111';
const ADDRESS = '33333333-3333-4333-8333-333333333333';
const CREATED = '2026-12-03T17:30:00.000Z';
const RESOLVED_AT = '2026-12-03T18:00:00.000Z';
const APPLY_BEFORE = '2026-12-04T18:00:00.000Z';
const NOW = new Date('2026-12-03T18:05:00.000Z');
const TU: CustomerStyle = { register: 'tu', emojis: false, tone: 'casual' };

const RESUMED = '¡Listo! Nuestro equipo revisó el costo de envío de su pedido.';
const APPROVED_TEXT =
  '¡Listo! Nuestro equipo revisó el costo de envío de su pedido. Pídame de nuevo el envío y le muestro el costo.';
const REJECTED_TEXT =
  'Nuestro equipo revisó su pedido y no podemos enviarlo con ese costo. Si quiere, puede recogerlo en tienda sin costo de envío, o dígame «hablar con una persona» y el equipo le ayuda.';

const approved = (): ShippingChargeApprovedResolution => ({
  source: 'REVIEW',
  outcome: 'APPROVED',
  resolvedAt: RESOLVED_AT,
  zoneStatus: 'CARRIER_ONLY',
  quoteId: 'shq_approved',
  expiresAt: '2026-12-03T19:00:00.000Z',
  costCents: 30000,
  creditCents: 25000,
  customerChargeCents: 5000,
  currency: 'MXN',
  option: { carrier: 'Alpha', service: 'standard', etaDays: 4 },
  eta: { days: 4, reason: null },
  support: null,
});
const rejected = (): ShippingChargeRejectedResolution => ({
  source: 'REVIEW',
  outcome: 'REJECTED',
  resolvedAt: RESOLVED_AT,
});

const snapshot = {
  branchName: 'Sucursal Centro',
  reasonCode: 'ORDER_OVER_LIMIT' as const,
  expectedTotalCents: 120000,
  items: [{ productId: PRODUCT, variantId: null, quantity: 2 }],
  destination: { shippingAddressId: ADDRESS },
};

const pendingDecision = (): ShippingChargeDecision => ({
  id: DECISION,
  sourceRequestId: SOURCE,
  type: 'SHIPPING_CHARGE',
  status: 'PENDING',
  version: 1,
  createdAt: CREATED,
  decisionId: DECISION,
  snapshot,
  resolution: null,
  applyBefore: null,
});
const resolvedDecision = (
  resolution:
    | ShippingChargeApprovedResolution
    | ShippingChargeRejectedResolution,
): ShippingChargeDecision => ({
  ...pendingDecision(),
  status: 'RESOLVED',
  version: 2,
  resolution,
  applyBefore: APPLY_BEFORE,
});

function row(
  patch: Partial<ShippingChargeReviewRequesterRow> = {},
): ShippingChargeReviewRequesterRow {
  return {
    sourceRequestId: SOURCE,
    senderId: SENDER,
    pinsKey: 'a'.repeat(64),
    intake: {
      sourceRequestId: SOURCE,
      type: 'SHIPPING_CHARGE',
      phoneCountryCode: '52',
      phone: '5512345678',
      conversationRef: `wa:${SENDER}`,
      lastCustomerMessageAt: CREATED,
      items: [{ productId: PRODUCT, quantity: 2 }],
      destination: { shippingAddressId: ADDRESS },
      expectedTotalCents: 120000,
    },
    summary: '2 productos · CP 06700, Roma Norte',
    pins: {
      cartLines: [
        {
          productId: PRODUCT,
          quantity: 2,
          unitPriceCents: 60000,
          finalPriceCents: 120000,
        },
      ],
      destination: {
        kind: 'saved',
        addressId: ADDRESS,
        version: '2026-06-22T00:00:00.000Z',
      },
    },
    decisionId: DECISION,
    requestId: 'request-1',
    folio: 'S-000123',
    intakeOutcome: 'CREATED',
    status: 'PENDING',
    lastPolledAt: CREATED,
    resolution: null,
    applyBefore: null,
    channel: null,
    attemptId: null,
    attemptedAt: null,
    deliveryOutcome: null,
    providerMessageId: null,
    providerAcceptedObservedAt: null,
    notifiedAt: null,
    ackOutcome: null,
    ackedAt: null,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...patch,
  };
}

const resolvedRow = (
  resolution:
    | ShippingChargeApprovedResolution
    | ShippingChargeRejectedResolution = approved(),
  patch: Partial<ShippingChargeReviewRequesterRow> = {},
) =>
  row({
    status: 'RESOLVED',
    resolution,
    applyBefore: APPLY_BEFORE,
    ...patch,
  });

const SUMMARY = {
  text: '*Resumen de su pedido*\nTotal a pagar: $1,250.00 MXN',
  buttons: [
    { id: 'order_confirm:ref-1', title: '✅ Confirmar pedido' },
    { id: 'order_change', title: '✏️ Cambiar algo' },
  ],
  prompt: '¿Confirma su pedido?',
};

function resumed(): {
  result: ShippingChargeResumeResult;
  arm: jest.Mock;
  discard: jest.Mock;
} {
  const arm = jest.fn();
  const discard = jest.fn();
  const resume: ShippingChargeCheckoutResume = {
    summary: SUMMARY,
    arm,
    discard,
  };
  return { result: { kind: 'resumed', resume }, arm, discard };
}

interface Options {
  window?: 'open' | 'closed' | 'missing';
  style?: CustomerStyle | null;
  human?: () => Promise<boolean>;
  resume?: (
    input: ShippingChargeReviewResumeInput,
  ) => Promise<ShippingChargeResumeResult>;
  noResumer?: boolean;
  noInteractive?: boolean;
  store?: InMemoryShippingChargeReviewRequesterStore;
  client?: FakeShippingChargeClient;
  now?: { value: Date };
  /** Provider time of the latest inbound (default: 10 min before NOW). */
  inboundAt?: Date;
}

function setup(options: Options = {}) {
  const store =
    options.store ?? new InMemoryShippingChargeReviewRequesterStore();
  const client = options.client ?? new FakeShippingChargeClient();
  const now = options.now ?? { value: NOW };
  const order: string[] = [];
  let n = 0;
  const sendText = jest.fn((message: { to: string; text: string }) => {
    order.push(`text:${message.text}`);
    n += 1;
    return Promise.resolve({ providerMessageId: `wamid.t${n}` });
  });
  const sendTemplate = jest.fn((message: { templateName: string }) => {
    order.push(`template:${message.templateName}`);
    return Promise.resolve({ providerMessageId: 'wamid.tpl' });
  });
  const sendInteractive = jest.fn((message: { body: string }) => {
    order.push(`interactive:${message.body}`);
    return Promise.resolve({
      providerMessageId: 'wamid.i',
      providerMessageIds: ['wamid.i'],
    });
  });
  const providerSeconds = Math.floor(
    (options.inboundAt?.getTime() ?? NOW.getTime() - 600_000) / 1000,
  );
  const readLatest = jest.fn(() =>
    Promise.resolve(
      options.window === 'missing'
        ? ({ kind: 'missing' } as const)
        : {
            kind: 'found' as const,
            observation: {
              senderId: SENDER,
              receivingPhoneNumberId: PHONE_ID,
              messageId: 'wamid.in',
              providerTimestampSeconds: String(
                options.window === 'closed'
                  ? providerSeconds - 86_400
                  : providerSeconds,
              ),
              observedAt: NOW.toISOString(),
            },
          },
    ),
  );
  const resumeCheckout = jest.fn(
    options.resume ?? (() => Promise.resolve({ kind: 'unavailable' } as const)),
  );
  const isHumanMode = jest.fn(options.human ?? (() => Promise.resolve(false)));
  const ports = {
    getShippingChargeDecision: (id: string) =>
      client.getShippingChargeDecision(id),
    recordRestockApplicationOutcome: (
      id: string,
      request: Parameters<
        ShippingChargeReviewNotifierPorts['recordRestockApplicationOutcome']
      >[1],
    ) => client.recordRestockApplicationOutcome(id, request),
    sendText,
    sendTemplate,
    ...(options.noInteractive === true ? {} : { sendInteractive }),
    readLatest,
    customerStyle: () => Promise.resolve(options.style ?? null),
    ...(options.noResumer === true ? {} : { resumeCheckout }),
    isHumanMode,
  } as unknown as ShippingChargeReviewNotifierPorts;
  let attempt = 0;
  const notifier = new ShippingChargeReviewNotifier(
    store,
    ports,
    PHONE_ID,
    () => now.value,
    () => {
      attempt += 1;
      return `00000000-0000-4000-8000-${String(attempt).padStart(12, '0')}`;
    },
  );
  const seed = (value: ShippingChargeReviewRequesterRow) => {
    store.rows.set(value.sourceRequestId, structuredClone(value));
    return value;
  };
  const ok = (outcome: string) => ({
    id: DECISION,
    version: 2 as const,
    attemptId: '00000000-0000-4000-8000-000000000001',
    outcome: outcome as never,
    ackReceivedAt: NOW.toISOString(),
  });
  return {
    store,
    client,
    notifier,
    order,
    sendText,
    sendTemplate,
    sendInteractive,
    resumeCheckout,
    isHumanMode,
    seed,
    ok,
    now,
    current: () => store.rows.get(SOURCE)!,
  };
}

const ATTEMPT_1 = '00000000-0000-4000-8000-000000000001';

describe('ShippingChargeReviewNotifier (phase 2 S4-S8)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('S4 poll', () => {
    it('PENDING keeps waiting: the poll time moves, nothing is sent', async () => {
      const h = setup();
      h.client.enqueueDecision(pendingDecision());
      await h.notifier.process(h.seed(row()));
      expect(h.client.decisionCalls).toEqual([DECISION]);
      expect(h.current()).toMatchObject({
        status: 'PENDING',
        lastPolledAt: NOW.toISOString(),
        resolution: null,
      });
      expect(h.sendText).not.toHaveBeenCalled();
      expect(h.sendTemplate).not.toHaveBeenCalled();
    });

    it('a failed poll keeps the row PENDING for the next tick', async () => {
      const h = setup();
      h.client.enqueueDecision(new Error('network'));
      await h.notifier.process(h.seed(row()));
      expect(h.current()).toMatchObject({
        status: 'PENDING',
        lastPolledAt: NOW.toISOString(),
      });
      expect(h.sendText).not.toHaveBeenCalled();
    });

    it('RESOLVED stores the resolution and delivers in the same pass', async () => {
      const h = setup();
      h.client.enqueueDecision(resolvedDecision(rejected()));
      h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
      await h.notifier.process(h.seed(row()));
      expect(h.current()).toMatchObject({
        status: 'CLOSED',
        resolution: rejected(),
        applyBefore: APPLY_BEFORE,
      });
      expect(h.sendText).toHaveBeenCalledTimes(1);
    });
  });

  describe('S5 APPROVED and resumable', () => {
    it('sends the notice, then the summary with buttons; the summary is armed only after Meta accepts it; ACK PROVIDER_ACCEPTED', async () => {
      const r = resumed();
      const h = setup({
        resume: jest.fn((input: ShippingChargeReviewResumeInput) => {
          // Prepared after the durable SEND_STARTED marker.
          expect(h.current().status).toBe('SEND_STARTED');
          expect(input).toEqual({
            senderId: SENDER,
            sourceRequestId: SOURCE,
            intake: row().intake,
            pins: row().pins,
            approved: approved(),
            receivingPhoneNumberId: PHONE_ID,
          });
          return Promise.resolve(r.result);
        }),
      });
      h.sendInteractive.mockImplementationOnce((message: { body: string }) => {
        expect(r.arm).not.toHaveBeenCalled();
        h.order.push(`interactive:${message.body}`);
        return Promise.resolve({
          providerMessageId: 'wamid.i',
          providerMessageIds: ['wamid.i'],
        });
      });
      h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.order).toEqual([
        `text:${RESUMED}`,
        `interactive:${SUMMARY.text}`,
      ]);
      expect(h.sendInteractive).toHaveBeenCalledWith({
        to: SENDER,
        body: SUMMARY.text,
        interactive: { type: 'buttons', buttons: SUMMARY.buttons },
        shortBody: SUMMARY.prompt,
      });
      expect(r.arm).toHaveBeenCalledTimes(1);
      expect(r.discard).not.toHaveBeenCalled();
      expect(h.client.ackCalls).toEqual([
        {
          decisionId: DECISION,
          request: {
            attemptId: ATTEMPT_1,
            expectedResolutionVersion: 2,
            outcome: 'PROVIDER_ACCEPTED',
            attemptedAt: NOW.toISOString(),
            providerMessageId: 'wamid.t1',
            providerAcceptedObservedAt: NOW.toISOString(),
          },
        },
      ]);
      expect(h.current()).toMatchObject({
        status: 'CLOSED',
        channel: 'TEXT',
        deliveryOutcome: 'PROVIDER_ACCEPTED',
        ackOutcome: 'PROVIDER_ACCEPTED',
        ackedAt: NOW.toISOString(),
      });
    });

    it('buttons unsupported: the summary goes as text, then arms', async () => {
      const r = resumed();
      const h = setup({
        noInteractive: true,
        resume: () => Promise.resolve(r.result),
      });
      h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.order).toEqual([`text:${RESUMED}`, `text:${SUMMARY.text}`]);
      expect(r.arm).toHaveBeenCalledTimes(1);
    });

    it('buttons fail: falls back to text, then arms', async () => {
      const r = resumed();
      const h = setup({ resume: () => Promise.resolve(r.result) });
      h.sendInteractive.mockRejectedValueOnce(new Error('meta 400'));
      h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.order).toEqual([`text:${RESUMED}`, `text:${SUMMARY.text}`]);
      expect(r.arm).toHaveBeenCalledTimes(1);
    });

    it('the summary cannot be sent: discarded, never armed; the notice outcome stands', async () => {
      const r = resumed();
      const h = setup({
        noInteractive: true,
        resume: () => Promise.resolve(r.result),
      });
      h.sendText
        .mockResolvedValueOnce({ providerMessageId: 'wamid.t1' })
        .mockRejectedValueOnce(new Error('meta down'));
      h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(r.arm).not.toHaveBeenCalled();
      expect(r.discard).toHaveBeenCalledTimes(1);
      expect(h.current()).toMatchObject({
        status: 'CLOSED',
        ackOutcome: 'PROVIDER_ACCEPTED',
      });
    });

    it('the notice send fails: no summary, discarded, ACK DELIVERY_UNKNOWN', async () => {
      const r = resumed();
      const h = setup({ resume: () => Promise.resolve(r.result) });
      h.sendText.mockRejectedValueOnce(new Error('meta down'));
      h.client.enqueueAck(h.ok('DELIVERY_UNKNOWN'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.sendInteractive).not.toHaveBeenCalled();
      expect(r.arm).not.toHaveBeenCalled();
      expect(r.discard).toHaveBeenCalledTimes(1);
      expect(h.client.ackCalls[0].request).toEqual({
        attemptId: ATTEMPT_1,
        expectedResolutionVersion: 2,
        outcome: 'DELIVERY_UNKNOWN',
        attemptedAt: NOW.toISOString(),
      });
    });

    it('the conversation turned HUMAN before the summary: dropped without arming', async () => {
      const r = resumed();
      const modes = [false, true];
      const h = setup({
        resume: () => Promise.resolve(r.result),
        human: () => Promise.resolve(modes.shift() ?? true),
      });
      h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.order).toEqual([`text:${RESUMED}`]);
      expect(r.arm).not.toHaveBeenCalled();
      expect(r.discard).toHaveBeenCalledTimes(1);
    });

    it('tú customers get the tú notice', async () => {
      const r = resumed();
      const h = setup({ style: TU, resume: () => Promise.resolve(r.result) });
      h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.sendText.mock.calls[0][0].text).toBe(
        '¡Listo! Nuestro equipo revisó el costo de envío de tu pedido.',
      );
    });
  });

  describe('S6 APPROVED, not resumable', () => {
    it('cart changed: the «pídame de nuevo» notice, no summary, ACK STALE', async () => {
      const h = setup({
        resume: () => Promise.resolve({ kind: 'stale' } as const),
      });
      h.client.enqueueAck(h.ok('STALE'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.order).toEqual([`text:${APPROVED_TEXT}`]);
      expect(h.client.ackCalls).toEqual([
        {
          decisionId: DECISION,
          request: {
            attemptId: ATTEMPT_1,
            expectedResolutionVersion: 2,
            outcome: 'STALE',
          },
        },
      ]);
      expect(h.current()).toMatchObject({
        status: 'CLOSED',
        deliveryOutcome: 'PROVIDER_ACCEPTED',
        providerMessageId: 'wamid.t1',
        ackOutcome: 'STALE',
        ackedAt: NOW.toISOString(),
      });
    });

    it('cart changed but the notice failed: ACK DELIVERY_UNKNOWN (not STALE)', async () => {
      const h = setup({
        resume: () => Promise.resolve({ kind: 'stale' } as const),
      });
      h.sendText.mockRejectedValueOnce(new Error('meta down'));
      h.client.enqueueAck(h.ok('DELIVERY_UNKNOWN'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.client.ackCalls[0].request.outcome).toBe('DELIVERY_UNKNOWN');
      expect(h.current()).toMatchObject({ ackOutcome: 'DELIVERY_UNKNOWN' });
    });

    it.each([
      ['unavailable', { noResumer: false }],
      ['no resumer registered', { noResumer: true }],
    ] as const)(
      '%s: the «pídame de nuevo» notice, ACK PROVIDER_ACCEPTED',
      async (_label, extra) => {
        const h = setup({
          ...extra,
          resume: () => Promise.resolve({ kind: 'unavailable' } as const),
        });
        h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
        await h.notifier.process(h.seed(resolvedRow()));
        expect(h.order).toEqual([`text:${APPROVED_TEXT}`]);
        expect(h.client.ackCalls[0].request.outcome).toBe('PROVIDER_ACCEPTED');
      },
    );

    it('a throwing resumer is treated as unavailable', async () => {
      const h = setup({ resume: () => Promise.reject(new Error('boom')) });
      h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.order).toEqual([`text:${APPROVED_TEXT}`]);
      expect(h.client.ackCalls[0].request.outcome).toBe('PROVIDER_ACCEPTED');
    });

    it('past applyBefore inside the chat window: no resume, the notice is LATE and never ACKed', async () => {
      // The customer wrote 10 minutes before the late clock: window open.
      const k = setup({
        now: { value: new Date('2026-12-04T18:30:00.000Z') },
        inboundAt: new Date('2026-12-04T18:20:00.000Z'),
        resume: () => Promise.resolve(resumed().result),
      });
      await k.notifier.process(k.seed(resolvedRow()));
      expect(k.resumeCheckout).not.toHaveBeenCalled();
      expect(k.order).toEqual([`text:${APPROVED_TEXT}`]);
      expect(k.client.ackCalls).toEqual([]);
      expect(k.current()).toMatchObject({
        status: 'CLOSED',
        deliveryOutcome: 'PROVIDER_ACCEPTED_LATE',
        ackOutcome: null,
      });
    });

    it('tú customers get the tú notice', async () => {
      const h = setup({
        style: TU,
        resume: () => Promise.resolve({ kind: 'stale' } as const),
      });
      h.client.enqueueAck(h.ok('STALE'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.sendText.mock.calls[0][0].text).toBe(
        '¡Listo! Nuestro equipo revisó el costo de envío de tu pedido. Pídeme de nuevo el envío y te muestro el costo.',
      );
    });
  });

  describe('S7 REJECTED', () => {
    it('sends the pickup-or-person notice without trying to resume; ACK PROVIDER_ACCEPTED', async () => {
      const h = setup({ resume: () => Promise.resolve(resumed().result) });
      h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
      await h.notifier.process(h.seed(resolvedRow(rejected())));
      expect(h.resumeCheckout).not.toHaveBeenCalled();
      expect(h.order).toEqual([`text:${REJECTED_TEXT}`]);
      expect(h.client.ackCalls[0].request).toMatchObject({
        outcome: 'PROVIDER_ACCEPTED',
        providerMessageId: 'wamid.t1',
      });
    });

    it('tú customers get the tú notice', async () => {
      const h = setup({ style: TU });
      h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
      await h.notifier.process(h.seed(resolvedRow(rejected())));
      expect(h.sendText.mock.calls[0][0].text).toBe(
        'Nuestro equipo revisó tu pedido y no podemos enviarlo con ese costo. Si quieres, puedes recogerlo en tienda sin costo de envío, o dime «hablar con una persona» y el equipo te ayuda.',
      );
    });
  });

  describe('S8 outside the 24 h window', () => {
    it.each([
      ['closed', approved()],
      ['missing', rejected()],
    ] as const)(
      'window %s: the envio_revisado template (no parameters), no resume; ACK PROVIDER_ACCEPTED',
      async (window, resolution) => {
        const h = setup({
          window,
          resume: () => Promise.resolve(resumed().result),
        });
        h.client.enqueueAck(h.ok('PROVIDER_ACCEPTED'));
        await h.notifier.process(h.seed(resolvedRow(resolution)));
        expect(h.sendTemplate).toHaveBeenCalledWith({
          to: SENDER,
          templateName: 'envio_revisado',
          languageCode: 'es_MX',
          bodyParameters: [],
        });
        expect(h.sendText).not.toHaveBeenCalled();
        expect(h.resumeCheckout).not.toHaveBeenCalled();
        expect(h.current()).toMatchObject({
          channel: 'TEMPLATE',
          status: 'CLOSED',
          ackOutcome: 'PROVIDER_ACCEPTED',
        });
      },
    );

    it('template not approved yet: recorded and ACKed DELIVERY_UNKNOWN once', async () => {
      const h = setup({ window: 'closed' });
      h.sendTemplate.mockRejectedValueOnce(new Error('132001'));
      h.client.enqueueAck(h.ok('DELIVERY_UNKNOWN'));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.client.ackCalls).toEqual([
        {
          decisionId: DECISION,
          request: {
            attemptId: ATTEMPT_1,
            expectedResolutionVersion: 2,
            outcome: 'DELIVERY_UNKNOWN',
            attemptedAt: NOW.toISOString(),
          },
        },
      ]);
      expect(h.current()).toMatchObject({
        status: 'CLOSED',
        deliveryOutcome: 'DELIVERY_UNKNOWN',
      });
      await h.notifier.process(h.current());
      expect(h.sendTemplate).toHaveBeenCalledTimes(1);
    });
  });

  describe('S7-hold and durability (S4)', () => {
    it.each([
      ['HUMAN', () => Promise.resolve(true)],
      ['an unreadable mode', () => Promise.reject(new Error('db'))],
    ])('%s: nothing is sent and the row stays RESOLVED', async (_l, human) => {
      const h = setup({ human });
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.sendText).not.toHaveBeenCalled();
      expect(h.current()).toMatchObject({
        status: 'RESOLVED',
        attemptId: null,
      });
    });

    it('CAS: two notifiers over the same row send once', async () => {
      const store = new InMemoryShippingChargeReviewRequesterStore();
      const client = new FakeShippingChargeClient();
      const a = setup({ store, client });
      const b = setup({ store, client });
      client.enqueueAck(a.ok('PROVIDER_ACCEPTED'));
      a.seed(resolvedRow());
      await Promise.all([
        a.notifier.process(resolvedRow()),
        b.notifier.process(resolvedRow()),
      ]);
      expect(a.sendText.mock.calls.length + b.sendText.mock.calls.length).toBe(
        1,
      );
      expect(client.ackCalls).toHaveLength(1);
      expect(store.rows.get(SOURCE)?.status).toBe('CLOSED');
    });

    it('restart: a row left SEND_STARTED is recorded DELIVERY_UNKNOWN, never resent', async () => {
      const h = setup();
      h.client.enqueueAck(h.ok('DELIVERY_UNKNOWN'));
      await h.notifier.process(
        h.seed(
          resolvedRow(approved(), {
            status: 'SEND_STARTED',
            channel: 'TEXT',
            attemptId: ATTEMPT_1,
            attemptedAt: NOW.toISOString(),
          }),
        ),
      );
      expect(h.sendText).not.toHaveBeenCalled();
      expect(h.client.ackCalls[0].request.outcome).toBe('DELIVERY_UNKNOWN');
      expect(h.current().status).toBe('CLOSED');
    });

    it('restart: a new notifier over the same table continues a RESOLVED row', async () => {
      const store = new InMemoryShippingChargeReviewRequesterStore();
      const first = setup({ store, human: () => Promise.resolve(true) });
      first.seed(resolvedRow(rejected()));
      await first.notifier.process(first.current());
      expect(store.rows.get(SOURCE)?.status).toBe('RESOLVED');
      const second = setup({ store });
      second.client.enqueueAck(second.ok('PROVIDER_ACCEPTED'));
      await second.notifier.process(store.rows.get(SOURCE)!);
      expect(second.order).toEqual([`text:${REJECTED_TEXT}`]);
      expect(store.rows.get(SOURCE)?.status).toBe('CLOSED');
    });

    it('a transient ACK failure stays NOTIFIED and retries the same planned STALE body', async () => {
      const h = setup({
        resume: () => Promise.resolve({ kind: 'stale' } as const),
      });
      h.client.enqueueAck(new ChatbotApiError('down', 503));
      await h.notifier.process(h.seed(resolvedRow()));
      expect(h.current()).toMatchObject({
        status: 'NOTIFIED',
        ackOutcome: 'STALE',
        ackedAt: null,
      });
      h.client.enqueueAck(h.ok('STALE'));
      await h.notifier.process(h.current());
      expect(h.client.ackCalls.map((call) => call.request)).toEqual([
        {
          attemptId: ATTEMPT_1,
          expectedResolutionVersion: 2,
          outcome: 'STALE',
        },
        {
          attemptId: ATTEMPT_1,
          expectedResolutionVersion: 2,
          outcome: 'STALE',
        },
      ]);
      expect(h.sendText).toHaveBeenCalledTimes(1);
      expect(h.current()).toMatchObject({
        status: 'CLOSED',
        ackOutcome: 'STALE',
      });
    });

    it('a 4xx ACK closes the row locally without an acknowledged outcome', async () => {
      const h = setup();
      h.client.enqueueAck(new ChatbotApiError('conflict', 409));
      await h.notifier.process(h.seed(resolvedRow(rejected())));
      expect(h.current()).toMatchObject({
        status: 'CLOSED',
        ackOutcome: null,
        ackedAt: null,
      });
    });
  });
});
