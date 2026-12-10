import { staleSlotTapText } from '../../scheduling/domain/scheduling-copy';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  CONVERSATION_STORE,
  readPendingHumanRequest,
  type ConversationStore,
} from '../../conversation/domain/conversation-store';
import type { AgentMessage } from '../../conversation/domain/conversation-store';
import {
  ReceiptIngressService,
  type ReceiptIngressDecision,
} from '../../receipt-media/application/receipt-ingress.service';
import {
  HumanHandoffService,
  PENDING_HUMAN_REQUEST_REPLY,
  staffAnswerText,
} from '../../human-handoff/application/human-handoff.service';
import { HUMAN_HANDOFF_SERVICE_TOKEN } from '../../sale-flow/infrastructure/real-tool-registry';
import { AgentRunner } from '../../llm-agent/application/agent-runner.service';
import {
  MinimalCatalogAgentService,
  type MinimalCatalogAgentDecision,
} from '../../llm-agent/application/minimal-catalog-agent.service';
import { readPlacedOrder } from '../../receipt-media/domain/placed-order';
import {
  DEFAULT_CUSTOMER_STYLE,
  applyCustomerStyle,
  type CustomerStyle,
} from '../../llm-agent/domain/customer-style';
import {
  interactiveReplyText,
  parseAppointmentReplyId,
  parseSlotPickReplyId,
  type CustomerReply,
  type CustomerReplyLocation,
  type CustomerReplyMedia,
} from '../../llm-agent/domain/customer-reply';
import { ProductImageRecognitionService } from '../../product-image/application/product-image-recognition.service';
import {
  buildProductImageTurnText,
  isIdentifiableProduct,
  looksLikeProductQuestion,
  PRODUCT_IMAGE_UNAVAILABLE_REPLY,
  PRODUCT_IMAGE_UNCLEAR_REPLY,
  RECEIPT_IMAGE_WITHOUT_ORDER_REPLY,
  type ProductImageRecognition,
} from '../../product-image/domain/product-image';
import { TranscriptRecorder } from '../../conversation-transcript/application/transcript-recorder';
import { BackendOutboxService } from '../../backend-outbox/application/backend-outbox.service';
import { conversationRefFor } from '../../backend-outbox/domain/backend-outbox';
import { HandoffModeService } from '../../conversation/application/handoff-mode.service';
import { checkHandoffSendHold } from '../../conversation/application/handoff-send-hold';
import { maskConversationRef } from '../../human-requests/domain/human-request-feed';
import { HumanRequestDeliveryService } from '../../human-requests/application/human-request-delivery.service';
import { HumanRequestCreateService } from '../../human-requests/application/human-request-create.service';
import { TalkToHumanService } from './talk-to-human.service';
import { isTalkToHumanRequest } from '../domain/talk-to-human-intent';
import {
  OUT_OF_HOURS_POLICY,
  type OutOfHoursPolicy,
  type PolicyReply,
} from '../domain/out-of-hours-policy';
import { normalizeMetaStatuses } from './meta-status-normalizer';
import {
  InboundMessage,
  InboundMedia,
  InboundMirrorOnly,
} from '../domain/inbound-message';
import { AUDIO_UNSUPPORTED_REPLY } from '../domain/inbound-reply-copy';
import {
  REPLY_LOCATION_TIMEOUT_MS,
  WHATSAPP_SENDER,
} from '../domain/whatsapp-sender.port';
import type { WhatsappSenderPort } from '../domain/whatsapp-sender.port';
import { RECENT_OUTBOUND } from '../domain/recent-outbound.store';
import type { RecentOutboundStore } from '../domain/recent-outbound.store';
import { WEBHOOK_DEDUP } from '../domain/webhook-dedup.store';
import type { WebhookDedupStore } from '../domain/webhook-dedup.store';
import {
  WebhookEventDto,
  WebhookMessageDto,
} from '../presentation/dto/webhook-event.dto';
import {
  describeError,
  fingerprintMessageId,
  sanitizeErrorText,
} from '../../common/log-safe';

/**
 * T2-fix J1: the longest wait for the optional store pin after the text was
 * sent and the message marked seen (the webhook is not held longer).
 * T2-fix-2 K4: defined with the sender port, which also bounds the request.
 */
export { REPLY_LOCATION_TIMEOUT_MS };

/** Customer media that reopens the WhatsApp window and so triggers replays. */
const WINDOW_REOPENING_MIRROR_TYPES: ReadonlySet<string> = new Set([
  'sticker',
  'video',
  'location',
]);

/**
 * WebhookDispatcherService (agent + human-handoff router)
 *
 * Inbound-driven dispatch order (each step is conditional on the prior):
 *
 *   1. RECENT_OUTBOUND — skip echoes of the bot's own outbound.
 *   2. WEBHOOK_DEDUP   — S6: claim the message (PROCESSING + lease) before
 *      processing; a DONE message is a duplicate. A live claim held by another
 *      delivery throws (no 200: Meta retries). A failure releases the claim
 *      so Meta's redelivery is processed again.
 *   3. **Ops pre-routing hook** (new, human-handoff slice) —
 *      when `message.senderId` matches the configured OPS_CHANNEL_PHONE
 *      (exact by default; both sides apply the same trunk-1 rewrite only
 *      when `META_SANDBOX_RECIPIENT_NORMALIZATION=true`, per ADR-22), the inbound
 *      is an ops reply to a previous escalation, NOT a customer message:
 *        - `humanHandoff.resolveReply({ text, from })` parses the agent's
 *          decision (or `HF-<id>` token, or newest-pending fallback) and
 *          resolves the durable row + clears the customer's marker.
 *        - `{ kind: 'resolved', customerId, syntheticUserText, ... }` →
 *          when the customer is in HUMAN mode (or the mode is unreadable)
 *          nothing is run or sent, the ops message is only marked seen
 *          (S7); otherwise inject the synthetic user turn into
 *          `AgentRunner.handle` with `senderId = customerId` (NOT the ops phone) so the customer's
 *          resume gets the right transcript context. The runner's reply
 *          is then sent to the customer (NOT the ops phone). With the LLM
 *          budget spent the runner relays the staff's own text (ref
 *          stripped) under the styled team prefix (follow-ups S2).
 *        - `{ kind: 'no_pending', reply }` → reply to the ops phone with
 *          the ASK_FOR_REF message.
 *        - The hook `continue`s past the pending-marker short-circuit +
 *          customer runner path.
 *   3b. **S7 handoff gate** — when the customer conversation is in HUMAN
 *      mode (`data.handoff`), nothing below runs: no profile warm-up, no
 *      canned reply, no receipt ingress, no vision, no agent, no send. The
 *      inbound was already recorded in step 1b (so T3 mirrors it to the
 *      backend outbox, receipt images/documents included); it is only
 *      marked seen. An unreadable mode throws (fail closed: Meta
 *      redelivers, the bot never speaks while the mode is unknown).
 *   4. **Pending-marker short-circuit** (new, ADR-29 defense-in-depth) —
 *      when the customer's `data.pendingHumanRequest` is set, send the
 *      canned `PENDING_HUMAN_REQUEST_REPLY` (in the customer's style) and
 *      `continue`. No LLM call.
 *   4b. **Customer media** — documents (PDF) always go to receipt ingress.
 *      An image goes to receipt ingress only when an order awaits payment
 *      (`minimalCart.placedSale`) and the caption is not a product question;
 *      otherwise it is a product photo (S5): download + vision describer,
 *      then a synthetic agent turn (caption + compact description), a
 *      label-photo request, a product-name request, or — for a receipt with
 *      no order — a customer reply asking for the product first. With no
 *      placed sale the photo is admitted (budget + per-number limit) before
 *      vision; with one it is not (follow-ups S3): a receipt, or a spent
 *      budget, goes to receipt intake.
 *   5. `MinimalCatalogAgentService.tryHandle({ senderId, text })` — every
 *      customer turn runs through the minimal SDK route (no sender
 *      allowlist, no legacy fallback). `AgentRunner` is used only for the
 *      ops synthetic "resolved" turn in step 3.
 *   6. WhatsappSenderPort.sendText — send the reply. S7: the mode is
 *      re-checked first; a switch to HUMAN mid-turn drops the reply (still
 *      marked seen). S3: any product photo goes first via the optional
 *      sendImage (an image failure only warns). S4:
 *      a reply with buttons/list goes out through the optional
 *      sendInteractive; when absent or failing, the same text is sent.
 *      T2 H3: a store pin goes AFTER the text via the optional
 *      sendLocation (a pin failure only warns; the text is never repeated).
 *      T2-fix J1: the pin follows step 7 (the message is already DONE) and
 *      is bounded by REPLY_LOCATION_TIMEOUT_MS.
 *   7. RECENT_OUTBOUND.remember + WEBHOOK_DEDUP.markSeen (claim → DONE) —
 *      only after the message was handled; a failed send releases the claim
 *      so Meta re-delivers and retries.
 *
 * Spec: `openspec/changes/human-handoff/specs/whatsapp-webhook/delta.md`.
 * Test: `webhook-dispatcher.service.spec.ts`.
 */
