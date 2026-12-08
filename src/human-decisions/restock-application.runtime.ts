import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { PG_POOL } from '../database/postgres-pool.provider';
import { CustomerProfileService } from '../customer-profile/application/customer-profile.service';
import { HandoffModeService } from '../conversation/application/handoff-mode.service';
import {
  CHATBOT_API_CLIENT,
  type ChatbotApiClient,
} from '../chatbot-api/domain/chatbot-api.client';
import {
  WHATSAPP_SENDER,
  type WhatsappSenderPort,
} from '../whatsapp/domain/whatsapp-sender.port';
import { BackorderOfferRegistry } from '../backorders/domain/backorder-offer';
import { describeError } from '../common/log-safe';
import { RestockApplicationCandidateService } from './application/restock-application-candidate.service';
import { RestockApplicationCoordinator } from './application/restock-application-coordinator';
import { RestockApplicationPoller } from './application/restock-application-poller';
import { PostgresRestockApplicationContextStore } from './infrastructure/postgres-restock-application-context.store';
import { PostgresRestockApplicationPreparationStore } from './infrastructure/postgres-restock-application-preparation.store';
import { PostgresRestockApplicationClaimStore } from './infrastructure/postgres-restock-application-claim.store';
import { PostgresRestockApplicationLedgerStore } from './infrastructure/postgres-restock-application-ledger.store';
import { PostgresRestockApplicationCompletionStore } from './infrastructure/postgres-restock-application-completion.store';

/** S29a (4): boot recovery looks back this far (the provider window). */
const RECOVERY_HORIZON_MS = 86_400_000;
/** Bounded boot recovery: at most the poller's active capacity. */
const RECOVERY_LIMIT = 100;
/** Boot recovery runs one poll interval after bootstrap, off the init path. */
const RECOVERY_DELAY_MS = 5_000;
const logger = new Logger('RestockApplicationRuntime');

/** Private module runtime; closes only after local ACK. On boot it re-enqueues
 * the recent RESTOCK reservations whose application has not started a send
 * (S29a (4)); the coordinator revalidates each one and the claim/ledger keep a
 * single send. Configuration is latched at bootstrap; shutdown permanently
 * closes admission. Nest awaits the poller drain before closing the pool. */
