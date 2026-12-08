import { normalizeExpirationApplicationLedgerRow } from '../domain/expiration-application-ledger-row';
import { deriveExpirationAttemptId } from '../domain/expiration-attempt-identity';
import { prepareExpirationReply } from '../domain/expiration-reply-preparation';
import { createExpirationPreparationCandidate } from './expiration-preparation-candidate';
import { ExpirationDeliveryService } from './expiration-delivery.service';

const senderId = 'customer';
const branchId = 'branch';
const phone = '123456';
const sourceRequestId = '848d8b89-b323-5a4f-952e-41ebcc00d733';
const decisionId = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const productId = '44444444-4444-4444-8444-444444444444';
const sendToken = '11111111-1111-4111-8111-111111111111';
const resolvedAt = '2026-06-23T08:00:00.000Z';
const applyBefore = '2026-06-24T08:00:00.000Z';
const now = '2026-06-23T09:00:00.000Z';
const acceptedAt = '2026-06-23T09:00:05.000Z';
const beforeWindow = '2026-06-21T08:59:00.000Z';

function buildCandidate(productName = 'Original food') {
  const candidate = createExpirationPreparationCandidate(
    senderId,
    {
      outcome: 'resolved' as const,
      binding: {
        branchId,
        backendDecisionId: decisionId,
        postAttemptedAt: '2026-06-23T07:58:00.000Z',
        receiptRecordedAt: '2026-06-23T07:59:00.000Z',
        reservation: {
          status: 'ACTIVE' as const,
          route: 'EXPIRATION' as const,
          senderId,
          requestKey: sourceRequestId,
          intake: {
            sourceRequestId,
            type: 'EXPIRATION' as const,
            productId,
            variantId: null,
          },
        },
      },
      decision: {
        id: decisionId,
        sourceRequestId,
        type: 'EXPIRATION' as const,
        status: 'RESOLVED' as const,
        version: 2 as const,
        createdAt: resolvedAt,
        snapshot: {
          branchId,
          branchName: null,
          productId,
          productName,
          unit: 'PZA',
          variantId: null,
          variantName: null,
          variantOption: null,
          variantValue: null,
        },
        supersedesDecisionId: null,
        resolution: {
          action: 'PROVIDE_EXPIRATION_TEXT' as const,
          expirationText: 'Marzo de 2027',
          resolvedAt,
        },
        applyBefore,
      },
    },
    now,
  );
  if (candidate.action !== 'candidate') throw new Error('candidate fixture');
  return candidate;
}

const attemptId = deriveExpirationAttemptId(sourceRequestId, decisionId);
function startedRow() {
  const row = normalizeExpirationApplicationLedgerRow({
    state: 'SEND_STARTED',
    senderId,
    branchId,
    sourceRequestId,
    decisionId,
    resolutionVersion: 2,
    attemptId,
    resolvedAt,
    applyBefore,
    sendToken,
    attemptedAt: '2026-06-23T08:59:00.000Z',
  });
  if (!row || row.state !== 'SEND_STARTED') throw new Error('row fixture');
  return row;
}
function acceptedRow() {
  const row = normalizeExpirationApplicationLedgerRow({
    ...startedRow(),
    state: 'PROVIDER_ACCEPTED',
    providerMessageId: 'wamid.accepted',
    providerAcceptedObservedAt: acceptedAt,
  });
  if (!row || row.state !== 'PROVIDER_ACCEPTED') throw new Error('row fixture');
  return row;
}
function latest(providerIso = '2026-06-23T08:59:00.000Z') {
  return {
    kind: 'found' as const,
    observation: {
      senderId,
      receivingPhoneNumberId: phone,
      messageId: 'later-wamid',
      providerTimestampSeconds: String(Date.parse(providerIso) / 1000),
      observedAt: providerIso,
    },
  };
}

function setup() {
  const ports = {
    claimPending: jest.fn().mockResolvedValue({
      action: 'claimed',
      row: startedRow(),
    }),
    readLatest: jest.fn().mockResolvedValue(latest()),
    sendText: jest
      .fn()
      .mockResolvedValue({ providerMessageId: 'wamid.accepted' }),
    recordAcceptance: jest.fn().mockResolvedValue({
      action: 'updated',
      row: acceptedRow(),
    }),
  };
  let tick = 0;
  const clock = jest.fn(() => new Date(tick++ === 0 ? now : acceptedAt));
  const service = new ExpirationDeliveryService(ports, branchId, phone, clock);
  return { ports, clock, service };
}
type Harness = ReturnType<typeof setup>;