/** R1-001: the cost-guard admission of a product photo (see admitPhotoTurn). */
type PhotoAdmission =
  | { kind: 'admitted' | 'ungated' }
  | { kind: 'refused'; decision: MinimalCatalogAgentDecision };

@Injectable()
export class WebhookDispatcherService {
  private readonly logger = new Logger(WebhookDispatcherService.name);

  constructor(
    private readonly agentRunner: AgentRunner,
    @Inject(WHATSAPP_SENDER)
    private readonly whatsappSender: WhatsappSenderPort,
    @Inject(WEBHOOK_DEDUP)
    private readonly dedup: WebhookDedupStore,
    @Inject(RECENT_OUTBOUND)
    private readonly recentOutbound: RecentOutboundStore,
    @Inject(HUMAN_HANDOFF_SERVICE_TOKEN)
    private readonly humanHandoff: HumanHandoffService,
    @Inject(CONVERSATION_STORE)
    private readonly conversationStore: ConversationStore,
    private readonly ingress: ReceiptIngressService,
    // Handles every customer turn; AgentRunner only serves the ops synthetic
    // "resolved" turn above.
    private readonly minimalCatalogAgent: MinimalCatalogAgentService,
    // S5 product photos. Optional only so hand-built harnesses keep
    // compiling; without it a product photo gets the product-name request.
    @Optional()
    private readonly productImage?: ProductImageRecognitionService,
    // S1 durable transcript. Optional so hand-built harnesses keep compiling.
    // Explicit token: a `Pick<>` type would emit `Object` as DI metadata.
    @Optional()
    @Inject(TranscriptRecorder)
    private readonly transcript?: Pick<TranscriptRecorder, 'recordInbound'>,
    // S3 Meta statuses go to the backend outbox. Optional for harnesses.
    @Optional()
    @Inject(BackendOutboxService)
    private readonly outbox?: Pick<BackendOutboxService, 'enqueue'>,
    // S7 handoff gate. Required by DI (no @Optional: the runtime graph must
    // never silently lose the gate); optional in TS only for harnesses.
    @Inject(HandoffModeService)
    private readonly handoffMode?: Pick<HandoffModeService, 'isHumanMode'> &
      Partial<Pick<HandoffModeService, 'isSilenced'>>,
    // S5 pending deliveries (window / HUMAN replay). Optional for harnesses.
    @Optional()
    @Inject(HumanRequestDeliveryService)
    private readonly humanRequestDelivery?: Pick<
      HumanRequestDeliveryService,
      'onCustomerInbound'
    > &
      Partial<Pick<HumanRequestDeliveryService, 'onHumanCustomerInbound'>>,
    // T8 / S6 talk to a person. Optional for harnesses: without the team
    // service the turn runs as before. `OUT_OF_HOURS_POLICY` is the unit 14
    // branch point (SchedulingModule provides it); without it the default
    // policy answers from the create answer's businessHours.
    @Optional()
    @Inject(HumanRequestCreateService)
    team?: Pick<HumanRequestCreateService, 'requestTalkToHuman'>,
    @Optional()
    @Inject(OUT_OF_HOURS_POLICY)
    outOfHours?: OutOfHoursPolicy,
  ) {
    this.outOfHours = outOfHours;
    this.talkToHuman =
      team === undefined
        ? undefined
        : new TalkToHumanService({
            team,
            ...(outOfHours === undefined ? {} : { policy: outOfHours }),
          });
  }

  private readonly talkToHuman?: TalkToHumanService;
  private readonly outOfHours?: OutOfHoursPolicy;

