import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import {
  CHATBOT_API_CLIENT,
  HUMAN_REQUESTS_CLIENT,
} from './domain/chatbot-api.client';
import { CONVERSATION_MIRROR_CLIENT } from './domain/conversation-mirror.port';
import { CUSTOMER_PETS_CLIENT } from './domain/customer-pets.port';
import { LIVE_CONVERSATION_CLIENT } from './domain/live-conversation.port';
import { SCHEDULING_CLIENT } from './domain/scheduling.port';
import { ChatbotApiHttpClient } from './infrastructure/chatbot-api-http.client';

/**
 * DI token for the `ShippingChargeDecisionsClient` port (SHIPPING_CHARGE
 * review poll, fields-s7.md §7.2), bound to the same HTTP adapter. Declared
 * here because the port file stays unchanged; the T3 poller injects it.
 */
export const SHIPPING_CHARGE_DECISIONS_CLIENT = Symbol(
  'SHIPPING_CHARGE_DECISIONS_CLIENT',
);

@Module({
  imports: [HttpModule],
  providers: [
    ChatbotApiHttpClient,
    {
      provide: CHATBOT_API_CLIENT,
      useExisting: ChatbotApiHttpClient,
    },
    {
      provide: HUMAN_REQUESTS_CLIENT,
      useExisting: ChatbotApiHttpClient,
    },
    {
      provide: CONVERSATION_MIRROR_CLIENT,
      useExisting: ChatbotApiHttpClient,
    },
    {
      provide: LIVE_CONVERSATION_CLIENT,
      useExisting: ChatbotApiHttpClient,
    },
    {
      provide: SCHEDULING_CLIENT,
      useExisting: ChatbotApiHttpClient,
    },
    {
      provide: CUSTOMER_PETS_CLIENT,
      useExisting: ChatbotApiHttpClient,
    },
    {
      provide: SHIPPING_CHARGE_DECISIONS_CLIENT,
      useExisting: ChatbotApiHttpClient,
    },
  ],
  exports: [
    CHATBOT_API_CLIENT,
    HUMAN_REQUESTS_CLIENT,
    CONVERSATION_MIRROR_CLIENT,
    LIVE_CONVERSATION_CLIENT,
    SCHEDULING_CLIENT,
    CUSTOMER_PETS_CLIENT,
    SHIPPING_CHARGE_DECISIONS_CLIENT,
    ChatbotApiHttpClient,
  ],
})
export class ChatbotApiModule {}
