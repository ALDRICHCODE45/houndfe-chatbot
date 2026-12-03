import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import {
  HUMAN_REQUESTS_CLIENT,
  CHATBOT_API_CLIENT,
} from '../chatbot-api/domain/chatbot-api.client';
import { SHIPPING_CHARGE_DECISIONS_CLIENT } from '../chatbot-api/chatbot-api.module';
import { ChatbotApiHttpClient } from '../chatbot-api/infrastructure/chatbot-api-http.client';
import { DatabaseModule } from '../database/database.module';
import { PG_POOL } from '../database/postgres-pool.provider';
import {
  SHIPPING_CHARGE_REVIEW_INTAKE,
  ShippingChargeReviewIntakeService,
} from './application/shipping-charge-review-intake.service';
import { SHIPPING_CHARGE_REVIEW_REQUESTER_STORE } from './domain/shipping-charge-review-requester';
import { PostgresShippingChargeReviewRequesterStore } from './infrastructure/postgres-shipping-charge-review-requester.store';
import {
  ShippingChargeReviewsModule,
  shippingChargeReceivingPhone,
} from './shipping-charge-reviews.module';

/** Synthetic DI proof (no init, no SQL). */
const fakePool = {
  connect: jest.fn(),
  query: jest.fn(),
  end: jest.fn().mockResolvedValue(undefined),
};
const http = {};
const config = {
  get: (key: string) =>
    key === 'meta.phoneNumberId' ? '123456789' : undefined,
};

describe('ShippingChargeReviewsModule wiring (phase 2 S2)', () => {
  it('builds the intake over the Postgres store and the human-requests client; the decisions port is bound', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule, ShippingChargeReviewsModule],
    })
      .overrideProvider(ConfigService)
      .useValue(config)
      .overrideProvider(PG_POOL)
      .useValue(fakePool)
      .overrideProvider(ChatbotApiHttpClient)
      .useValue(http)
      .overrideProvider(CHATBOT_API_CLIENT)
      .useValue(http)
      .compile();
    expect(moduleRef.get(SHIPPING_CHARGE_REVIEW_INTAKE)).toBeInstanceOf(
      ShippingChargeReviewIntakeService,
    );
    expect(
      moduleRef.get(SHIPPING_CHARGE_REVIEW_REQUESTER_STORE),
    ).toBeInstanceOf(PostgresShippingChargeReviewRequesterStore);
    expect(moduleRef.get(HUMAN_REQUESTS_CLIENT, { strict: false })).toBe(http);
    expect(
      moduleRef.get(SHIPPING_CHARGE_DECISIONS_CLIENT, { strict: false }),
    ).toBe(http);
    expect(fakePool.connect).not.toHaveBeenCalled();
    expect(fakePool.query).not.toHaveBeenCalled();
    await moduleRef.close();
  });

  it('requires the Meta receiving phone identity', () => {
    expect(() =>
      shippingChargeReceivingPhone({ get: () => '' } as never),
    ).toThrow(
      'SHIPPING_CHARGE intake requires the Meta receiving phone identity',
    );
  });
});
