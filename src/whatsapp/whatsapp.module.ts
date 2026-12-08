import { Module } from '@nestjs/common';
import { customerInboundCaptureProvider } from './infrastructure/customer-inbound-capture.provider';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { PG_POOL } from '../database/postgres-pool.provider';
import { PostgresRestockInboundEvidenceStore } from '../human-decisions/infrastructure/postgres-restock-inbound-evidence.store';
import type { HumanHandoffService } from '../human-handoff/application/human-handoff.service';
import { HUMAN_HANDOFF_SERVICE_TOKEN } from '../sale-flow/infrastructure/real-tool-registry';
import { RestockInboundCapture } from './application/restock-inbound-capture';
import { BackendOutboxEnqueueModule } from '../backend-outbox/backend-outbox.module';
import { ConversationModule } from '../conversation/conversation.module';
import { ConversationTranscriptModule } from '../conversation-transcript/conversation-transcript.module';
import { DatabaseModule } from '../database/database.module';
import { HumanHandoffModule } from '../human-handoff/human-handoff.module';
import { HumanRequestsServicesModule } from '../human-requests/human-requests.module';
import { LlmAgentModule } from '../llm-agent/llm-agent.module';
import { ReceiptMediaModule } from '../receipt-media/receipt-media.module';
import {
  RECEIPT_REVIEW_STATUS,
  ReceiptReviewStatusRegistry,
  type ReceiptReviewStatusPort,
} from '../llm-agent/domain/receipt-review-status';
import { SchedulingModule } from '../scheduling/scheduling.module';
import { ProductImageModule } from '../product-image/product-image.module';
import { WebhookDedupPurgeWorker } from './application/webhook-dedup-purge.worker';
import { WebhookDispatcherService } from './application/webhook-dispatcher.service';
import {
  RECENT_OUTBOUND,
  type RecentOutboundStore,
} from './domain/recent-outbound.store';
import { WEBHOOK_DEDUP } from './domain/webhook-dedup.store';
import { InMemoryRecentOutboundStore } from './infrastructure/in-memory-recent-outbound.store';
import { PostgresWebhookDedupStore } from './infrastructure/postgres-webhook-dedup.store';
import { WebhookController } from './presentation/webhook.controller';
import { SignatureGuard } from './presentation/signature.guard';
import { WhatsappSenderModule } from './whatsapp-sender.module';
import { conversationActionsFor } from './application/conversation-actions';
import {
  OUT_OF_HOURS_POLICY,
  type OutOfHoursPolicy,
} from './domain/out-of-hours-policy';
import { HumanRequestCreateService } from '../human-requests/application/human-request-create.service';
import { ConversationActionsRegistry } from '../llm-agent/domain/conversation-actions';

/** Marker provider that wires the receipt-in-review read (retest S3). */
export const RECEIPT_REVIEW_STATUS_WIRING = Symbol(
  'RECEIPT_REVIEW_STATUS_WIRING',
);

/** Marker provider that wires the agent's action tools (natural-language T3). */
export const CONVERSATION_ACTIONS_WIRING = Symbol(
  'CONVERSATION_ACTIONS_WIRING',
);

/**
 * WhatsappModule
 *
 * Wires the inbound webhook side:
 *   - `WebhookController` (HTTP endpoint + SignatureGuard)
 *   - `WebhookDispatcherService` (echo + dedup + ops pre-routing +
 *     pending-marker short-circuit + AgentRunner + send)
 *   - `RECENT_OUTBOUND` (in-memory echo filter)
 *   - `WEBHOOK_DEDUP` (Postgres durable dedup claims, S6)
 *   - `WebhookDedupPurgeWorker` (S6 retention: 8 days; only `AppModule`
 *     imports this module, so it runs once per process)
 *   - `BackendOutboxEnqueueModule` (S3 Meta statuses → backend outbox)
 *   - `HumanRequestsServicesModule` (S5: the dispatcher replays pending team
 *     deliveries on each customer inbound; services only, the feed consumer
 *     runs from `AppModule`)
 *
 * The outbound sender lives in `WhatsappSenderModule` (ADR-30) and is
 * re-exported here so any existing consumer of `WHATSAPP_SENDER` keeps
 * working unchanged.
 *
 * HumanHandoffModule is imported so the dispatcher can inject
 * `HumanHandoffService` for the ops pre-routing hook (Commit 2 wires the
 * hook — Commit 1 just imports the module).
 */
@Module({
  imports: [
    BackendOutboxEnqueueModule,
    ConversationModule,
    ConversationTranscriptModule,
    LlmAgentModule,
    DatabaseModule,
    HumanHandoffModule,
    WhatsappSenderModule,
    ReceiptMediaModule,
    ProductImageModule,
    HumanRequestsServicesModule,
    // Unit 14: provides OUT_OF_HOURS_POLICY (slot offers).
    SchedulingModule,
  ],
  controllers: [WebhookController],
  providers: [
    WebhookDispatcherService,
    {
      // Retest S3 (N19): this module imports both the LLM agent and the
      // receipt media modules, so it registers the receipt read into the
      // payment step's late-bound registry (no module cycle).
      provide: RECEIPT_REVIEW_STATUS_WIRING,
      inject: [ReceiptReviewStatusRegistry, RECEIPT_REVIEW_STATUS],
      useFactory: (
        registry: ReceiptReviewStatusRegistry,
        receipts: ReceiptReviewStatusPort,
      ): true => {
        registry.register(receipts);
        return true;
      },
    },
    {
      // natural-language T3 (S3): this module holds the talk-to-human path
      // and the scheduling policy, so it registers them as the agent's
      // action tools (same services as the deterministic routes; no cycle).
      provide: CONVERSATION_ACTIONS_WIRING,
      inject: [
        ConversationActionsRegistry,
        HumanRequestCreateService,
        { token: OUT_OF_HOURS_POLICY, optional: true },
      ],
      useFactory: (
        registry: ConversationActionsRegistry,
        team: HumanRequestCreateService,
        policy: OutOfHoursPolicy | undefined,
      ): true => {
        registry.register(
          conversationActionsFor({
            team,
            ...(policy === undefined || policy === null ? {} : { policy }),
          }),
        );
        return true;
      },
    },
    customerInboundCaptureProvider,
    {
      provide: RestockInboundCapture,
      inject: [
        ConfigService,
        PG_POOL,
        HUMAN_HANDOFF_SERVICE_TOKEN,
        RECENT_OUTBOUND,
      ],
      useFactory: (
        config: ConfigService,
        pool: Pick<Pool, 'query'>,
        handoff: Pick<HumanHandoffService, 'isOpsSender'>,
        recent: Pick<RecentOutboundStore, 'isKnown'>,
      ): RestockInboundCapture =>
        new RestockInboundCapture(
          config.get<string>('meta.phoneNumberId') ?? '',
          new PostgresRestockInboundEvidenceStore(pool),
          (sender) => handoff.isOpsSender(sender),
          (messageId) => recent.isKnown(messageId),
        ),
    },
    {
      // Durable dedup across restarts — Meta re-delivers for up to 7 days.
      provide: WEBHOOK_DEDUP,
      useClass: PostgresWebhookDedupStore,
    },
    WebhookDedupPurgeWorker,
    {
      // Echo filter — bounded in-memory window (echoes arrive in seconds).
      provide: RECENT_OUTBOUND,
      useClass: InMemoryRecentOutboundStore,
    },
    SignatureGuard,
  ],
  exports: [SignatureGuard, WebhookDispatcherService],
})
export class WhatsappModule {}
