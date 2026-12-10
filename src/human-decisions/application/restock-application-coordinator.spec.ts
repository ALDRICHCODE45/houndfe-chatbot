import { RestockApplicationCoordinator } from './restock-application-coordinator';
import {
  normalizeRestockDecision,
  normalizeRestockIntake,
  normalizeRestockApplicationOutcomeAck,
  type RestockResolution,
} from '../../chatbot-api/domain/dtos/human-decisions.dto';
import { bindRestockInboundEvidence } from '../domain/restock-inbound-evidence';
import { classifyRestockApplication } from '../domain/restock-application-policy';
import { normalizeRestockApplicationLedgerRow } from '../domain/restock-application-ledger-row';
import { classifyRestockApplicationStart } from '../domain/restock-application-ledger-start';
import { classifyRestockApplicationAcceptance } from '../domain/restock-application-ledger-acceptance';
import { prepareRestockApplicationOutcome } from '../domain/restock-application-ledger-ack-preparation';
import { classifyRestockApplicationAckRecord } from '../domain/restock-application-ledger-ack-record';
import type { RestockApplicationLedgerRow } from '../domain/restock-application-ledger-row';
import type { RestockCandidateResult } from './restock-application-candidate.service';

const SENDER = 'whatsapp:+5215500000001';
const PHONE = '123456789';
const BRANCH = 'branch-fixture';
const ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const TOKEN = '22222222-2222-4222-8222-222222222222';
const NOW = '2026-06-22T12:00:00.000Z';
const ACCEPTED_AT = '2026-06-22T12:00:01.000Z';
const END = '2026-06-22T13:00:00.000Z';
const ACTIONS = [
  'PROVIDE_RESTOCK_ESTIMATE',
  'REPORT_RESTOCK_ESTIMATE_UNAVAILABLE',
] as const satisfies readonly RestockResolution['action'][];

function present<T>(value: T | null): T {
  expect(value).not.toBeNull();
  if (value === null) throw new Error('invalid fixture');
  return value;
}

// Synthetic contract snapshots: not authentication, durable history, provider
// acceptance, claim ownership or permission to send/report. No I/O occurs here.
function fixture(
  action: RestockResolution['action'] = ACTIONS[0],
  restockDays = 3,
) {
  const evidence = present(
    bindRestockInboundEvidence(
      {
        event: {
          senderId: SENDER,
          receivingPhoneNumberId: PHONE,
          messageId: 'wamid.synthetic-inbound',
        },
        providerTimestampSeconds: String(Date.parse(NOW) / 1000),
        observedAt: NOW,
      },
      PHONE,
    ),
  );
  const subject = {
    productId: '99999999-9999-4999-8999-999999999999',
    productName: 'Collar',
    variantId: null,
    sku: 'COL-01',
    requestedQuantity: 2,
    observedStockAtRequest: 0,
    stockObservedAt: NOW,
  };
  const intake = Object.freeze(
    present(
      normalizeRestockIntake({
        ...subject,
        sourceRequestId: evidence.sourceRequestId,
        type: 'RESTOCK',
        supersedesDecisionId: null,
      }),
    ),
  );
  const context = Object.freeze({
    reservation: Object.freeze({
      status: 'ACTIVE' as const,
      route: 'RESTOCK' as const,
      senderId: SENDER,
      requestKey: evidence.sourceRequestId,
      intake,
    }),
    backendDecisionId: ID,
    postAttemptedAt: NOW,
    receiptRecordedAt: NOW,
  });
  const decision = present(
    normalizeRestockDecision({
      id: ID,
      sourceRequestId: evidence.sourceRequestId,
      type: 'RESTOCK',
      createdAt: NOW,
      snapshot: { ...subject, branchId: BRANCH, branchName: null },
      supersedesDecisionId: null,
      status: 'RESOLVED',
      version: 2,
      resolution:
        action === 'PROVIDE_RESTOCK_ESTIMATE'
          ? { action, restockDays, resolvedAt: NOW }
          : { action, resolvedAt: NOW },
      applyBefore: END,
    }),
  );
  expect(decision.status).toBe('RESOLVED');
  if (decision.status !== 'RESOLVED') throw new Error('not resolved');
  Object.freeze(decision.snapshot);
  Object.freeze(decision.resolution);
  Object.freeze(decision);
  const policyInput = Object.freeze({
    senderId: SENDER,
    branchId: BRANCH,
    reservation: context.reservation,
    backendDecisionId: ID,
    decision,
    now: NOW,
  });
  const classification = Object.freeze(classifyRestockApplication(policyInput));
  expect(classification.action).toBe('ready');
  if (classification.action !== 'ready') throw new Error('not ready');
  const candidate = Object.freeze({
    action: 'candidate',
    context,
    decision,
    classification,
    checkedAt: NOW,
  } as const satisfies RestockCandidateResult);
  const pending = present(
    normalizeRestockApplicationLedgerRow({
      state: 'PENDING_DELIVERY',
      senderId: SENDER,
      sourceRequestId: evidence.sourceRequestId,
      branchId: BRANCH,
      decisionId: ID,
      resolutionVersion: 2,
      attemptId: classification.attemptId,
      resolvedAt: NOW,
      applyBefore: END,
    }),
  );
  expect(pending.state).toBe('PENDING_DELIVERY');
  if (pending.state !== 'PENDING_DELIVERY') throw new Error('not pending');
  const start = classifyRestockApplicationStart({
    row: pending,
    event: { kind: 'begin_send', sendToken: TOKEN, attemptedAt: NOW },
  });
  expect(start.action).toBe('propose_cas');
  if (start.action !== 'propose_cas' || start.next.state !== 'SEND_STARTED')
    throw new Error('not started');
  const started = start.next;
  const expire = classifyRestockApplicationStart({
    row: pending,
    event: { kind: 'expire_unsent', observedAt: END },
  });
  expect(expire.action).toBe('propose_cas');
  if (expire.action !== 'propose_cas' || expire.next.state !== 'STALE')
    throw new Error('not stale');
  const providerReceipt = Object.freeze({
    providerMessageId: 'wamid.synthetic-outbound',
  });
  function acceptance(providerAcceptedObservedAt: string) {
    const event = Object.freeze({
      kind: 'provider_accepted' as const,
      attemptId: pending.attemptId,
      sendToken: TOKEN,
      providerMessageId: providerReceipt.providerMessageId,
      providerAcceptedObservedAt,
    });
    const result = classifyRestockApplicationAcceptance({
      row: started,
      event,
    });
    expect(result.action).toBe('propose_cas');
    if (result.action !== 'propose_cas') throw new Error('not accepted');
    return Object.freeze({ event, row: result.next });
  }
  return Object.freeze({
    candidate,
    policyInput,
    evidence,
    pending,
    started,
    stale: expire.next,
    providerReceipt,
    accepted: acceptance(ACCEPTED_AT),
    late: acceptance(END),
  });
}

function outcomeFixture(row: RestockApplicationLedgerRow) {
  const prepared = prepareRestockApplicationOutcome(row);
  expect(prepared.action).toBe('prepared');
  if (prepared.action !== 'prepared') throw new Error('not prepared');
  const receipt = Object.freeze(
    present(
      normalizeRestockApplicationOutcomeAck(
        {
          id: prepared.decisionId,
          version: 2,
          attemptId: row.attemptId,
          outcome: row.state,
          ackReceivedAt: '2026-06-22T13:00:02.000Z',
        },
        prepared.decisionId,
        prepared.request,
      ),
    ),
  );
  const recorded = classifyRestockApplicationAckRecord(row, receipt, null);
  expect(recorded.action).toBe('record');
  if (recorded.action !== 'record') throw new Error('not recorded');
  return Object.freeze({ prepared, receipt, record: recorded.next });
}

