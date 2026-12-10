import type { PoolClient } from 'pg';
import type { ConversationState } from '../../conversation/domain/conversation-store';
import { classifyRestockConversationLegacyMarker } from '../domain/restock-conversation-marker';
import { PostgresSharedRouteMarkersStore } from './postgres-shared-route-markers.store';

const HOLD = Object.freeze({ action: 'hold' as const });
const CLEAR = Object.freeze({ action: 'clear' as const });
const LOCK =
  'SELECT sender_id, data FROM conversation_state WHERE sender_id=$1 FOR UPDATE';

/** Plain own-data object: not null, array, or class instance. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

/**
 * S29a (1): the conversation keys that mark a GENUINELY active flow the notice
 * would collide with. The check was introduced (T4d10a) to keep the notice off
 * a conversation whose legacy human request is still open or whose
 * shipping/receipt collision is in progress; the allowlist that implemented it
 * also held every ordinary stored key (cart, checkout draft, placed sale,
 * appointment, ended handoff), so no notice was ever sent to a customer with a
 * cart (live F3). Now ordinary state is ignored and only these hold:
 *  - an open legacy human request (`pendingHumanRequest`, via the classifier),
 *  - a live human session (`handoff.mode === 'HUMAN'`) or an unreadable one,
 *  - the shipping/receipt collision markers when present (non-null).
 * The open RESTOCK/legacy reservations are read from the durable markers.
 */
function activeConflict(bag: Record<string, unknown>): boolean {
  if (Object.hasOwn(bag, 'messages') && !Array.isArray(bag.messages))
    return true;
  if (Object.hasOwn(bag, 'handoff') && bag.handoff !== null) {
    const handoff = bag.handoff;
    if (!isPlainObject(handoff)) return true;
    const mode = Object.getOwnPropertyDescriptor(handoff, 'mode');
    if (!mode || !('value' in mode)) return true;
    if (mode.value !== 'BOT') return true;
  }
  for (const key of ['receiptAmountPointer', 'shippingApproval'])
    if (Object.hasOwn(bag, key) && bag[key] !== null) return true;
  return false;
}

/** Bounded fresh catalog-query demo snapshot, NOT a standalone claim.
 * Caller MUST already hold the ACTIVE reservation sender lock in a retained
 * transaction on this client and exactly prove the full recorded context.
 * RESTOCK presence does not prove ownership of that intent. Clear is only a
 * snapshot under those preconditions, not universal old-writer exclusion.
 * No transaction lifecycle, send ownership, time/window proof or marker writes.
 */
export class PostgresRestockClaimCollisionsStore {
  constructor(private readonly client: Pick<PoolClient, 'query'>) {}

  /** `topicKey` scopes the RESTOCK marker to the claimed subject (a sender may
   * hold several open topics); omitted keeps the sender-wide reading. */
  async readForSender(
    senderId: string,
    topicKey?: string,
  ): Promise<Readonly<{ action: 'clear' | 'hold' }>> {
    if (
      typeof senderId !== 'string' ||
      !senderId.trim() ||
      senderId !== senderId.trim()
    )
      return HOLD;
    try {
      const { rows, rowCount } = await this.client.query<{
        sender_id: string;
        data: unknown;
      }>(LOCK, [senderId]);
      // natural-language T7: the minimal agent writes no conversation row
      // for a customer who only asked about a product, so an absent row
      // (exactly zero) is an empty bag — no flow to collide with; the
      // durable markers below still decide. Any other shape holds.
      const absent = Array.isArray(rows) && rows.length === 0 && rowCount === 0;
      if (
        !absent &&
        (!Array.isArray(rows) ||
          rowCount !== 1 ||
          rows.length !== 1 ||
          rows[0]?.sender_id !== senderId)
      )
        return HOLD;
      const data: unknown = absent ? {} : rows[0].data;
      if (typeof data !== 'object' || data === null || Array.isArray(data))
        return HOLD;
      const prototype = Object.getPrototypeOf(data) as unknown;
      if (prototype !== Object.prototype && prototype !== null) return HOLD;
      const bag = data as Record<string, unknown>;
      if (
        activeConflict(bag) ||
        classifyRestockConversationLegacyMarker(
          // Classifier reads identity/data only, never lastMessageAt authority.
          { senderId, data: bag } as ConversationState,
          senderId,
        ) !== false
      )
        return HOLD;
      // All conversation values are consumed before the next await; none escape.
      const markers = await new PostgresSharedRouteMarkersStore(
        this.client,
      ).readForSender(senderId, topicKey);
      return markers.legacyRequestPending === false &&
        markers.restockIntentPresent === true
        ? CLEAR
        : HOLD;
    } catch {
      return HOLD;
    }
  }
}