describe('dormant EXPIRATION delivery send boundary', () => {
  it('sends the original-subject copy once and records acceptance once', async () => {
    const h = setup();
    const candidate = buildCandidate();
    const copy = prepareExpirationReply(candidate.decision);
    if (copy.action !== 'prepared') throw new Error('copy fixture');
    const result = await h.service.deliverOnce(candidate);
    expect(h.ports.claimPending).toHaveBeenCalledTimes(1);
    expect(h.ports.claimPending).toHaveBeenCalledWith(candidate);
    expect(copy.text).toContain('Original food');
    expect(h.ports.sendText).toHaveBeenCalledTimes(1);
    expect(h.ports.sendText).toHaveBeenCalledWith({
      to: senderId,
      text: copy.text,
    });
    expect(h.ports.recordAcceptance).toHaveBeenCalledTimes(1);
    expect(h.ports.recordAcceptance).toHaveBeenCalledWith({
      row: startedRow(),
      event: {
        kind: 'provider_accepted',
        attemptId,
        sendToken,
        providerMessageId: 'wamid.accepted',
        providerAcceptedObservedAt: acceptedAt,
      },
    });
    expect(result).toEqual({ action: 'accepted', row: acceptedRow() });
    expect(h.clock).toHaveBeenCalledTimes(2);
  });

  it('holds unusable copy before claiming, without sending', async () => {
    const h = setup();
    const result = await h.service.deliverOnce(buildCandidate(''));
    expect(result).toEqual({ action: 'hold' });
    expect(h.ports.claimPending).not.toHaveBeenCalled();
    expect(h.ports.sendText).not.toHaveBeenCalled();
    expect(h.ports.recordAcceptance).not.toHaveBeenCalled();
  });

  const blockers: Array<[string, (h: Harness) => void, number]> = [
    [
      'a held claim',
      (h) => h.ports.claimPending.mockResolvedValue({ action: 'hold' }),
      0,
    ],
    [
      'missing latest inbound',
      (h) => h.ports.readLatest.mockResolvedValue({ kind: 'missing' }),
      1,
    ],
    [
      'unreadable latest inbound',
      (h) => h.ports.readLatest.mockResolvedValue({ kind: 'hold' }),
      1,
    ],
    [
      'a stale WhatsApp window',
      (h) => h.ports.readLatest.mockResolvedValue(latest(beforeWindow)),
      1,
    ],
    [
      'an expired human window',
      (h) => h.clock.mockReturnValue(new Date(applyBefore)),
      1,
    ],
    [
      'a claim bound to another decision',
      (h) =>
        h.ports.claimPending.mockResolvedValue({
          action: 'claimed',
          row: { ...startedRow(), decisionId: productId },
        }),
      0,
    ],
  ];
  it.each(blockers)(
    'holds and never sends on %s',
    async (_name, patch, reads) => {
      const h = setup();
      patch(h);
      const result = await h.service.deliverOnce(buildCandidate());
      expect(result).toEqual({ action: 'hold' });
      expect(h.ports.sendText).not.toHaveBeenCalled();
      expect(h.ports.recordAcceptance).not.toHaveBeenCalled();
      expect(h.ports.readLatest).toHaveBeenCalledTimes(reads);
    },
  );

  const ambiguities: Array<[string, (h: Harness) => void, boolean]> = [
    [
      'a thrown send',
      (h) => h.ports.sendText.mockRejectedValue(new Error('meta')),
      false,
    ],
    [
      'a held acceptance',
      (h) => h.ports.recordAcceptance.mockResolvedValue({ action: 'hold' }),
      true,
    ],
    [
      'a thrown acceptance',
      (h) => h.ports.recordAcceptance.mockRejectedValue(new Error('sql')),
      true,
    ],
  ];
  it.each(ambiguities)(
    'holds after exactly one attempt on %s, without retry',
    async (_name, patch, records) => {
      const h = setup();
      patch(h);
      const result = await h.service.deliverOnce(buildCandidate());
      expect(result).toEqual({ action: 'hold' });
      expect(h.ports.claimPending).toHaveBeenCalledTimes(1);
      expect(h.ports.sendText).toHaveBeenCalledTimes(1);
      expect(h.ports.recordAcceptance).toHaveBeenCalledTimes(records ? 1 : 0);
    },
  );

  it('samples the acceptance clock after the send, not the boundary clock', async () => {
    const h = setup();
    await h.service.deliverOnce(buildCandidate());
    const [[input]] = h.ports.recordAcceptance.mock.calls as unknown as [
      [{ event: { providerAcceptedObservedAt: string } }],
    ];
    expect(input.event.providerAcceptedObservedAt).toBe(acceptedAt);
    expect(input.event.providerAcceptedObservedAt).not.toBe(now);
  });
});