function setup(
  action: RestockResolution['action'] = ACTIONS[0],
  stale = false,
  restockDays = 3,
) {
  const f = fixture(action, restockDays);
  const outcome = outcomeFixture(stale ? f.stale : f.accepted.row);
  const ports = {
    pollForSender: jest.fn().mockResolvedValue(f.candidate),
    preparePending: jest
      .fn()
      .mockResolvedValue({ action: 'prepared', row: f.pending }),
    claimPending: jest.fn().mockResolvedValue({
      action: stale ? 'stale' : 'started',
      row: stale ? f.stale : f.started,
      evidence: f.evidence,
    }),
    sendText: jest.fn().mockResolvedValue(f.providerReceipt),
    recordAcceptance: jest
      .fn()
      .mockResolvedValue({ action: 'updated', row: f.accepted.row }),
    recordRestockApplicationOutcome: jest
      .fn()
      .mockResolvedValue(outcome.receipt),
    recordOutcomeAck: jest
      .fn()
      .mockResolvedValue({ action: 'recorded', record: outcome.record }),
    closeAcknowledged: jest.fn().mockResolvedValue({ action: 'closed' }),
  };
  const clock = jest
    .fn()
    .mockReturnValueOnce(new Date(NOW))
    .mockReturnValue(new Date(ACCEPTED_AT));
  const token = jest.fn(() => TOKEN);
  const coordinator = new RestockApplicationCoordinator(
    ports,
    BRANCH,
    PHONE,
    clock,
    token,
  );
  return {
    f,
    outcome,
    ports,
    clock,
    token,
    run: () => coordinator.applyOnce(SENDER, f.evidence.sourceRequestId),
  };
}

describe('application orchestration', () => {
  it.each(ACTIONS)(
    'sends authoritative %s text then records the actual acceptance and ACK',
    async (action) => {
      const { f, outcome, ports: p, token, run } = setup(action);
      const result = await run();
      expect(result).toMatchObject({ action: 'ack_recorded' });
      expect(Object.isFrozen(result)).toBe(true);
      expect(p.pollForSender).toHaveBeenCalledWith(
        SENDER,
        f.evidence.sourceRequestId,
      );
      expect(p.preparePending).toHaveBeenCalledWith(f.candidate);
      expect(token).toHaveBeenCalledTimes(1);
      expect(p.claimPending).toHaveBeenCalledWith(
        f.candidate,
        f.pending,
        TOKEN,
      );
      expect(p.sendText).toHaveBeenCalledWith({
        to: SENDER,
        text:
          action === 'PROVIDE_RESTOCK_ESTIMATE'
            ? '¡Gracias por la espera! 😊 El equipo nos confirmó un estimado de 3 días para la reposición de «Collar (SKU: COL-01)», contados desde su confirmación. La fecha puede variar. ¿Quiere que se lo apartemos en cuanto llegue? Le aviso y no paga nada hasta entonces.'
            : '¡Gracias por la espera! 😊 Por ahora el equipo no pudo confirmar un estimado de reposición para «Collar (SKU: COL-01)».',
      });
      expect(p.recordAcceptance).toHaveBeenCalledWith({
        row: f.started,
        event: f.accepted.event,
      });
      expect(p.recordRestockApplicationOutcome).toHaveBeenCalledWith(
        ID,
        outcome.prepared.request,
      );
      expect(p.recordOutcomeAck).toHaveBeenCalledWith(
        f.accepted.row,
        outcome.receipt,
      );
      expect(p.closeAcknowledged).toHaveBeenCalledWith(outcome.record);
      const calls = Object.values(p).map((mock) => {
        expect(mock).toHaveBeenCalledTimes(1);
        return mock.mock.invocationCallOrder[0];
      });
      expect(calls).toEqual([...calls].sort((a, b) => a - b));
    },
  );

  it('uses the singular one-day estimate with the exact SKU subject', async () => {
    const { ports: p, run } = setup(ACTIONS[0], false, 1);
    expect(await run()).toMatchObject({ action: 'ack_recorded' });
    expect(p.sendText).toHaveBeenCalledWith({
      to: SENDER,
      text: '¡Gracias por la espera! 😊 El equipo nos confirmó un estimado de 1 día para la reposición de «Collar (SKU: COL-01)», contados desde su confirmación. La fecha puede variar. ¿Quiere que se lo apartemos en cuanto llegue? Le aviso y no paga nada hasta entonces.',
    });
  });

  it('returns frozen pending without downstream work', async () => {
    const { ports, run, clock, token } = setup();
    ports.pollForSender.mockResolvedValue({ action: 'pending' });
    const result = await run();
    expect(result).toMatchObject({ action: 'pending' });
    expect(Object.isFrozen(result)).toBe(true);
    for (const mock of [...Object.values(ports).slice(1), clock, token])
      expect(mock).not.toHaveBeenCalled();
  });

  it('ACKs confirmed stale without sending or recording acceptance', async () => {
    const { f, outcome, ports: p, run } = setup(ACTIONS[0], true);
    expect(await run()).toMatchObject({ action: 'ack_recorded' });
    expect(p.sendText).not.toHaveBeenCalled();
    expect(p.recordAcceptance).not.toHaveBeenCalled();
    expect(p.recordRestockApplicationOutcome).toHaveBeenCalledTimes(1);
    expect(p.recordRestockApplicationOutcome).toHaveBeenCalledWith(
      ID,
      outcome.prepared.request,
    );
    expect(p.recordOutcomeAck).toHaveBeenCalledTimes(1);
    expect(p.recordOutcomeAck).toHaveBeenCalledWith(f.stale, outcome.receipt);
    expect(p.closeAcknowledged).toHaveBeenCalledTimes(1);
    expect(p.closeAcknowledged).toHaveBeenCalledWith(outcome.record);
  });

  it.each(['send rejection', 'post-COMMIT expiry'])(
    'holds on %s without acceptance or ACK',
    async (failure) => {
      const { ports: p, clock, run } = setup();
      if (failure === 'send rejection')
        p.sendText.mockRejectedValue(new Error('uncertain'));
      else clock.mockReset().mockReturnValue(new Date(END));
      expect(await run()).toMatchObject({ action: 'hold' });
      expect(p.claimPending).toHaveBeenCalledTimes(1);
      expect(p.sendText).toHaveBeenCalledTimes(
        failure === 'send rejection' ? 1 : 0,
      );
      expect(p.recordAcceptance).not.toHaveBeenCalled();
      expect(p.recordRestockApplicationOutcome).not.toHaveBeenCalled();
      expect(p.recordOutcomeAck).not.toHaveBeenCalled();
      expect(p.closeAcknowledged).not.toHaveBeenCalled();
    },
  );
});

function expectThrough(ports: ReturnType<typeof setup>['ports'], last: number) {
  Object.values(ports).forEach((mock, index) =>
    expect(mock).toHaveBeenCalledTimes(index <= last ? 1 : 0),
  );
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error('not initialized');
  };
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function evidenceAt(
  providerOffset: number,
  observedOffset = 0,
  senderId = SENDER,
) {
  return present(
    bindRestockInboundEvidence(
      {
        event: {
          senderId,
          receivingPhoneNumberId: PHONE,
          messageId: 'wamid.synthetic-inbound',
        },
        providerTimestampSeconds: String(
          (Date.parse(NOW) + providerOffset) / 1000,
        ),
        observedAt: new Date(Date.parse(NOW) + observedOffset).toISOString(),
      },
      PHONE,
    ),
  );
}

