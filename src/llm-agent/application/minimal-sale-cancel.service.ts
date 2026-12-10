import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ChatbotApiClient,
  HumanRequestsClient,
} from '../../chatbot-api/domain/chatbot-api.client';
import type { CancelHumanRequestResult } from '../../chatbot-api/domain/dtos/human-requests.dto';
import {
  isCancelPendingApproval,
  maskedClabeLast4,
  maskedDestinationType,
  readRefundDeductions,
  readRefundSplit,
  readRefundPreviewSplit,
  type CancelSaleInput,
  type CancelSaleResponse,
  type OrderHistoryResponse,
  type RefundDestinationInput,
} from '../../chatbot-api/domain/dtos/sales.dto';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import {
  saleCancelIdempotencyKey,
  saleCancelWithdrawKey,
} from '../../chatbot-api/domain/sale-cancel-idempotency';
import type { ConversationTranscriptStore } from '../../conversation-transcript/domain/transcript.port';
import { parseMexicanWhatsAppPhone } from '../../sale-flow/domain/mexican-whatsapp-phone';
import { classifyConfirmationReply } from '../domain/confirmation-reply';
import {
  parseInteractiveReplyId,
  refundAccountButtons,
  refundDestinationButtons,
  saleCancelButtons,
  saleCancelPick,
  type CustomerReplyInteractive,
} from '../domain/customer-reply';
import { clabeLast4, readRefundAccount } from '../domain/refund-account';
import { hasCancellationInReview, isOpenOrder } from '../domain/customer-state';
import { referencedOrder } from '../domain/order-payment';
import {
  REFUND_ACCOUNT_ASK,
  REFUND_ACCOUNT_EXPIRED,
  REFUND_ACCOUNT_FIX,
  REFUND_ACCOUNT_WAIT,
  REFUND_CLABE_ASK,
  REFUND_CLABE_BAD_CHECK,
  REFUND_CLABE_BAD_LENGTH,
  REFUND_DESTINATION_PROMPT,
  REFUND_HOLDER_ASK,
  REFUND_STORE_CREDIT_UNAVAILABLE,
  refundAccountConfirm,
  refundAccountPrompt,
  refundDestinationQuestion,
  SALE_CANCEL_FAILED_REPLY,
  SALE_CANCEL_HISTORY_FAILED_REPLY,
  SALE_CANCEL_NOT_FOUND_REPLY,
  SALE_CANCEL_PICK_PROMPT,
  SALE_CANCEL_TEAM_FAILED_REPLY,
  SALE_CANCEL_TEAM_REPLY,
  SALE_CANCEL_WITHDRAW_FAILED_REPLY,
  saleAlreadyCanceledReply,
  saleCancelAlreadyApprovedReply,
  saleCancelAlreadyRejectedReply,
  saleCancelPendingReply,
  saleCancelWithdrawWhichReply,
  saleCancelWithdrawnReply,
  saleCancelAlreadyPendingReply,
  saleCancelBlockedLead,
  saleCancelKeptReply,
  saleCancelPickReply,
  saleCancelPrompt,
  saleCancelQuestion,
  saleCancelTeamSummary,
  saleCanceledReply,
  saleNotCancellableReply,
  teamReasonOf,
  type SaleCancelTeamReason,
} from '../domain/sale-cancel-copy';
import { saleFolioIn } from '../domain/sale-cancel-request';
import { money } from '../domain/whatsapp-format';
import type { LastOutboundRegistry } from '../../whatsapp/domain/last-outbound.registry';

export interface MinimalSaleCancelDeps {
  readonly api: Pick<ChatbotApiClient, 'getOrderHistory' | 'cancelSale'> &
    /** T19e: the requests cancel route (CUSTOMER_WITHDREW). Absent → a
     *  withdraw answers the failure copy. */
    Partial<Pick<HumanRequestsClient, 'cancelHumanRequest'>>;
  /** `CHATBOT_API_CASHIER_USER_ID` (the actor of the cancel). */
  readonly cashierUserId: string;
  /** A team request (askTeam) for an order the bot cannot cancel; `true`
   *  when it was created or queued. Absent → the failure copy. */
  readonly team?: (input: {
    senderId: string;
    question: string;
    summary: string;
  }) => Promise<boolean>;
  /**
   * T19d (S23, B2): the provider id (wamid) of the NEWEST message the bot
   * sent to this sender, from the record of every accepted send (the
   * conversation transcript: `newestOutboundId`); `null` when there is none.
   * Rejects when it cannot be read. Absent → a typed reply never answers the
   * question (fail closed; taps still work).
   */
  readonly lastOutboundId?: (senderId: string) => Promise<string | null>;
  /** Test seams. */
  readonly clock?: () => number;
  readonly newAttemptId?: () => string;
  /** T19g: the id of each masked read-back (its buttons carry it). */
  readonly newReadBackId?: () => string;
  /**
   * T19f: runs `fn` after `ms` (the refund account's wipe at its expiry);
   * returns a cancel. Default: an unref'd `setTimeout`.
   */
  readonly schedule?: (fn: () => void, ms: number) => () => void;
}

export type MinimalSaleCancelTurn =
  | {
      readonly kind: 'reply';
      readonly reply: string;
      readonly interactive?: CustomerReplyInteractive;
      /** The sale is cancelled now: the caller cleans the local state that
       *  referenced it (placed sale, payment offer). */
      readonly canceledSaleId?: string;
      /** T19d: a question (confirm or pick) was asked; the sender calls it
       *  with the provider ids Meta accepted for it. Until then (and without
       *  ids) a typed reply cannot answer it. */
      readonly onSent?: (providerMessageIds?: readonly string[]) => void;
      /** T19f: customer-typed values (the holder's name) the caller puts
       *  into `reply` AFTER styling it (never restyled): slot → value. */
      readonly slots?: Readonly<Record<string, string>>;
    }
  /** A tapped button that no longer answers anything. */
  | { readonly kind: 'stale' };

/** How long the question (or the pick) waits for its answer. */
export const SALE_CANCEL_PENDING_TTL_MS = 5 * 60 * 1000;
/**
 * T19f: how long the refund-account step (and the CLABE it holds, in this
 * process's memory only) lives after the bot's last message about it. The
 * customer may need a few minutes to find the CLABE.
 */
export const SALE_CANCEL_REFUND_TTL_MS = 10 * 60 * 1000;
/** T19f: where the holder's name goes in a reply (filled after styling). */
export const HOLDER_SLOT = '\u0000HOLDER\u0000';
const PICK_MAX = 10;
const REASON = 'CUSTOMER_REQUEST' as const;
/** The team request's question when the customer's words are a bare tap. */
const CANCEL_ASK = 'Quiero cancelar mi pedido';