  async dispatch(event: WebhookEventDto): Promise<void> {
    // ─── (0) S3 statuses → outbox; never the agent or a reply ─────────
    await this.enqueueStatuses(event);

    const messages = normalizeInboundMessages(event);
    const rawTypes = rawMessageTypes(event);

    for (const message of messages) {
      // ─── (1) Echo filter ────────────────────────────────────────────
      if (this.recentOutbound.isKnown(message.messageId)) {
        this.logger.log(
          `skip echo ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}`,
        );
        continue;
      }

      // ─── (1b) S1 durable transcript ────────────────────────────────
      // Before dedup: append is idempotent on the wamid, so a re-delivery
      // after a crash still lands in the transcript. A failed write throws
      // before any claim or reply, so Meta redelivers the message.
      await this.recordInbound(message, rawTypes.get(message.messageId));

      // ─── (1c) T2 mirror-only silent types ─────────────────────────
      // Sticker and video (and any ops-phone audio or location) are
      // recorded for the inbox only: no claim, no reply, never the agent.
      // The mirror is idempotent on the wamid, so a redelivery needs no
      // dedup row. natural-language T21 (S24a): a customer's location pin
      // goes on like audio (claim, gates) and gets the location reply.
      if (
        message.mirrorOnly !== undefined &&
        ((message.mirrorOnly.type !== 'audio' &&
          message.mirrorOnly.type !== 'location') ||
          this.humanHandoff.isOpsSender(message.senderId))
      ) {
        this.logger.debug(
          `mirror-only ${message.mirrorOnly.type} ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}`,
        );
        // S2: a customer sticker/video/location reopens the 24 h window like
        // text, so it triggers the same replays. Still no bot reply.
        // Fire-and-forget: the mode read must never delay later messages of
        // the batch or the webhook answer.
        if (
          !this.humanHandoff.isOpsSender(message.senderId) &&
          WINDOW_REOPENING_MIRROR_TYPES.has(message.mirrorOnly.type)
        )
          void this.replayOnMediaInbound(message);
        continue;
      }

      // ─── (2) Dedup claim (S6) ───────────────────────────────────────
      // Atomic: of two concurrent deliveries only one gets a token; null
      // means DONE. A claim failure, or a live claim held by another
      // delivery (WebhookClaimInFlightError), propagates before any
      // processing with nothing to release, so Meta redelivers.
      const claimToken = await this.dedup.claim(message.messageId);
      if (claimToken === null) {
        this.logger.log(
          `skip duplicate ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}`,
        );
        continue;
      }

      this.logger.log(
        `process ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)} (${message.text.length} chars)`,
      );

      try {
        // ─── (3) Ops pre-routing hook (ADR-22) ─────────────────────────
        // Inbound from the ops phone is an agent reply to a previous
        // escalation, NOT a customer message. Route to
        // `humanHandoff.resolveReply` BEFORE the customer runner path so
        // we never LLM-process an ops message.
        if (this.humanHandoff.isOpsSender(message.senderId)) {
          const result = await this.humanHandoff.resolveReply({
            text: message.text,
            from: message.senderId,
          });

          if (result.kind === 'resolved') {
            // S7: a customer in HUMAN mode gets no bot turn (no LLM, no
            // send). An unreadable mode holds too: the request is already
            // resolved, so a redelivery could not resume it anyway.
            const hold = await checkHandoffSendHold(
              this.handoffMode,
              result.customerId,
            );
            if (hold.hold) {
              if (hold.reason === 'HUMAN')
                this.logger.log(
                  `handoff HUMAN: skip resume turn for ${maskConversationRef(result.customerId)} (ops ${fingerprintMessageId(message.messageId)})`,
                );
              else
                this.logger.warn(
                  `handoff mode unreadable: skip resume turn for ${maskConversationRef(result.customerId)} (ops ${fingerprintMessageId(message.messageId)}): ${sanitizeErrorText(hold.error)}`,
                );
              await this.markSeenSafely(message.messageId);
              continue;
            }
            // Synthetic-turn injection through the runner. The marker
            // was cleared by `resolveReply` so the runner's gate
            // (ADR-29) does NOT suppress this turn; the customer resumes
            // normally and the runner's reply is sent to the customer
            // (NOT the ops phone).
            // Follow-ups S2: with the LLM budget spent the runner relays
            // the staff's own text (ref stripped) under the team prefix in
            // the customer's style, instead of the budget reply.
            const { reply } = await this.agentRunner.handle({
              senderId: result.customerId,
              text: result.syntheticUserText,
              staffAnswer: staffAnswerText(message.text),
              style: this.styleOf(result.customerId),
            });
            // Rule 2: a claim may have landed during the turn.
            if (await this.isHumanMode(result.customerId)) {
              this.logger.log(
                `handoff HUMAN mid-turn: drop resume reply for ${maskConversationRef(result.customerId)} (ops ${fingerprintMessageId(message.messageId)})`,
              );
              await this.markSeenSafely(message.messageId);
              continue;
            }
            const { providerMessageId } = await this.whatsappSender.sendText({
              to: result.customerId,
              text: reply,
            });
            this.recentOutbound.remember(providerMessageId);
          } else {
            // `no_pending` → reply to the ops phone asking for a ref.
            const { providerMessageId } = await this.whatsappSender.sendText({
              to: message.senderId,
              text: result.reply,
            });
            this.recentOutbound.remember(providerMessageId);
          }

          try {
            await this.dedup.markSeen(message.messageId);
          } catch (error) {
            this.logger.warn(
              `markSeen failed for ${fingerprintMessageId(message.messageId)}: ${describeError(error)}`,
            );
          }
          continue;
        }

        // ─── (3b) S7 handoff gate: HUMAN mode never reaches the bot ────
        if (await this.isHumanMode(message.senderId)) {
          this.logger.debug(
            `handoff HUMAN: mirror-only ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}`,
          );
          // B1: the customer writing reopens the 24 h window, so staff
          // messages deferred for a closed window are resent now. Still no
          // bot reply, and the held request.* rows stay held.
          this.notifyHumanDeferred(message.senderId);
          await this.markSeenSafely(message.messageId);
          continue;
        }

        // S1: load the stored profile so every reply below (pending
        // marker, media, the turn) already uses the customer's stored style.
        await this.prepareCustomer(message.senderId);
        // S5: replay pending/held team deliveries; never awaited.
        this.notifyHumanRequests(message.senderId);

        // ─── (3c) T8 / S6: a clear "quiero hablar con una persona" ──────
        // Plain text only. Creates the TALK_TO_HUMAN request and answers the
        // approved copy without an LLM turn; the mode is re-checked before
        // the send (a claim may have landed meanwhile). A create that
        // promised nothing falls through to the normal turn.
        if (await this.tryTalkToHuman(message)) continue;

        // ─── (3d) Unit 14 T3: the answer to a slot offer ────────────────
        // Plain text only, BEFORE the LLM turn: with an active offer the
        // policy parses the choice and books inline. `pass` (no offer, an
        // expired one, a second unclear answer, a transient booking failure)
        // falls through to the normal turn.
        if (await this.trySchedulingReply(message)) continue;

        // ─── (4) Pending-marker short-circuit (ADR-29 defense-in-depth)
        // The runner has the same gate; this branch keeps the dispatcher
        // consistent even if a caller bypasses the runner.
        const custState = await this.conversationStore.get(message.senderId);
        if (readPendingHumanRequest(custState) !== null) {
          this.logger.log(
            `short-circuit pending-marker for ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}`,
          );
          if (await this.mutedBeforeSend(message, 'pending-marker reply')) {
            await this.markSeenSafely(message.messageId);
            continue;
          }
          const { providerMessageId } = await this.whatsappSender.sendText({
            to: message.senderId,
            text: applyCustomerStyle(
              PENDING_HUMAN_REQUEST_REPLY,
              this.customerStyle(message),
            ),
          });
          this.recentOutbound.remember(providerMessageId);
          try {
            await this.dedup.markSeen(message.messageId);
          } catch (error) {
            this.logger.warn(
              `markSeen failed for ${fingerprintMessageId(message.messageId)}: ${describeError(error)}`,
            );
          }
          continue;
        }

        // ─── natural-language T21 (S24a): a 📍 location pin ────────────
        // Already mirrored (step 1b). The agent answers without the LLM:
        // thanks, and the written address (attached as the delivery
        // reference while a new address is being collected).
        if (message.mirrorOnly?.type === 'location') {
          const { latitude, longitude } = message.mirrorOnly;
          const reply = await this.minimalCatalogAgent.answerLocationPin({
            senderId: message.senderId,
            ...(latitude === undefined || longitude === undefined
              ? {}
              : { latitude, longitude }),
          });
          await this.replyAndMarkSeen(message, reply);
          continue;
        }

        // ─── T2 / S7: voice note, nobody attending ─────────────────────
        // The audio is already mirrored; the bot only asks the customer to
        // write it. It never reaches the agent, ingress or vision.
        if (message.mirrorOnly?.type === 'audio') {
          await this.replyAndMarkSeen(
            message,
            applyCustomerStyle(
              AUDIO_UNSUPPORTED_REPLY,
              this.customerStyle(message),
            ),
          );
          continue;
        }

        // ─── WU13-B2 / S5: customer media ───────────────────────────────
        if (message.media != null) {
          const media = message.media;
          const awaitingPayment = readPlacedOrder(custState) !== null;
          const receiptFirst =
            media.kind === 'document' ||
            (awaitingPayment && !looksLikeProductQuestion(media.caption));
          if (receiptFirst) {
            await this.admitReceipt(message, media);
            continue;
          }

          // R1-001 (cost protection): the vision call is an LLM use, so a
          // product photo is admitted (budget + per-number limit) BEFORE it;
          // a refused photo gets the same reply/silence as a text turn and
          // never reaches vision. The admitted agent turn is not counted
          // again. Receipts of a placed sale (above) are never gated.
          //
          // Follow-ups S3: with a placed sale awaiting payment there is no
          // photo admission. A captioned receipt must reach the receipt flow
          // even from a limited sender or with the budget spent, and
          // receipts never count toward the per-number limit. Vision stays
          // budget-gated (a spent budget sends the photo to receipt intake,
          // which uploads without extraction); a product photo runs the
          // agent turn unadmitted, so the agent applies the limit once.
          const admission: PhotoAdmission = awaitingPayment
            ? { kind: 'ungated' }
            : await this.admitPhotoTurn(message, media);
          if (admission.kind === 'refused') {
            await this.deliverCustomerDecision(message, admission.decision);
            continue;
          }

          const recognition = await this.recognizeProductImage(media);
          if (
            awaitingPayment &&
            (recognition.kind === 'receipt' ||
              (recognition.kind === 'unavailable' &&
                recognition.reason === 'budget'))
          ) {
            await this.admitReceipt(message, media);
            continue;
          }
          if (
            recognition.kind !== 'unavailable' &&
            isIdentifiableProduct(recognition)
          ) {
            // The synthetic text is the customer's user turn in history;
            // the image bytes never reach the agent.
            await this.runCustomerTurn(
              message,
              buildProductImageTurnText(media.caption, recognition),
              // Only an actually admitted photo skips the agent's admission.
              admission.kind === 'admitted',
            );
            continue;
          }
          await this.replyAndMarkSeen(
            message,
            applyCustomerStyle(
              productImageFallbackReply(recognition),
              this.customerStyle(message),
            ),
          );
          continue;
        }

        // ─── (5) Minimal catalog agent dispatch ────────────────────────
        await this.runCustomerTurn(message, message.text);
      } catch (error) {
        this.logger.error(
          `failed to process ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}: ${describeError(error)}`,
        );
        await this.releaseSafely(message.messageId, claimToken);
        throw error;
      }
    }
  }