describe('application authority and failure boundaries (mocked ports only)', () => {
  it.each([NOW, END])(
    'waits for claim completion before sampling %s',
    async (afterClaim) => {
      const { f, ports: p, clock, run } = setup();
      const entered = deferred<void>();
      const claim = deferred<{
        action: 'started';
        row: typeof f.started;
        evidence: typeof f.evidence;
      }>();
      p.claimPending.mockImplementation(() => {
        entered.resolve();
        return claim.promise;
      });
      const result = run();
      await entered.promise;
      expectThrough(p, 2);
      expect(clock).not.toHaveBeenCalled();
      clock
        .mockReset()
        .mockReturnValueOnce(new Date(afterClaim))
        .mockReturnValue(new Date(ACCEPTED_AT));
      claim.resolve({
        action: 'started',
        row: f.started,
        evidence: f.evidence,
      });
      expect(await result).toMatchObject({
        action: afterClaim === NOW ? 'ack_recorded' : 'hold',
      });
      expectThrough(p, afterClaim === NOW ? 7 : 2);
      expect(clock).toHaveBeenCalledTimes(afterClaim === NOW ? 2 : 1);
    },
  );

  it.each(['updated', 'replay'])(
    'preserves actual late acceptance with %s persistence',
    async (action) => {
      const { f, ports: p, clock, run } = setup();
      const outcome = outcomeFixture(f.late.row);
      clock
        .mockReset()
        .mockReturnValueOnce(new Date(NOW))
        .mockReturnValue(new Date(END));
      p.recordAcceptance.mockResolvedValue({ action, row: f.late.row });
      p.recordRestockApplicationOutcome.mockResolvedValue(outcome.receipt);
      p.recordOutcomeAck.mockResolvedValue({
        action: action === 'replay' ? 'replay' : 'recorded',
        record: outcome.record,
      });
      expect(await run()).toMatchObject({ action: 'ack_recorded' });
      expectThrough(p, 7);
      expect(p.recordAcceptance).toHaveBeenCalledWith({
        row: f.started,
        event: f.late.event,
      });
      expect(p.recordRestockApplicationOutcome).toHaveBeenCalledWith(
        ID,
        outcome.prepared.request,
      );
      expect(outcome.prepared.request.outcome).toBe('PROVIDER_ACCEPTED_LATE');
      expect(p.recordOutcomeAck).toHaveBeenCalledWith(
        f.late.row,
        outcome.receipt,
      );
      expect(p.closeAcknowledged).toHaveBeenCalledWith(outcome.record);
    },
  );

  it.each([999, 1000, 1001])(
    'checks the original 24h boundary at offset %i ms while policy is ready',
    async (offset) => {
      const { f, ports: p, clock, run } = setup();
      const evidence = evidenceAt(-86_400_000 + 1000);
      expect(evidence.sourceRequestId).toBe(f.evidence.sourceRequestId);
      const now = new Date(Date.parse(NOW) + offset).toISOString();
      expect(classifyRestockApplication({ ...f.policyInput, now }).action).toBe(
        'ready',
      );
      p.claimPending.mockResolvedValue({
        action: 'started',
        row: f.started,
        evidence,
      });
      clock
        .mockReset()
        .mockReturnValueOnce(new Date(now))
        .mockReturnValue(new Date(ACCEPTED_AT));
      expect(await run()).toMatchObject({
        action: offset < 1000 ? 'ack_recorded' : 'hold',
      });
      expectThrough(p, offset < 1000 ? 7 : 2);
      if (offset < 1000)
        expect(p.recordAcceptance).toHaveBeenCalledWith({
          row: f.started,
          event: f.accepted.event,
        });
    },
  );

  it('holds clock rollback before attemptedAt even while policy remains ready', async () => {
    const { f, ports: p, clock, run } = setup();
    const row = present(
      normalizeRestockApplicationLedgerRow({
        ...f.started,
        attemptedAt: ACCEPTED_AT,
      }),
    );
    expect(row.state).toBe('SEND_STARTED');
    expect(classifyRestockApplication(f.policyInput).action).toBe('ready');
    p.claimPending.mockResolvedValue({
      action: 'started',
      row,
      evidence: f.evidence,
    });
    clock.mockReset().mockReturnValue(new Date(NOW));
    expect(await run()).toMatchObject({ action: 'hold' });
    expectThrough(p, 2);
  });

  it.each(['provider', 'observation'])(
    'rejects future %s evidence while policy remains ready',
    async (future) => {
      const { f, ports: p, run } = setup();
      const evidence = evidenceAt(future === 'provider' ? 1000 : 0, 1000);
      expect(evidence.sourceRequestId).toBe(f.evidence.sourceRequestId);
      expect(classifyRestockApplication(f.policyInput).action).toBe('ready');
      p.claimPending.mockResolvedValue({
        action: 'started',
        row: f.started,
        evidence,
      });
      expect(await run()).toMatchObject({ action: 'hold' });
      expectThrough(p, 2);
    },
  );

  it.each(['throw', 'invalid'])(
    'holds a %s post-claim clock',
    async (failure) => {
      const { ports: p, clock, run } = setup();
      clock.mockReset().mockImplementation(() => {
        if (failure === 'throw') throw new Error('clock unavailable');
        return new Date(NaN);
      });
      expect(await run()).toMatchObject({ action: 'hold' });
      expectThrough(p, 2);
    },
  );

  it.each(['sender', 'source', 'branch'])(
    'rejects %s binding before preparation',
    async (mismatch) => {
      const { f, ports: p, clock, token } = setup();
      const coordinator = new RestockApplicationCoordinator(
        p,
        mismatch === 'branch' ? 'other-branch' : BRANCH,
        PHONE,
        clock,
        token,
      );
      expect(
        await coordinator.applyOnce(
          mismatch === 'sender' ? 'other-sender' : SENDER,
          mismatch === 'source' ? ID : f.evidence.sourceRequestId,
        ),
      ).toMatchObject({ action: 'hold' });
      expectThrough(p, 0);
      expect(clock).not.toHaveBeenCalled();
    },
  );

  it.each(['token', 'sender'])(
    'rejects a valid but mismatched claimed-row %s',
    async (mismatch) => {
      const { f, ports: p, run } = setup();
      const row = present(
        normalizeRestockApplicationLedgerRow({
          ...f.started,
          ...(mismatch === 'token'
            ? { sendToken: ID }
            : { senderId: 'other-sender' }),
        }),
      );
      expect(row.state).toBe('SEND_STARTED');
      p.claimPending.mockResolvedValue({
        action: 'started',
        row,
        evidence: f.evidence,
      });
      expect(await run()).toMatchObject({ action: 'hold' });
      expectThrough(p, 2);
    },
  );

  it('rejects canonical evidence bound to another source event', async () => {
    const { f, ports: p, run } = setup();
    const evidence = evidenceAt(0, 0, 'other-sender');
    expect(evidence.sourceRequestId).not.toBe(f.evidence.sourceRequestId);
    p.claimPending.mockResolvedValue({
      action: 'started',
      row: f.started,
      evidence,
    });
    expect(await run()).toMatchObject({ action: 'hold' });
    expectThrough(p, 2);
  });

  it('isolates configured phone mismatch with otherwise matching canonical evidence', async () => {
    const { f, ports: p, clock, token } = setup();
    expect(f.evidence.senderId).toBe(SENDER);
    expect(f.evidence.sourceRequestId).toBe(f.started.sourceRequestId);
    expect(f.evidence.receivingPhoneNumberId).toBe(PHONE);
    const coordinator = new RestockApplicationCoordinator(
      p,
      BRANCH,
      '987654321',
      clock,
      token,
    );
    expect(
      await coordinator.applyOnce(SENDER, f.evidence.sourceRequestId),
    ).toMatchObject({ action: 'hold' });
    expectThrough(p, 2);
  });

  it.each([
    null,
    undefined,
    {},
    { providerMessageId: '' },
    { providerMessageId: 42 },
  ])(
    'holds malformed actual receipt %p without inventing acceptance',
    async (receipt) => {
      const { ports: p, run } = setup();
      p.sendText.mockResolvedValue(receipt);
      expect(await run()).toMatchObject({ action: 'hold' });
      expectThrough(p, 3);
    },
  );

  it('preserves opaque provider ID bytes through acceptance and ACK', async () => {
    const { f, ports: p, run } = setup();
    const providerMessageId = ' provider-e\u0301 ';
    const event = Object.freeze({ ...f.accepted.event, providerMessageId });
    const accepted = classifyRestockApplicationAcceptance({
      row: f.started,
      event,
    });
    expect(accepted.action).toBe('propose_cas');
    if (accepted.action !== 'propose_cas')
      throw new Error('invalid acceptance fixture');
    const outcome = outcomeFixture(accepted.next);
    p.sendText.mockResolvedValue(Object.freeze({ providerMessageId }));
    p.recordAcceptance.mockResolvedValue({
      action: 'updated',
      row: accepted.next,
    });
    p.recordRestockApplicationOutcome.mockResolvedValue(outcome.receipt);
    p.recordOutcomeAck.mockResolvedValue({
      action: 'recorded',
      record: outcome.record,
    });
    expect(await run()).toMatchObject({ action: 'ack_recorded' });
    expectThrough(p, 7);
    expect(p.recordAcceptance).toHaveBeenCalledWith({ row: f.started, event });
    expect(outcome.prepared.request).toHaveProperty(
      'providerMessageId',
      providerMessageId,
    );
    expect(p.recordRestockApplicationOutcome).toHaveBeenCalledWith(
      ID,
      outcome.prepared.request,
    );
    expect(p.recordOutcomeAck).toHaveBeenCalledWith(
      accepted.next,
      outcome.receipt,
    );
    expect(p.closeAcknowledged).toHaveBeenCalledWith(outcome.record);
  });

  it('does not ACK a valid persisted acceptance that disagrees with the actual observation', async () => {
    const { f, ports: p, run } = setup();
    p.recordAcceptance.mockResolvedValue({
      action: 'updated',
      row: f.late.row,
    });
    expect(await run()).toMatchObject({ action: 'hold' });
    expect(p.recordAcceptance).toHaveBeenCalledWith({
      row: f.started,
      event: f.accepted.event,
    });
    expectThrough(p, 4);
  });

  it.each([
    'pollForSender',
    'preparePending',
    'claimPending',
    'sendText',
    'recordAcceptance',
    'recordRestockApplicationOutcome',
    'recordOutcomeAck',
    'closeAcknowledged',
  ] as const)(
    'stops after %s throws, without retry or later calls',
    async (port) => {
      const { ports: p, run } = setup();
      p[port].mockRejectedValue(new Error('uncertain effect'));
      const result = await run();
      expect(result).toMatchObject({ action: 'hold' });
      expect(Object.isFrozen(result)).toBe(true);
      expectThrough(p, Object.keys(p).indexOf(port));
    },
  );

  it.each([
    'pollForSender',
    'preparePending',
    'claimPending',
    'recordAcceptance',
    'recordOutcomeAck',
    'closeAcknowledged',
  ] as const)('stops after a discriminated %s hold', async (port) => {
    const { ports: p, run } = setup();
    p[port].mockResolvedValue({ action: 'hold' });
    expect(await run()).toMatchObject({ action: 'hold' });
    expectThrough(p, Object.keys(p).indexOf(port));
  });
});