type Pending =
  | {
      readonly kind: 'confirm';
      readonly saleId: string;
      readonly folio: string | null;
      readonly attempt: string;
      /** T19i: what was paid in money (the destination question's $X). */
      readonly refundCents: number | null;
      /** T19j (W4): part of the sale was paid with store credit. */
      readonly creditPaid?: boolean;
      readonly expiresAt: number;
      /** T19d: the ids Meta accepted for the question (set by `onSent`). */
      readonly sentIds?: readonly string[];
    }
  /**
   * T19i (owner L40-L41): «¿Cómo prefiere su reembolso de $X?» after 422
   * REFUND_DESTINATION_REQUIRED: [Transferencia] (the T19f account step)
   * or [Saldo a favor] (the same attempt POSTs STORE_CREDIT).
   */
  | {
      readonly kind: 'destination';
      readonly saleId: string;
      readonly folio: string | null;
      readonly attempt: string;
      readonly refundCents: number | null;
      /** T19j (W4): part of the sale was paid with store credit. */
      readonly creditPaid?: boolean;
      readonly expiresAt: number;
      readonly sentIds?: readonly string[];
    }
  | {
      readonly kind: 'pick';
      readonly orders: readonly OrderHistoryResponse[];
      readonly reply: string;
      readonly expiresAt: number;
      readonly sentIds?: readonly string[];
    }
  /**
   * T19f: the refund account of a paid cancel the backend refused without
   * one (422 REFUND_DESTINATION_REQUIRED). `ask`: waiting for the CLABE and
   * the holder (either may already be here); `confirm`: both read back
   * masked, waiting for [Sí, es correcta]. The CLABE lives ONLY here (this
   * process's memory), never logged, wiped at `expiresAt` by a timer and
   * whenever the step ends (POST, dismiss, another flow).
   */
  | {
      readonly kind: 'refund';
      readonly stage: 'ask' | 'confirm';
      readonly saleId: string;
      readonly folio: string | null;
      readonly attempt: string;
      readonly clabe: string | null;
      readonly holderName: string | null;
      /**
       * T19g: the id of the read-back shown for THIS account (`confirm`
       * only): its [Sí, es correcta] carries it, so a tap on an older
       * read-back never confirms a newer account.
       */
      readonly readBack: string | null;
      /** T19g: which step this is (the wipe timer deletes only its own;
       *  `onSent` replaces the object, so identity cannot be used). */
      readonly step: number;
      /** T19j (W4): part of the sale was paid with store credit. */
      readonly creditPaid?: boolean;
      readonly expiresAt: number;
      readonly sentIds?: readonly string[];
    };

type CancelTarget = {
  readonly saleId: string;
  readonly attempt: string;
  readonly folio: string | null;
  /** T19i: what was paid in money; `null`/absent when unknown. */
  readonly refundCents?: number | null;
  /** T19j (W4): part of the sale was paid with store credit (absent: no
   *  or unknown). */
  readonly creditPaid?: boolean;
};

/** T19i: «saldo a favor», «como saldo», «para mi próxima compra». */
const CHOOSE_CREDIT =
  /\b(?:saldo|a favor|credito|monedero|proxima compra|siguiente compra)\b/;
/** T19i: «ya no lo cancele», «no quiero cancelar» at the destination
 *  question keep the order («cancela» alone is not a no here). */
const KEEP_ORDER =
  /\b(?:no\s+(?:lo\s+|me\s+lo\s+)?cancel\w*|no\s+quiero\s+cancelar\w*)\b/;
/** T19i: «transferencia», «a mi cuenta», «depósito», «CLABE». */
const CHOOSE_BANK =
  /\b(?:transfer\w*|cuenta|clabe|deposit\w*|banco|spei|reembolso en dinero|en efectivo)\b/;

/** «déjeme buscarla», «un momento», «ahorita se la mando». */
const ACCOUNT_WAIT =
  /\b(?:esp[e]r(?:e|a|ame|eme)|un\s+(?:momento|segundo)|ahorita|d[e]j(?:e|a)me\s+(?:buscar\w*|ver\w*|checar\w*|revisar\w*)|la\s+busco|(?:ya|ahora|ahorita)\s+(?:se\s+|te\s+)?la\s+(?:mando|paso|envio))\b/;
/** «no tengo clabe», «no tengo cuenta (de banco)». */
const NO_ACCOUNT = /\bno\s+tengo\s+(?:clabe|cuenta|tarjeta)\b/;

/** «cancela», «cancélalo», «sí, cancélalo»: a yes to the question (never a
 *  question itself: «¿cancelar?» is not a yes — T19c). */
const BARE_CANCEL =
  /^(?:si\s+)?(?:cancel(?:a|ar|alo|ala|enlo|elo)|anul(?:a|alo|enlo))(?:\s+(?:por favor|porfa))?$/;
const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

type Phone = { phoneCountryCode: string; phone: string };

/**
 * natural-language T19b (S23, owner decision 2026-12-10): the customer
 * cancels a PLACED order (A-…) from WhatsApp, always with confirmation.
 * Deterministic: the only I/O is the order history and the v2 cancel
 * (`CHATBOT_API_CANCEL_V2`; the caller offers this only with the flag on).
 *
 *  - `requestCancel` resolves the order (named folio, a reference to the
 *    orders the bot just named — T17 `referencedOrder` —, or the only open
 *    order; several → which), then: an open cancel request → «ya está en
 *    revisión»; `cancellable: false` (shipped, delivered, shipment active,
 *    not confirmed) → the explanation + a team request; already cancelled →
 *    says so; otherwise the ONE question «¿Cancelo su pedido *A-…* ($X)?»
 *    (+ «Le reembolsamos $Y.» when paid) with [Sí, cancelar] [No]. It NEVER
 *    cancels.
 *  - `handle` answers that question: a tapped [Sí, cancelar] (self
 *    contained: sale + attempt, so it works after a restart and a
 *    redelivered tap replays) or a typed yes while it is live POSTs the
 *    cancel; «No» keeps it; anything else spends it.
 *  - The X-Idempotency-Key is per ATTEMPT (one per question asked): a new
 *    question after a rejected request never replays the old 202.
 *
 * The question is process-local with a 5-minute expiry (no gate kind, no
 * migration), like the backorder cancel question.
 */
export class MinimalSaleCancelService {
  private readonly logger = new Logger(MinimalSaleCancelService.name);
  private readonly clock: () => number;
  private readonly newAttemptId: () => string;
  private readonly newReadBackId: () => string;
  /** T19g: the last refund step number handed out. */
  private refundSteps = 0;
  private readonly pending = new Map<string, Pending>();
  /** T19f: the wipe timer of each sender's refund step. */
  private readonly wipes = new Map<string, () => void>();
  private readonly schedule: (fn: () => void, ms: number) => () => void;

