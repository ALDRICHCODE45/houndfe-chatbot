import type {
  ConversationEndedItem,
  ConversationStaffMessageItem,
  ConversationStartedItem,
  FeedItem,
  ConversationRescheduledItem,
  RequestCancelledItem,
  RequestOverdueNoticeItem,
  ScheduledReminderItem,
  TemplateRequestedItem,
} from '../../chatbot-api/domain/dtos/human-requests.dto';
import type {
  DeliveryDecision,
  HumanRequestFeedStore,
} from '../domain/human-request-feed';

export const REF = 'wa:5215550001111';
const ATTEMPT_A = '0b8f5c0e-6d7a-4c1e-9a52-3f1d2b6a7c10';
const ATTEMPT_B = '1c9f6d1f-7e8b-4d2f-8b63-4a2e3c7b8d21';
const AT = '2026-11-10T16:20:00.000Z';

export const cancelledItem = (
  deliveryId: string,
  patch: Partial<RequestCancelledItem> = {},
): RequestCancelledItem => ({
  cursor: `00000000000${deliveryId.length}`,
  deliveryId,
  type: 'request.cancelled',
  requestId: `req-${deliveryId}`,
  conversationRef: REF,
  notBefore: null,
  expiresAt: null,
  payload: {
    requestId: `req-${deliveryId}`,
    reason: 'OTHER',
    cancelledBy: 'STAFF',
  },
  ...patch,
});

export const overdueItem = (
  deliveryId: string,
  patch: Partial<RequestOverdueNoticeItem> = {},
): RequestOverdueNoticeItem => ({
  cursor: `00000000000${deliveryId.length}`,
  deliveryId,
  type: 'request.overdue_notice',
  requestId: `req-${deliveryId}`,
  conversationRef: REF,
  notBefore: null,
  expiresAt: null,
  payload: {
    requestId: `req-${deliveryId}`,
    folio: 'SOL-0042',
    kind: 'CLARIFICATION',
    subtype: 'UNKNOWN_QUESTION',
    clock: 'CLAIM',
    overdueAt: AT,
    assigned: false,
  },
  ...patch,
});

const liveBase = (deliveryId: string) => ({
  cursor: `00000000000${deliveryId.length}`,
  deliveryId,
  requestId: `req-${deliveryId}`,
  conversationRef: REF,
  notBefore: null,
  expiresAt: null,
});

export const staffMessageItem = (
  deliveryId: string,
  messageId = `msg-${deliveryId}`,
): ConversationStaffMessageItem => ({
  ...liveBase(deliveryId),
  type: 'conversation.staff_message',
  payload: {
    requestId: `req-${deliveryId}`,
    handoffEpoch: 3,
    seq: 18,
    messageId,
    type: 'TEXT',
    text: 'Hola, le confirmo su pedido',
  },
});

export const templateItem = (
  deliveryId: string,
  messageId = `msg-${deliveryId}`,
): TemplateRequestedItem => ({
  ...liveBase(deliveryId),
  type: 'template.requested',
  payload: {
    requestId: `req-${deliveryId}`,
    handoffEpoch: 3,
    seq: 19,
    messageId,
    templateName: 'seguimiento',
    languageCode: 'es_MX',
  },
});

export const startedItem = (deliveryId: string): ConversationStartedItem => ({
  ...liveBase(deliveryId),
  type: 'conversation.started',
  payload: {
    requestId: `req-${deliveryId}`,
    handoffEpoch: 3,
    staffFirstName: 'Ana',
    whatsappWindowClosesAt: null,
  },
});

export const endedItem = (deliveryId: string): ConversationEndedItem => ({
  ...liveBase(deliveryId),
  type: 'conversation.ended',
  payload: {
    requestId: `req-${deliveryId}`,
    handoffEpoch: 3,
    reason: 'FINISHED',
    farewell: true,
    resumeNotice: false,
  },
});

export const reminderItem = (
  deliveryId: string,
  patch: Partial<ScheduledReminderItem> = {},
): ScheduledReminderItem => ({
  ...liveBase(deliveryId),
  type: 'conversation.scheduled_reminder',
  payload: {
    requestId: `req-${deliveryId}`,
    scheduledFor: '2026-11-10T15:00:00.000Z',
    scheduleVersion: 1,
    timeZone: 'America/Mexico_City',
    whatsappWindowClosesAt: '2026-11-10T21:00:00.000Z',
  },
  ...patch,
});

export const rescheduledItem = (
  deliveryId: string,
  patch: Partial<ConversationRescheduledItem> = {},
): ConversationRescheduledItem => ({
  ...liveBase(deliveryId),
  type: 'conversation.rescheduled',
  payload: {
    requestId: `req-${deliveryId}`,
    scheduledFor: '2026-11-11T15:30:00.000Z',
    previousScheduledFor: '2026-11-10T15:00:00.000Z',
    scheduleVersion: 2,
    timeZone: 'America/Mexico_City',
    whatsappWindowClosesAt: '2026-11-11T21:00:00.000Z',
  },
  ...patch,
});