describe('EXPIRATION notice in the stored customer style (S1)', () => {
  const TU = { register: 'tu', emojis: false, tone: 'casual' } as const;

  it('reads the style before claiming and sends the styled copy', async () => {
    const h = setup();
    const customerStyle = jest.fn().mockResolvedValue(TU);
    Object.assign(h.ports, { customerStyle });
    const candidate = buildCandidate();
    const copy = prepareExpirationReply(candidate.decision, TU);
    if (copy.action !== 'prepared') throw new Error('copy fixture');
    await h.service.deliverOnce(candidate);
    expect(customerStyle).toHaveBeenCalledWith(senderId);
    expect(customerStyle.mock.invocationCallOrder[0]).toBeLessThan(
      h.ports.claimPending.mock.invocationCallOrder[0],
    );
    expect(h.ports.sendText).toHaveBeenCalledWith({
      to: senderId,
      text: copy.text,
    });
  });

  it.each([
    ['missing profile', () => Promise.resolve(null)],
    ['failed read', () => Promise.reject(new Error('down'))],
  ])('%s sends the usted copy', async (_label, read) => {
    const h = setup();
    const customerStyle = jest.fn(read);
    Object.assign(h.ports, { customerStyle });
    const candidate = buildCandidate();
    const copy = prepareExpirationReply(candidate.decision);
    if (copy.action !== 'prepared') throw new Error('copy fixture');
    const result = await h.service.deliverOnce(candidate);
    expect(customerStyle).toHaveBeenCalledTimes(1);
    expect(result.action).toBe('accepted');
    expect(h.ports.sendText).toHaveBeenCalledWith({
      to: senderId,
      text: copy.text,
    });
  });
});

describe('EXPIRATION notice while the conversation is HUMAN (S7)', () => {
  const withMode = (isHumanMode: () => Promise<boolean>) => {
    const h = setup();
    const ports = { ...h.ports, isHumanMode: jest.fn(isHumanMode) };
    const service = new ExpirationDeliveryService(
      ports,
      branchId,
      phone,
      h.clock,
    );
    return { ...h, ports, service };
  };

  it('HUMAN: holds before claiming, so the PENDING row is retried on a later sweep', async () => {
    const h = withMode(() => Promise.resolve(true));
    await expect(h.service.deliverOnce(buildCandidate())).resolves.toEqual({
      action: 'hold',
    });
    expect(h.ports.isHumanMode).toHaveBeenCalledWith(senderId);
    expect(h.ports.claimPending).not.toHaveBeenCalled();
    expect(h.ports.sendText).not.toHaveBeenCalled();
    expect(h.ports.recordAcceptance).not.toHaveBeenCalled();
  });

  it('an unreadable mode holds too (fail closed)', async () => {
    const h = withMode(() => Promise.reject(new Error('db down')));
    await expect(h.service.deliverOnce(buildCandidate())).resolves.toEqual({
      action: 'hold',
    });
    expect(h.ports.claimPending).not.toHaveBeenCalled();
    expect(h.ports.sendText).not.toHaveBeenCalled();
  });

  it('BOT: claims, sends and records acceptance as before', async () => {
    const h = withMode(() => Promise.resolve(false));
    const result = await h.service.deliverOnce(buildCandidate());
    expect(result.action).toBe('accepted');
    expect(h.ports.claimPending).toHaveBeenCalledTimes(1);
    expect(h.ports.sendText).toHaveBeenCalledTimes(1);
  });
});