  constructor(private readonly deps: MinimalSaleCancelDeps) {
    this.clock = deps.clock ?? (() => Date.now());
    this.newAttemptId =
      deps.newAttemptId ?? (() => randomUUID().replace(/-/g, '').slice(0, 16));
    this.newReadBackId =
      deps.newReadBackId ?? (() => randomUUID().replace(/-/g, '').slice(0, 8));
    this.schedule =
      deps.schedule ??
      ((fn, ms) => {
        const timer = setTimeout(fn, ms);
        timer.unref?.();
        return () => clearTimeout(timer);
      });
  }

  hasPendingQuestion(senderId: string): boolean {
    return this.livePending(senderId) !== null;
  }

  /** T19f: the refund-account step is open (its replies are ours first).
   *  T19i: also the destination question (a CLABE may answer it). */
  hasRefundStep(senderId: string): boolean {
    const kind = this.livePending(senderId)?.kind;
    return kind === 'refund' || kind === 'destination';
  }

  /** Forget the question (another flow asked something newer). */
  dismiss(senderId: string): void {
    this.drop(senderId);
  }

  /**
   * A tap of this flow's buttons, or the reply to its live question.
   * `null`: not ours (the question, if any, is spent).
   */
  async handle(input: {
    senderId: string;
    text: string;
    interactiveReplyId?: string;
  }): Promise<MinimalSaleCancelTurn | null> {
    const { senderId } = input;
    const phone = parseMexicanWhatsAppPhone(senderId);
    if (phone === null) return null;
    const pending = this.livePending(senderId);
    if (input.interactiveReplyId !== undefined) {
      const intent = parseInteractiveReplyId(input.interactiveReplyId);
      // Another button is another message: it spends the question.
      this.drop(senderId);
      if (intent?.kind !== 'sale_cancel') return null;
      if (intent.action === 'dest_bank' || intent.action === 'dest_credit')
        return this.answerDestinationTap(senderId, phone, pending, {
          credit: intent.action === 'dest_credit',
          saleId: intent.reference,
          attempt: intent.attempt ?? '',
        });
      if (intent.action === 'account_ok' || intent.action === 'account_fix')
        return this.answerAccountTap(senderId, phone, pending, {
          action: intent.action,
          saleId: intent.reference,
          attempt: intent.attempt ?? '',
          readBack: intent.readBack ?? null,
        });
      if (intent.action === 'no')
        return this.reply(
          saleCancelKeptReply(
            pending?.kind === 'confirm' && pending.saleId === intent.reference
              ? pending.folio
              : null,
          ),
        );
      if (intent.action === 'pick') {
        const history = await this.history(phone);
        if (history === null)
          return this.reply(SALE_CANCEL_HISTORY_FAILED_REPLY);
        const chosen = history.find((o) => o.saleId === intent.reference);
        return chosen === undefined
          ? { kind: 'stale' }
          : this.decide(senderId, input.text, chosen);
      }
      if (pending?.kind === 'confirm' && pending.saleId === intent.reference)
        return this.cancel(senderId, phone, {
          saleId: intent.reference,
          attempt: intent.attempt ?? '',
          folio: pending.folio,
          refundCents: pending.refundCents,
          ...creditPaidPart(pending),
        });
      // T19c: a yes with no open question for it (restart, an old message):
      // the order may have changed since; re-read it so a sale that is no
      // longer cancellable gets the explanation, not the POST. Gone from the
      // history (already cancelled) or unreadable → the POST (it replays).
      const current = (await this.history(phone))?.find(
        (o) => o.saleId === intent.reference,
      );
      if (current !== undefined) {
        const explained = this.explain(senderId, CANCEL_ASK, current);
        if (explained !== null) return explained;
      }
      return this.cancel(senderId, phone, {
        saleId: intent.reference,
        attempt: intent.attempt ?? '',
        folio: current?.folio ?? null,
        refundCents: current === undefined ? null : moneyPaidCents(current),
        ...(current === undefined ? {} : creditPaidOf(current)),
      });
    }
    if (pending === null) return null;
    // T19f: the refund account (CLABE + holder), read without the model.
    if (pending.kind === 'refund')
      return this.answerAccount(senderId, phone, pending, input.text);
    // T19i: the destination question, typed (T19d last-outbound rule).
    if (pending.kind === 'destination')
      return this.answerDestination(senderId, phone, pending, input.text);
    // Spent before any await, so a double yes cancels once.
    this.pending.delete(senderId);
    // T19d (B2): a typed reply answers the question only while it is still
    // the last message the bot sent; a feed notice, an assistant notice or a
    // dispatcher reply after it asked something else. Unknown → not ours.
    if (!(await this.stillLastOutbound(senderId, pending))) return null;
    if (pending.kind === 'confirm') {
      const verdict =
        !/[?¿]/.test(input.text) && BARE_CANCEL.test(fold(input.text))
          ? 'accept'
          : classifyConfirmationReply(input.text);
      if (verdict === 'accept') return this.cancel(senderId, phone, pending);
      if (verdict === 'decline')
        return this.reply(saleCancelKeptReply(pending.folio));
      return null;
    }
    const folio = saleFolioIn(input.text);
    const chosen =
      (folio === null
        ? null
        : pending.orders.find((o) => o.folio?.toUpperCase() === folio)) ??
      referencedOrder(input.text, pending.orders, [pending.reply]);
    return chosen === null || chosen === undefined
      ? null
      : this.decide(senderId, input.text, chosen);
  }

  /**
   * The customer asked to cancel (deterministic route or cancelMyOrder).
   * `'none'`: no order to talk about (nothing open, nothing named, or an
   * unusable sender) — nothing was asked. Never cancels.
   */
  async requestCancel(input: {
    senderId: string;
    text: string;
    /** A folio the customer wrote (the caller checked it was said). */
    folio: string | null;
    /** The bot's last messages, newest first («el otro», «el primero»). */
    botTexts: readonly string[];
  }): Promise<MinimalSaleCancelTurn | 'none'> {
    const { senderId } = input;
    const phone = parseMexicanWhatsAppPhone(senderId);
    if (phone === null) return 'none';
    // A new request replaces any older question.
    this.drop(senderId);
    const history = await this.history(phone);
    if (history === null) return this.reply(SALE_CANCEL_HISTORY_FAILED_REPLY);
    const named = input.folio ?? saleFolioIn(input.text);
    if (named !== null) {
      const hit = history.find((o) => o.folio?.toUpperCase() === named);
      if (hit !== undefined) return this.decide(senderId, input.text, hit);
      // T19c: a folio that is not theirs (a typo, a request folio) is never
      // read as «the only open order».
      return this.reply(SALE_CANCEL_NOT_FOUND_REPLY);
    }
    const open = history.filter(isOpenOrder);
    const referenced = referencedOrder(input.text, history, input.botTexts);
    if (referenced !== null)
      return this.decide(senderId, input.text, referenced);
    if (open.length === 0) return 'none';
    if (open.length === 1) return this.decide(senderId, input.text, open[0]);
    return this.askWhich(senderId, open.slice(0, PICK_MAX));
  }

