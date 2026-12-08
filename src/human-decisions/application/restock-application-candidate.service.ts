import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import {
  normalizeRestockDecision,
  normalizeRestockIntake,
  type RestockDecisionResolved,
} from '../../chatbot-api/domain/dtos/human-decisions.dto';
import {
  classifyRestockApplication,
  type RestockApplicationDecision as Policy,
} from '../domain/restock-application-policy';
import type {
  PostgresRestockApplicationContextStore as ContextStore,
  RecordedRestockContext,
} from '../infrastructure/postgres-restock-application-context.store';
type Frozen<T> = { readonly [K in keyof T]: Frozen<T[K]> };
/**
 * S29a (2)/(3): why a poll held. `context_read_failed`, `decision_read_failed`
 * and `decision_unparsable` are transient (the poller may retry); the others
 * are final for this request.
 */
export type RestockCandidateHoldReason =
  | 'invalid_sender'
  | 'context_missing'
  | 'context_hold'
  | 'context_read_failed'
  | 'context_mismatch'
  | 'decision_read_failed'
  | 'decision_unparsable'
  | 'policy_hold'
  | 'not_resolved'
  | 'unexpected_error';
export type RestockCandidateResult =
  | {
      readonly action: 'hold';
      /** Absent only from older/synthetic ports. */
      readonly reason?: RestockCandidateHoldReason;
    }
  | { readonly action: 'pending' }
  | {
      readonly action: 'candidate';
      readonly context: Frozen<RecordedRestockContext>;
      readonly decision: Frozen<RestockDecisionResolved>;
      readonly classification: Extract<Policy, { action: 'ready' | 'stale' }>;
      readonly checkedAt: string;
    };
const hold = (reason: RestockCandidateHoldReason) =>
  Object.freeze({ action: 'hold' as const, reason });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Unwired snapshot, NOT permission/ownership/provenance or a claim/ACK.
 * Not atomic: future transaction must lock/re-read/compare full context and
 * reevaluate fresh policy. Context lacks full historical receipt; lastMessageAt
 * is not trusted 24h evidence; original receive-phone binding is absent.
 * T3d legacy truth remains a release blocker, without waiver. */
export class RestockApplicationCandidateService {
  constructor(
    private readonly reader: Pick<ContextStore, 'readRecordedForSender'>,
    private readonly backend: Pick<ChatbotApiClient, 'getRestockDecision'>,
    private readonly branchId: string,
    private readonly clock: () => Date,
  ) {}

  async pollForSender(
    senderId: string,
    expectedSourceRequestId?: string,
  ): Promise<RestockCandidateResult> {
    let stage: 'context' | 'decision' | 'other' = 'other';
    try {
      if (
        typeof this.branchId !== 'string' ||
        !this.branchId.trim() ||
        typeof senderId !== 'string' ||
        !senderId ||
        senderId !== senderId.trim() ||
        Array.from(senderId).some((c) => {
          const n = c.charCodeAt(0);
          return n <= 31 || (n >= 127 && n <= 159);
        })
      )
        return hold('invalid_sender');
      // One sender may hold several topics: narrow to the expected request.
      stage = 'context';
      const read =
        expectedSourceRequestId === undefined
          ? await this.reader.readRecordedForSender(senderId)
          : await this.reader.readRecordedForSender(senderId, {
              requestKey: expectedSourceRequestId,
            });
      stage = 'other';
      if (read?.action === 'missing') return hold('context_missing');
      if (read?.action !== 'recorded') return hold('context_hold');
      // Trusted validated snapshot port; defensive binding, not a general parser.
      const reservation = { ...read.context.reservation };
      reservation.intake = { ...reservation.intake };
      const context = { ...read.context, reservation };
      const intake = normalizeRestockIntake(reservation.intake);
      if (
        reservation.senderId !== senderId ||
        reservation.status !== 'ACTIVE' ||
        reservation.route !== 'RESTOCK' ||
        !intake ||
        Object.keys(reservation.intake).length !== Object.keys(intake).length ||
        Object.entries(intake).some(
          ([k, v]) =>
            !Object.is(reservation.intake[k as keyof typeof intake], v),
        ) ||
        reservation.requestKey !== intake.sourceRequestId ||
        (expectedSourceRequestId !== undefined &&
          expectedSourceRequestId !== reservation.requestKey) ||
        typeof context.backendDecisionId !== 'string' ||
        !UUID.test(context.backendDecisionId)
      )
        return hold('context_mismatch');
      Object.freeze(reservation.intake);
      Object.freeze(reservation);
      Object.freeze(context);
      stage = 'decision';
      const raw = await this.backend.getRestockDecision(
        context.backendDecisionId,
      );
      stage = 'other';
      const decision = normalizeRestockDecision(raw);
      if (!decision) return hold('decision_unparsable');
      const checkedAt = Date.prototype.toISOString.call(this.clock());
      const classification = classifyRestockApplication({
        senderId,
        branchId: this.branchId,
        reservation,
        backendDecisionId: context.backendDecisionId,
        decision,
        now: checkedAt,
      });
      if (classification.action === 'hold') return hold('policy_hold');
      if (classification.action === 'pending')
        return Object.freeze({ action: 'pending' });
      if (decision.status !== 'RESOLVED') return hold('not_resolved');
      Object.freeze(decision.snapshot);
      Object.freeze(decision.resolution);
      return Object.freeze({
        action: 'candidate',
        context,
        decision: Object.freeze(decision),
        classification: Object.freeze(classification),
        checkedAt,
      });
    } catch {
      return hold(
        stage === 'context'
          ? 'context_read_failed'
          : stage === 'decision'
            ? 'decision_read_failed'
            : 'unexpected_error',
      );
    }
  }
}