  /**
   * S3: one MESSAGE_STATUS row per (wamid, status); a re-delivery is an
   * outbox no-op. Ops-phone statuses are skipped like ops inbounds. Never
   * throws: a failed enqueue only warns so the messages still get a reply.
   */
  private async enqueueStatuses(event: WebhookEventDto): Promise<void> {
    if (this.outbox === undefined) return;
    const { statuses, ignored } = normalizeMetaStatuses(event);
    for (const item of ignored)
      this.logger.debug(
        `ignore Meta status ${String(item.status)} for ${fingerprintMessageId(item.providerMessageId)} (${item.reason})`,
      );
    for (const update of statuses) {
      try {
        if (this.humanHandoff.isOpsSender(update.recipientWaId)) continue;
        await this.outbox.enqueue({
          conversationRef: conversationRefFor(update.recipientWaId),
          kind: 'MESSAGE_STATUS',
          idempotencyKey: `status:${update.providerMessageId}:${update.status}`,
          payload: {
            providerMessageId: update.providerMessageId,
            status: update.status,
            occurredAt: update.occurredAt,
            ...(update.errorCode === undefined
              ? {}
              : { errorCode: update.errorCode }),
          },
        });
      } catch (error) {
        this.logger.warn(
          `status enqueue failed for ${fingerprintMessageId(update.providerMessageId)} ${
            update.status
          }: ${describeError(error)}`,
        );
      }
    }
  }

  /** T8 / S6. True when the message was handled (replied or dropped). */
  private async tryTalkToHuman(message: InboundMessage): Promise<boolean> {
    if (
      this.talkToHuman === undefined ||
      message.media != null ||
      message.mirrorOnly !== undefined ||
      message.interactiveReplyId !== undefined ||
      !isTalkToHumanRequest(message.text)
    )
      return false;
    const reply = await this.talkToHuman.respond({
      senderId: message.senderId,
      text: message.text,
      ...(Number.isNaN(Date.parse(message.timestamp))
        ? {}
        : { inboundAt: new Date(message.timestamp).toISOString() }),
      triggerWaMessageId: message.messageId,
    });
    if (reply === null) return false;
    return this.sendPolicyReply(message, reply, 'talk-to-human');
  }

  /**
   * Unit 14 T3: the scheduling policy answers the customer's plain text
   * while an offer may be active. True when the message was handled. A
   * throwing policy never blocks the message (the normal turn runs). S9a: a
   * tapped slot list row (`slot_pick:<n>`) arrives as its number text, so it
   * is answered exactly like typing that number. S15a: a tapped appointment
   * button (`appt_<action>:<requestId>`) reaches the policy with its id
   * (`replyId`); every other tap stays out.
   */
  private async trySchedulingReply(message: InboundMessage): Promise<boolean> {
    const policy = this.outOfHours;
    const appointmentReplyId =
      message.interactiveReplyId !== undefined &&
      parseAppointmentReplyId(message.interactiveReplyId) !== null
        ? message.interactiveReplyId
        : undefined;
    if (
      policy?.handleReply === undefined ||
      message.media != null ||
      message.mirrorOnly !== undefined ||
      (message.interactiveReplyId !== undefined &&
        appointmentReplyId === undefined &&
        parseSlotPickReplyId(message.interactiveReplyId) === null) ||
      message.text.trim() === ''
    )
      return false;
    let outcome;
    try {
      outcome = await policy.handleReply({
        senderId: message.senderId,
        text: message.text,
        inboundAt: Number.isNaN(Date.parse(message.timestamp))
          ? null
          : new Date(message.timestamp).toISOString(),
        messageId: message.messageId,
        ...(appointmentReplyId === undefined
          ? {}
          : { replyId: appointmentReplyId }),
      });
    } catch (error) {
      this.logger.warn(
        `scheduling reply failed for ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}: ${describeError(error)}`,
      );
      return false;
    }
    if (outcome.kind === 'pass') {
      // S9a: a stale slot tap never reaches the agent as a bare number; S15a:
      // nor a stale appointment button (same fixed reply).
      if (message.interactiveReplyId === undefined) return false;
      return this.sendPolicyReply(
        message,
        { text: staleSlotTapText() },
        'scheduling stale tap',
      );
    }
    return this.sendPolicyReply(
      message,
      {
        text: outcome.text,
        ...(outcome.list === undefined ? {} : { list: outcome.list }),
        ...(outcome.buttons === undefined ? {} : { buttons: outcome.buttons }),
      },
      'scheduling',
    );
  }

  /** Mode re-check right before the send (a claim may have landed during the
   *  create/booking), then the styled reply (S9a: as a list when it offers
   *  slots). Always handled. */
  private async sendPolicyReply(
    message: InboundMessage,
    reply: PolicyReply,
    what: string,
  ): Promise<boolean> {
    if (await this.isHumanMode(message.senderId)) {
      this.logger.log(
        `handoff HUMAN mid-turn: drop ${what} reply for ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}`,
      );
      await this.markSeenSafely(message.messageId);
      return true;
    }
    this.logger.log(
      `${what} handled ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}`,
    );
    const style = this.customerStyle(message);
    const text = applyCustomerStyle(reply.text, style);
    if (
      reply.list !== undefined &&
      (await this.sendPolicyList(message, text, reply, style))
    ) {
      await this.markSeenSafely(message.messageId);
      return true;
    }
    if (
      reply.list === undefined &&
      reply.buttons !== undefined &&
      (await this.sendPolicyButtons(message, text, reply, style))
    ) {
      await this.markSeenSafely(message.messageId);
      return true;
    }
    await this.replyAndMarkSeen(message, text, false);
    return true;
  }

  /**
   * S9a: the slot offer as ONE interactive list (body, «Ver horarios», one
   * row per slot), body and rows styled. False when the sender has no
   * interactive support or the send fails: the caller sends the same text.
   */
  private async sendPolicyList(
    message: InboundMessage,
    body: string,
    reply: PolicyReply,
    style: CustomerStyle,
  ): Promise<boolean> {
    const list = reply.list;
    if (list === undefined || this.whatsappSender.sendInteractive === undefined)
      return false;
    try {
      const sent = await this.whatsappSender.sendInteractive({
        to: message.senderId,
        body,
        interactive: {
          type: 'list',
          buttonText: applyCustomerStyle(list.buttonText, style),
          rows: list.rows.map((row) => ({
            id: row.id,
            title: applyCustomerStyle(row.title, style),
            description: applyCustomerStyle(row.description, style),
          })),
        },
      });
      const ids =
        sent.providerMessageIds.length > 0
          ? sent.providerMessageIds
          : [sent.providerMessageId];
      for (const id of ids) this.recentOutbound.remember(id);
      return true;
    } catch (error) {
      this.logger.warn(
        `slot list failed for ${maskConversationRef(message.senderId)}; sending the text only: ${describeError(error)}`,
      );
      return false;
    }
  }