  /**
   * natural-language T19e (S23; contract §6.3): «ya no quiero cancelarlo»
   * while a cancel request of the customer is in review → the requests
   * cancel route with `CUSTOMER_WITHDREW` (one key per request, so a
   * redelivered message replays). `'none'`: nothing in review (or an
   * unusable sender) — the turn routes on. Spends any open cancel question.
   */
  async withdraw(input: {
    senderId: string;
    text: string;
    /** A sale folio the customer wrote, or `null`. */
    folio: string | null;
    /** The customer's message id (the route's `triggerWaMessageId`). */
    triggerWaMessageId: string;
  }): Promise<MinimalSaleCancelTurn | 'none'> {
    const { senderId } = input;
    const phone = parseMexicanWhatsAppPhone(senderId);
    if (phone === null) return 'none';
    const history = await this.history(phone);
    if (history === null) return 'none';
    const inReview = history.filter(hasCancellationInReview);
    if (inReview.length === 0) return 'none';
    this.drop(senderId);
    const named = input.folio ?? saleFolioIn(input.text);
    const chosen =
      named !== null
        ? inReview.find((o) => o.folio?.toUpperCase() === named)
        : inReview.length === 1
          ? inReview[0]
          : undefined;
    if (chosen === undefined)
      return named !== null
        ? this.reply(SALE_CANCEL_NOT_FOUND_REPLY)
        : this.reply(
            saleCancelWithdrawWhichReply(
              inReview.map((o) => o.folio ?? 'Pedido sin folio'),
            ),
          );
    const requestId = chosen.pendingCancellation?.requestId;
    const cancelRequest = this.deps.api.cancelHumanRequest;
    if (requestId === undefined || cancelRequest === undefined) {
      this.logger.warn(
        `sale cancel withdraw: ${requestId === undefined ? 'no request id' : 'no route wired'}`,
      );
      return this.reply(SALE_CANCEL_WITHDRAW_FAILED_REPLY);
    }
    let result: CancelHumanRequestResult;
    try {
      result = await cancelRequest.call(
        this.deps.api,
        requestId,
        {
          reason: 'CUSTOMER_WITHDREW',
          triggerWaMessageId: input.triggerWaMessageId,
        },
        saleCancelWithdrawKey({ requestId, senderId }),
      );
    } catch (error) {
      this.logFailure('withdraw', error);
      return this.reply(SALE_CANCEL_WITHDRAW_FAILED_REPLY);
    }
    this.logger.log(`sale cancel withdraw: ${result.kind}`);
    switch (result.kind) {
      case 'ok':
        return this.reply(saleCancelWithdrawnReply(chosen.folio));
      case 'ALREADY_RESOLVED':
        return this.reply(
          resolutionAction(result.resolution) === 'APPROVE_CANCELLATION'
            ? saleCancelAlreadyApprovedReply(chosen.folio)
            : saleCancelAlreadyRejectedReply(chosen.folio),
        );
      case 'REQUEST_CLOSED': {
        // Closed already (withdrawn before, or the sale was cancelled by
        // the team): the history says which.
        const now = (await this.history(phone))?.find(
          (o) => o.saleId === chosen.saleId,
        );
        if (now === undefined)
          return this.reply(saleAlreadyCanceledReply(chosen.folio));
        return hasCancellationInReview(now)
          ? this.reply(SALE_CANCEL_WITHDRAW_FAILED_REPLY)
          : this.reply(saleCancelWithdrawnReply(chosen.folio));
      }
      default:
        return this.reply(SALE_CANCEL_WITHDRAW_FAILED_REPLY);
    }
  }

  // ------------------------------------------------------------ internals

  private reply(
    reply: string,
    interactive?: CustomerReplyInteractive,
  ): MinimalSaleCancelTurn {
    return {
      kind: 'reply',
      reply,
      ...(interactive === undefined ? {} : { interactive }),
    };
  }

  /** Forget the sender's question; a refund step's CLABE goes with it. */
  private drop(senderId: string): void {
    this.pending.delete(senderId);
    this.wipes.get(senderId)?.();
    this.wipes.delete(senderId);
  }

  /** T19f: open (or refresh) the refund step; its wipe timer restarts.
   *  T19g: `readBack` is kept only in the `confirm` stage. */
  private setRefund(
    senderId: string,
    step: Omit<
      Extract<Pending, { kind: 'refund' }>,
      'kind' | 'expiresAt' | 'step' | 'sentIds' | 'readBack'
    > & { readonly readBack?: string | null },
  ): Extract<Pending, { kind: 'refund' }> {
    this.drop(senderId);
    this.refundSteps += 1;
    const pending: Extract<Pending, { kind: 'refund' }> = {
      kind: 'refund',
      stage: step.stage,
      saleId: step.saleId,
      folio: step.folio,
      attempt: step.attempt,
      clabe: step.clabe,
      holderName: step.holderName,
      readBack: step.stage === 'confirm' ? (step.readBack ?? null) : null,
      step: this.refundSteps,
      ...creditPaidPart(step),
      expiresAt: this.clock() + SALE_CANCEL_REFUND_TTL_MS,
    };
    this.pending.set(senderId, pending);
    let done = false;
    const cancel = this.schedule(() => {
      if (done) return;
      done = true;
      // T19g (verify of 081f49d6): `onSent` replaces the entry with a copy
      // that carries the sent ids, so the step is matched by its number,
      // never by object identity (that check never wiped in production).
      const current = this.pending.get(senderId);
      if (current?.kind === 'refund' && current.step === pending.step)
        this.pending.delete(senderId);
      if (this.wipes.get(senderId) === cancelWipe) this.wipes.delete(senderId);
    }, SALE_CANCEL_REFUND_TTL_MS);
    const cancelWipe = (): void => {
      done = true;
      cancel();
    };
    this.wipes.set(senderId, cancelWipe);
    return pending;
  }

  /**
   * T19f: ask for the refund account (CLABE + holder); `lead` is the account
   * question or its variant (fix, expired, invalid CLABE, T19i: store
   * credit not available). T19i: after [Transferencia].
   */
  private askAccount(
    senderId: string,
    target: CancelTarget,
    lead: string = REFUND_ACCOUNT_ASK,
  ): MinimalSaleCancelTurn {
    const asked = this.setRefund(senderId, {
      stage: 'ask',
      saleId: target.saleId,
      folio: target.folio,
      attempt: target.attempt,
      clabe: null,
      holderName: null,
      ...creditPaidPart(target),
    });
    return { kind: 'reply', reply: lead, onSent: this.armFor(senderId, asked) };
  }