@Injectable()
export class RestockApplicationRuntime
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private bootstrapped = false;
  private stopped = false;
  private poller?: RestockApplicationPoller;
  private coordinator?: RestockApplicationCoordinator;
  private context?: PostgresRestockApplicationContextStore;
  private recovery?: Promise<void>;
  private bootRecovery?: Promise<void>;
  private recoveryTimer?: ReturnType<typeof setTimeout>;
  private stopping?: Promise<void>;

  constructor(
    private readonly config: ConfigService,
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CHATBOT_API_CLIENT) private readonly client: ChatbotApiClient,
    @Inject(WHATSAPP_SENDER) private readonly sender: WhatsappSenderPort,
    // S7: proactive notices hold while the conversation is HUMAN. Required:
    // a missing provider fails the boot instead of losing the hold.
    private readonly handoff: HandoffModeService,
    // S1: the customer notice in the recipient's stored style.
    @Optional() private readonly profiles?: CustomerProfileService,
    // Restock backorder S1: late-bound holder of the offer capability the
    // LLM agent module registers; absent → the offer is worded but not armed.
    @Optional() private readonly offers?: BackorderOfferRegistry,
  ) {}

  onApplicationBootstrap(): void {
    if (this.bootstrapped || this.stopped) return;
    this.bootstrapped = true;
    const branch = this.config.get<string>('chatbotApi.branchId');
    const phone = this.config.get<string>('meta.phoneNumberId');
    if (
      typeof branch !== 'string' ||
      !branch.trim() ||
      typeof phone !== 'string' ||
      !phone.trim()
    )
      throw new Error(
        'RESTOCK application requires branch and phone identities',
      );
    const clock = () => new Date();
    const context = new PostgresRestockApplicationContextStore(this.pool);
    const candidate = new RestockApplicationCandidateService(
      context,
      this.client,
      branch,
      clock,
    );
    const preparation = new PostgresRestockApplicationPreparationStore(
      this.pool,
      branch,
      clock,
    );
    const claim = new PostgresRestockApplicationClaimStore(
      this.pool,
      branch,
      phone,
      clock,
    );
    const ledger = new PostgresRestockApplicationLedgerStore(this.pool);
    const completion = new PostgresRestockApplicationCompletionStore(
      this.pool,
      branch,
    );
    const coordinator = new RestockApplicationCoordinator(
      {
        pollForSender: candidate.pollForSender.bind(candidate),
        preparePending: preparation.preparePending.bind(preparation),
        claimPending: claim.claimPending.bind(claim),
        recordAcceptance: ledger.recordAcceptance.bind(ledger),
        recordOutcomeAck: ledger.recordOutcomeAck.bind(ledger),
        readByDecision: ledger.readByDecision.bind(ledger),
        closeAcknowledged: completion.closeAcknowledged.bind(completion),
        recordRestockApplicationOutcome:
          this.client.recordRestockApplicationOutcome.bind(this.client),
        sendText: this.sender.sendText.bind(this.sender),
        // Restock backorder S1: the estimate goes out with its two buttons
        // when the sender supports them (text fallback otherwise).
        sendInteractive: this.sender.sendInteractive?.bind(this.sender),
        backorderOffer: () => this.offers?.current() ?? null,
        customerStyle: (senderId: string) =>
          this.profiles?.styleFor(senderId) ?? Promise.resolve(null),
        isHumanMode: (senderId: string) => this.handoff.isHumanMode(senderId),
      },
      branch,
      phone,
      clock,
    );
    this.coordinator = coordinator;
    this.context = context;
    this.poller = new RestockApplicationPoller(coordinator);
    this.poller.start();
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = undefined;
      if (!this.stopped) this.bootRecovery = this.recoverRecent(context, clock);
    }, RECOVERY_DELAY_MS);
  }

  /** S29a (4): re-enqueue recent unfinished reservations once per boot. */
  private async recoverRecent(
    context: PostgresRestockApplicationContextStore,
    clock: () => Date,
  ): Promise<void> {
    try {
      const since = new Date(
        clock().getTime() - RECOVERY_HORIZON_MS,
      ).toISOString();
      const found = await context.listRecentUnfinished(since, RECOVERY_LIMIT);
      let enqueued = 0;
      for (const { senderId, requestKey } of found) {
        if (this.stopped) break;
        if (this.enqueue(senderId, requestKey)) enqueued++;
      }
      if (found.length > 0)
        logger.log(
          `restock notice recovery: found=${found.length} enqueued=${enqueued}`,
        );
    } catch (error) {
      logger.warn(`restock notice recovery failed: ${describeError(error)}`);
    }
  }

  enqueue(senderId: string, sourceRequestId: string): boolean {
    return this.poller?.enqueue(senderId, sourceRequestId) ?? false;
  }

  /**
   * Bounded on-demand expired-only reconciliation for ONE sender. It lists
   * only that sender's recorded RESTOCK requests (at most the per-sender cap,
   * never a global scan) and delegates each request identity to the expiry
   * coordinator, which re-reads it scoped and acts only when it expired.
   *
   * Returns `true` only when the old reservation was durably ACKed and closed.
   * Inert (no query) while disabled, before bootstrap or after shutdown; a
   * concurrent recovery is refused fail-closed. It never sends WhatsApp and
   * never runs a background scan.
   */
  async reconcileExpired(senderId: string): Promise<boolean> {
    if (!this.bootstrapped || this.stopped) return false;
    const coordinator = this.coordinator;
    const context = this.context;
    if (!coordinator || !context || this.recovery) return false;
    const run = (async (): Promise<boolean> => {
      try {
        // A sender may hold several open topics: try each recorded request
        // once (bounded by the per-sender cap; shutdown awaits this run);
        // only a durable ACK/close of one of them reports `true`.
        let closed = false;
        for (const requestKey of await context.listRecordedRequestKeys(
          senderId,
        )) {
          const result = await coordinator.reconcileExpiredOnce(
            senderId,
            requestKey,
          );
          if (result.action === 'ack_recorded') closed = true;
        }
        return closed;
      } catch {
        return false;
      }
    })();
    const tracked = run.then(
      () => undefined,
      () => undefined,
    );
    this.recovery = tracked;
    try {
      return await run;
    } finally {
      if (this.recovery === tracked) this.recovery = undefined;
    }
  }

  onModuleDestroy(): Promise<void> {
    this.stopped = true;
    return (this.stopping ??= this.drain());
  }

  /** Drain the poller and any in-flight recovery before the pool closes. */
  private async drain(): Promise<void> {
    if (this.recoveryTimer !== undefined) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = undefined;
    const recovery = this.recovery;
    const bootRecovery = this.bootRecovery;
    await (this.poller?.stop() ?? Promise.resolve());
    if (recovery) await recovery;
    if (bootRecovery) await bootRecovery;
  }
}
