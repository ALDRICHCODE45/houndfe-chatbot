import {
  isShippingChargeReviewRequesterDue,
  OPEN_SHIPPING_CHARGE_REVIEW_STATUSES,
  type ShippingChargeReviewPollPolicy,
  type ShippingChargeReviewRequesterPatch,
  type ShippingChargeReviewRequesterRow,
  type ShippingChargeReviewRequesterStatus,
  type ShippingChargeReviewRequesterStore,
} from '../domain/shipping-charge-review-requester';

/** Spec fake with the same CAS and slot semantics as the Postgres store.
 * Sharing one instance across "restarts" models the durable table. */
export class InMemoryShippingChargeReviewRequesterStore implements ShippingChargeReviewRequesterStore {
  readonly rows = new Map<string, ShippingChargeReviewRequesterRow>();

  findPending(
    senderId: string,
    pinsKey: string,
  ): Promise<ShippingChargeReviewRequesterRow | null> {
    for (const row of this.rows.values())
      if (
        row.senderId === senderId &&
        row.pinsKey === pinsKey &&
        row.status === 'PENDING'
      )
        return Promise.resolve(structuredClone(row));
    return Promise.resolve(null);
  }

  async insertOrGet(
    row: ShippingChargeReviewRequesterRow,
  ): Promise<ShippingChargeReviewRequesterRow> {
    const existing = this.rows.get(row.sourceRequestId);
    if (existing) return structuredClone(existing);
    if (row.status === 'PENDING') {
      const pending = await this.findPending(row.senderId, row.pinsKey);
      if (pending) return pending;
    }
    if (OPEN_SHIPPING_CHARGE_REVIEW_STATUSES.includes(row.status))
      for (const other of this.rows.values())
        if (
          other.senderId === row.senderId &&
          other.decisionId.toLowerCase() === row.decisionId.toLowerCase() &&
          OPEN_SHIPPING_CHARGE_REVIEW_STATUSES.includes(other.status)
        )
          return structuredClone(other);
    this.rows.set(row.sourceRequestId, structuredClone(row));
    return structuredClone(row);
  }

  transition(
    sourceRequestId: string,
    from: ShippingChargeReviewRequesterStatus,
    patch: ShippingChargeReviewRequesterPatch,
  ): Promise<ShippingChargeReviewRequesterRow | null> {
    const live = this.rows.get(sourceRequestId);
    if (!live || live.status !== from) return Promise.resolve(null);
    const next = { ...live, ...structuredClone(patch) };
    this.rows.set(sourceRequestId, next);
    return Promise.resolve(structuredClone(next));
  }

  listDue(
    now: string,
    limit: number,
    policy: ShippingChargeReviewPollPolicy,
  ): Promise<ShippingChargeReviewRequesterRow[]> {
    const nowMs = Date.parse(now);
    const due = [...this.rows.values()]
      .filter((row) => isShippingChargeReviewRequesterDue(row, nowMs, policy))
      .sort(
        (a, b) =>
          (a.lastPolledAt === null ? -1 : Date.parse(a.lastPolledAt)) -
            (b.lastPolledAt === null ? -1 : Date.parse(b.lastPolledAt)) ||
          Date.parse(a.createdAt) - Date.parse(b.createdAt),
      );
    return Promise.resolve(due.slice(0, limit).map((r) => structuredClone(r)));
  }
}
