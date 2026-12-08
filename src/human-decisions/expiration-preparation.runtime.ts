import {
  Inject,
  Injectable,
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
import { PaymentResumeStepRegistry } from '../llm-agent/application/payment-resume-step';
import { ExpirationExistingDecisionService } from './application/expiration-existing-decision.service';
import { ExpirationRecoveryPoller } from './application/expiration-recovery-poller';
import { ExpirationDeliveryService } from './application/expiration-delivery.service';
import { ExpirationApplicationOutcomeCoordinator } from './application/expiration-application-outcome-coordinator';
import { PostgresExpirationApplicationContextStore } from './infrastructure/postgres-expiration-application-context.store';
import { PostgresExpirationApplicationCompletionStore } from './infrastructure/postgres-expiration-application-completion.store';
import { PostgresExpirationApplicationPreparationStore } from './infrastructure/postgres-expiration-application-preparation.store';
import { PostgresExpirationApplicationStaleStore } from './infrastructure/postgres-expiration-application-stale.store';
import { PostgresExpirationApplicationClaimStore } from './infrastructure/postgres-expiration-application-claim.store';
import { PostgresExpirationApplicationLedgerStore } from './infrastructure/postgres-expiration-application-ledger.store';
import { PostgresCustomerInboundObservationStore } from './infrastructure/postgres-customer-inbound-observation.store';
import { PostgresExpirationRecoveryDiscoveryStore } from './infrastructure/postgres-expiration-recovery-discovery.store';

/** Default-off preparation/send/outcome runtime; capture and sending share Meta phone identity. */
@Injectable()
export class ExpirationPreparationRuntime
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private bootstrapped = false;
  private stopped = false;
  private poller?: ExpirationRecoveryPoller;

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
    // Audit S23a: the unpaid order's payment step the answer ends with
    // (late-bound: registered by LlmAgentModule; empty = unchanged answer).
    @Optional() private readonly resume?: PaymentResumeStepRegistry,
  ) {}

  onApplicationBootstrap(): void {
    if (this.bootstrapped || this.stopped) return;
    this.bootstrapped = true;
    const branch = this.config.get<string>('chatbotApi.branchId');
    const phone = this.config.get<string>('meta.phoneNumberId');
    if (typeof branch !== 'string' || !branch.trim()) {
      throw new Error('EXPIRATION preparation requires branch identity');
    }
    if (typeof phone !== 'string' || !phone.trim()) {
      throw new Error(
        'EXPIRATION runtime requires the Meta receiving phone identity',
      );
    }
    const clock = () => new Date();
    const claim = new PostgresExpirationApplicationClaimStore(
      this.pool,
      branch,
      clock,
    );
    const ledger = new PostgresExpirationApplicationLedgerStore(this.pool);
    const context = new PostgresExpirationApplicationContextStore(this.pool);
    const completion = new PostgresExpirationApplicationCompletionStore(
      this.pool,
      branch,
    );
    const coordinator = new ExpirationApplicationOutcomeCoordinator(
      {
        readRecordedForSender: context.readRecordedForSender.bind(context),
        readOutcomeByDecision: ledger.readOutcomeByDecision.bind(ledger),
        recordOutcomeAck: ledger.recordOutcomeAck.bind(ledger),
        recordRestockApplicationOutcome:
          this.client.recordRestockApplicationOutcome.bind(this.client),
        closeAcknowledged: completion.closeAcknowledged.bind(completion),
      },
      branch,
    );
    const inbound = new PostgresCustomerInboundObservationStore(this.pool);
    const delivery = new ExpirationDeliveryService(
      {
        claimPending: claim.claimPending.bind(claim),
        readLatest: inbound.readLatest.bind(inbound),
        recordAcceptance: ledger.recordAcceptance.bind(ledger),
        sendText: this.sender.sendText.bind(this.sender),
        ...(this.sender.sendInteractive === undefined
          ? {}
          : { sendInteractive: this.sender.sendInteractive.bind(this.sender) }),
        ...(this.resume === undefined
          ? {}
          : { paymentResume: this.resume.lateBound() }),
        customerStyle: (senderId: string) =>
          this.profiles?.styleFor(senderId) ?? Promise.resolve(null),
        isHumanMode: (senderId: string) => this.handoff.isHumanMode(senderId),
      },
      branch,
      phone,
      clock,
    );
    this.poller = new ExpirationRecoveryPoller(
      new PostgresExpirationRecoveryDiscoveryStore(this.pool),
      new ExpirationExistingDecisionService(context, this.client, branch),
      new PostgresExpirationApplicationPreparationStore(
        this.pool,
        branch,
        clock,
      ),
      clock,
      delivery,
      ledger,
      coordinator,
      new PostgresExpirationApplicationStaleStore(this.pool, branch, clock),
    );
    this.poller.start();
  }

  onModuleDestroy(): Promise<void> {
    this.stopped = true;
    return this.poller?.stop() ?? Promise.resolve();
  }
}
