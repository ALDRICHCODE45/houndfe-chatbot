import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import {
  HUMAN_REQUESTS_CLIENT,
  CHATBOT_API_CLIENT,
  SHIPPING_CHARGE_DECISIONS_CLIENT,
} from '../chatbot-api/domain/chatbot-api.client';
import { ChatbotApiHttpClient } from '../chatbot-api/infrastructure/chatbot-api-http.client';
import { HandoffModeService } from '../conversation/application/handoff-mode.service';
import { WHATSAPP_SENDER } from '../whatsapp/domain/whatsapp-sender.port';
import { MetaWhatsappSender } from '../whatsapp/infrastructure/meta-whatsapp.sender';
import { ShippingChargeReviewResumeRegistry } from './domain/shipping-charge-review-resume';
import { ShippingChargeReviewRuntime } from './shipping-charge-review.runtime';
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
      .overrideProvider(MetaWhatsappSender)
      .useValue({})
      .overrideProvider(WHATSAPP_SENDER)
      .useValue({ sendText: jest.fn(), sendTemplate: jest.fn() })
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
    // T3: the runtime gets the shared HandoffModeService and the registry
    // the LLM agent module registers its resumer in.
    const runtime = moduleRef.get(ShippingChargeReviewRuntime, {
      strict: false,
    });
    const handoff = moduleRef.get(HandoffModeService, { strict: false });
    expect(handoff).toBeInstanceOf(HandoffModeService);
    // SAFETY: test-only introspection of private constructor fields.
    const fields = runtime as unknown as { handoff: unknown; resume: unknown };
    expect(fields.handoff).toBe(handoff);
    expect(fields.resume).toBe(
      moduleRef.get(ShippingChargeReviewResumeRegistry),
    );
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