describe('completion boundary (mocked ports only)', () => {
  it.each(['closed', 'replay'] as const)(
    'returns ACK only after %s closes the exact local record',
    async (action) => {
      const { outcome, ports: p, run } = setup();
      p.recordOutcomeAck.mockResolvedValue({
        action: 'replay',
        record: outcome.record,
      });
      p.closeAcknowledged.mockResolvedValue({ action });
      expect(await run()).toMatchObject({ action: 'ack_recorded' });
      expect(p.closeAcknowledged).toHaveBeenCalledTimes(1);
      expect(p.closeAcknowledged).toHaveBeenCalledWith(outcome.record);
      const calls = p.closeAcknowledged.mock.calls as unknown[][];
      const passed = calls[0][0];
      expect(passed).not.toBe(outcome.record);
      expect(Object.isFrozen(passed)).toBe(true);
      expect(p.recordOutcomeAck).toHaveBeenCalledTimes(1);
      expect(p.recordOutcomeAck.mock.invocationCallOrder[0]).toBeLessThan(
        p.closeAcknowledged.mock.invocationCallOrder[0],
      );
    },
  );

  it('does not enter closure until local ACK resolves; waits for closure to finish', async () => {
    const { outcome, ports: p, run } = setup();
    const ackEntered = deferred<void>();
    const ack = deferred<{
      action: 'recorded';
      record: typeof outcome.record;
    }>();
    const closeEntered = deferred<void>();
    const close = deferred<{ action: 'closed' }>();
    p.recordOutcomeAck.mockImplementation(() => {
      ackEntered.resolve();
      return ack.promise;
    });
    p.closeAcknowledged.mockImplementation(() => {
      closeEntered.resolve();
      return close.promise;
    });
    let settled = false;
    const result = run();
    void result.then(() => {
      settled = true;
    });
    await ackEntered.promise;
    expect(p.closeAcknowledged).not.toHaveBeenCalled();
    ack.resolve({ action: 'recorded', record: outcome.record });
    await closeEntered.promise;
    expect(settled).toBe(false);
    expectThrough(p, 7);
    close.resolve({ action: 'closed' });
    expect(await result).toMatchObject({ action: 'ack_recorded' });
    expect(settled).toBe(true);
  });

  it.each(['senderId', 'sourceRequestId', 'branchId', 'decisionId'] as const)(
    'holds a foreign %s despite recorded label',
    async (key) => {
      const { f, ports: p, run } = setup();
      const row = {
        ...f.accepted.row,
        [key]:
          key === 'senderId'
            ? 'other-sender'
            : key === 'branchId'
              ? 'other-branch'
              : TOKEN,
      };
      const record = { row, receipt: outcomeFixture(f.accepted.row).receipt };
      p.recordOutcomeAck.mockResolvedValue({ action: 'recorded', record });
      expect(await run()).toMatchObject({ action: 'hold' });
      expectThrough(p, 6);
      expect(p.closeAcknowledged).not.toHaveBeenCalled();
    },
  );

  it.each([
    { label: 'missing', record: undefined },
    { label: 'malformed', record: {} },
  ])('holds a $label record despite recorded label', async ({ record }) => {
    const { ports: p, run } = setup();
    p.recordOutcomeAck.mockResolvedValue({ action: 'recorded', record });
    expect(await run()).toMatchObject({ action: 'hold' });
    expectThrough(p, 6);
  });

  it('rejects a local ACK inconsistent with the actual HTTP receipt', async () => {
    const { f, ports: p, run } = setup();
    const other = outcomeFixture(f.accepted.row);
    p.recordRestockApplicationOutcome.mockResolvedValue({
      ...other.receipt,
      ackReceivedAt: '2026-06-22T13:00:03.000Z',
    });
    expect(await run()).toMatchObject({ action: 'hold' });
    expectThrough(p, 6);
  });

  it('holds a valid but different terminal row without closure', async () => {
    const { f, ports: p, run } = setup();
    p.recordOutcomeAck.mockResolvedValue({
      action: 'recorded',
      record: outcomeFixture(f.late.row).record,
    });
    expect(await run()).toMatchObject({ action: 'hold' });
    expectThrough(p, 6);
  });

  it('holds an uncertain stale closure without sending or rewriting the ACK', async () => {
    const { ports: p, run } = setup(ACTIONS[0], true);
    p.closeAcknowledged.mockResolvedValue({ action: 'hold' });
    expect(await run()).toMatchObject({ action: 'hold' });
    expect(p.sendText).not.toHaveBeenCalled();
    expect(p.recordAcceptance).not.toHaveBeenCalled();
    expect(p.recordRestockApplicationOutcome).toHaveBeenCalledTimes(1);
    expect(p.recordOutcomeAck).toHaveBeenCalledTimes(1);
    expect(p.closeAcknowledged).toHaveBeenCalledTimes(1);
  });

  it.each(['hold', 'invalid'] as const)(
    'stops after uncertain %s closure without replaying send or ACK',
    async (failure) => {
      const { ports: p, run } = setup();
      p.closeAcknowledged.mockResolvedValue(
        failure === 'hold' ? { action: 'hold' } : { action: 'unexpected' },
      );
      expect(await run()).toMatchObject({ action: 'hold' });
      expectThrough(p, 7);
      expect(p.sendText).toHaveBeenCalledTimes(1);
      expect(p.recordRestockApplicationOutcome).toHaveBeenCalledTimes(1);
      expect(p.recordOutcomeAck).toHaveBeenCalledTimes(1);
      expect(p.closeAcknowledged).toHaveBeenCalledTimes(1);
    },
  );
});

