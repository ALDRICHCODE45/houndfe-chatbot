import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { ChatbotApiModule } from '../chatbot-api/chatbot-api.module';
import {
  HUMAN_REQUESTS_CLIENT,
  type HumanRequestsClient,
} from '../chatbot-api/domain/chatbot-api.client';
import { ConversationModule } from '../conversation/conversation.module';
import { CustomerProfileModule } from '../customer-profile/customer-profile.module';
import { DatabaseModule } from '../database/database.module';
import { PG_POOL } from '../database/postgres-pool.provider';
import { PostgresCustomerInboundObservationStore } from '../human-decisions/infrastructure/postgres-customer-inbound-observation.store';
import { WhatsappSenderModule } from '../whatsapp/whatsapp-sender.module';
import {
  SHIPPING_CHARGE_REVIEW_INTAKE,
  ShippingChargeReviewIntakeService,
} from './application/shipping-charge-review-intake.service';
import {
  SHIPPING_CHARGE_REVIEW_REQUESTER_STORE,
  type ShippingChargeReviewRequesterStore,
} from './domain/shipping-charge-review-requester';
import { ShippingChargeReviewResumeRegistry } from './domain/shipping-charge-review-resume';
import { PostgresShippingChargeReviewRequesterStore } from './infrastructure/postgres-shipping-charge-review-requester.store';
import {
  SHIPPING_CHARGE_REVIEW_POLLER_OPTIONS,
  ShippingChargeReviewRuntime,
} from './shipping-charge-review.runtime';

/**
 * ShippingChargeReviewsModule (always on, phase 2 S2)
 *
 *   - `SHIPPING_CHARGE_REVIEW_INTAKE` → registers a review-variant quote as a
 *     SHIPPING_CHARGE review (used by MinimalShippingService).
 *   - `SHIPPING_CHARGE_REVIEW_REQUESTER_STORE` →
 *     `shipping_charge_review_requesters` table.
 *   - `ShippingChargeReviewRuntime` → durable poller (S4-S8): poll, notify
 *     (text or the `envio_revisado` template) and ACK.
 *   - `ShippingChargeReviewResumeRegistry` → holder of the S5 checkout resume
 *     capability (registered by `LlmAgentModule`, which owns cart/order).
 */
@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    ChatbotApiModule,
    ConversationModule,
    WhatsappSenderModule,
    CustomerProfileModule,
  ],
  providers: [
    {
      provide: SHIPPING_CHARGE_REVIEW_REQUESTER_STORE,
      useClass: PostgresShippingChargeReviewRequesterStore,
    },
    { provide: SHIPPING_CHARGE_REVIEW_POLLER_OPTIONS, useValue: {} },
    // S5: the LLM agent module registers the checkout resume capability here.
    ShippingChargeReviewResumeRegistry,
    {
      provide: SHIPPING_CHARGE_REVIEW_INTAKE,
      inject: [
        SHIPPING_CHARGE_REVIEW_REQUESTER_STORE,
        HUMAN_REQUESTS_CLIENT,
        PG_POOL,
        ConfigService,
      ],
      useFactory: (
        store: ShippingChargeReviewRequesterStore,
        client: HumanRequestsClient,
        pool: Pool,
        config: ConfigService,
      ) =>
        new ShippingChargeReviewIntakeService(
          store,
          client,
          new PostgresCustomerInboundObservationStore(pool),
          shippingChargeReceivingPhone(config),
        ),
    },
    ShippingChargeReviewRuntime,
  ],
  exports: [
    SHIPPING_CHARGE_REVIEW_INTAKE,
    SHIPPING_CHARGE_REVIEW_REQUESTER_STORE,
    ShippingChargeReviewResumeRegistry,
  ],
})
export class ShippingChargeReviewsModule {}

export function shippingChargeReceivingPhone(config: ConfigService): string {
  const phone = config.get<string>('meta.phoneNumberId');
  if (typeof phone !== 'string' || !phone.trim())
    throw new Error(
      'SHIPPING_CHARGE intake requires the Meta receiving phone identity',
    );
  return phone;
}