  /**
   * T19i: «¿Cómo prefiere su reembolso de $X?» [Transferencia] [Saldo a
   * favor] for `target` (same attempt: its key was released by the 422).
   */
  private askDestination(
    senderId: string,
    target: CancelTarget,
  ): MinimalSaleCancelTurn {
    this.drop(senderId);
    const asked: Pending = {
      kind: 'destination',
      saleId: target.saleId,
      folio: target.folio,
      attempt: target.attempt,
      refundCents: target.refundCents ?? null,
      ...creditPaidPart(target),
      expiresAt: this.clock() + SALE_CANCEL_REFUND_TTL_MS,
    };
    this.pending.set(senderId, asked);
    return {
      kind: 'reply',
      reply: refundDestinationQuestion(asked.refundCents),
      interactive: refundDestinationButtons(
        target.saleId,
        target.attempt,
        REFUND_DESTINATION_PROMPT,
      ),
      onSent: this.armFor(senderId, asked),
    };
  }

  /** T19i: a typed answer to the destination question. */
  private async answerDestination(
    senderId: string,
    phone: Phone,
    pending: Extract<Pending, { kind: 'destination' }>,
    text: string,
  ): Promise<MinimalSaleCancelTurn | null> {
    // Spent before any await (a double answer posts once).
    this.drop(senderId);
    if (!(await this.stillLastOutbound(senderId, pending))) return null;
    const folded = fold(text);
    const read = readRefundAccount(text);
    const credit = CHOOSE_CREDIT.test(folded);
    const bank = CHOOSE_BANK.test(folded) || read.clabe !== null;
    if (credit && !bank) {
      this.logger.log('sale cancel refund: store credit chosen');
      return this.cancel(senderId, phone, pending, { type: 'STORE_CREDIT' });
    }
    if (bank && !credit) {
      this.logger.log('sale cancel refund: bank transfer chosen');
      if (read.clabe === null && read.holderName === null)
        return this.askAccount(senderId, pending);
      // The account came with the choice: read it as the account step.
      const step = this.setRefund(senderId, {
        stage: 'ask',
        saleId: pending.saleId,
        folio: pending.folio,
        attempt: pending.attempt,
        clabe: null,
        holderName: null,
        ...creditPaidPart(pending),
      });
      return this.answerAccount(senderId, phone, step, text);
    }
    if (
      !credit &&
      (KEEP_ORDER.test(folded) ||
        (!/cancel/.test(folded) &&
          classifyConfirmationReply(text) === 'decline'))
    ) {
      this.logger.log('sale cancel refund: customer kept the order');
      return this.reply(saleCancelKeptReply(pending.folio));
    }
    this.logger.log('sale cancel refund: destination not chosen, step spent');
    return null;
  }

  /** T19i: [Transferencia] / [Saldo a favor] under the destination question. */
  private async answerDestinationTap(
    senderId: string,
    phone: Phone,
    pending: Pending | null,
    tap: { credit: boolean; saleId: string; attempt: string },
  ): Promise<MinimalSaleCancelTurn> {
    let target: CancelTarget =
      pending?.kind === 'destination' &&
      pending.saleId === tap.saleId &&
      pending.attempt === tap.attempt
        ? pending
        : { saleId: tap.saleId, attempt: tap.attempt, folio: null };
    if (target !== pending) {
      // No live question (restart, expiry, another flow): the order may
      // have changed since; re-read it (as a stale [Sí, cancelar]).
      const history = await this.history(phone);
      const current = history?.find((o) => o.saleId === tap.saleId);
      if (history !== null && current === undefined)
        return this.reply(saleAlreadyCanceledReply(null));
      if (current !== undefined) {
        const explained = this.explain(senderId, CANCEL_ASK, current);
        if (explained !== null) return explained;
        target = {
          ...target,
          folio: current.folio,
          refundCents: moneyPaidCents(current),
          ...creditPaidOf(current),
        };
      }
    }
    if (!tap.credit) {
      this.logger.log('sale cancel refund: bank transfer chosen');
      return this.askAccount(senderId, target);
    }
    this.logger.log('sale cancel refund: store credit chosen');
    return this.cancel(senderId, phone, target, { type: 'STORE_CREDIT' });
  }

  /** T19f: a typed message while the refund step is open. */
  private async answerAccount(
    senderId: string,
    phone: Phone,
    pending: Extract<Pending, { kind: 'refund' }>,
    text: string,
  ): Promise<MinimalSaleCancelTurn | null> {
    const read = readRefundAccount(text);
    const folded = fold(text);
    if (read.clabe === null && read.holderName === null) {
      if (pending.stage === 'confirm') {
        const verdict = classifyConfirmationReply(text);
        if (verdict === 'decline') {
          this.logger.log('sale cancel refund: account rejected, asked again');
          return this.askAccount(senderId, pending, REFUND_ACCOUNT_FIX);
        }
        this.drop(senderId);
        if (verdict !== 'accept') return null;
        // T19d (B2): a typed yes only while the read-back is the last
        // message sent; anything after it asked something else.
        if (!(await this.stillLastOutbound(senderId, pending))) return null;
        return this.cancel(senderId, phone, pending, {
          type: 'BANK_TRANSFER',
          clabe: pending.clabe!,
          holderName: pending.holderName!,
        });
      }
      if (NO_ACCOUNT.test(folded)) {
        this.drop(senderId);
        return this.toTeam(
          senderId,
          CANCEL_ASK,
          pending.folio,
          'REFUND_REVIEW',
        );
      }
      const verdict = /cancel/.test(folded)
        ? null
        : classifyConfirmationReply(text);
      if (verdict === 'decline') {
        this.drop(senderId);
        this.logger.log('sale cancel refund: customer kept the order');
        return this.reply(saleCancelKeptReply(pending.folio));
      }
      if (verdict === 'accept' || ACCOUNT_WAIT.test(folded)) {
        const waiting = this.setRefund(senderId, { ...pending, stage: 'ask' });
        return {
          kind: 'reply',
          reply: REFUND_ACCOUNT_WAIT,
          onSent: this.armFor(senderId, waiting),
        };
      }
      this.drop(senderId);
      this.logger.log('sale cancel refund: unrelated message, step spent');
      return null;
    }
    const holderName = read.holderName ?? pending.holderName;
    if (read.clabe !== null && read.clabe.kind !== 'valid') {
      this.logger.log(`sale cancel refund: clabe ${read.clabe.kind}`);
      const again = this.setRefund(senderId, {
        ...pending,
        stage: 'ask',
        clabe: null,
        holderName,
      });
      return {
        kind: 'reply',
        reply:
          read.clabe.kind === 'bad_length'
            ? REFUND_CLABE_BAD_LENGTH
            : REFUND_CLABE_BAD_CHECK,
        onSent: this.armFor(senderId, again),
      };
    }
    const clabe = read.clabe?.digits ?? pending.clabe;
    const complete = clabe !== null && holderName !== null;
    const next = this.setRefund(senderId, {
      ...pending,
      stage: complete ? 'confirm' : 'ask',
      clabe,
      holderName,
      // T19g: every read-back of an account gets its own id.
      readBack: complete ? this.newReadBackId() : null,
    });
    if (!complete)
      return {
        kind: 'reply',
        reply: clabe === null ? REFUND_CLABE_ASK : REFUND_HOLDER_ASK,
        onSent: this.armFor(senderId, next),
      };
    this.logger.log('sale cancel refund: account read back (masked)');
    return this.readBackTurn(senderId, next);
  }