describe('coordinator fixture foundation (existing pure contracts only)', () => {
  it.each(ACTIONS)('binds and freezes a ready %s GET snapshot', (action) => {
    const f = fixture(action);
    expect(f.candidate.decision.resolution.action).toBe(action);
    expect(f.evidence.sourceRequestId).toBe(
      f.candidate.context.reservation.requestKey,
    );
    expect(f.pending.attemptId).toBe(f.candidate.classification.attemptId);
    expect(f.pending.sourceRequestId).toBe(
      f.candidate.decision.sourceRequestId,
    );
    expect(normalizeRestockDecision(f.candidate.decision)).toEqual(
      f.candidate.decision,
    );
    for (const value of [
      f,
      f.candidate,
      f.candidate.context,
      f.candidate.context.reservation,
      f.candidate.context.reservation.intake,
      f.candidate.decision,
      f.candidate.decision.snapshot,
      f.candidate.decision.resolution,
      f.candidate.classification,
      f.evidence,
      f.pending,
      f.started,
      f.stale,
      f.accepted.row,
      f.late.row,
    ])
      expect(Object.isFrozen(value)).toBe(true);
    expect(
      classifyRestockApplication({ ...f.policyInput, now: END }),
    ).toMatchObject({
      action: 'stale',
      attemptId: f.pending.attemptId,
    });
  });

  it('binds synthetic acceptance to the send token, provider ID and observation time', () => {
    const f = fixture();
    expect(f.accepted.row).toEqual({
      ...f.started,
      state: 'PROVIDER_ACCEPTED',
      providerMessageId: f.providerReceipt.providerMessageId,
      providerAcceptedObservedAt: ACCEPTED_AT,
    });
    expect(f.accepted.event.sendToken).toBe(f.started.sendToken);
    expect(f.accepted.event.attemptId).toBe(f.started.attemptId);
    expect(f.late.row).toEqual({
      ...f.accepted.row,
      state: 'PROVIDER_ACCEPTED_LATE',
      providerAcceptedObservedAt: END,
    });
    expect(f.stale).toEqual({
      ...f.pending,
      state: 'STALE',
      staleObservedAt: END,
    });
  });

  it('projects terminal-only wire bodies and canonical ACKs matching each row', () => {
    const f = fixture();
    for (const row of [f.stale, f.accepted.row, f.late.row]) {
      const { prepared, receipt, record } = outcomeFixture(row);
      expect(prepared.request).toEqual({
        attemptId: row.attemptId,
        expectedResolutionVersion: 2,
        outcome: row.state,
        ...(row.state === 'STALE'
          ? {}
          : {
              attemptedAt: row.attemptedAt,
              providerMessageId: row.providerMessageId,
              providerAcceptedObservedAt: row.providerAcceptedObservedAt,
            }),
      });
      expect(record).toEqual({ row, receipt });
      expect(receipt).toMatchObject({
        id: row.decisionId,
        attemptId: row.attemptId,
        outcome: row.state,
      });
      for (const value of [
        prepared,
        prepared.request,
        receipt,
        record,
        record.row,
        record.receipt,
      ])
        expect(Object.isFrozen(value)).toBe(true);
    }
  });
});

function expiredCandidate() {
  const f = fixture();
  const classification = present(
    classifyRestockApplication({ ...f.policyInput, now: END }),
  );
  if (classification.action !== 'stale')
    throw new Error('invalid stale classification');
  return Object.freeze({
    f,
    candidate: Object.freeze({
      ...f.candidate,
      classification: Object.freeze(classification),
    }),
  });
}

type ExpiredFixture = ReturnType<typeof expiredCandidate>['f'];

function setupExpired(
  read: (fixture: ExpiredFixture) => unknown = () => ({ action: 'missing' }),
) {
  const { f, candidate } = expiredCandidate();
  const resolved = read(f);
  const outcome = outcomeFixture(f.stale);
  const ports = {
    pollForSender: jest.fn().mockResolvedValue(candidate),
    preparePending: jest
      .fn()
      .mockResolvedValue({ action: 'prepared', row: f.pending }),
    claimPending: jest.fn().mockResolvedValue({
      action: 'stale',
      row: f.stale,
      evidence: f.evidence,
    }),
    sendText: jest.fn(),
    recordAcceptance: jest.fn(),
    recordRestockApplicationOutcome: jest
      .fn()
      .mockResolvedValue(outcome.receipt),
    recordOutcomeAck: jest
      .fn()
      .mockResolvedValue({ action: 'recorded', record: outcome.record }),
    closeAcknowledged: jest.fn().mockResolvedValue({ action: 'closed' }),
    readByDecision: jest.fn().mockResolvedValue(resolved),
  };
  const coordinator = new RestockApplicationCoordinator(
    ports,
    BRANCH,
    PHONE,
    () => new Date(END),
    () => TOKEN,
  );
  return {
    f,
    candidate,
    outcome,
    ports,
    run: () =>
      coordinator.reconcileExpiredOnce(SENDER, f.evidence.sourceRequestId),
  };
}

