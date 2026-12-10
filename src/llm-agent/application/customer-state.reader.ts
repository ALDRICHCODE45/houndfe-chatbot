import { Logger } from '@nestjs/common';
import type { BackorderClient } from '../../backorders/domain/backorder';
import type { ChatbotApiClient } from '../../chatbot-api/domain/chatbot-api.client';
import { storeCreditBalanceOf } from '../../chatbot-api/domain/dtos/customers.dto';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import { parseMexicanWhatsAppPhone } from '../../sale-flow/domain/mexican-whatsapp-phone';
import { isActiveBackorder } from '../domain/backorder-copy';
import {
  isOpenOrder,
  type CustomerState,
  type OpenRestockRequest,
} from '../domain/customer-state';

/** The bot's own record of RESTOCK requests the team has not closed. */
export interface OpenRestockRequestsPort {
  openFor(senderId: string): Promise<readonly OpenRestockRequest[]>;
}

export interface CustomerStateReaderPorts {
  /** `GET /chatbot-api/backorders` by phone (contract: restock-backorder). */
  backorders?: Pick<BackorderClient, 'listBackorders'>;
  /** `GET /chatbot-api/customers/by-phone/:phone/orders` (last 5 confirmed). */
  orders?: Pick<ChatbotApiClient, 'getOrderHistory'>;
  /** Absent: the bot tracks no restock request (none is reported). */
  restockRequests?: OpenRestockRequestsPort;
  /** natural-language T19i: `GET /chatbot-api/customers/by-phone` for the
   *  store credit balance; wired only with CHATBOT_API_CANCEL_V2 (absent:
   *  no balance in the snapshot). */
  customers?: Pick<ChatbotApiClient, 'getCustomerByPhone'>;
  clock?: () => Date;
}

/** Same query as the deterministic backorder status route (S8). */
const ACTIVE_STATUSES = 'WAITING,RESERVED';

/**
 * natural-language T2 (S2): reads, once per model turn, what the customer
 * has open: active backorders and open placed orders from the backend, open
 * RESTOCK requests from the bot's records. The three reads run in parallel;
 * each failure is logged (status/code only, never customer data) and leaves
 * its part `null`. Never throws and writes nothing.
 */
export class CustomerStateReader {
  private readonly logger = new Logger(CustomerStateReader.name);
  private readonly clock: () => Date;

  constructor(private readonly ports: CustomerStateReaderPorts) {
    this.clock = ports.clock ?? (() => new Date());
  }

  async read(senderId: string): Promise<CustomerState> {
    const readAt = this.clock();
    const phone = parseMexicanWhatsAppPhone(senderId);
    const { backorders, orders, restockRequests, customers } = this.ports;
    const [active, open, restock, credit] = await Promise.all([
      this.part('backorders', async () => {
        if (backorders === undefined || phone === null) return null;
        const items = await backorders.listBackorders({
          phoneCountryCode: phone.phoneCountryCode,
          phone: phone.phone,
          status: ACTIVE_STATUSES,
        });
        return items.filter(isActiveBackorder);
      }),
      this.part('orders', async () => {
        if (orders === undefined || phone === null) return null;
        const history = await orders.getOrderHistory(
          phone.phone,
          phone.phoneCountryCode,
        );
        return history.filter(isOpenOrder);
      }),
      this.part('restock requests', async () =>
        restockRequests === undefined
          ? []
          : [...(await restockRequests.openFor(senderId))],
      ),
      this.part('store credit', async () =>
        customers === undefined || phone === null
          ? null
          : storeCreditBalanceOf(
              await customers.getCustomerByPhone(
                phone.phoneCountryCode,
                phone.phone,
              ),
            ),
      ),
    ]);
    return {
      readAt,
      backorders: active,
      orders: open,
      restockRequests: restock,
      ...(customers === undefined ? {} : { storeCreditBalanceCents: credit }),
    };
  }

  private async part<T>(
    what: string,
    read: () => Promise<T | null>,
  ): Promise<T | null> {
    try {
      return await read();
    } catch (error) {
      const status = error instanceof ChatbotApiError ? error.statusCode : null;
      const code = error instanceof ChatbotApiError ? error.errorCode : null;
      this.logger.warn(
        `customer state ${what} not read: status=${status ?? 'none'} code=${code ?? 'none'}`,
      );
      return null;
    }
  }
}