  /** T19f: the masked read-back of `step` (confirm stage) with its buttons
   *  (T19g: bound to its own read-back id). */
  private readBackTurn(
    senderId: string,
    step: Extract<Pending, { kind: 'refund' }>,
  ): MinimalSaleCancelTurn {
    const last4 = clabeLast4(step.clabe!);
    return {
      kind: 'reply',
      reply: refundAccountConfirm(last4, HOLDER_SLOT),
      interactive: refundAccountButtons(
        step.saleId,
        step.attempt,
        refundAccountPrompt(last4),
        step.readBack ?? '',
      ),
      onSent: this.armFor(senderId, step),
      slots: { [HOLDER_SLOT]: step.holderName! },
    };
  }

  /** T19f: [Sí, es correcta] / [Corregir] under the read-back. */
  private async answerAccountTap(
    senderId: string,
    phone: Phone,
    pending: Pending | null,
    tap: {
      action: 'account_ok' | 'account_fix';
      saleId: string;
      attempt: string;
      /** T19g: the read-back the tapped buttons were under (`null`: a T19f
       *  id without one, which matches no read-back). */
      readBack: string | null;
    },
  ): Promise<MinimalSaleCancelTurn> {
    const live =
      pending?.kind === 'refund' &&
      pending.saleId === tap.saleId &&
      pending.attempt === tap.attempt
        ? pending
        : null;
    let target: CancelTarget = {
      saleId: tap.saleId,
      attempt: tap.attempt,
      folio: live?.folio ?? null,
      ...(live === null ? {} : creditPaidPart(live)),
    };
    if (tap.action === 'account_fix')
      return this.askAccount(senderId, target, REFUND_ACCOUNT_FIX);
    if (
      live !== null &&
      live.stage === 'confirm' &&
      live.clabe !== null &&
      live.holderName !== null
    ) {
      if (tap.readBack !== null && tap.readBack === live.readBack)
        return this.cancel(senderId, phone, live, {
          type: 'BANK_TRANSFER',
          clabe: live.clabe,
          holderName: live.holderName,
        });
      // T19g: a tap under an OLDER read-back (before [Corregir]) never
      // confirms the account read back since: show the current one again.
      this.logger.log('sale cancel refund: old read-back tapped, shown again');
      return this.readBackTurn(senderId, this.setRefund(senderId, live));
    }
    if (live !== null) {
      // T19g: an old read-back tapped while the corrected account is still
      // being asked: ask for what is missing (nothing is sent).
      this.logger.log('sale cancel refund: old read-back tapped, asked again');
      const waiting = this.setRefund(senderId, live);
      return {
        kind: 'reply',
        reply:
          live.clabe === null && live.holderName === null
            ? REFUND_ACCOUNT_FIX
            : live.clabe === null
              ? REFUND_CLABE_ASK
              : REFUND_HOLDER_ASK,
        onSent: this.armFor(senderId, waiting),
      };
    }
    // The account is gone (expired, restart, another flow): nothing is sent.
    // The order may have changed meanwhile; re-read it before asking again.
    const history = await this.history(phone);
    if (history !== null) {
      const current = history.find((o) => o.saleId === tap.saleId);
      if (current === undefined)
        return this.reply(saleAlreadyCanceledReply(null));
      const explained = this.explain(senderId, CANCEL_ASK, current);
      if (explained !== null) return explained;
      target = { ...target, folio: current.folio };
    }
    this.logger.log('sale cancel refund: account expired, asked again');
    return this.askAccount(senderId, target, REFUND_ACCOUNT_EXPIRED);
  }

  /** `onSent` of the question `asked`: binds it to the ids Meta accepted,
   *  only while it is still the sender's open question. */
  private armFor(
    senderId: string,
    asked: Pending,
  ): (providerMessageIds?: readonly string[]) => void {
    return (providerMessageIds) => {
      if (this.pending.get(senderId) !== asked) return;
      const ids = (providerMessageIds ?? []).filter(
        (id) => typeof id === 'string' && id !== '',
      );
      if (ids.length === 0) return;
      this.pending.set(senderId, { ...asked, sentIds: ids });
    };
  }

  /**
   * T19d (B2): true only when the newest outbound message to the sender is
   * this question (one of the ids Meta accepted for it). Not sent, no
   * record, an unreadable record or anything sent after it → false.
   */
  private async stillLastOutbound(
    senderId: string,
    pending: Pending,
  ): Promise<boolean> {
    const reason = await this.unboundReason(senderId, pending);
    if (reason === null) return true;
    this.logger.log(`sale cancel question spent: typed reply ${reason}`);
    return false;
  }

