import { z } from 'zod';
import {
  validBulkQuantity,
  type BulkDisplayUnit,
} from '../../../chatbot-api/domain/dtos/bulk-quantity';
import type { ConversationGates } from '../../../conversation-gates/application/conversation-gates';

/**
 * The estimate reaches the customer inside the 24 h service window that
 * follows their last message, so a note older than two days can never be
 * used; it only has to outlive the human's answer.
 */
export const BACKORDER_QUANTITY_TTL_MS = 48 * 60 * 60 * 1000;
const ITEMS_MAX = 8;
const COUNT_MIN = 2;
const COUNT_MAX = 999;

const TOPIC = /^(?:variant|product):[0-9a-f-]{36}$/;
/**
 * natural-language T23 (S25c): a note for a product sold in bulk carries its
 * display `unit` (kg / l); its `quantity` is then the stated amount in that
 * unit (> 0, ≤ 999, up to 3 decimals) or null (nothing stated: the offer
 * still asks in kilos). Without `unit` it is the whole count 2–999.
 */
const itemSchema = z.union([
  z.strictObject({
    topic: z.string().regex(TOPIC),
    quantity: z.number().int().min(COUNT_MIN).max(COUNT_MAX),
  }),
  z.strictObject({
    topic: z.string().regex(TOPIC),
    quantity: z
      .number()
      .refine((value) => validBulkQuantity(value))
      .nullable(),
    unit: z.enum(['kg', 'l']),
  }),
]);
const payloadSchema = z.strictObject({
  items: z.array(itemSchema).max(ITEMS_MAX),
});

type NoteItem = {
  topic: string;
  quantity: number | null;
  unit?: BulkDisplayUnit;
};
type Notes = {
  items: NoteItem[];
  expiresAt: number;
};

const topicOf = (productId: string, variantId: string | null): string =>
  variantId === null ? `product:${productId}` : `variant:${variantId}`;

/**
 * S4 durable `backorder_quantity` gate: the unit count the customer stated
 * when the RESTOCK request was made, per product/variant topic. The RESTOCK
 * request stores no quantity, so this is where the count waits until the
 * team's estimate arrives (hours later) and the bot offers to schedule the
 * order. Only a count of two or more is a stated count («una» is as often an
 * article); anything else makes the bot ask.
 */
export class DurableBackorderQuantity {
  private readonly notes = new Map<string, Notes>();

  constructor(private readonly gates: ConversationGates) {
    gates.register({
      kind: 'backorder_quantity',
      read: (senderId) => {
        const notes = this.live(senderId);
        return notes === null || notes.items.length === 0
          ? null
          : {
              payload: { items: notes.items.map((item) => ({ ...item })) },
              expiresAt: notes.expiresAt,
            };
      },
      write: (senderId, state) => {
        if (state === null) {
          this.notes.delete(senderId);
          return true;
        }
        const parsed = payloadSchema.safeParse(state.payload);
        if (!parsed.success) {
          this.notes.delete(senderId);
          return false;
        }
        this.notes.set(senderId, {
          items: parsed.data.items,
          expiresAt: state.expiresAt,
        });
        return true;
      },
    });
  }

  /**
   * Remembers the stated count; an invalid count is ignored. T23 (S25c):
   * with a bulk `unit`, the amount in that unit (or null: unit only).
   */
  note(
    senderId: string,
    productId: string,
    variantId: string | null,
    quantity: number | null,
    unit?: BulkDisplayUnit,
  ): void {
    let item: NoteItem;
    const topic = topicOf(productId, variantId);
    if (unit === 'kg' || unit === 'l') {
      if (quantity !== null && !validBulkQuantity(quantity)) return;
      item = { topic, quantity, unit };
    } else {
      if (
        quantity === null ||
        !Number.isInteger(quantity) ||
        quantity < COUNT_MIN ||
        quantity > COUNT_MAX
      )
        return;
      item = { topic, quantity };
    }
    const kept = (this.live(senderId)?.items ?? []).filter(
      (other) => other.topic !== topic,
    );
    this.notes.set(senderId, {
      items: [...kept, item].slice(-ITEMS_MAX),
      expiresAt: this.gates.now() + BACKORDER_QUANTITY_TTL_MS,
    });
  }

  /** T23 (S25c): the bulk display unit noted for the topic, else null. */
  readUnit(
    senderId: string,
    productId: string,
    variantId: string | null,
  ): BulkDisplayUnit | null {
    const topic = topicOf(productId, variantId);
    return (
      this.live(senderId)?.items.find((item) => item.topic === topic)?.unit ??
      null
    );
  }

  read(
    senderId: string,
    productId: string,
    variantId: string | null,
  ): number | null {
    const topic = topicOf(productId, variantId);
    return (
      this.live(senderId)?.items.find((item) => item.topic === topic)
        ?.quantity ?? null
    );
  }

  /** Reads and removes the note (the offer carries its own copy). */
  take(
    senderId: string,
    productId: string,
    variantId: string | null,
  ): number | null {
    const quantity = this.read(senderId, productId, variantId);
    const notes = this.live(senderId);
    if (notes === null) return null;
    const topic = topicOf(productId, variantId);
    const items = notes.items.filter((item) => item.topic !== topic);
    if (items.length === 0) this.notes.delete(senderId);
    else this.notes.set(senderId, { ...notes, items });
    return quantity;
  }

  private live(senderId: string): Notes | null {
    const notes = this.notes.get(senderId);
    if (notes === undefined) return null;
    if (this.gates.now() >= notes.expiresAt) {
      this.notes.delete(senderId);
      return null;
    }
    return notes;
  }
}