  /**
   * S15a: a policy question with reply BUTTONS (e.g. [Cambiar horario]
   * [Cancelar cita]) as ONE interactive message, body and titles styled.
   * False when the sender has no interactive support or the send fails:
   * the caller sends the same text.
   */
  private async sendPolicyButtons(
    message: InboundMessage,
    body: string,
    reply: PolicyReply,
    style: CustomerStyle,
  ): Promise<boolean> {
    const buttons = reply.buttons;
    if (
      buttons === undefined ||
      this.whatsappSender.sendInteractive === undefined
    )
      return false;
    try {
      const sent = await this.whatsappSender.sendInteractive({
        to: message.senderId,
        body,
        interactive: {
          type: 'buttons',
          buttons: buttons.buttons.map((button) => ({
            id: button.id,
            title: applyCustomerStyle(button.title, style),
          })),
        },
      });
      const ids =
        sent.providerMessageIds.length > 0
          ? sent.providerMessageIds
          : [sent.providerMessageId];
      for (const id of ids) this.recentOutbound.remember(id);
      return true;
    } catch (error) {
      this.logger.warn(
        `policy buttons failed for ${maskConversationRef(message.senderId)}; sending the text only: ${describeError(error)}`,
      );
      return false;
    }
  }

  /**
   * S7: false without a wired service (harnesses); read errors propagate.
   * Follow-ups S4: also true while the session is ENDING (durable BOT, the
   * farewell not decided yet), from the same single local read.
   */
  private async isHumanMode(senderId: string): Promise<boolean> {
    if (this.handoffMode === undefined) return false;
    if (this.handoffMode.isSilenced !== undefined)
      return this.handoffMode.isSilenced(senderId);
    return this.handoffMode.isHumanMode(senderId);
  }

  /**
   * Rule 2 (total silence while HUMAN): one local mode read right before a
   * bot send to the customer, closing the gap since the gate (the turn, the
   * profile warm-up and the ingress all take time). `true` = HUMAN: the send
   * must be dropped. A read error propagates (fail closed, Meta redelivers).
   */
  private async mutedBeforeSend(
    message: InboundMessage,
    what: string,
  ): Promise<boolean> {
    if (!(await this.isHumanMode(message.senderId))) return false;
    this.logger.log(
      `handoff HUMAN mid-turn: drop ${what} for ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}`,
    );
    return true;
  }

  /**
   * `mutedBeforeSend` for a turn that may already have sent part of its
   * reply: with `partial` a failed mode read is a drop (`true`, logged),
   * never a throw; before any send it fails closed as always.
   */
  private async mutedAfterPartial(
    message: InboundMessage,
    what: string,
    partial: boolean,
  ): Promise<boolean> {
    if (!partial) return this.mutedBeforeSend(message, what);
    try {
      return await this.mutedBeforeSend(message, what);
    } catch (error) {
      this.logger.warn(
        `handoff mode unreadable after a partial send: drop the rest of the ${what} for ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}: ${describeError(error)}`,
      );
      return true;
    }
  }

  /** S1: customer inbounds only (never the ops phone). A store failure
   * propagates: the webhook fails and Meta redelivers, so a customer
   * message is never lost from the transcript. */
  private async recordInbound(
    message: InboundMessage,
    rawType: string | undefined,
  ): Promise<void> {
    if (this.transcript === undefined) return;
    if (this.humanHandoff.isOpsSender(message.senderId)) return;
    try {
      await this.transcript.recordInbound(message, rawType);
    } catch (error) {
      this.logger.error(
        `transcript record failed for ${fingerprintMessageId(message.messageId)}: ${describeError(error)}`,
      );
      throw error;
    }
  }

  /** WU13-B2 receipt ingress for one customer media message. ODD-4A: the
   * normalized optional caption is the only extra field forwarded.
   * filename/sha256 and every other payload field are dropped, and the raw
   * caption never reaches the LLM or any durable type. */
  private async admitReceipt(
    message: InboundMessage,
    media: InboundMedia,
  ): Promise<void> {
    const decision = await this.ingress.admit({
      webhookMessageId: message.messageId,
      providerMediaId: media.providerMediaId,
      senderId: message.senderId,
      declaredMimeType: media.declaredMimeType,
      caption: media.caption,
    });
    const guidance = ingressGuidance(decision);

    if (guidance !== undefined) {
      if (await this.mutedBeforeSend(message, 'receipt guidance')) {
        await this.markSeenSafely(message.messageId);
        return;
      }
      const { providerMessageId } = await this.whatsappSender.sendText({
        to: message.senderId,
        text: applyCustomerStyle(guidance, this.customerStyle(message)),
      });
      this.recentOutbound.remember(providerMessageId);
    }
    // S6: atomic outcomes already wrote the marker inside admission, but the
    // claim holds the row as PROCESSING there, so it is completed here.
    await this.markSeenSafely(message.messageId);
  }

  /**
   * S2: replays for a mirror-only customer message (sticker, video,
   * location): HUMAN → deferred staff messages, BOT → pending deliveries,
   * both fire-and-forget. There is no reply to fail closed on, so an
   * unreadable mode only skips the replays (a replay may send to the
   * customer, which must not happen while the mode is unknown) and never
   * rejects the message: it is already mirrored.
   */
  /** Never rejects: called fire-and-forget from the dispatch loop. */
  private async replayOnMediaInbound(message: InboundMessage): Promise<void> {
    let human: boolean;
    try {
      human = await this.isHumanMode(message.senderId);
    } catch (error) {
      this.logger.warn(
        `handoff mode unreadable: skip replays for ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}: ${describeError(error)}`,
      );
      return;
    }
    if (human) this.notifyHumanDeferred(message.senderId);
    else this.notifyHumanRequests(message.senderId);
  }

  /** S5: fire-and-forget; it never delays or breaks the reply. */
  private notifyHumanRequests(senderId: string): void {
    try {
      void this.humanRequestDelivery
        ?.onCustomerInbound(conversationRefFor(senderId))
        ?.catch((error: unknown) =>
          this.logger.warn(
            `pending deliveries replay failed: ${describeError(error)}`,
          ),
        );
    } catch (error) {
      this.logger.warn(
        `pending deliveries replay failed: ${describeError(error)}`,
      );
    }
  }

  /** B1: fire-and-forget, like `notifyHumanRequests`; only the deferred
   *  live staff messages are replayed (nothing is released, nothing said). */
  private notifyHumanDeferred(senderId: string): void {
    try {
      void this.humanRequestDelivery
        ?.onHumanCustomerInbound?.(conversationRefFor(senderId))
        ?.catch((error: unknown) =>
          this.logger.warn(
            `deferred staff messages replay failed: ${describeError(error)}`,
          ),
        );
    } catch (error) {
      this.logger.warn(
        `deferred staff messages replay failed: ${describeError(error)}`,
      );
    }
  }

  /**
   * S1: best effort; a profile failure never blocks the message.
   * T4b-fix-2 D2: a warm-up: the pet prepare is not waited for here (the
   * turn pays the single pet budget) and never changes a running turn.
   */
  private async prepareCustomer(senderId: string): Promise<void> {
    const agent = this
      .minimalCatalogAgent as Partial<MinimalCatalogAgentService>;
    if (typeof agent.prepareCustomer !== 'function') return;
    try {
      await agent.prepareCustomer(senderId, { warmUp: true });
    } catch (error) {
      this.logger.warn(
        `customer profile warm-up failed: ${describeError(error)}`,
      );
    }
  }