/** Decisions of the scheduled conversations (migration 5000). */
export const SCHEDULE_DECISIONS: DeliveryDecision[] = [
  'REMINDER_SENT',
  'RESCHEDULE_NOTICE',
  'STALE_SCHEDULE',
];

/** Decisions of the pay in store sale notices (migration 5200). */
export const SALE_PICKUP_DECISIONS: DeliveryDecision[] = [
  'PICKUP_REMINDER',
  'PICKUP_EXPIRED_NOTICE',
  'PICKUP_EXTENDED_NOTICE',
  'HOLD_SUPERSEDED',
  'SALE_CLOSED',
  'SALE_UNKNOWN',
];

/** Decisions of the pay in store templates change (migration 5300). */
export const SALE_PICKUP_REVIEW_DECISIONS: DeliveryDecision[] = [
  'PICKUP_EXPIRED_REVIEW_NOTICE',
];

/** Decisions of the restock backorder notices (migration 5600). */
export const BACKORDER_DECISIONS: DeliveryDecision[] = [
  'BACKORDER_RESERVED_NOTICE',
  'BACKORDER_REMINDER_NOTICE',
  'BACKORDER_EXPIRED_NOTICE',
  'BACKORDER_LOST_NOTICE',
  'BACKORDER_CANCELLED_NOTICE',
  'BACKORDER_ETA_PENDING',
  'BACKORDER_PAYLOAD_INVALID',
  'BACKORDER_OVERTAKEN',
  'TEMPLATE_NOT_APPROVED',
];

/** Decisions of the payment reminders (audit S25a, migration 6100). */
export const PAYMENT_REMINDER_DECISIONS: DeliveryDecision[] = [
  'PAYMENT_REMINDER',
  'PAYMENT_NOT_PENDING',
  'CUSTOMER_REPLIED',
];

/** A typed payment reminder (requestId null, a saleId). */
export const paymentReminderItem = (deliveryId: string): FeedItem => ({
  type: 'sale.payment_reminder',
  cursor: '000000006110',
  deliveryId,
  requestId: null,
  saleId: '8c1d0000-1111-4222-8333-444455556666',
  conversationRef: REF,
  notBefore: null,
  expiresAt: null,
  payload: {
    saleId: '8c1d0000-1111-4222-8333-444455556666',
    folio: 'A-202612-000003',
    totalCents: 71900,
    dueAt: '2026-12-10T18:30:00.000Z',
    kind: 'BEFORE_DUE',
  },
});

/** A typed restock backorder item (requestId null, no saleId). */
export const backorderItem = (deliveryId: string): FeedItem => ({
  type: 'backorder.reserved',
  cursor: '000000004311',
  deliveryId,
  requestId: null,
  conversationRef: REF,
  notBefore: null,
  expiresAt: null,
  payload: {
    backorderId: '0d3c0000-1111-4222-8333-444455556666',
    folio: 'BO-000012',
    productName: 'Croquetas',
    variantName: null,
    quantity: 2,
    branchName: 'Centro',
    customerFirstName: 'Rosa',
    version: 3,
    raw: { finalPriceCents: 109900 },
  },
});

/** A typed pay-in-store sale item (requestId null, a saleId). */
export const salePickupItem = (deliveryId: string): FeedItem => ({
  type: 'sale.pickup_reminder',
  cursor: '000000002210',
  deliveryId,
  requestId: null,
  saleId: '8c1d0000-1111-4222-8333-444455556666',
  conversationRef: REF,
  notBefore: null,
  expiresAt: null,
  payload: {
    saleId: '8c1d0000-1111-4222-8333-444455556666',
    folio: 'B-0042',
    holdUntil: '2026-11-19T18:30:00.000Z',
    holdVersion: 1,
  },
});

/** Decisions of the live conversation (migration 4900). */
export const LIVE_DECISIONS: DeliveryDecision[] = [
  'SESSION_STARTED',
  'SESSION_REVERTED',
  'SESSION_ENDED',
  'FAREWELL',
  'RESUME_NOTICE',
  'REASSIGNED_NOTICE',
  'STAFF_MESSAGE',
  'TEMPLATE_SENT',
  'STALE_EPOCH',
  'SESSION_NOT_ACTIVE',
  'MEDIA_NOT_FOUND',
  'SEND_REFUSED',
];

