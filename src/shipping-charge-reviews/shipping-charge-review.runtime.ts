import {
  Inject,
  Injectable,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import {
  CHATBOT_API_CLIENT,
  SHIPPING_CHARGE_DECISIONS_CLIENT,
  type ChatbotApiClient,
  type ShippingChargeDecisionsClient,
} from '../chatbot-api/domain/chatbot-api.client';
import { HandoffModeService } from '../conversation/application/handoff-mode.service';
import { CustomerProfileService } from '../customer-profile/application/customer-profile.service';
import { PG_POOL } from '../database/postgres-pool.provider';
import { PostgresCustomerInboundObservationStore } from '../human-decisions/infrastructure/postgres-customer-inbound-observation.store';
import {
  WHATSAPP_SENDER,
  type WhatsappSenderPort,
} from '../whatsapp/domain/whatsapp-sender.port';
import { ShippingChargeReviewNotifier } from './application/shipping-charge-review-notifier';
import {
  ShippingChargeReviewPoller,
  type ShippingChargeReviewPollerOptions,
} from './application/shipping-charge-review-poller';
import {
  SHIPPING_CHARGE_REVIEW_REQUESTER_STORE,
  type ShippingChargeReviewRequesterStore,
} from './domain/shipping-charge-review-requester';
import { ShippingChargeReviewResumeRegistry } from './domain/shipping-charge-review-resume';

export const SHIPPING_CHARGE_REVIEW_POLLER_OPTIONS = Symbol(
  'SHIPPING_CHARGE_REVIEW_POLLER_OPTIONS',
);

/**
 * Always-on SHIPPING_CHARGE runtime (phase 2 S4, mirrors
 * `DeliveryZoneRuntime`): starts the durable poller on boot and drains it
 * before the shared pool closes.
 */
@Injectable()
export class ShippingChargeReviewRuntime
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private poller?: ShippingChargeReviewPoller;
  private stopped = false;

  constructor(
    private readonly config: ConfigService,
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(SHIPPING_CHARGE_REVIEW_REQUESTER_STORE)
    private readonly store: ShippingChargeReviewRequesterStore,
    @Inject(SHIPPING_CHARGE_DECISIONS_CLIENT)
    private readonly decisions: ShippingChargeDecisionsClient,
    @Inject(CHATBOT_API_CLIENT) private readonly client: ChatbotApiClient,
    @Inject(WHATSAPP_SENDER) private readonly sender: WhatsappSenderPort,
    @Inject(SHIPPING_CHARGE_REVIEW_POLLER_OPTIONS)
    private readonly options: ShippingChargeReviewPollerOptions,
    // Proactive notices hold while the conversation is HUMAN. Required: a
    // missing provider fails the boot instead of losing the hold.
    private readonly handoff: HandoffModeService,
    // S10: the notices in the customer's stored style.
    @Optional() private readonly profiles?: CustomerProfileService,
    // S5: the checkout resume capability, registered by the LLM agent module.
    @Optional() private readonly resume?: ShippingChargeReviewResumeRegistry,
  ) {}

  onApplicationBootstrap(): void {
    if (this.poller || this.stopped) return;
    const phone = shippingChargeRuntimePhone(this.config);
    const inbound = new PostgresCustomerInboundObservationStore(this.pool);
    const notifier = new ShippingChargeReviewNotifier(
      this.store,
      {
        // Late-bound: the ports resolve at call time, never at boot.
        getShippingChargeDecision: (id) =>
          this.decisions.getShippingChargeDecision(id),
        // The SHIPPING_CHARGE ACK is DELIVERY_ZONE's (fields-s7.md §7.3).
        recordRestockApplicationOutcome: (id, request) =>
          this.client.recordRestockApplicationOutcome(id, request),
        sendText: (message) => this.sender.sendText(message),
        sendTemplate: (message) => this.sender.sendTemplate(message),
        // Optional like the sender's own capability: absent → plain text.
        ...(this.sender.sendInteractive === undefined
          ? {}
          : {
              sendInteractive: (message) =>
                this.sender.sendInteractive!(message),
            }),
        // Late-bound: the resumer registers at boot, resolves at call time.
        resumeCheckout: (input) =>
          this.resume?.current()?.prepare(input) ??
          Promise.resolve({ kind: 'unavailable' }),
        readLatest: (senderId, phoneId) =>
          inbound.readLatest(senderId, phoneId),
        customerStyle: (senderId) =>
          this.profiles?.styleFor(senderId) ?? Promise.resolve(null),
        isHumanMode: (senderId: string) => this.handoff.isHumanMode(senderId),
      },
      phone,
    );
    this.poller = new ShippingChargeReviewPoller(
      this.store,
      notifier,
      this.options,
    );
    this.poller.start();
  }

  onModuleDestroy(): Promise<void> {
    this.stopped = true;
    return this.poller?.stop() ?? Promise.resolve();
  }
}

export function shippingChargeRuntimePhone(config: ConfigService): string {
  const phone = config.get<string>('meta.phoneNumberId');
  if (typeof phone !== 'string' || !phone.trim())
    throw new Error(
      'SHIPPING_CHARGE runtime requires the Meta receiving phone identity',
    );
  return phone;
}