  /** Follow-ups S2: a customer's session style for a relay addressed to
   * them from another sender (the ops phone). Never throws; usted default. */
  private styleOf(customerId: string): CustomerStyle {
    const agent = this
      .minimalCatalogAgent as Partial<MinimalCatalogAgentService>;
    if (typeof agent.customerStyle !== 'function')
      return DEFAULT_CUSTOMER_STYLE;
    try {
      return agent.customerStyle(customerId);
    } catch {
      return DEFAULT_CUSTOMER_STYLE;
    }
  }

  /** S2: the sender's session style for a fixed media/handoff reply. Never
   * throws; without a readable style the copy stays in usted. */
  private customerStyle(message: InboundMessage): CustomerStyle {
    const agent = this
      .minimalCatalogAgent as Partial<MinimalCatalogAgentService>;
    if (typeof agent.customerStyle !== 'function') {
      return DEFAULT_CUSTOMER_STYLE;
    }
    try {
      return agent.customerStyle(message.senderId, message.text);
    } catch {
      return DEFAULT_CUSTOMER_STYLE;
    }
  }

  /** S5: never throws — any failure becomes `unavailable` so the customer
   * is asked for the product name instead of the webhook failing. */
  private async recognizeProductImage(
    media: InboundMedia,
  ): Promise<ProductImageRecognition> {
    if (this.productImage === undefined) {
      return { kind: 'unavailable', reason: 'error' };
    }
    try {
      return await this.productImage.recognize({
        providerMediaId: media.providerMediaId,
        declaredMimeType: media.declaredMimeType,
      });
    } catch (error) {
      this.logger.warn(
        `product image recognition failed: ${describeError(error)}`,
      );
      return { kind: 'unavailable', reason: 'error' };
    }
  }

  /** (5) One customer turn through the minimal SDK route. R3b3-c4c1b: a
   * REAL normalized customer inbound carries its receiving-phone metadata;
   * forward that inert identity only when it exists. Ops synthetic turns
   * never reach this method. */
  private async runCustomerTurn(
    message: InboundMessage,
    text: string,
    /** R1-001: the photo turn was admitted before its vision call. */
    llmAdmitted = false,
  ): Promise<void> {
    const minimal = await this.minimalCatalogAgent.tryHandle({
      senderId: message.senderId,
      text,
      ...(llmAdmitted ? { llmAdmitted: true as const } : {}),
      ...(message.interactiveReplyId === undefined
        ? {}
        : { interactiveReplyId: message.interactiveReplyId }),
      ...(message.profileName === undefined
        ? {}
        : { profileName: message.profileName }),
      ...(Number.isNaN(Date.parse(message.timestamp))
        ? {}
        : { inboundAt: new Date(message.timestamp).toISOString() }),
      ...(message.receivingPhoneNumberId === undefined
        ? {}
        : {
            inboundEvent: {
              receivingPhoneNumberId: message.receivingPhoneNumberId,
              senderId: message.senderId,
              messageId: message.messageId,
            },
          }),
    });
    await this.deliverCustomerDecision(message, minimal);
  }

  /**
   * R1-001: the cost-guard admission of a product photo before its vision
   * call. `admitted` = counted here (the agent skips its own admission);
   * `ungated` = nothing was admitted (no vision/agent capability), so the
   * agent turn keeps its own budget and per-number admission (review R3).
   */
  private async admitPhotoTurn(
    message: InboundMessage,
    media: InboundMedia,
  ): Promise<PhotoAdmission> {
    if (this.productImage === undefined) return { kind: 'ungated' };
    const agent = this
      .minimalCatalogAgent as Partial<MinimalCatalogAgentService>;
    if (typeof agent.admitPhotoTurn !== 'function') return { kind: 'ungated' };
    const refused = await agent.admitPhotoTurn({
      senderId: message.senderId,
      text: media.caption ?? '',
      ...(Number.isNaN(Date.parse(message.timestamp))
        ? {}
        : { inboundAt: new Date(message.timestamp).toISOString() }),
    });
    return refused === null
      ? { kind: 'admitted' }
      : { kind: 'refused', decision: refused };
  }

  /** (5) Sends one customer decision (media, text, buttons) or nothing. */
  private async deliverCustomerDecision(
    message: InboundMessage,
    minimal: MinimalCatalogAgentDecision,
  ): Promise<void> {
    // Cost protection S5/S6: a silent decision (a closing after a closing,
    // a limited number after its first notice) sends nothing; the inbound is
    // already recorded/mirrored (step 1b), so the message is just completed.
    if (minimal.silent === true) {
      this.logger.log(
        `silent turn ${fingerprintMessageId(message.messageId)} from ${maskConversationRef(message.senderId)}`,
      );
      await this.markSeenSafely(message.messageId);
      return;
    }
    // S7 (W2) / rule 2: the mode may switch to HUMAN during the turn, or
    // between the photo and the text; the mode is read right before EACH
    // send and the rest of the reply is dropped. A read error propagates
    // (fail closed, Meta redelivers), like the gate.
    // S3: the product photo goes first, then the explanation.
    // L13 b: once a photo went out the turn is partially delivered, so an
    // unreadable mode can no longer be a redelivery (the photo and the LLM
    // turn would repeat): it stops the turn and marks the message seen.
    let partial = false;
    for (const media of minimal.media ?? []) {
      if (await this.mutedAfterPartial(message, 'reply', partial)) {
        await this.markSeenSafely(message.messageId);
        return;
      }
      if (await this.sendReplyImage(message.senderId, media)) partial = true;
    }
    // Audit T25 (S33): texts that go out as their own messages before the
    // reply, in order; the mode is re-read before each, like the photos.
    for (const text of minimal.precedingReplies ?? []) {
      if (await this.mutedAfterPartial(message, 'reply', partial)) {
        await this.markSeenSafely(message.messageId);
        return;
      }
      const { providerMessageId } = await this.whatsappSender.sendText({
        to: message.senderId,
        text,
      });
      this.recentOutbound.remember(providerMessageId);
      partial = true;
    }
    if (await this.mutedAfterPartial(message, 'reply', partial)) {
      await this.markSeenSafely(message.messageId);
      return;
    }
    const providerMessageIds = await this.sendReplyText(
      message.senderId,
      minimal,
    );
    // WU-B: arm the RESTOCK pending ONLY after Meta accepted the
    // question, and BEFORE the observational remember/markSeen writes so
    // an observation failure can never undo the accepted send.
    // T19d: with the ids Meta accepted (the sale-cancel question binds to
    // them and later checks it is still the newest outbound).
    minimal.onSent?.(providerMessageIds);
    for (const id of providerMessageIds) this.recentOutbound.remember(id);
    // T2-fix J1: the text is the turn; it is marked seen (DONE) before the
    // optional pin, so a crash or a hung pin never redelivers (and repeats)
    // the text.
    await this.markSeenSafely(message.messageId);
    // T2 H3: the store pin goes after the text, best effort. The text is
    // already out, so the mode is re-read as after a partial send (a read
    // error drops the pin, never throws).
    const textAlreadySent = true;
    if (
      minimal.location !== undefined &&
      !(await this.mutedAfterPartial(
        message,
        'reply location',
        textAlreadySent,
      ))
    )
      await this.sendReplyLocation(message.senderId, minimal.location);
  }

