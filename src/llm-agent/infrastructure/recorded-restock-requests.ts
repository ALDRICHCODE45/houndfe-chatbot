import type { PostgresRestockApplicationContextStore } from '../../human-decisions/infrastructure/postgres-restock-application-context.store';
import type { OpenRestockRequestsPort } from '../application/customer-state.reader';
import type { OpenRestockRequest } from '../domain/customer-state';

const REQUESTS_MAX = 5;

/**
 * natural-language T2 (S2): the sender's open RESTOCK requests from the bot's
 * own records: ACTIVE reservations with a recorded backend receipt (the row
 * closes after the team's answer was applied and ACKed). Read-only SELECTs;
 * only the product name and the requested quantity leave this adapter. A row
 * the store holds (corrupt or inconsistent) is skipped; a failing read
 * rejects, so the caller treats the part as unknown.
 */
export class RecordedRestockRequests implements OpenRestockRequestsPort {
  constructor(
    private readonly store: Pick<
      PostgresRestockApplicationContextStore,
      'listRecordedRequestKeys' | 'readRecordedForSender'
    >,
  ) {}

  async openFor(senderId: string): Promise<readonly OpenRestockRequest[]> {
    const keys = (await this.store.listRecordedRequestKeys(senderId)).slice(
      0,
      REQUESTS_MAX,
    );
    const reads = await Promise.all(
      keys.map((requestKey) =>
        this.store.readRecordedForSender(senderId, { requestKey }),
      ),
    );
    return reads.flatMap((read) =>
      read.action === 'recorded'
        ? [
            {
              productName: read.context.reservation.intake.productName,
              requestedQuantity:
                read.context.reservation.intake.requestedQuantity,
            },
          ]
        : [],
    );
  }
}
