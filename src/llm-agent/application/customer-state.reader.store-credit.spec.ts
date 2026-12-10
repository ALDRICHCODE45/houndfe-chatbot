import { Logger } from '@nestjs/common';
import { ChatbotApiError } from '../../chatbot-api/domain/errors';
import { customerStateContext } from '../domain/customer-state';
import { CustomerStateReader } from './customer-state.reader';

/**
 * natural-language T19i (S23): with the by-phone port wired (flag on) the
 * snapshot carries the store credit balance; without it nothing changes.
 */
const SENDER = '5215550001111';
const customer = (extra: Record<string, unknown>) => ({
  found: true,
  customer: {
    customerId: 'c1',
    firstName: 'Ana',
    lastName: null,
    phoneCountryCode: '52',
    phone: '5550001111',
    preferredPaymentMethod: null,
    address: null,
    ...extra,
  },
});

describe('CustomerStateReader store credit (T19i)', () => {
  beforeEach(() =>
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('reads the balance by phone (52 + 10 digits)', async () => {
    const getCustomerByPhone = jest
      .fn()
      .mockResolvedValue(customer({ storeCreditBalanceCents: 45900 }));
    const state = await new CustomerStateReader({
      customers: { getCustomerByPhone },
    }).read(SENDER);
    expect(getCustomerByPhone).toHaveBeenCalledWith('52', '5550001111');
    expect(state.storeCreditBalanceCents).toBe(45900);
  });

  it('a customer not found has no balance (0); an older backend (no key) is unknown (null); a failed read is null', async () => {
    const read = (value: unknown) =>
      new CustomerStateReader({
        customers: {
          getCustomerByPhone: jest.fn(() =>
            value instanceof Error
              ? Promise.reject(value)
              : Promise.resolve(value as never),
          ),
        },
      }).read(SENDER);
    expect(
      (await read({ found: false, customer: null })).storeCreditBalanceCents,
    ).toBe(0);
    expect((await read(customer({}))).storeCreditBalanceCents).toBeNull();
    expect(
      (await read(new ChatbotApiError('x', 503, {}, null)))
        .storeCreditBalanceCents,
    ).toBeNull();
  });

  it('not wired (flag off): no balance key at all (snapshot unchanged)', async () => {
    const state = await new CustomerStateReader({}).read(SENDER);
    expect(state).not.toHaveProperty('storeCreditBalanceCents');
  });
});

describe('snapshot context: store credit (T19j W5)', () => {
  const base = {
    readAt: new Date('2026-12-10T18:00:00.000Z'),
    backorders: [],
    orders: [],
    restockRequests: [],
  };

  it('an unknown balance (wired, unreadable) is listed as not read, so the model never says there is none', () => {
    const context = customerStateContext(
      { ...base, storeCreditBalanceCents: null },
      null,
    );
    expect(context).toContain('- No se pudo consultar: saldo a favor.');
    expect(context).not.toContain('Sin saldo a favor');
    // The three read parts still say they are empty.
    expect(context).toContain(
      '- Sin pedidos apartados, pedidos en curso ni consultas de reposición abiertas.',
    );
  });

  it('with other parts unread too, the balance joins the same list', () => {
    const context = customerStateContext(
      { ...base, orders: null, storeCreditBalanceCents: null },
      null,
    );
    expect(context).toContain(
      '- No se pudo consultar: pedidos, saldo a favor.',
    );
  });

  it('still holds: a known balance is a fact; not wired (flag off) adds nothing', () => {
    expect(
      customerStateContext({ ...base, storeCreditBalanceCents: 45900 }, null),
    ).toContain('- Saldo a favor: $459.00 (lo puede usar en sus pedidos).');
    expect(
      customerStateContext({ ...base, storeCreditBalanceCents: 0 }, null),
    ).toContain('- Sin saldo a favor.');
    const off = customerStateContext(base, null);
    expect(off).not.toContain('saldo a favor');
    expect(off).not.toContain('No se pudo consultar');
  });
});