describe('EXPIRATION answer resumes an unpaid order (audit S23a)', () => {
  const step = {
    text: 'Su pedido A-202612-000003 sigue pendiente de pago. ¿Cómo desea pagar?',
    buttons: [{ id: 'pay:transfer:sale-1', title: 'Transferencia' }],
    shortBody: '¿Cómo desea pagar?',
    paymentOffer: { saleId: 'sale-1' },
  };
  const withResume = (
    paymentResumeStep: () => Promise<typeof step | null>,
    sendInteractive = jest
      .fn()
      .mockResolvedValue({ providerMessageId: 'wamid.accepted' }),
  ) => {
    const h = setup();
    const paymentResume = {
      paymentResumeStep: jest.fn(paymentResumeStep),
      recordPaymentResume: jest.fn(),
    };
    Object.assign(h.ports, { paymentResume, sendInteractive });
    const candidate = buildCandidate();
    const copy = prepareExpirationReply(candidate.decision);
    if (copy.action !== 'prepared') throw new Error('copy fixture');
    return { ...h, paymentResume, sendInteractive, candidate, copy };
  };

  it('unpaid order: the answer + a blank line + the step, with the payment buttons, recorded with the offer', async () => {
    const h = withResume(() => Promise.resolve(step));
    const result = await h.service.deliverOnce(h.candidate);
    expect(result.action).toBe('accepted');
    const body = `${h.copy.text}\n\n${step.text}`;
    expect(h.sendInteractive).toHaveBeenCalledTimes(1);
    expect(h.sendInteractive).toHaveBeenCalledWith({
      to: senderId,
      body,
      interactive: { type: 'buttons', buttons: step.buttons },
      shortBody: step.shortBody,
    });
    expect(h.ports.sendText).not.toHaveBeenCalled();
    expect(h.paymentResume.paymentResumeStep).toHaveBeenCalledWith(
      senderId,
      null,
    );
    expect(h.paymentResume.recordPaymentResume).toHaveBeenCalledWith(
      senderId,
      body,
      step,
    );
    expect(h.ports.recordAcceptance).toHaveBeenCalledTimes(1);
  });

  it('passes the stored style to the step', async () => {
    const TU = { register: 'tu', emojis: false, tone: 'casual' } as const;
    const h = withResume(() => Promise.resolve(step));
    Object.assign(h.ports, { customerStyle: () => Promise.resolve(TU) });
    await h.service.deliverOnce(h.candidate);
    expect(h.paymentResume.paymentResumeStep).toHaveBeenCalledWith(
      senderId,
      TU,
    );
  });

  it.each([
    [
      'no step (paid, no order, cart, open summary)',
      () => Promise.resolve(null),
    ],
    ['a failing step port', () => Promise.reject(new Error('down'))],
  ])('%s: the answer is sent unchanged', async (_label, read) => {
    const h = withResume(read);
    const result = await h.service.deliverOnce(h.candidate);
    expect(result.action).toBe('accepted');
    expect(h.ports.sendText).toHaveBeenCalledWith({
      to: senderId,
      text: h.copy.text,
    });
    expect(h.sendInteractive).not.toHaveBeenCalled();
    expect(h.paymentResume.recordPaymentResume).not.toHaveBeenCalled();
  });

  it('a throwing record never affects the accepted send', async () => {
    const h = withResume(() => Promise.resolve(step));
    h.paymentResume.recordPaymentResume.mockImplementation(() => {
      throw new Error('session');
    });
    await expect(h.service.deliverOnce(h.candidate)).resolves.toMatchObject({
      action: 'accepted',
    });
  });

  it('a refused interactive send falls back to the same text (still recorded)', async () => {
    const refused = Object.assign(new Error('bad'), {
      name: 'WhatsappSendError',
      status: 400,
    });
    const h = withResume(
      () => Promise.resolve(step),
      jest.fn().mockRejectedValue(refused),
    );
    const result = await h.service.deliverOnce(h.candidate);
    expect(result.action).toBe('accepted');
    const body = `${h.copy.text}\n\n${step.text}`;
    expect(h.ports.sendText).toHaveBeenCalledWith({ to: senderId, text: body });
    expect(h.paymentResume.recordPaymentResume).toHaveBeenCalledWith(
      senderId,
      body,
      step,
    );
  });

  it('an uncertain interactive send holds (no second message)', async () => {
    const h = withResume(
      () => Promise.resolve(step),
      jest.fn().mockRejectedValue(new Error('timeout')),
    );
    await expect(h.service.deliverOnce(h.candidate)).resolves.toEqual({
      action: 'hold',
    });
    expect(h.ports.sendText).not.toHaveBeenCalled();
    expect(h.ports.recordAcceptance).not.toHaveBeenCalled();
    expect(h.paymentResume.recordPaymentResume).not.toHaveBeenCalled();
  });

  it('every existing hold still applies (HUMAN mode: no step read, nothing sent)', async () => {
    const h = withResume(() => Promise.resolve(step));
    Object.assign(h.ports, { isHumanMode: () => Promise.resolve(true) });
    await expect(h.service.deliverOnce(h.candidate)).resolves.toEqual({
      action: 'hold',
    });
    expect(h.sendInteractive).not.toHaveBeenCalled();
    expect(h.ports.claimPending).not.toHaveBeenCalled();
  });
});
