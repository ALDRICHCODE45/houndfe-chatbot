import { Logger } from '@nestjs/common';
import type { BackorderBot } from '../../backorders/domain/backorder';
import type { OrderHistoryResponse } from '../../chatbot-api/domain/dtos/sales.dto';
import { CustomerStateReader } from './customer-state.reader';

/**
 * natural-language T2 (S2): the per-turn read behind the snapshot and
 * getMyOrders. Each part is read independently and in parallel; a failing
 * part is `null` (logged without customer data), never a thrown turn.
 */
const SENDER = '5215550001111';
const NOW = new Date('2026-12-08T18:00:00.000Z');

const backorder = (status: BackorderBot['status']): BackorderBot =>
  ({
    id: `bo-${status}`,
    folio: 'BO-000002',
    status,
    productName: 'Alimento',
    variantName: null,
    quantity: 3,
    estimatedAt: '2026-12-11T18:00:00.000Z',
    reservedUntil: null,
  }) as BackorderBot;

const order = (over: Partial<OrderHistoryResponse>): OrderHistoryResponse =>
  ({
    saleId: 's',
    folio: 'V-1',
    deliveryStatus: 'PENDING',
    paymentState: 'PENDING',
    totalCents: 100,
    debtCents: 100,
    ...over,
  }) as OrderHistoryResponse;

describe('CustomerStateReader', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('reads active backorders by phone, open orders by phone and open restock requests', async () => {
    const listBackorders = jest
      .fn()
      .mockResolvedValue([backorder('WAITING'), backorder('CANCELLED')]);
    const getOrderHistory = jest.fn().mockResolvedValue([
      order({ folio: 'V-1' }),
      order({
        folio: 'V-2',
        paymentState: 'PAID',
        deliveryStatus: 'DELIVERED',
      }),
    ]);
    const openFor = jest
      .fn()
      .mockResolvedValue([{ productName: 'Arena', requestedQuantity: 2 }]);
    const reader = new CustomerStateReader({
      backorders: { listBackorders },
      orders: { getOrderHistory },
      restockRequests: { openFor },
      clock: () => NOW,
    });
    const state = await reader.read(SENDER);
    expect(listBackorders).toHaveBeenCalledWith({
      phoneCountryCode: '52',
      phone: '5550001111',
      status: 'WAITING,RESERVED',
    });
    expect(getOrderHistory).toHaveBeenCalledWith('5550001111', '52');
    expect(openFor).toHaveBeenCalledWith(SENDER);
    expect(state.readAt).toBe(NOW);
    expect(state.backorders?.map((b) => b.status)).toEqual(['WAITING']);
    expect(state.orders?.map((o) => o.folio)).toEqual(['V-1']);
    expect(state.restockRequests).toEqual([
      { productName: 'Arena', requestedQuantity: 2 },
    ]);
  });

  it('a failing part is null, the others stay, and the failure is logged without customer data', async () => {
    const reader = new CustomerStateReader({
      backorders: {
        listBackorders: jest.fn().mockRejectedValue(new Error('5550001111')),
      },
      orders: { getOrderHistory: jest.fn().mockResolvedValue([order({})]) },
      restockRequests: { openFor: jest.fn().mockRejectedValue(new Error()) },
      clock: () => NOW,
    });
    const state = await reader.read(SENDER);
    expect(state.backorders).toBeNull();
    expect(state.restockRequests).toBeNull();
    expect(state.orders).toHaveLength(1);
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('5550001111');
  });

  it('a throwing (not rejecting) port never breaks the read', async () => {
    const reader = new CustomerStateReader({
      backorders: {
        listBackorders: () => {
          throw new Error('sync');
        },
      },
      orders: {
        getOrderHistory: () => {
          throw new Error('sync');
        },
      },
      clock: () => NOW,
    });
    await expect(reader.read(SENDER)).resolves.toMatchObject({
      backorders: null,
      orders: null,
    });
  });

  it('a sender that is no Mexican WhatsApp phone reads no backend part', async () => {
    const listBackorders = jest.fn();
    const getOrderHistory = jest.fn();
    const reader = new CustomerStateReader({
      backorders: { listBackorders },
      orders: { getOrderHistory },
      clock: () => NOW,
    });
    const state = await reader.read('not-a-phone');
    expect(listBackorders).not.toHaveBeenCalled();
    expect(getOrderHistory).not.toHaveBeenCalled();
    expect(state.backorders).toBeNull();
    expect(state.orders).toBeNull();
  });

  it('without a restock port there are no tracked restock requests (empty, not unknown)', async () => {
    const reader = new CustomerStateReader({
      backorders: { listBackorders: jest.fn().mockResolvedValue([]) },
      orders: { getOrderHistory: jest.fn().mockResolvedValue([]) },
      clock: () => NOW,
    });
    expect((await reader.read(SENDER)).restockRequests).toEqual([]);
  });
});