  /** T2 H3: best effort. A failed or unsupported pin is only logged; the
   * text it follows was sent once and is never repeated. T2-fix J1: the
   * wait is bounded by `REPLY_LOCATION_TIMEOUT_MS` (a late answer is still
   * remembered as the bot's own outbound). T2-fix-2 K4: the Meta request
   * has the same timeout, so a hung pin ends; one accepted after the wait
   * logs its own «sent late» line. Never throws. */
  private async sendReplyLocation(
    to: string,
    location: CustomerReplyLocation,
  ): Promise<void> {
    const sendLocation = this.whatsappSender.sendLocation?.bind(
      this.whatsappSender,
    );
    if (sendLocation === undefined) return;
    let timedOut = false;
    const sent = Promise.resolve()
      .then(() => sendLocation({ to, ...location }))
      .then(
        ({ providerMessageId }) => {
          this.recentOutbound.remember(providerMessageId);
          if (timedOut)
            this.logger.warn(
              `reply location sent late (after the ${REPLY_LOCATION_TIMEOUT_MS} ms wait) for ${maskConversationRef(to)}; it may follow a later reply`,
            );
          return 'sent' as const;
        },
        (error: unknown) => {
          this.logger.warn(
            `reply location failed for ${maskConversationRef(to)}; the text was sent: ${describeError(error)}`,
          );
          return 'failed' as const;
        },
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        // Set here, not after the race: a send resolving in the microtask
        // window right after the timer still logs as late.
        timedOut = true;
        resolve('timeout');
      }, REPLY_LOCATION_TIMEOUT_MS);
      timer.unref?.();
    });
    const outcome = await Promise.race([sent, timeout]);
    clearTimeout(timer);
    if (outcome === 'timeout')
      this.logger.warn(
        `reply location timed out after ${REPLY_LOCATION_TIMEOUT_MS} ms for ${maskConversationRef(to)}; the text was sent`,
      );
  }

  /**
   * S4: the reply text, with its buttons/list when the sender supports them.
   * A missing or failed interactive send falls back to the same plain text
   * (it already says how to answer), so the reply is never lost; a reply
   * whose text alone cannot be answered (T4c-2a-fix J3: «¿Para quién es?»)
   * carries its own `textFallback`, sent instead.
   */
  private async sendReplyText(
    to: string,
    reply: CustomerReply,
  ): Promise<string[]> {
    const interactive = reply.interactive;
    if (
      interactive !== undefined &&
      this.whatsappSender.sendInteractive !== undefined
    ) {
      try {
        // The text fallback stays here: Meta never receives it.
        const { prompt, textFallback, ...controls } = interactive;
        void textFallback;
        const sent = await this.whatsappSender.sendInteractive({
          to,
          body: reply.reply,
          interactive: controls,
          ...(prompt === undefined ? {} : { shortBody: prompt }),
        });
        return sent.providerMessageIds.length > 0
          ? sent.providerMessageIds
          : [sent.providerMessageId];
      } catch (error) {
        this.logger.warn(
          `interactive reply failed for ${maskConversationRef(to)}; sending the text only: ${describeError(error)}`,
        );
      }
    }
    const { providerMessageId } = await this.whatsappSender.sendText({
      to,
      text: interactive?.textFallback ?? reply.reply,
    });
    return [providerMessageId];
  }

  /** S3: best effort. A failed or unsupported image never blocks the text
   * reply (e.g. Meta refuses a >5 MB or non-JPEG/PNG image). */
  private async sendReplyImage(
    to: string,
    media: CustomerReplyMedia,
  ): Promise<boolean> {
    if (this.whatsappSender.sendImage === undefined) return false;
    try {
      const { providerMessageId } = await this.whatsappSender.sendImage({
        to,
        link: media.url,
        ...(media.caption === undefined ? {} : { caption: media.caption }),
      });
      this.recentOutbound.remember(providerMessageId);
      return true;
    } catch (error) {
      this.logger.warn(
        `reply image failed for ${maskConversationRef(to)}; sending the text only: ${describeError(error)}`,
      );
      return false;
    }
  }

  /** The fixed reply of a path. Rule 2: the mode is read right before the
   *  send unless the caller just did (`recheck: false`). */
  private async replyAndMarkSeen(
    message: InboundMessage,
    text: string,
    recheck = true,
  ): Promise<void> {
    if (recheck && (await this.mutedBeforeSend(message, 'reply'))) {
      await this.markSeenSafely(message.messageId);
      return;
    }
    const { providerMessageId } = await this.whatsappSender.sendText({
      to: message.senderId,
      text,
    });
    this.recentOutbound.remember(providerMessageId);
    await this.markSeenSafely(message.messageId);
  }

  /** S6: a failed release only leaves the claim to expire (the redelivery
   * after the lease is processed); it never masks the processing error. */
  private async releaseSafely(
    messageId: string,
    claimToken: string,
  ): Promise<void> {
    try {
      await this.dedup.release(messageId, claimToken);
    } catch (error) {
      this.logger.warn(
        `release failed for ${fingerprintMessageId(messageId)}: ${describeError(error)}`,
      );
    }
  }

  /** A dedup-write failure must NOT turn a successful send into a failed
   * webhook delivery (that would force Meta to re-deliver and the customer
   * would get the reply twice). */
  private async markSeenSafely(messageId: string): Promise<void> {
    try {
      await this.dedup.markSeen(messageId);
    } catch (error) {
      this.logger.warn(
        `markSeen failed for ${fingerprintMessageId(messageId)}: ${describeError(error)}`,
      );
    }
  }
}

/** S5: customer reply for a photo the agent cannot search for. A receipt
 * with no order asks for the product first (D6: never the operator copy). */
function productImageFallbackReply(
  recognition: ProductImageRecognition,
): string {
  switch (recognition.kind) {
    case 'unavailable':
      return PRODUCT_IMAGE_UNAVAILABLE_REPLY;
    case 'receipt':
      return RECEIPT_IMAGE_WITHOUT_ORDER_REPLY;
    default:
      return PRODUCT_IMAGE_UNCLEAR_REPLY;
  }
}

// ── WU13-A2: normalizeInboundMessages media helper ───────────────────────
function normalizeMediaPayload(
  message: WebhookMessageDto,
  kind: 'image' | 'document',
): InboundMedia | null {
  const payload = kind === 'image' ? message.image : message.document;

  if (
    !payload ||
    typeof payload.id !== 'string' ||
    payload.id.length === 0 ||
    typeof payload.mime_type !== 'string' ||
    payload.mime_type.length === 0
  ) {
    return null;
  }

  // Drop if the declared type does not match the actual payload MIME category.
  // Guard against a structurally anomalous DTO where `type` claims 'document'
  // but the actual payload is an image (or vice versa).
  if (kind === 'image' && !payload.mime_type.startsWith('image/')) {
    return null;
  }
  if (kind === 'document' && !payload.mime_type.startsWith('application/pdf')) {
    return null;
  }

  return {
    kind,
    providerMediaId: payload.id,
    declaredMimeType: payload.mime_type,
    caption: payload.caption,
    filename: payload.filename,
    sha256: payload.sha256,
  };
}