describe('expired-only reconciliation, never a Meta send (mocked ports only)', () => {
  it('expires a missing-ledger old request, acknowledges and closes it', async () => {
    const { f, candidate, outcome, ports: p, run } = setupExpired();
    expect(await run()).toMatchObject({ action: 'ack_recorded' });
    expect(p.readByDecision).toHaveBeenCalledWith(ID);
    expect(p.preparePending).toHaveBeenCalledWith(candidate);
    expect(p.claimPending).toHaveBeenCalledWith(candidate, f.pending, TOKEN);
    expect(p.sendText).not.toHaveBeenCalled();
    expect(p.recordAcceptance).not.toHaveBeenCalled();
    expect(p.recordRestockApplicationOutcome).toHaveBeenCalledWith(
      ID,
      outcome.prepared.request,
    );
    expect(p.recordOutcomeAck).toHaveBeenCalledWith(f.stale, outcome.receipt);
    expect(p.closeAcknowledged).toHaveBeenCalledWith(outcome.record);
  });

  it('resumes an already persisted matching STALE without re-prepare or send', async () => {
    const { ports: p, run } = setupExpired((f) => ({
      action: 'found',
      row: f.stale,
      ack: null,
    }));
    expect(await run()).toMatchObject({ action: 'ack_recorded' });
    expect(p.preparePending).not.toHaveBeenCalled();
    expect(p.claimPending).not.toHaveBeenCalled();
    expect(p.sendText).not.toHaveBeenCalled();
    expect(p.closeAcknowledged).toHaveBeenCalledTimes(1);
  });

  it('holds an advanced SEND_STARTED row without send, retry or close', async () => {
    const { ports: p, run } = setupExpired((f) => ({
      action: 'found',
      row: f.started,
      ack: null,
    }));
    expect(await run()).toMatchObject({ action: 'hold' });
    expect(p.sendText).not.toHaveBeenCalled();
    expect(p.recordOutcomeAck).not.toHaveBeenCalled();
    expect(p.closeAcknowledged).not.toHaveBeenCalled();
  });

  it('holds a STALE row that disagrees with the derived snapshot', async () => {
    const { ports: p, run } = setupExpired((f) => ({
      action: 'found',
      row: present(
        normalizeRestockApplicationLedgerRow({
          ...f.stale,
          resolvedAt: '2026-06-22T11:00:00.000Z',
          applyBefore: '2026-06-22T12:00:00.000Z',
        }),
      ),
      ack: null,
    }));
    expect(await run()).toMatchObject({ action: 'hold' });
    expect(p.closeAcknowledged).not.toHaveBeenCalled();
  });

  it.each(['foreign sender', 'backend decision mismatch'] as const)(
    'holds a persisted STALE with a %s before any outcome, ACK or close',
    async (mutant) => {
      const {
        candidate,
        ports: p,
        run,
      } = setupExpired((f) => ({
        action: 'found',
        row: present(
          normalizeRestockApplicationLedgerRow({
            ...f.stale,
            ...(mutant === 'foreign sender'
              ? { senderId: 'other-sender' }
              : {}),
          }),
        ),
        ack: null,
      }));
      if (mutant === 'backend decision mismatch')
        p.pollForSender.mockResolvedValue({
          ...candidate,
          context: { ...candidate.context, backendDecisionId: TOKEN },
        });
      expect(await run()).toMatchObject({ action: 'hold' });
      expect(p.recordRestockApplicationOutcome).not.toHaveBeenCalled();
      expect(p.recordOutcomeAck).not.toHaveBeenCalled();
      expect(p.closeAcknowledged).not.toHaveBeenCalled();
    },
  );

  it('holds a newly claimed STALE that disagrees with the derived snapshot', async () => {
    const { f, ports: p, run } = setupExpired();
    p.claimPending.mockResolvedValue({
      action: 'stale',
      row: present(
        normalizeRestockApplicationLedgerRow({
          ...f.stale,
          senderId: 'other-sender',
        }),
      ),
      evidence: f.evidence,
    });
    expect(await run()).toMatchObject({ action: 'hold' });
    expect(p.recordRestockApplicationOutcome).not.toHaveBeenCalled();
    expect(p.recordOutcomeAck).not.toHaveBeenCalled();
    expect(p.closeAcknowledged).not.toHaveBeenCalled();
  });

  it.each([
    ['pending', { action: 'pending' }],
    ['hold', { action: 'hold' }],
  ])('holds a %s poll without any downstream effect', async (_label, poll) => {
    const { ports: p, run } = setupExpired();
    p.pollForSender.mockResolvedValue(poll);
    expect(await run()).toMatchObject({ action: 'hold' });
    expect(p.preparePending).not.toHaveBeenCalled();
    expect(p.claimPending).not.toHaveBeenCalled();
    expect(p.sendText).not.toHaveBeenCalled();
  });

  it('holds a READY candidate instead of sending', async () => {
    const f = fixture();
    const { ports: p, run } = setupExpired();
    p.pollForSender.mockResolvedValue(f.candidate);
    expect(await run()).toMatchObject({ action: 'hold' });
    expect(p.preparePending).not.toHaveBeenCalled();
    expect(p.sendText).not.toHaveBeenCalled();
  });

  it('holds a claim race that would begin a send', async () => {
    const { f, ports: p, run } = setupExpired();
    p.claimPending.mockResolvedValue({
      action: 'started',
      row: f.started,
      evidence: f.evidence,
    });
    expect(await run()).toMatchObject({ action: 'hold' });
    expect(p.sendText).not.toHaveBeenCalled();
    expect(p.recordAcceptance).not.toHaveBeenCalled();
    expect(p.closeAcknowledged).not.toHaveBeenCalled();
  });

  it('leaves an ACK failure unreconciled; a later STALE resume still closes without send', async () => {
    const { f, ports: p, run } = setupExpired();
    p.recordOutcomeAck.mockResolvedValueOnce({ action: 'hold' });
    expect(await run()).toMatchObject({ action: 'hold' });
    expect(p.closeAcknowledged).not.toHaveBeenCalled();
    expect(p.sendText).not.toHaveBeenCalled();
    const outcome = outcomeFixture(f.stale);
    p.readByDecision.mockResolvedValue({
      action: 'found',
      row: f.stale,
      ack: null,
    });
    p.recordOutcomeAck.mockResolvedValue({
      action: 'recorded',
      record: outcome.record,
    });
    expect(await run()).toMatchObject({ action: 'ack_recorded' });
    expect(p.sendText).not.toHaveBeenCalled();
    expect(p.closeAcknowledged).toHaveBeenCalledTimes(1);
  });
});

describe('restock notice in the stored customer style (S1)', () => {
  const USTED =
    '¡Gracias por la espera! 😊 El equipo nos confirmó un estimado de 3 días para la reposición de «Collar (SKU: COL-01)», contados desde su confirmación. La fecha puede variar. ¿Quiere que se lo apartemos en cuanto llegue? Le aviso y no paga nada hasta entonces.';

  it('a tú profile with emojis gets the tú text, emoji kept', async () => {
    const h = setup();
    const customerStyle = jest
      .fn()
      .mockResolvedValue({ register: 'tu', emojis: true, tone: 'casual' });
    Object.assign(h.ports, { customerStyle });
    expect(await h.run()).toMatchObject({ action: 'ack_recorded' });
    expect(customerStyle).toHaveBeenCalledWith(SENDER);
    // Read before the claim: nothing async between the final check and send.
    expect(customerStyle.mock.invocationCallOrder[0]).toBeLessThan(
      h.ports.claimPending.mock.invocationCallOrder[0],
    );
    expect(h.ports.sendText).toHaveBeenCalledWith({
      to: SENDER,
      text: '¡Gracias por la espera! 😊 El equipo nos confirmó un estimado de 3 días para la reposición de «Collar (SKU: COL-01)», contados desde esa confirmación. La fecha podría variar. ¿Quieres que te lo apartemos en cuanto llegue? Te aviso y no pagas nada hasta entonces.',
    });
  });

  it('a profile without emojis drops the emoji', async () => {
    const h = setup();
    Object.assign(h.ports, {
      customerStyle: jest.fn().mockResolvedValue({
        register: 'usted',
        emojis: false,
        tone: 'formal',
      }),
    });
    await h.run();
    expect(h.ports.sendText).toHaveBeenCalledWith({
      to: SENDER,
      text: USTED.replace(' 😊', ''),
    });
  });

  it.each([
    ['missing profile', () => Promise.resolve(null)],
    ['failed read', () => Promise.reject(new Error('down'))],
  ])('%s sends the usted text unchanged', async (_label, read) => {
    const h = setup();
    Object.assign(h.ports, { customerStyle: jest.fn(read) });
    expect(await h.run()).toMatchObject({ action: 'ack_recorded' });
    expect(h.ports.sendText).toHaveBeenCalledWith({ to: SENDER, text: USTED });
  });
});

describe('restock notice while the conversation is HUMAN (S7)', () => {
  const withMode = (isHumanMode: () => Promise<boolean>) => {
    const h = setup();
    const ports = { ...h.ports, isHumanMode: jest.fn(isHumanMode) };
    const coordinator = new RestockApplicationCoordinator(
      ports,
      BRANCH,
      PHONE,
      h.clock,
      h.token,
    );
    return {
      ...h,
      ports,
      run: () => coordinator.applyOnce(SENDER, h.f.evidence.sourceRequestId),
    };
  };

  it.each([
    ['HUMAN', () => Promise.resolve(true)],
    ['an unreadable mode', () => Promise.reject(new Error('db down'))],
  ])(
    '%s: returns pending (the poller retries) before any durable step or send',
    async (_label, isHumanMode) => {
      const h = withMode(isHumanMode);
      expect(await h.run()).toMatchObject({ action: 'pending' });
      expect(h.ports.isHumanMode).toHaveBeenCalledWith(SENDER);
      expect(h.ports.preparePending).not.toHaveBeenCalled();
      expect(h.ports.claimPending).not.toHaveBeenCalled();
      expect(h.ports.sendText).not.toHaveBeenCalled();
      expect(h.ports.recordRestockApplicationOutcome).not.toHaveBeenCalled();
      expect(h.ports.closeAcknowledged).not.toHaveBeenCalled();
    },
  );

  it('BOT: sends and ACKs as before', async () => {
    const h = withMode(() => Promise.resolve(false));
    expect(await h.run()).toMatchObject({ action: 'ack_recorded' });
    expect(h.ports.sendText).toHaveBeenCalledTimes(1);
  });
});

