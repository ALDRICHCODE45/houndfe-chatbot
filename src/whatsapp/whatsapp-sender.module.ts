import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ConversationTranscriptModule } from '../conversation-transcript/conversation-transcript.module';
import { MetaWhatsappSender } from './infrastructure/meta-whatsapp.sender';
import { WHATSAPP_SENDER } from './domain/whatsapp-sender.port';
import { LAST_OUTBOUND_REGISTRY } from './domain/last-outbound.registry';
import { InMemoryLastOutboundRegistry } from './infrastructure/in-memory-last-outbound.registry';

/**
 * WhatsappSenderModule
 *
 * Leaf module that binds `WHATSAPP_SENDER` to `MetaWhatsappSender`.
 *
 * Extracted from `WhatsappModule` so both `WhatsappModule` and
 * `HumanHandoffModule` can import the sender without creating a
 * `forwardRef` cycle (ADR-30). The dispatcher needs
 * `HumanHandoffService`; the service needs `WHATSAPP_SENDER`. The
 * acyclic graph is:
 *
 *   WhatsappSenderModule → HumanHandoffModule → SaleFlowModule → ...
 *                  ↑              ↑
 *              used by        used by
 *                  ↓              ↓
 *            WhatsappModule (uses both: dispatcher injects HumanHandoffService
 *                             and the sender; re-exports WHATSAPP_SENDER)
 */
@Module({
  // ConversationTranscriptModule: every accepted send is recorded (S1).
  imports: [ConfigModule, HttpModule, ConversationTranscriptModule],
  providers: [
    // T19e hardening: one per process (the module is a singleton), written
    // by the sender, read by the sale-cancel «last outbound» check.
    {
      provide: LAST_OUTBOUND_REGISTRY,
      useValue: new InMemoryLastOutboundRegistry(),
    },
    MetaWhatsappSender,
    { provide: WHATSAPP_SENDER, useExisting: MetaWhatsappSender },
  ],
  exports: [WHATSAPP_SENDER, LAST_OUTBOUND_REGISTRY],
})
export class WhatsappSenderModule {}