export function normalizeInboundMessages(
  event: WebhookEventDto,
): InboundMessage[] {
  const entry = event.entry ?? [];

  return entry.flatMap((item) =>
    (item.changes ?? []).flatMap((change) => {
      const value = change.value;
      const fallbackSenderId = value?.contacts?.[0]?.wa_id;
      // S1: the contact profile name of each sender (non-blank strings only).
      const profileNameOf = (senderId: string): { profileName?: string } => {
        const name = value?.contacts?.find(
          (contact) => contact.wa_id === senderId,
        )?.profile?.name;
        return typeof name === 'string' && name.trim() !== ''
          ? { profileName: name }
          : {};
      };
      const receivingPhoneNumberId =
        typeof value?.metadata?.phone_number_id === 'string'
          ? value.metadata.phone_number_id
          : undefined;

      return (value?.messages ?? []).flatMap((message): InboundMessage[] => {
        if (
          message.type === 'text' &&
          typeof message.text?.body === 'string' &&
          typeof message.id === 'string' &&
          typeof message.timestamp === 'string'
        ) {
          const senderId = message.from ?? fallbackSenderId;
          if (typeof senderId !== 'string' || senderId.length === 0) {
            return [];
          }
          return [
            {
              senderId,
              text: message.text.body,
              messageId: message.id,
              timestamp: normalizeTimestamp(message.timestamp),
              receivingPhoneNumberId,
              ...profileNameOf(senderId),
            },
          ];
        }

        // ── S4: tapped reply button / list row, legacy template button ─
        if (
          (message.type === 'interactive' || message.type === 'button') &&
          typeof message.id === 'string' &&
          typeof message.timestamp === 'string'
        ) {
          const reply = normalizeInteractiveReply(message);
          const senderId = message.from ?? fallbackSenderId;
          if (
            reply === null ||
            typeof senderId !== 'string' ||
            senderId.length === 0
          ) {
            return [];
          }
          return [
            {
              senderId,
              text: reply.text,
              messageId: message.id,
              timestamp: normalizeTimestamp(message.timestamp),
              receivingPhoneNumberId,
              ...profileNameOf(senderId),
              ...(reply.id === undefined
                ? {}
                : { interactiveReplyId: reply.id }),
              ...(reply.title === undefined
                ? {}
                : { interactiveReplyTitle: reply.title }),
            },
          ];
        }

        // ── T2: audio / sticker / video / location (mirror only) ───
        if (
          (message.type === 'audio' ||
            message.type === 'sticker' ||
            message.type === 'video' ||
            message.type === 'location') &&
          typeof message.id === 'string' &&
          typeof message.timestamp === 'string'
        ) {
          const mirrorOnly = normalizeMirrorOnly(message, message.type);
          const senderId = message.from ?? fallbackSenderId;
          if (
            mirrorOnly === null ||
            typeof senderId !== 'string' ||
            senderId.length === 0
          ) {
            return [];
          }
          return [
            {
              senderId,
              text: '',
              messageId: message.id,
              timestamp: normalizeTimestamp(message.timestamp),
              receivingPhoneNumberId,
              ...profileNameOf(senderId),
              mirrorOnly,
            },
          ];
        }

        // ── WU13-A2: image / document media ──────────────────────
        if (
          (message.type === 'image' || message.type === 'document') &&
          typeof message.id === 'string' &&
          typeof message.timestamp === 'string'
        ) {
          // Drop structural anomaly: both image and document payloads present
          // (the declared type does not match the "present payload").
          if (message.image && message.document) {
            return [];
          }

          const media = normalizeMediaPayload(message, message.type);
          if (media === null) return [];

          const senderId = message.from ?? fallbackSenderId;
          if (typeof senderId !== 'string' || senderId.length === 0) {
            return [];
          }

          return [
            {
              senderId,
              text: media.caption ?? '',
              messageId: message.id,
              timestamp: normalizeTimestamp(message.timestamp),
              receivingPhoneNumberId,
              ...profileNameOf(senderId),
              media,
            },
          ];
        }

        return [];
      });
    }),
  );
}

/** S1: Meta's `message.type` per inbound wamid, for the transcript. */
function rawMessageTypes(event: WebhookEventDto): Map<string, string> {
  const types = new Map<string, string>();
  for (const item of event.entry ?? [])
    for (const change of item.changes ?? [])
      for (const message of change.value?.messages ?? [])
        if (typeof message.id === 'string' && typeof message.type === 'string')
          types.set(message.id, message.type);
  return types;
}

/**
 * S4: a tapped `button_reply`/`list_reply` becomes the text its id stands
 * for (see `interactiveReplyText`) plus the id; a legacy quick-reply
 * template `button` is just its text. `null` for anything unusable.
 */
function normalizeInteractiveReply(
  message: WebhookMessageDto,
): { text: string; id?: string; title?: string } | null {
  if (message.type === 'button') {
    const text = message.button?.text;
    return typeof text === 'string' && text.trim() !== ''
      ? { text, title: text }
      : null;
  }
  const interactive = message.interactive;
  const reply =
    interactive?.type === 'button_reply'
      ? interactive.button_reply
      : interactive?.type === 'list_reply'
        ? interactive.list_reply
        : undefined;
  const id = reply?.id;
  if (typeof id !== 'string' || id === '') return null;
  const text = interactiveReplyText(id, reply?.title);
  const title = reply?.title;
  return text.trim() === ''
    ? null
    : {
        text,
        id,
        ...(typeof title === 'string' && title.trim() !== '' ? { title } : {}),
      };
}

/**
 * T2: the mirror marker of an audio, sticker, video or location message.
 * Audio and sticker need the Meta media id and mime type (the media pipeline
 * downloads them); without them the message is dropped like a malformed
 * image. Video and location are markers only.
 */
function normalizeMirrorOnly(
  message: WebhookMessageDto,
  type: InboundMirrorOnly['type'],
): InboundMirrorOnly | null {
  if (type === 'video') return { type };
  if (type === 'location') {
    // natural-language T21 (S24a): the coordinates, only when both are
    // numbers in range (the DTO already checked they are numbers).
    const latitude = message.location?.latitude;
    const longitude = message.location?.longitude;
    return typeof latitude === 'number' &&
      typeof longitude === 'number' &&
      Number.isFinite(latitude) &&
      Number.isFinite(longitude) &&
      Math.abs(latitude) <= 90 &&
      Math.abs(longitude) <= 180
      ? { type, latitude, longitude }
      : { type };
  }
  const payload = type === 'audio' ? message.audio : message.sticker;
  if (
    !payload ||
    typeof payload.id !== 'string' ||
    payload.id.length === 0 ||
    typeof payload.mime_type !== 'string' ||
    payload.mime_type.length === 0
  ) {
    return null;
  }
  return {
    type,
    providerMediaId: payload.id,
    mimeType: payload.mime_type,
    ...(type === 'audio' && message.audio?.voice === true
      ? { voice: true }
      : {}),
  };
}

function normalizeTimestamp(timestamp: string): string {
  const seconds = Number(timestamp);

  if (!Number.isFinite(seconds)) {
    return timestamp;
  }

  return new Date(seconds * 1000).toISOString();
}

// WU13-B2: maps each closed ReceiptIngressDecision kind to customer-facing
// guidance text. Silent variants return undefined — no reply is sent and
// media never reaches AgentRunner. Customer text always goes to the agent:
// the receipt amount dialog (CONFIRMAR/CANCELAR) is gone (R6/S9).

/** S8: the formats the backend accepts (same text as the outbox template). */
const UNSUPPORTED_RECEIPT_FORMAT =
  'Envíenos su comprobante como imagen JPEG o PNG, o como PDF, de menos de 10 MB.';

function ingressGuidance(decision: ReceiptIngressDecision): string | undefined {
  switch (decision.kind) {
    case 'unsupported-media':
      return UNSUPPORTED_RECEIPT_FORMAT;
    case 'no-placed-sale':
      // D6: customer copy (PDF before any order), never an operator instruction.
      return 'Recibí su comprobante. Para registrarlo primero necesitamos confirmar su pedido. ¿Qué producto desea?';
    case 'sender-active':
      // R6: no amount dialog any more, so an active receipt is always still
      // being processed (downloaded, read and uploaded to the backend).
      return 'Estamos procesando su comprobante.';
    case 'reserved':
    case 'webhook-replayed':
    case 'provider-media-reused':
    case 'webhook-media-conflict':
      return undefined;
  }
}

// Re-export the AgentMessage type for any downstream consumers that
// import this module for convenience. (Pure type-only re-export.)
export type { AgentMessage };