describe('backorder offer after the estimate (restock backorder S1)', () => {
  const OFFER_TEXT =
    '¡Gracias por la espera! 😊 El equipo nos confirmó un estimado de 3 días para la reposición de «Collar (SKU: COL-01)», contados desde su confirmación. La fecha puede variar. ¿Quiere que se lo apartemos en cuanto llegue? Le aviso y no paga nada hasta entonces.';
  const DECISION = ID;
  const PRODUCT = '99999999-9999-4999-8999-999999999999';
  const ESTIMATED_AT = '2026-06-25T12:00:00.000Z';
  const BUTTONS = [
    { id: `backorder:schedule:${DECISION}`, title: 'Sí, apártamelo' },
    { id: `backorder:decline:${DECISION}`, title: 'No, gracias' },
  ];

  function withOffer(
    action: RestockResolution['action'] = ACTIONS[0],
    stale = false,
  ) {
    const h = setup(action, stale);
    const sendInteractive = jest.fn().mockResolvedValue({
      providerMessageId: h.f.providerReceipt.providerMessageId,
      providerMessageIds: [h.f.providerReceipt.providerMessageId],
    });
    const capability = {
      statedQuantity: jest.fn().mockResolvedValue(null),
      arm: jest.fn().mockResolvedValue(true),
    };
    Object.assign(h.ports, {
      sendInteractive,
      backorderOffer: () => capability,
    });
    return { ...h, sendInteractive, capability };
  }

  it('sends the estimate with the offer and the two reply buttons, not plain text', async () => {
    const h = withOffer();
    expect(await h.run()).toMatchObject({ action: 'ack_recorded' });
    expect(h.sendInteractive).toHaveBeenCalledTimes(1);
    expect(h.sendInteractive).toHaveBeenCalledWith({
      to: SENDER,
      body: OFFER_TEXT,
      interactive: { type: 'buttons', buttons: BUTTONS },
      shortBody: '¿Quiere que se lo apartemos?',
    });
    expect(h.ports.sendText).not.toHaveBeenCalled();
    expect(h.ports.recordAcceptance).toHaveBeenCalledWith({
      row: h.f.started,
      event: h.f.accepted.event,
    });
  });

  it('falls back to the same text with the offer when sendInteractive is unavailable', async () => {
    const h = withOffer();
    Object.assign(h.ports, { sendInteractive: undefined });
    expect(await h.run()).toMatchObject({ action: 'ack_recorded' });
    expect(h.ports.sendText).toHaveBeenCalledWith({
      to: SENDER,
      text: OFFER_TEXT,
    });
    // The offer is still armed: the text says «sí» / «no» answers it.
    expect(h.capability.arm).toHaveBeenCalledTimes(1);
  });

  it('arms the durable offer only after Meta accepted it, before the acceptance is recorded', async () => {
    const h = withOffer();
    await h.run();
    expect(h.capability.arm).toHaveBeenCalledTimes(1);
    expect(h.capability.arm).toHaveBeenCalledWith({
      senderId: SENDER,
      decisionId: DECISION,
      productId: PRODUCT,
      variantId: null,
      productName: 'Collar',
      estimatedAt: ESTIMATED_AT,
      statedQuantity: null,
    });
    const order = (mock: jest.Mock) => mock.mock.invocationCallOrder[0];
    expect(order(h.capability.arm)).toBeGreaterThan(order(h.sendInteractive));
    expect(order(h.capability.arm)).toBeLessThan(
      order(h.ports.recordAcceptance),
    );
  });

  it('carries the count the customer stated when asking', async () => {
    const h = withOffer();
    h.capability.statedQuantity.mockResolvedValue(3);
    await h.run();
    expect(h.capability.statedQuantity).toHaveBeenCalledWith(
      SENDER,
      PRODUCT,
      null,
    );
    expect(h.capability.arm).toHaveBeenCalledWith(
      expect.objectContaining({ statedQuantity: 3 }),
    );
    // Read before the claim: nothing async between the final check and send.
    expect(
      h.capability.statedQuantity.mock.invocationCallOrder[0],
    ).toBeLessThan(h.ports.claimPending.mock.invocationCallOrder[0]);
  });

  it('T23 (S25c): carries the bulk unit noted with the request (kilos), before the claim', async () => {
    const h = withOffer();
    h.capability.statedQuantity.mockResolvedValue(2.5);
    const quantityUnit = jest.fn().mockResolvedValue('kg');
    Object.assign(h.capability, { quantityUnit });
    await h.run();
    expect(quantityUnit).toHaveBeenCalledWith(SENDER, PRODUCT, null);
    expect(h.capability.arm).toHaveBeenCalledWith(
      expect.objectContaining({ statedQuantity: 2.5, quantityUnit: 'kg' }),
    );
    expect(quantityUnit.mock.invocationCallOrder[0]).toBeLessThan(
      h.ports.claimPending.mock.invocationCallOrder[0],
    );
  });

  it('T23: no unit noted (or a failing read) arms exactly as before, with no unit key', async () => {
    for (const read of [
      jest.fn().mockResolvedValue(null),
      jest.fn().mockRejectedValue(new Error('down')),
      jest.fn().mockResolvedValue('lb'),
    ]) {
      const h = withOffer();
      Object.assign(h.capability, { quantityUnit: read });
      expect(await h.run()).toMatchObject({ action: 'ack_recorded' });
      const [armed] = h.capability.arm.mock.calls[0] as [object];
      expect(Object.keys(armed)).not.toContain('quantityUnit');
    }
  });

  it('a failed quantity read still offers, with no count (the bot asks later)', async () => {
    const h = withOffer();
    h.capability.statedQuantity.mockRejectedValue(new Error('down'));
    expect(await h.run()).toMatchObject({ action: 'ack_recorded' });
    expect(h.capability.arm).toHaveBeenCalledWith(
      expect.objectContaining({ statedQuantity: null }),
    );
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('gate store down'))],
    ['resolves false', () => Promise.resolve(false)],
  ])(
    'an arm that %s never breaks the ACK chain (the message already went out)',
    async (_label, result) => {
      const h = withOffer();
      h.capability.arm.mockImplementation(result);
      expect(await h.run()).toMatchObject({ action: 'ack_recorded' });
      expect(h.ports.recordAcceptance).toHaveBeenCalledTimes(1);
      expect(h.ports.recordRestockApplicationOutcome).toHaveBeenCalledTimes(1);
      expect(h.ports.closeAcknowledged).toHaveBeenCalledTimes(1);
    },
  );

  it('works without a registered capability: same offer text, nothing armed', async () => {
    const h = withOffer();
    Object.assign(h.ports, { backorderOffer: () => null });
    expect(await h.run()).toMatchObject({ action: 'ack_recorded' });
    expect(h.sendInteractive).toHaveBeenCalledTimes(1);
    expect(h.capability.arm).not.toHaveBeenCalled();
    expect(h.capability.statedQuantity).not.toHaveBeenCalled();
  });

  it('a rejected interactive send holds: no text fallback (it could duplicate), no arm, no ACK', async () => {
    const h = withOffer();
    h.sendInteractive.mockRejectedValue(new Error('uncertain'));
    expect(await h.run()).toMatchObject({ action: 'hold' });
    expect(h.ports.sendText).not.toHaveBeenCalled();
    expect(h.capability.arm).not.toHaveBeenCalled();
    expect(h.ports.recordAcceptance).not.toHaveBeenCalled();
    expect(h.ports.recordRestockApplicationOutcome).not.toHaveBeenCalled();
  });

  it('a rejected plain-text fallback holds without arming', async () => {
    const h = withOffer();
    Object.assign(h.ports, { sendInteractive: undefined });
    h.ports.sendText.mockRejectedValue(new Error('uncertain'));
    expect(await h.run()).toMatchObject({ action: 'hold' });
    expect(h.capability.arm).not.toHaveBeenCalled();
  });

  it('the negative estimate is unchanged: plain text, no buttons, nothing read or armed', async () => {
    const h = withOffer('REPORT_RESTOCK_ESTIMATE_UNAVAILABLE');
    expect(await h.run()).toMatchObject({ action: 'ack_recorded' });
    expect(h.ports.sendText).toHaveBeenCalledWith({
      to: SENDER,
      text: '¡Gracias por la espera! 😊 Por ahora el equipo no pudo confirmar un estimado de reposición para «Collar (SKU: COL-01)».',
    });
    expect(h.sendInteractive).not.toHaveBeenCalled();
    expect(h.capability.statedQuantity).not.toHaveBeenCalled();
    expect(h.capability.arm).not.toHaveBeenCalled();
  });

  it('an expired (stale) estimate sends nothing and arms nothing', async () => {
    const h = withOffer(ACTIONS[0], true);
    expect(await h.run()).toMatchObject({ action: 'ack_recorded' });
    expect(h.sendInteractive).not.toHaveBeenCalled();
    expect(h.ports.sendText).not.toHaveBeenCalled();
    expect(h.capability.arm).not.toHaveBeenCalled();
  });

  it('a tú customer gets the tú offer; the button titles are the same', async () => {
    const h = withOffer();
    Object.assign(h.ports, {
      customerStyle: jest
        .fn()
        .mockResolvedValue({ register: 'tu', emojis: true, tone: 'casual' }),
    });
    await h.run();
    expect(h.sendInteractive).toHaveBeenCalledWith({
      to: SENDER,
      body: '¡Gracias por la espera! 😊 El equipo nos confirmó un estimado de 3 días para la reposición de «Collar (SKU: COL-01)», contados desde esa confirmación. La fecha podría variar. ¿Quieres que te lo apartemos en cuanto llegue? Te aviso y no pagas nada hasta entonces.',
      interactive: { type: 'buttons', buttons: BUTTONS },
      shortBody: '¿Quieres que te lo apartemos?',
    });
  });

  it('a HUMAN conversation holds the offer like the estimate (no send, no arm)', async () => {
    const h = withOffer();
    Object.assign(h.ports, { isHumanMode: jest.fn().mockResolvedValue(true) });
    expect(await h.run()).toMatchObject({ action: 'pending' });
    expect(h.sendInteractive).not.toHaveBeenCalled();
    expect(h.capability.arm).not.toHaveBeenCalled();
  });
});