  /** Why a typed reply is not bound to `pending`, or `null` when it is. */
  private async unboundReason(
    senderId: string,
    pending: Pending,
  ): Promise<string | null> {
    const sentIds = pending.sentIds ?? [];
    if (sentIds.length === 0) return 'not_sent';
    const read = this.deps.lastOutboundId;
    if (read === undefined) return 'no_record';
    let last: string | null;
    try {
      last = await read(senderId);
    } catch (error) {
      this.logger.warn(
        `sale cancel outbound record unreadable: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return 'unreadable';
    }
    if (last === null) return 'no_outbound';
    return sentIds.includes(last) ? null : 'newer_outbound';
  }

  private livePending(senderId: string): Pending | null {
    const pending = this.pending.get(senderId);
    if (pending === undefined) return null;
    if (this.clock() >= pending.expiresAt) {
      this.drop(senderId);
      return null;
    }
    return pending;
  }

  private async history(phone: Phone): Promise<OrderHistoryResponse[] | null> {
    try {
      return await this.deps.api.getOrderHistory(
        phone.phone,
        phone.phoneCountryCode,
      );
    } catch (error) {
      this.logFailure('history', error);
      return null;
    }
  }

  /** One order: in review, blocked (team), cancelled, or the question. */
  private async decide(
    senderId: string,
    text: string,
    order: OrderHistoryResponse,
  ): Promise<MinimalSaleCancelTurn> {
    const explained = this.explain(senderId, text, order);
    if (explained !== null) return explained;
    const attempt = this.newAttemptId();
    const asked: Pending = {
      kind: 'confirm',
      saleId: order.saleId,
      folio: order.folio,
      attempt,
      refundCents: moneyPaidCents(order),
      ...creditPaidOf(order),
      expiresAt: this.clock() + SALE_CANCEL_PENDING_TTL_MS,
    };
    this.pending.set(senderId, asked);
    return {
      kind: 'reply',
      reply: saleCancelQuestion(order),
      interactive: saleCancelButtons(
        order.saleId,
        attempt,
        saleCancelPrompt(order.folio),
      ),
      onSent: this.armFor(senderId, asked),
    };
  }

  /** Why this order cannot be cancelled now (in review, already cancelled,
   *  blocked → team), or `null` when it can. */
  private explain(
    senderId: string,
    text: string,
    order: OrderHistoryResponse,
  ): Promise<MinimalSaleCancelTurn> | MinimalSaleCancelTurn | null {
    if (
      order.pendingCancellation != null ||
      order.cancelBlockReason === 'CANCEL_PENDING_APPROVAL'
    )
      return this.reply(saleCancelAlreadyPendingReply(order.folio));
    if (
      order.cancelBlockReason === 'CANCELED' ||
      order.paymentState === 'CANCELED'
    )
      return this.reply(saleAlreadyCanceledReply(order.folio));
    const blocked =
      order.cancellable === false
        ? (teamReasonOf(order.cancelBlockReason) ?? 'NOT_CONFIRMED')
        : // An older backend without `cancellable`: the delivery state.
          order.cancellable === undefined &&
            (order.deliveryStatus === 'SHIPPED' ||
              order.deliveryStatus === 'DELIVERED')
          ? (order.deliveryStatus as SaleCancelTeamReason)
          : null;
    return blocked === null
      ? null
      : this.toTeam(senderId, text, order.folio, blocked);
  }

  private askWhich(
    senderId: string,
    orders: readonly OrderHistoryResponse[],
  ): MinimalSaleCancelTurn {
    const reply = saleCancelPickReply(orders);
    const asked: Pending = {
      kind: 'pick',
      orders,
      reply,
      expiresAt: this.clock() + SALE_CANCEL_PENDING_TTL_MS,
    };
    this.pending.set(senderId, asked);
    const interactive = saleCancelPick(
      orders.map((order) => ({
        saleId: order.saleId,
        folio: order.folio ?? 'Pedido sin folio',
        amount: money(order.totalCents),
      })),
      SALE_CANCEL_PICK_PROMPT,
    );
    return {
      kind: 'reply',
      reply,
      ...(interactive === null ? {} : { interactive }),
      onSent: this.armFor(senderId, asked),
    };
  }

  /** L1: shipped / delivered → explain and pass the case to the team. */
  private async toTeam(
    senderId: string,
    text: string,
    folio: string | null,
    reason: SaleCancelTeamReason,
  ): Promise<MinimalSaleCancelTurn> {
    const summary = saleCancelTeamSummary(folio, reason);
    let created = false;
    if (this.deps.team !== undefined)
      try {
        created = await this.deps.team({
          senderId,
          question: text.trim() === '' ? summary : text,
          summary,
        });
      } catch {
        created = false;
      }
    this.logger.log(
      `sale cancel blocked: reason=${reason} team=${created ? 'requested' : 'failed'}`,
    );
    return this.reply(
      `${saleCancelBlockedLead(folio, reason)} ${
        created ? SALE_CANCEL_TEAM_REPLY : SALE_CANCEL_TEAM_FAILED_REPLY
      }`,
    );
  }

  private async cancel(
    senderId: string,
    phone: Phone,
    target: CancelTarget,
    /** T19f: the refund account (paid cancel after 422). Local only:
     *  never logged, gone when this returns. */
    destination?: RefundDestinationInput,
  ): Promise<MinimalSaleCancelTurn> {
    // T19f: the step (and its CLABE) ends with this attempt.
    this.drop(senderId);
    const idempotencyKey = saleCancelIdempotencyKey({
      saleId: target.saleId,
      reason: REASON,
      senderId,
      attemptId: target.attempt,
    });
    const withDestination =
      destination === undefined ? {} : { refundDestination: destination };
    const dto: CancelSaleInput = {
      reason: REASON,
      cashierUserId: this.deps.cashierUserId,
      customer: phone,
      idempotencyKey,
      ...withDestination,
    };
    let response: CancelSaleResponse;
    try {
      response = await this.post(target.saleId, dto);
    } catch (error) {
      if (codeOf(error) !== 'CASHIER_NOT_FOUND') {
        this.logFailure('cancel', error);
        return this.failure(senderId, target, error, destination?.type ?? null);
      }
      // T19c (contract §4.9): the configured cashier is not an active
      // member of the branch → the same attempt without it (the backend
      // uses the sale's cashier). The key was released by the rejection.
      this.logFailure('cancel', error);
      try {
        response = await this.post(target.saleId, {
          reason: REASON,
          customer: phone,
          idempotencyKey,
          ...withDestination,
        });
      } catch (retryError) {
        this.logFailure('cancel', retryError);
        return this.failure(
          senderId,
          target,
          retryError,
          destination?.type ?? null,
        );
      }
    }
    // T19f: the masked account (the backend's last four, else ours).
    const sentLast4 =
      destination?.type === 'BANK_TRANSFER'
        ? clabeLast4(destination.clabe)
        : null;
    if (isCancelPendingApproval(response)) {
      this.logger.log('sale cancel: PENDING_APPROVAL');
      // T19e (contract §4.7): the request folio and the expected net after
      // the branch's expected deductions; the sale stays active.
      const preview = response.refundPreview;
      const net = preview?.expectedNetCents;
      return this.reply(
        saleCancelPendingReply({
          folio: response.folio ?? target.folio,
          requestFolio: response.requestFolio,
          expectedNetCents: isCount(net) ? net : null,
          deductions: readRefundDeductions(preview?.expectedDeductions),
          clabeLast4: maskedClabeLast4(preview?.destination) ?? sentLast4,
          // T19i: the store credit destination (the backend's, else ours).
          storeCredit:
            (maskedDestinationType(preview?.destination) ??
              destination?.type) === 'STORE_CREDIT',
          // T19j (W4): the balance / money split, else neutral wording
          // when part of the sale was paid with store credit.
          split: readRefundPreviewSplit(preview),
          creditPaid: target.creditPaid === true,
        }),
      );
    }
    const folio = textOrNull(response.folio) ?? target.folio;
    const refund = response.refund ?? null;
    // T19i (contract T4): what went back to the store credit balance.
    const split = readRefundSplit(refund);
    const pendingCents =
      refund !== null && split.refundPendingCents !== null
        ? split.refundPendingCents
        : refund === null && isCount(response.refundedCents)
          ? response.refundedCents
          : 0;
    this.logger.log(
      `sale cancel: CANCELED via=${response.canceledVia ?? 'none'} refund=${pendingCents > 0 ? 'pending' : 'none'} storeCredit=${split.storeCreditedCents > 0 ? 'yes' : 'no'}`,
    );
    // T19c: a replay of a cancel the team (POS) or the system made is not
    // «Listo, cancelé…»: the customer learns it was already cancelled.
    const byOthers =
      response.canceledVia === 'POS' || response.canceledVia === 'SYSTEM';
    return {
      kind: 'reply',
      reply: byOthers
        ? saleAlreadyCanceledReply(folio)
        : saleCanceledReply(
            folio,
            pendingCents,
            readRefundDeductions(refund?.deductions),
            maskedClabeLast4(refund?.destination) ?? sentLast4,
            split.storeCreditedCents,
          ),
      canceledSaleId: target.saleId,
    };
  }

  /** One POST; the same key still running → one retry with the same key. */
  private async post(
    saleId: string,
    dto: CancelSaleInput,
  ): Promise<CancelSaleResponse> {
    try {
      return await this.deps.api.cancelSale(saleId, dto);
    } catch (error) {
      if (codeOf(error) !== 'IDEMPOTENCY_KEY_IN_FLIGHT') throw error;
      return this.deps.api.cancelSale(saleId, dto);
    }
  }

  private failure(
    senderId: string,
    target: CancelTarget,
    error: unknown,
    /** T19i: the destination type this attempt sent, `null` when none. */
    sentDestination: RefundDestinationInput['type'] | null,
  ): Promise<MinimalSaleCancelTurn> | MinimalSaleCancelTurn {
    const text = CANCEL_ASK;
    const { folio } = target;
    switch (codeOf(error)) {
      case 'SALE_NOT_FOUND':
        return this.reply(SALE_CANCEL_NOT_FOUND_REPLY);
      case 'SALE_NOT_CANCELLABLE':
        return this.reply(saleNotCancellableReply(folio));
      case 'SALE_DELIVERED_CANNOT_CANCEL':
        return this.toTeam(senderId, text, folio, 'SHIPPED');
      case 'SHIPMENT_ACTIVE':
        return this.toTeam(senderId, text, folio, 'SHIPMENT_ACTIVE');
      // T19f (contract §4.4-7, T3): a paid cancel needs the refund
      // destination: the same attempt (its key was released by the 422)
      // asks for it. T19i: the customer chooses (transfer or store credit).
      case 'REFUND_DESTINATION_REQUIRED':
        if (sentDestination !== null)
          return this.toTeam(senderId, text, folio, 'REFUND_REVIEW');
        this.logger.log('sale cancel refund: destination required, asked');
        return this.askDestination(senderId, target);
      case 'CLABE_INVALID':
        return this.askAccount(senderId, target, REFUND_CLABE_BAD_CHECK);
      // T19i: an older backend (before T4) → the transfer account instead.
      case 'STORE_CREDIT_NOT_AVAILABLE':
        if (sentDestination !== 'STORE_CREDIT')
          return this.toTeam(senderId, text, folio, 'REFUND_REVIEW');
        this.logger.log('sale cancel refund: store credit not available');
        return this.askAccount(
          senderId,
          target,
          `${REFUND_STORE_CREDIT_UNAVAILABLE} ${REFUND_ACCOUNT_ASK}`,
        );
      default:
        return this.reply(SALE_CANCEL_FAILED_REPLY);
    }
  }

  /** Status and code only: a body could carry customer data. */
  private logFailure(what: string, error: unknown): void {
    const status = error instanceof ChatbotApiError ? error.statusCode : null;
    this.logger.warn(
      `sale cancel ${what} failed: status=${status ?? 'none'} code=${codeOf(error) ?? 'none'}`,
    );
  }
}

/** `resolution.action` of a 409 ALREADY_RESOLVED (kept raw by the client). */
const resolutionAction = (resolution: unknown): string | null =>
  typeof resolution === 'object' &&
  resolution !== null &&
  typeof (resolution as { action?: unknown }).action === 'string'
    ? (resolution as { action: string }).action
    : null;

/**
 * T19i (contract T4-3): what the customer paid in money — what was paid
 * with store credit always returns to the balance, so it is not part of
 * the destination question's amount.
 */
const moneyPaidCents = (order: OrderHistoryResponse): number =>
  Math.max(
    0,
    order.paidCents -
      order.payments
        .filter((p) => p.method === 'STORE_CREDIT')
        .reduce((sum, p) => sum + p.amountCents, 0),
  );

/** T19j (W4): part of the order was paid with store credit. */
const creditPaidOf = (order: OrderHistoryResponse): { creditPaid?: true } =>
  order.payments.some((p) => p.method === 'STORE_CREDIT' && p.amountCents > 0)
    ? { creditPaid: true }
    : {};

/** T19j (W4): carries `creditPaid` from one step to the next. */
const creditPaidPart = (from: {
  readonly creditPaid?: boolean;
}): { creditPaid?: true } =>
  from.creditPaid === true ? { creditPaid: true } : {};

const codeOf = (error: unknown): string | null =>
  error instanceof ChatbotApiError ? (error.errorCode ?? null) : null;
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;
const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

/** How many of the sender's newest transcript rows are searched for the
 *  newest outbound one (inbound rows interleave; each customer message is a
 *  turn that already spends the question, so a few rows are enough). */
export const SALE_CANCEL_OUTBOUND_LOOKBACK = 20;

/**
 * T19d (S23, B2): `lastOutboundId` over the conversation transcript. The
 * WhatsApp sender records EVERY message Meta accepted (texts, buttons,
 * lists, images, templates, staff relays; feed notices and dispatcher
 * replies included) before its send resolves, so the newest `OUT` row is the
 * last message the customer got from us. Rejects when the store does.
 */
export const newestOutboundId =
  (transcript: Pick<ConversationTranscriptStore, 'listRecent'>) =>
  async (senderId: string): Promise<string | null> => {
    const rows = await transcript.listRecent(
      senderId,
      SALE_CANCEL_OUTBOUND_LOOKBACK,
    );
    for (let i = rows.length - 1; i >= 0; i -= 1)
      if (rows[i].direction === 'OUT') return rows[i].waMessageId;
    return null;
  };

/**
 * T19e hardening (re-verify of T19d): `lastOutboundId` that reads the
 * in-process registry the WhatsApp sender writes right after Meta accepts
 * (before the transcript write, so a failed write never hides a newer
 * message), and falls back to the transcript when the registry has nothing
 * for the sender (after a restart). Rejects only when the fallback does.
 */
export const lastOutboundFirst =
  (
    registry: Pick<LastOutboundRegistry, 'get'>,
    fallback: (senderId: string) => Promise<string | null>,
  ) =>
  async (senderId: string): Promise<string | null> =>
    registry.get(senderId) ?? fallback(senderId);
