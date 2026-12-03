import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { ChatbotApiModule } from '../chatbot-api/chatbot-api.module';
import {
  HUMAN_REQUESTS_CLIENT,
  type HumanRequestsClient,
} from '../chatbot-api/domain/chatbot-api.client';
import { DatabaseModule } from '../database/database.module';
import { PG_POOL } from '../database/postgres-pool.provider';
import { PostgresCustomerInboundObservationStore } from '../human-decisions/infrastructure/postgres-customer-inbound-observation.store';
import {
  SHIPPING_CHARGE_REVIEW_INTAKE,
  ShippingChargeReviewIntakeService,
} from './application/shipping-charge-review-intake.service';
import {
  SHIPPING_CHARGE_REVIEW_REQUESTER_STORE,
  type ShippingChargeReviewRequesterStore,
} from './domain/shipping-charge-review-requester';
import { PostgresShippingChargeReviewRequesterStore } from './infrastructure/postgres-shipping-charge-review-requester.store';

/**
 * ShippingChargeReviewsModule (always on, phase 2 S2)
 *
 *   - `SHIPPING_CHARGE_REVIEW_INTAKE` → registers a review-variant quote as a
 *     SHIPPING_CHARGE review (used by MinimalShippingService).
 *   - `SHIPPING_CHARGE_REVIEW_REQUESTER_STORE` →
 *     `shipping_charge_review_requesters` table (the T3 poller reads it).
 */
@Module({
  imports: [ConfigModule, DatabaseModule, ChatbotApiModule],
  providers: [
    {
      provide: SHIPPING_CHARGE_REVIEW_REQUESTER_STORE,
      useClass: PostgresShippingChargeReviewRequesterStore,
    },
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
  ],
  exports: [
    SHIPPING_CHARGE_REVIEW_INTAKE,
    SHIPPING_CHARGE_REVIEW_REQUESTER_STORE,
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