// S29a (2)/(3): every outcome names its reason so the poller can log it and
// retry only transient holds inside the decision's send window.
describe('S29a detailed outcomes', () => {
  const WINDOW_END = Date.parse(END);

  it('reports a sent notice', async () => {
    const { run } = setup();
    expect(await run()).toEqual({
      action: 'ack_recorded',
      reason: 'sent',
      retry: false,
      sent: true,
    });
  });

  it('reports a stale (expired) decision as acknowledged without a send', async () => {
    const { ports: p, run } = setup(ACTIONS[0], true);
    expect(await run()).toEqual({
      action: 'ack_recorded',
      reason: 'stale',
      retry: false,
      sent: false,
    });
    expect(p.sendText).not.toHaveBeenCalled();
  });

  it('reports an undecided request as pending', async () => {
    const { ports, run } = setup();
    ports.pollForSender.mockResolvedValue({ action: 'pending' });
    expect(await run()).toEqual({
      action: 'pending',
      reason: 'decision_pending',
      retry: false,
      sent: false,
    });
  });

  it('reports a HUMAN conversation as pending (human_mode)', async () => {
    const { f, ports, run } = setup();
    const coordinator = new RestockApplicationCoordinator(
      { ...ports, isHumanMode: () => Promise.resolve(true) },
      BRANCH,
      PHONE,
      () => new Date(NOW),
      () => TOKEN,
    );
    void run;
    expect(
      await coordinator.applyOnce(SENDER, f.evidence.sourceRequestId),
    ).toMatchObject({ action: 'pending', reason: 'human_mode', sent: false });
    expect(ports.preparePending).not.toHaveBeenCalled();
  });

  // natural-language T22 (verify of 769dbf6b): the mode is read again right
  // after the claim; a HUMAN (or unreadable) conversation gets no notice.
  it.each([
    ['HUMAN', () => Promise.resolve(true)],
    ['unreadable', () => Promise.reject(new Error('db down'))],
  ] as const)(
    'claim succeeds then the mode turns %s: no send, held',
    async (_label, second) => {
      const { f, ports } = setup();
      const isHumanMode = jest
        .fn<Promise<boolean>, [string]>()
        .mockResolvedValueOnce(false)
        .mockImplementationOnce(second);
      const coordinator = new RestockApplicationCoordinator(
        { ...ports, isHumanMode },
        BRANCH,
        PHONE,
        () => new Date(NOW),
        () => TOKEN,
      );
      const result = await coordinator.applyOnce(
        SENDER,
        f.evidence.sourceRequestId,
      );
      expect(ports.claimPending).toHaveBeenCalledTimes(1);
      expect(isHumanMode).toHaveBeenCalledTimes(2);
      expect(ports.sendText).not.toHaveBeenCalled();
      expect(ports.recordAcceptance).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        action: 'hold',
        reason: 'human_mode',
        sent: false,
      });
    },
  );

  it('claim succeeds and the mode stays BOT: sends as today (mode read before and after the claim)', async () => {
    const { f, ports } = setup();
    const isHumanMode = jest
      .fn<Promise<boolean>, [string]>()
      .mockResolvedValue(false);
    const clock = jest
      .fn()
      .mockReturnValueOnce(new Date(NOW))
      .mockReturnValue(new Date(ACCEPTED_AT));
    const coordinator = new RestockApplicationCoordinator(
      { ...ports, isHumanMode },
      BRANCH,
      PHONE,
      clock,
      () => TOKEN,
    );
    const result = await coordinator.applyOnce(
      SENDER,
      f.evidence.sourceRequestId,
    );
    expect(isHumanMode).toHaveBeenCalledTimes(2);
    expect(ports.sendText).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ action: 'ack_recorded', sent: true });
  });

  it.each([
    ['claim_hold', 'claimPending'],
    ['prepare_hold', 'preparePending'],
  ] as const)(
    'marks a %s as transient, retryable until applyBefore',
    async (reason, port) => {
      const { ports, run } = setup();
      ports[port].mockResolvedValue({ action: 'hold' });
      expect(await run()).toEqual({
        action: 'hold',
        reason,
        retry: true,
        sent: false,
        retryUntilMs: WINDOW_END,
      });
      expect(ports.sendText).not.toHaveBeenCalled();
    },
  );

  it('carries the candidate hold reason; a GET failure is transient', async () => {
    const { ports, run } = setup();
    ports.pollForSender.mockResolvedValue({
      action: 'hold',
      reason: 'decision_read_failed',
    });
    expect(await run()).toEqual({
      action: 'hold',
      reason: 'decision_read_failed',
      retry: true,
      sent: false,
    });
  });

  it.each([
    ['context_missing', false],
    ['decision_unparsable', true],
    ['policy_hold', false],
  ])('candidate hold %s → retry=%s', async (reason, retry) => {
    const { ports, run } = setup();
    ports.pollForSender.mockResolvedValue({ action: 'hold', reason });
    expect(await run()).toMatchObject({ action: 'hold', reason, retry });
  });

  it('a rejected send is reported, never retried (the ledger stays started)', async () => {
    const { ports, run } = setup();
    ports.sendText.mockRejectedValue(new Error('meta down'));
    expect(await run()).toEqual({
      action: 'hold',
      reason: 'send_failed',
      retry: false,
      sent: false,
    });
  });

  it('a send whose acceptance cannot be recorded still reports sent', async () => {
    const { ports, run } = setup();
    ports.recordAcceptance.mockResolvedValue({ action: 'hold' });
    expect(await run()).toEqual({
      action: 'hold',
      reason: 'acceptance_unrecorded',
      retry: false,
      sent: true,
    });
  });

  it('an ACK failure after the send reports sent and is not retried', async () => {
    const { ports, run } = setup();
    ports.recordRestockApplicationOutcome.mockRejectedValue(new Error('x'));
    expect(await run()).toEqual({
      action: 'hold',
      reason: 'ack_failed',
      retry: false,
      sent: true,
    });
  });
});