/** Behavior every HumanRequestFeedStore adapter must share. */
export function runHumanRequestFeedStoreContract(
  name: string,
  setup: () => Promise<{
    store: HumanRequestFeedStore;
    cleanup: () => Promise<void>;
  }>,
): void {
  describe(`HumanRequestFeedStore contract (${name})`, () => {
    let store: HumanRequestFeedStore;
    let cleanup: () => Promise<void>;

    beforeEach(async () => {
      ({ store, cleanup } = await setup());
    });
    afterEach(async () => {
      await cleanup();
    });

    it('starts with a null cursor and persists the saved one', async () => {
      await expect(store.readCursor()).resolves.toBeNull();
      await store.saveCursor('000000001842');
      await expect(store.readCursor()).resolves.toBe('000000001842');
      await store.saveCursor(null);
      await expect(store.readCursor()).resolves.toBeNull();
    });

    it('saves synced_at together with the cursor and keeps it when omitted', async () => {
      await expect(store.readSyncedAt()).resolves.toBeNull();
      await store.saveCursor('000000000010', '2026-11-11T10:00:00.000Z');
      await expect(store.readCursor()).resolves.toBe('000000000010');
      await expect(store.readSyncedAt()).resolves.toBe(
        '2026-11-11T10:00:00.000Z',
      );
      await store.saveCursor('000000000011');
      await expect(store.readCursor()).resolves.toBe('000000000011');
      await expect(store.readSyncedAt()).resolves.toBe(
        '2026-11-11T10:00:00.000Z',
      );
      await store.saveCursor(null, '2026-11-11T11:00:00.000Z');
      await expect(store.readCursor()).resolves.toBeNull();
      await expect(store.readSyncedAt()).resolves.toBe(
        '2026-11-11T11:00:00.000Z',
      );
    });

    it('lists OPEN request ids created before an instant', async () => {
      for (const id of ['o1', 'o2', 'o3'])
        await store.recordOpenRequest({
          requestId: id,
          conversationRef: REF,
          subtype: 'UNKNOWN_QUESTION',
        });
      await store.closeRequest('o2', 'RESOLVED');
      await expect(
        store.listOpenRequestIds(new Date(Date.now() - 3_600_000)),
      ).resolves.toEqual([]);
      const ids = await store.listOpenRequestIds(new Date(Date.now() + 60_000));
      expect([...ids].sort()).toEqual(['o1', 'o3']);
    });

    it('inserts a delivery once and returns the stored row on replay', async () => {
      const first = await store.insertDelivery(cancelledItem('d1'));
      expect(first.inserted).toBe(true);
      expect(first.row).toMatchObject({
        deliveryId: 'd1',
        type: 'request.cancelled',
        requestId: 'req-d1',
        conversationRef: REF,
        localState: 'RECEIVED',
        decision: null,
        attemptId: null,
        ackState: null,
        ackAttempts: 0,
      });
      expect(first.row.item).toEqual(cancelledItem('d1'));
      await store.transition(
        'd1',
        { localState: 'RECEIVED', attemptId: null },
        {
          localState: 'STALE',
          decision: 'DUPLICATE',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: null,
          ack: 'STALE',
        },
      );
      const replay = await store.insertDelivery(
        cancelledItem('d1', { cursor: '999' }),
      );
      expect(replay.inserted).toBe(false);
      expect(replay.row).toMatchObject({
        localState: 'STALE',
        cursor: cancelledItem('d1').cursor,
        attemptId: ATTEMPT_A,
      });
    });

    it('stores an unknown item type without request or conversation', async () => {
      const item: FeedItem = {
        type: 'unknown',
        rawType: 'conversation.started',
        cursor: '7',
        deliveryId: 'u1',
        raw: { type: 'conversation.started' },
      };
      const { row } = await store.insertDelivery(item);
      expect(row).toMatchObject({
        type: 'conversation.started',
        requestId: null,
        conversationRef: null,
      });
    });

    it('stores a pay-in-store sale item (requestId null) once, keyed by deliveryId', async () => {
      const raw = {
        cursor: '000000002210',
        deliveryId: 'sale-d1',
        type: 'sale.pickup_reminder',
        requestId: null,
        saleId: '8c1d0000-1111-4222-8333-444455556666',
        conversationRef: REF,
        payload: { holdVersion: 1 },
        notBefore: null,
        expiresAt: null,
      };
      const item: FeedItem = {
        type: 'unknown',
        rawType: 'sale.pickup_reminder',
        cursor: raw.cursor,
        deliveryId: raw.deliveryId,
        raw,
      };
      const first = await store.insertDelivery(item);
      expect(first.inserted).toBe(true);
      expect(first.row).toMatchObject({
        type: 'sale.pickup_reminder',
        requestId: null,
        conversationRef: null,
        messageId: null,
        localState: 'RECEIVED',
      });
      expect(first.row.item).toEqual(item);
      const again = await store.insertDelivery(item);
      expect(again.inserted).toBe(false);
      expect(again.duplicateOf).toBeUndefined();
    });

    it.each([
      [startedItem('lv-s'), 'conversation.started', null],
      [staffMessageItem('lv-m'), 'conversation.staff_message', 'msg-lv-m'],
      [templateItem('lv-t'), 'template.requested', 'msg-lv-t'],
      [endedItem('lv-e'), 'conversation.ended', null],
    ] as const)(
      'stores a live item (%#) typed, with its messageId only for messages',
      async (item, type, messageId) => {
        const { row, inserted } = await store.insertDelivery(item);
        expect(inserted).toBe(true);
        expect(row).toMatchObject({
          type,
          requestId: item.requestId,
          conversationRef: REF,
          localState: 'RECEIVED',
          messageId,
        });
        expect(row.item).toEqual(item);
        await expect(store.getDelivery(item.deliveryId)).resolves.toMatchObject(
          { messageId },
        );
      },
    );

    it('a live item replayed by deliveryId is not inserted again and reports no duplicate', async () => {
      await store.insertDelivery(staffMessageItem('lv-r'));
      const replay = await store.insertDelivery(staffMessageItem('lv-r'));
      expect(replay).toMatchObject({
        inserted: false,
        row: { deliveryId: 'lv-r', messageId: 'msg-lv-r' },
      });
      expect(replay.duplicateOf).toBeUndefined();
    });

    it.each([
      ['staff message', staffMessageItem],
      ['template', templateItem],
    ] as const)(
      'dedupes a %s by messageId under another deliveryId: stored without the key, owner reported',
      async (_label, make) => {
        await store.insertDelivery(make('lv-a', 'msg-same'));
        const dup = await store.insertDelivery(make('lv-b', 'msg-same'));
        expect(dup).toMatchObject({
          inserted: true,
          duplicateOf: 'lv-a',
          row: { deliveryId: 'lv-b', messageId: null, localState: 'RECEIVED' },
        });
        // The owner keeps the key; the duplicate is its own ledger row
        // (it still needs an ACK) and a replay of it is a plain replay.
        await expect(store.getDelivery('lv-a')).resolves.toMatchObject({
          messageId: 'msg-same',
        });
        await expect(
          store.insertDelivery(make('lv-b', 'msg-same')),
        ).resolves.toMatchObject({ inserted: false });
        // A third delivery of the same message is also a duplicate of the owner.
        await expect(
          store.insertDelivery(make('lv-c', 'msg-same')),
        ).resolves.toMatchObject({ inserted: true, duplicateOf: 'lv-a' });
      },
    );

    it('a staff message and a template with different messageIds are independent', async () => {
      const a = await store.insertDelivery(staffMessageItem('lv-x', 'm1'));
      const b = await store.insertDelivery(templateItem('lv-y', 'm2'));
      expect(a.duplicateOf).toBeUndefined();
      expect(b.duplicateOf).toBeUndefined();
    });

    it('the messageId key survives the retention purge of the payload', async () => {
      await store.insertDelivery(staffMessageItem('lv-p1', 'msg-keep'));
      await store.transition(
        'lv-p1',
        { localState: 'RECEIVED', attemptId: null },
        {
          localState: 'SENT',
          decision: 'STAFF_MESSAGE',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: 'wamid.lv',
          ack: 'PROVIDER_ACCEPTED',
        },
      );
      await store.completeAck('lv-p1', ATTEMPT_A, {
        ackState: 'FAILED_PERMANENT',
        error: 'VALIDATION_ERROR',
      });
      await expect(
        store.purgeTerminal(new Date(Date.now() + 60_000), 10),
      ).resolves.toEqual({ deleted: 0, scrubbed: 1 });
      await expect(store.getDelivery('lv-p1')).resolves.toMatchObject({
        messageId: 'msg-keep',
        item: { type: 'unknown', raw: { purged: true } },
      });
      await expect(
        store.insertDelivery(staffMessageItem('lv-p2', 'msg-keep')),
      ).resolves.toMatchObject({ inserted: true, duplicateOf: 'lv-p1' });
    });

    it.each(SCHEDULE_DECISIONS)(
      'records the scheduling decision %s on a transition',
      async (decision) => {
        await store.insertDelivery(reminderItem('sc-d'));
        const next = await store.transition(
          'sc-d',
          { localState: 'RECEIVED', attemptId: null },
          {
            localState: 'STALE',
            decision,
            attemptId: ATTEMPT_A,
            attemptedAt: AT,
            providerMessageId: null,
            ack: 'STALE',
          },
        );
        expect(next).toMatchObject({ decision, localState: 'STALE' });
        await expect(store.getDelivery('sc-d')).resolves.toMatchObject({
          decision,
          item: { type: 'conversation.scheduled_reminder' },
        });
      },
    );

    it('stores a typed sale item with no request and its conversation', async () => {
      const item = salePickupItem('sale-t1');
      const first = await store.insertDelivery(item);
      expect(first.inserted).toBe(true);
      expect(first.row).toMatchObject({
        type: 'sale.pickup_reminder',
        requestId: null,
        conversationRef: REF,
        messageId: null,
        localState: 'RECEIVED',
      });
      await expect(store.getDelivery('sale-t1')).resolves.toMatchObject({
        item,
      });
      await expect(store.insertDelivery(item)).resolves.toMatchObject({
        inserted: false,
      });
    });

    it.each([...SALE_PICKUP_DECISIONS, ...SALE_PICKUP_REVIEW_DECISIONS])(
      'records the pay in store decision %s on a transition',
      async (decision) => {
        await store.insertDelivery(salePickupItem('sale-d'));
        const next = await store.transition(
          'sale-d',
          { localState: 'RECEIVED', attemptId: null },
          {
            localState: 'STALE',
            decision,
            attemptId: ATTEMPT_A,
            attemptedAt: AT,
            providerMessageId: null,
            ack: 'STALE',
          },
        );
        expect(next).toMatchObject({ decision, localState: 'STALE' });
        await expect(store.getDelivery('sale-d')).resolves.toMatchObject({
          decision,
        });
      },
    );

    it.each(PAYMENT_REMINDER_DECISIONS)(
      'records the payment reminder decision %s on a transition (and keeps the typed item)',
      async (decision) => {
        await store.insertDelivery(paymentReminderItem('pay-d'));
        const next = await store.transition(
          'pay-d',
          { localState: 'RECEIVED', attemptId: null },
          {
            localState: 'STALE',
            decision,
            attemptId: ATTEMPT_A,
            attemptedAt: AT,
            providerMessageId: null,
            ack: 'STALE',
          },
        );
        expect(next).toMatchObject({ decision, localState: 'STALE' });
        await expect(store.getDelivery('pay-d')).resolves.toMatchObject({
          decision,
          requestId: null,
          item: paymentReminderItem('pay-d'),
        });
      },
    );

    it.each(BACKORDER_DECISIONS)(
      'records the restock backorder decision %s on a transition',
      async (decision) => {
        await store.insertDelivery(backorderItem('bo-d'));
        const next = await store.transition(
          'bo-d',
          { localState: 'RECEIVED', attemptId: null },
          {
            localState: 'STALE',
            decision,
            attemptId: ATTEMPT_A,
            attemptedAt: AT,
            providerMessageId: null,
            ack: 'STALE',
          },
        );
        expect(next).toMatchObject({
          decision,
          localState: 'STALE',
          ackReason: null,
        });
      },
    );

    it('stores PROVIDER_REJECTED with its reason and clears it on the next attempt', async () => {
      await store.insertDelivery(backorderItem('bo-r'));
      const rejected = await store.transition(
        'bo-r',
        { localState: 'RECEIVED', attemptId: null },
        {
          localState: 'STALE',
          decision: 'TEMPLATE_NOT_APPROVED',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: null,
          ack: 'PROVIDER_REJECTED',
          ackReason: 'TEMPLATE_NOT_APPROVED',
        },
      );
      expect(rejected).toMatchObject({
        ackState: 'PENDING',
        ackOutcome: 'PROVIDER_REJECTED',
        ackReason: 'TEMPLATE_NOT_APPROVED',
      });
      await expect(store.getDelivery('bo-r')).resolves.toMatchObject({
        ackOutcome: 'PROVIDER_REJECTED',
        ackReason: 'TEMPLATE_NOT_APPROVED',
      });
      // The reason survives the ACK retry bookkeeping.
      await store.completeAck('bo-r', ATTEMPT_A, {
        ackState: 'PENDING',
        retryAt: new Date(Date.now() + 60_000),
        error: 'boom',
      });
      await expect(store.getDelivery('bo-r')).resolves.toMatchObject({
        ackReason: 'TEMPLATE_NOT_APPROVED',
      });
      await store.completeAck('bo-r', ATTEMPT_A, { ackState: 'ACKED' });
      await expect(store.getDelivery('bo-r')).resolves.toMatchObject({
        ackState: 'ACKED',
        ackReason: 'TEMPLATE_NOT_APPROVED',
      });
      // A new attempt with another outcome carries no reason.
      const again = await store.transition(
        'bo-r',
        { localState: 'STALE', attemptId: ATTEMPT_A },
        {
          localState: 'STALE',
          decision: 'HUMAN_SESSION',
          attemptId: ATTEMPT_B,
          attemptedAt: AT,
          providerMessageId: null,
          ack: 'STALE',
          ackReason: 'ignored: STALE has no reason',
        },
      );
      expect(again).toMatchObject({ ackOutcome: 'STALE', ackReason: null });
    });

    it('dropping an owed ACK drops its reason', async () => {
      await store.insertDelivery(backorderItem('bo-x'));
      await store.transition(
        'bo-x',
        { localState: 'RECEIVED', attemptId: null },
        {
          localState: 'STALE',
          decision: 'HUMAN_SESSION',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: null,
          ack: 'PROVIDER_REJECTED',
          ackReason: 'HUMAN_SESSION',
        },
      );
      await expect(
        store.completeAck('bo-x', ATTEMPT_A, { ackState: null }),
      ).resolves.toBe(true);
      await expect(store.getDelivery('bo-x')).resolves.toMatchObject({
        ackState: null,
        ackOutcome: null,
        ackReason: null,
      });
    });

    it('stores a scheduled item with its request and conversation', async () => {
      await store.insertDelivery(rescheduledItem('sc-r'));
      await expect(store.getDelivery('sc-r')).resolves.toMatchObject({
        type: 'conversation.rescheduled',
        requestId: 'req-sc-r',
        conversationRef: REF,
        messageId: null,
      });
    });

    it.each(LIVE_DECISIONS)(
      'records the live decision %s on a transition',
      async (decision) => {
        await store.insertDelivery(staffMessageItem('lv-d'));
        const next = await store.transition(
          'lv-d',
          { localState: 'RECEIVED', attemptId: null },
          {
            localState: 'STALE',
            decision,
            attemptId: ATTEMPT_A,
            attemptedAt: AT,
            providerMessageId: null,
            ack: 'STALE',
          },
        );
        expect(next).toMatchObject({ decision, localState: 'STALE' });
        await expect(store.getDelivery('lv-d')).resolves.toMatchObject({
          decision,
        });
      },
    );

    it.each([
      ['SENT', 'OVERDUE_NOTICE', 'PROVIDER_ACCEPTED', 'wamid.9'],
      ['STALE', 'HUMAN_SESSION', 'STALE', null],
    ] as const)(
      'stores a request.overdue_notice as %s with decision %s',
      async (localState, decision, ack, providerMessageId) => {
        await store.insertDelivery(overdueItem('od1'));
        const next = await store.transition(
          'od1',
          { localState: 'RECEIVED', attemptId: null },
          {
            localState,
            decision,
            attemptId: ATTEMPT_A,
            attemptedAt: AT,
            providerMessageId,
            ack,
          },
        );
        expect(next).toMatchObject({
          type: 'request.overdue_notice',
          localState,
          decision,
          ackOutcome: ack,
        });
        await expect(store.getDelivery('od1')).resolves.toMatchObject({
          decision,
        });
      },
    );

    it('transitions only from the expected state and attempt', async () => {
      await store.insertDelivery(cancelledItem('d2'));
      const sending = await store.transition(
        'd2',
        { localState: 'RECEIVED', attemptId: null },
        {
          localState: 'SENDING',
          decision: 'CANCEL_NOTICE',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: null,
          ack: null,
        },
      );
      expect(sending).toMatchObject({ localState: 'SENDING', ackState: null });
      // A second actor with a stale expectation loses.
      await expect(
        store.transition(
          'd2',
          { localState: 'RECEIVED', attemptId: null },
          {
            localState: 'SENDING',
            decision: 'CANCEL_NOTICE',
            attemptId: ATTEMPT_B,
            attemptedAt: AT,
            providerMessageId: null,
            ack: null,
          },
        ),
      ).resolves.toBeNull();
      const sent = await store.transition(
        'd2',
        { localState: 'SENDING', attemptId: ATTEMPT_A },
        {
          localState: 'SENT',
          decision: 'CANCEL_NOTICE',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: 'wamid.1',
          ack: 'PROVIDER_ACCEPTED',
        },
      );
      expect(sent).toMatchObject({
        localState: 'SENT',
        providerMessageId: 'wamid.1',
        ackState: 'PENDING',
        ackOutcome: 'PROVIDER_ACCEPTED',
        ackAttempts: 0,
      });
      expect(sent?.nextAckAt).toBeInstanceOf(Date);
    });

    it('lists due ACKs and completes them only for the current attempt', async () => {
      await store.insertDelivery(cancelledItem('d3'));
      await store.transition(
        'd3',
        { localState: 'RECEIVED', attemptId: null },
        {
          localState: 'STALE',
          decision: 'DUPLICATE',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: null,
          ack: 'STALE',
        },
      );
      const due = await store.listDueAcks(new Date(Date.now() + 1000), 10);
      expect(due.map((row) => row.deliveryId)).toEqual(['d3']);

      const later = new Date(Date.now() + 60_000);
      await expect(
        store.completeAck('d3', ATTEMPT_B, { ackState: 'ACKED' }),
      ).resolves.toBe(false);
      await expect(
        store.completeAck('d3', ATTEMPT_A, {
          ackState: 'PENDING',
          retryAt: later,
          error: 'boom',
        }),
      ).resolves.toBe(true);
      await expect(
        store.listDueAcks(new Date(Date.now() + 1000), 10),
      ).resolves.toEqual([]);
      const retried = await store.getDelivery('d3');
      expect(retried).toMatchObject({ ackState: 'PENDING', ackAttempts: 1 });
      expect(retried?.nextAckAt?.getTime()).toBe(later.getTime());

      await expect(
        store.completeAck('d3', ATTEMPT_A, { ackState: 'ACKED' }),
      ).resolves.toBe(true);
      await expect(store.getDelivery('d3')).resolves.toMatchObject({
        ackState: 'ACKED',
        nextAckAt: null,
      });
      // Terminal: nothing more applies.
      await expect(
        store.completeAck('d3', ATTEMPT_A, {
          ackState: 'FAILED_PERMANENT',
          error: 'x',
        }),
      ).resolves.toBe(false);
    });

    it('clears the owed ACK when the deferral stays local', async () => {
      await store.insertDelivery(cancelledItem('d4'));
      await store.transition(
        'd4',
        { localState: 'RECEIVED', attemptId: null },
        {
          localState: 'HELD_HUMAN',
          decision: 'CLARIFICATION',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: null,
          ack: 'DEFERRED_HUMAN_SESSION',
        },
      );
      await expect(
        store.completeAck('d4', ATTEMPT_A, { ackState: null }),
      ).resolves.toBe(true);
      await expect(store.getDelivery('d4')).resolves.toMatchObject({
        localState: 'HELD_HUMAN',
        ackState: null,
        ackOutcome: null,
      });
    });

    it('lists held rows, optionally by conversation', async () => {
      const other = 'wa:5215550002222';
      for (const [id, ref] of [
        ['h1', REF],
        ['h2', other],
        ['h3', REF],
      ] as const) {
        await store.insertDelivery(cancelledItem(id, { conversationRef: ref }));
        if (id !== 'h3')
          await store.transition(
            id,
            { localState: 'RECEIVED', attemptId: null },
            {
              localState: 'HELD_HUMAN',
              decision: 'CANCEL_NOTICE',
              attemptId: ATTEMPT_A,
              attemptedAt: AT,
              providerMessageId: null,
              ack: null,
            },
          );
      }
      const all = await store.listHeld({ limit: 10 });
      expect(all.map((row) => row.deliveryId).sort()).toEqual(['h1', 'h2']);
      const mine = await store.listHeld({ conversationRef: REF, limit: 10 });
      expect(mine.map((row) => row.deliveryId)).toEqual(['h1']);
    });

    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    const putIn = async (
      id: string,
      localState: 'HELD_HUMAN' | 'DEFERRED_WINDOW' | 'STALE' | 'SENT',
      ack: 'STALE' | 'PROVIDER_ACCEPTED' | null,
      ref: string = REF,
    ) => {
      await store.insertDelivery(cancelledItem(id, { conversationRef: ref }));
      await store.transition(
        id,
        { localState: 'RECEIVED', attemptId: null },
        {
          localState,
          decision: 'CANCEL_NOTICE',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: localState === 'SENT' ? 'wamid.p' : null,
          ack,
        },
      );
    };

    it('lists held rows least recently checked first; a check moves a row last', async () => {
      for (const id of ['f1', 'f2', 'f3']) {
        await putIn(id, 'HELD_HUMAN', null);
        await tick();
      }
      const ids = async () =>
        (await store.listHeld({ limit: 2 })).map((row) => row.deliveryId);
      await expect(ids()).resolves.toEqual(['f1', 'f2']);
      // A stale attempt does not count as a check.
      await store.touchHeld('f1', ATTEMPT_B);
      await expect(ids()).resolves.toEqual(['f1', 'f2']);
      await store.touchHeld('f1', ATTEMPT_A);
      await expect(ids()).resolves.toEqual(['f2', 'f3']);
      await tick();
      await store.touchHeld('f2', ATTEMPT_A);
      await expect(ids()).resolves.toEqual(['f3', 'f1']);
      await expect(store.getDelivery('f1')).resolves.toMatchObject({
        localState: 'HELD_HUMAN',
        attemptId: ATTEMPT_A,
      });
    });

    it('touchHeld leaves a row that is no longer held untouched', async () => {
      await putIn('f4', 'STALE', 'STALE');
      const before = await store.getDelivery('f4');
      await tick();
      await store.touchHeld('f4', ATTEMPT_A);
      const after = await store.getDelivery('f4');
      expect(after?.updatedAt.getTime()).toBe(before?.updatedAt.getTime());
    });

    it('lists DEFERRED_WINDOW rows of one conversation', async () => {
      await putIn('w1', 'DEFERRED_WINDOW', null);
      await putIn('w2', 'DEFERRED_WINDOW', null, 'wa:5215550002222');
      await putIn('w3', 'HELD_HUMAN', null);
      const rows = await store.listDeferredWindow({
        conversationRef: REF,
        limit: 10,
      });
      expect(rows.map((row) => row.deliveryId)).toEqual(['w1']);
    });

    it('purges old terminal rows: deletes ACKED ones, scrubs FAILED_PERMANENT payloads, keeps owed work', async () => {
      await putIn('p1', 'STALE', 'STALE');
      await store.completeAck('p1', ATTEMPT_A, { ackState: 'ACKED' });
      await putIn('p2', 'SENT', 'PROVIDER_ACCEPTED');
      await store.completeAck('p2', ATTEMPT_A, {
        ackState: 'FAILED_PERMANENT',
        error: 'VALIDATION_ERROR',
      });
      await putIn('p3', 'STALE', 'STALE'); // ACK still PENDING
      await putIn('p4', 'HELD_HUMAN', null);
      await putIn('p5', 'DEFERRED_WINDOW', null);
      await store.insertDelivery(cancelledItem('p6')); // RECEIVED

      // Nothing is old enough yet.
      await expect(
        store.purgeTerminal(new Date(Date.now() - 3_600_000), 10),
      ).resolves.toEqual({ deleted: 0, scrubbed: 0 });

      const cutoff = new Date(Date.now() + 60_000);
      await expect(store.purgeTerminal(cutoff, 10)).resolves.toEqual({
        deleted: 1,
        scrubbed: 1,
      });
      await expect(store.getDelivery('p1')).resolves.toBeNull();
      const scrubbed = await store.getDelivery('p2');
      expect(scrubbed).toMatchObject({
        localState: 'SENT',
        ackState: 'FAILED_PERMANENT',
        providerMessageId: 'wamid.p',
        conversationRef: REF,
      });
      expect(scrubbed?.item).toEqual({
        type: 'unknown',
        rawType: 'request.cancelled',
        cursor: cancelledItem('p2').cursor,
        deliveryId: 'p2',
        raw: { purged: true },
      });
      // The scrubbed row still de-duplicates: never handled again.
      await expect(
        store.insertDelivery(cancelledItem('p2')),
      ).resolves.toMatchObject({ inserted: false });
      for (const id of ['p3', 'p4', 'p5', 'p6'])
        await expect(store.getDelivery(id)).resolves.toMatchObject({
          item: cancelledItem(id),
        });
      // Idempotent: a scrubbed row is not counted again.
      await expect(store.purgeTerminal(cutoff, 10)).resolves.toEqual({
        deleted: 0,
        scrubbed: 0,
      });
    });

    it('purges in batches of at most `limit` rows per kind', async () => {
      for (const id of ['b1', 'b2', 'b3']) {
        await putIn(id, 'STALE', 'STALE');
        await store.completeAck(id, ATTEMPT_A, { ackState: 'ACKED' });
      }
      const cutoff = new Date(Date.now() + 60_000);
      await expect(store.purgeTerminal(cutoff, 2)).resolves.toEqual({
        deleted: 2,
        scrubbed: 0,
      });
      await expect(store.purgeTerminal(cutoff, 2)).resolves.toEqual({
        deleted: 1,
        scrubbed: 0,
      });
    });

    it('lists SENDING rows whose attempt started before a cutoff', async () => {
      await store.insertDelivery(cancelledItem('s1'));
      await store.transition(
        's1',
        { localState: 'RECEIVED', attemptId: null },
        {
          localState: 'SENDING',
          decision: 'CANCEL_NOTICE',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: null,
          ack: null,
        },
      );
      await expect(
        store.listStuckSending(new Date('2026-11-10T16:19:00.000Z'), 10),
      ).resolves.toEqual([]);
      const stuck = await store.listStuckSending(
        new Date('2026-11-10T16:30:00.000Z'),
        10,
      );
      expect(stuck.map((row) => row.deliveryId)).toEqual(['s1']);
    });

    it('newestUnfinishedEndAt is a date only while a conversation.ended of that conversation is RECEIVED or SENDING', async () => {
      const other = 'wa:5215550002222';
      await expect(store.newestUnfinishedEndAt(REF)).resolves.toBeNull();
      await store.insertDelivery(endedItem('u1'));
      const inserted = await store.getDelivery('u1');
      const received = await store.newestUnfinishedEndAt(REF);
      expect(received).toBeInstanceOf(Date);
      expect(received?.getTime()).toBe(inserted?.updatedAt.getTime());
      await expect(store.newestUnfinishedEndAt(other)).resolves.toBeNull();
      await store.transition(
        'u1',
        { localState: 'RECEIVED', attemptId: null },
        {
          localState: 'SENDING',
          decision: 'FAREWELL',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: null,
          ack: null,
        },
      );
      const sending = await store.getDelivery('u1');
      const whileSending = await store.newestUnfinishedEndAt(REF);
      expect(whileSending?.getTime()).toBe(sending?.updatedAt.getTime());
      await store.transition(
        'u1',
        { localState: 'SENDING', attemptId: ATTEMPT_A },
        {
          localState: 'SENT',
          decision: 'FAREWELL',
          attemptId: ATTEMPT_A,
          attemptedAt: AT,
          providerMessageId: 'wamid.u1',
          ack: 'PROVIDER_ACCEPTED',
        },
      );
      await expect(store.newestUnfinishedEndAt(REF)).resolves.toBeNull();
    });

    it('newestUnfinishedEndAt returns the newest write time among several unfinished ended rows', async () => {
      await store.insertDelivery(endedItem('u3'));
      await store.insertDelivery(endedItem('u4'));
      const older = await store.getDelivery('u3');
      const newer = await store.getDelivery('u4');
      expect(newer?.updatedAt.getTime()).toBeGreaterThanOrEqual(
        older?.updatedAt.getTime() ?? Infinity,
      );
      const newest = await store.newestUnfinishedEndAt(REF);
      expect(newest?.getTime()).toBe(newer?.updatedAt.getTime());
    });

    it('newestUnfinishedEndAt ignores other item types in flight', async () => {
      await store.insertDelivery(cancelledItem('u2'));
      await expect(store.newestUnfinishedEndAt(REF)).resolves.toBeNull();
    });

    it('records open requests idempotently and closes them once', async () => {
      await store.recordOpenRequest({
        requestId: 'r1',
        conversationRef: REF,
        subtype: 'UNKNOWN_QUESTION',
      });
      await store.recordOpenRequest({
        requestId: 'r1',
        conversationRef: REF,
        subtype: 'COMPLAINT',
      });
      await expect(store.getRequest('r1')).resolves.toMatchObject({
        requestId: 'r1',
        conversationRef: REF,
        subtype: 'UNKNOWN_QUESTION',
        legacyId: null,
        status: 'OPEN',
      });
      await expect(store.closeRequest('r1', 'CANCELLED')).resolves.toBe(true);
      await expect(store.closeRequest('r1', 'RESOLVED')).resolves.toBe(false);
      await expect(store.getRequest('r1')).resolves.toMatchObject({
        status: 'CANCELLED',
      });
      await expect(store.closeRequest('missing', 'CANCELLED')).resolves.toBe(
        false,
      );
      await expect(store.getRequest('missing')).resolves.toBeNull();
    });
  });
}
