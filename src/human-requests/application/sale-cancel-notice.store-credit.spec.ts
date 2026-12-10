import { Logger } from '@nestjs/common';
import {
  parseFeedItem,
  type DeliveryOutcomeInput,
  type FeedItem,
  type RecordDeliveryOutcomeResult,
} from '../../chatbot-api/domain/dtos/human-requests.dto';
import type { CustomerStyle } from '../../customer-profile/domain/notice-style';
import { InMemoryHumanRequestFeedStore } from '../infrastructure/in-memory-human-request-feed.store';
import { HumanRequestDeliveryService } from './human-request-delivery.service';
import { SaleCancelNoticeService } from './sale-cancel-notice.service';

/**
 * natural-language T19i (S23; backend contract T4): the feed notices of a
 * cancelled sale say which part went back to the store credit balance
 * (`refund.storeCreditedCents`) and which part the team refunds in money;
 * a refund the team moved to store credit (`refund.settled` with method /
 * destination STORE_CREDIT) says so instead of a bank refund.
 */
const SENDER = '5215550001111';
const REF = `wa:${SENDER}`;
const SALE = '8c1d0000-1111-4222-8333-444455556666';
const FOLIO = 'A-2612-000031';
const NOW = new Date('2026-12-10T20:16:00.000Z');
const TU: CustomerStyle = { register: 'tu', emojis: false, tone: 'casual' };

const common = {
  saleId: SALE,
  folio: FOLIO,
  branchName: 'Centro',
  customerFirstName: 'Rosa',
  phoneCountryCode: '52',
  phone: '5550001111',
  conversationRef: REF,
};

const wire = (
  deliveryId: string,
  type: string,
  payload: Record<string, unknown>,
) => ({
  cursor: `00000000${deliveryId.padStart(4, '0')}`,
  deliveryId,
  type,
  requestId: null,
  saleId: SALE,
  conversationRef: REF,
  notBefore: null,
  expiresAt: null,
  payload: { ...common, ...payload },
});

const refund = (credited: number, pending: number, destination: unknown) => ({
  refundId: 'cmw1',
  paidCents: credited + pending,
  deductions: [],
  netCents: credited + pending,
  storeCreditedCents: credited,
  refundPendingCents: pending,
  destination,
});

const parsed = (raw: unknown): FeedItem => {
  const item = parseFeedItem(raw);
  if (item === null) throw new Error('item did not parse');
  return item;
};

const harness = () => {
  const store = new InMemoryHumanRequestFeedStore();
  const acks: Array<{ deliveryId: string; body: DeliveryOutcomeInput }> = [];
  const texts: Array<{ to: string; text: string }> = [];
  const state = { style: null as CustomerStyle | null };
  let attempt = 0;
  const handler = new SaleCancelNoticeService({
    isWindowOpen: () => Promise.resolve(true),
    customerStyle: () => Promise.resolve(state.style),
    recordNotice: () => undefined,
    cancellationStillPending: () => Promise.resolve(true),
  });
  const service = new HumanRequestDeliveryService(
    {
      store,
      client: {
        recordDeliveryOutcome: (deliveryId, body) => {
          acks.push({ deliveryId, body });
          return Promise.resolve<RecordDeliveryOutcomeResult>({
            kind: 'ok',
            response: {
              deliveryId,
              outcome: body.outcome,
              attemptId: body.attemptId,
              ackReceivedAt: null,
            },
          });
        },
        listPendingDeliveries: () => Promise.resolve({ kind: 'ok', items: [] }),
      },
      sender: {
        sendText: (message) => {
          texts.push(message);
          return Promise.resolve({
            providerMessageId: `wamid.t${texts.length}`,
          });
        },
      },
      handoff: { isHumanMode: () => Promise.resolve(false) },
      isWindowOpen: () => Promise.resolve(true),
      customerStyle: () => Promise.resolve(state.style),
      saleCancel: handler,
    },
    {
      clock: () => NOW,
      random: () => 1,
      newAttemptId: () => {
        attempt += 1;
        return `00000000-0000-4000-8000-${String(attempt).padStart(12, '0')}`;
      },
    },
  );
  return { texts, acks, state, service };
};

const settlement = (amountCents: number, method: string) => ({
  amountCents,
  method,
  reference: method === 'STORE_CREDIT' ? null : 'SPEI 1',
  settledAt: '2026-12-11T16:30:00.000Z',
});

const settled = (patch: Record<string, unknown>) =>
  wire('1', 'refund.settled', {
    refundId: 'cmw1',
    amountCents: 79900,
    method: 'BANK_TRANSFER',
    reference: 'SPEI 1',
    settledAt: '2026-12-11T16:30:00.000Z',
    destination: BANK,
    ...patch,
  });

const BANK = {
  type: 'BANK_TRANSFER',
  holderName: 'Juan Pérez',
  bankName: 'BBVA MEXICO',
  clabeLast4: '1234',
};

describe('store credit in the cancel notices (T19i)', () => {
  beforeEach(() => {
    for (const method of ['log', 'warn', 'debug'] as const)
      jest.spyOn(Logger.prototype, method).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('parser: storeCreditedCents is kept only when something went back to the balance', () => {
    expect(
      parseFeedItem(
        wire('1', 'sale.canceled_by_staff', {
          canceledAt: '2026-12-10T20:15:00.000Z',
          refund: refund(70000, 9900, null),
        }),
      ),
    ).toMatchObject({
      payload: { refundPendingCents: 9900, storeCreditedCents: 70000 },
    });
    const bankOnly = parsed(
      wire('2', 'sale.canceled_by_staff', {
        canceledAt: '2026-12-10T20:15:00.000Z',
        refund: refund(0, 9900, null),
      }),
    );
    expect('payload' in bankOnly ? bankOnly.payload : null).not.toHaveProperty(
      'storeCreditedCents',
    );
  });

  it('sale.canceled_by_staff of a sale paid partly with store credit: balance part + money part', async () => {
    const h = harness();
    await h.service.accept(
      parsed(
        wire('1', 'sale.canceled_by_staff', {
          canceledAt: '2026-12-10T20:15:00.000Z',
          refund: refund(70000, 9900, null),
        }),
      ),
    );
    expect(h.texts[0].text).toBe(
      'El equipo canceló su pedido *A-2612-000031*. Le regresamos $700.00 a su saldo a favor y el equipo le reembolsa $99.00; le aviso cuando quede.',
    );
  });

  it('sale.cancel_approved with a STORE_CREDIT destination: «Le abonamos $X como saldo a favor…» (usted and tú)', async () => {
    const approved = (id: string) =>
      parsed(
        wire(id, 'sale.cancel_approved', {
          requestId: 'req-1',
          requestFolio: 'S-000241',
          canceledAt: '2026-12-10T20:15:00.000Z',
          cancelReason: 'CUSTOMER_REQUEST',
          refund: refund(45900, 0, { type: 'STORE_CREDIT' }),
        }),
      );
    const h = harness();
    await h.service.accept(approved('1'));
    h.state.style = TU;
    await h.service.accept(approved('2'));
    expect(h.texts.map((m) => m.text)).toEqual([
      'El equipo aprobó la cancelación de su pedido *A-2612-000031*. Le abonamos $459.00 como saldo a favor; lo puede usar en su próxima compra.',
      'El equipo aprobó la cancelación de tu pedido *A-2612-000031*. Te abonamos $459.00 como saldo a favor; lo puedes usar en tu próxima compra.',
    ]);
  });

  it('sale.cancel_approved to the bank keeps today’s copy', async () => {
    const h = harness();
    await h.service.accept(
      parsed(
        wire('1', 'sale.cancel_approved', {
          requestId: 'req-1',
          requestFolio: 'S-000241',
          canceledAt: '2026-12-10T20:15:00.000Z',
          refund: refund(0, 89800, BANK),
        }),
      ),
    );
    expect(h.texts[0].text).toBe(
      'El equipo aprobó la cancelación de su pedido *A-2612-000031*. El equipo le reembolsa $898.00 a la cuenta terminación 1234; le aviso cuando quede.',
    );
  });

  it('refund.settled moved to store credit by the team: «el equipo le abonó $X … como saldo a favor»', async () => {
    const h = harness();
    await h.service.accept(
      parsed(
        wire('1', 'refund.settled', {
          refundId: 'cmw1',
          amountCents: 79900,
          method: 'STORE_CREDIT',
          reference: null,
          settledAt: '2026-12-11T16:30:00.000Z',
          destination: { type: 'STORE_CREDIT' },
          settlements: [settlement(79900, 'STORE_CREDIT')],
        }),
      ),
    );
    expect(h.texts[0].text).toBe(
      'Listo, el equipo le abonó $799.00 de su pedido *A-2612-000031* como saldo a favor; lo puede usar en su próxima compra.',
    );
  });

  it('refund.settled to the bank keeps today’s copy', async () => {
    const h = harness();
    await h.service.accept(
      parsed(
        wire('1', 'refund.settled', {
          refundId: 'cmw1',
          amountCents: 79900,
          method: 'BANK_TRANSFER',
          reference: 'SPEI 1',
          settledAt: '2026-12-11T16:30:00.000Z',
          destination: BANK,
          settlements: [settlement(79900, 'BANK_TRANSFER')],
        }),
      ),
    );
    expect(h.texts[0].text).toBe(
      'Listo, el equipo ya le reembolsó $799.00 de su pedido *A-2612-000031* a la cuenta terminación 1234.',
    );
  });
});

describe('refund.settled of a split refund (T19j W3; contract T4.1)', () => {
  beforeEach(() => {
    for (const method of ['log', 'warn', 'debug'] as const)
      jest.spyOn(Logger.prototype, method).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('amountCents is the whole net: the account line is the BANK_TRANSFER sum, the balance part apart', async () => {
    const h = harness();
    await h.service.accept(
      parsed(
        settled({
          settlements: [
            settlement(70000, 'STORE_CREDIT'),
            settlement(9900, 'BANK_TRANSFER'),
          ],
        }),
      ),
    );
    expect(h.texts[0].text).toBe(
      'Listo, el equipo ya le reembolsó $99.00 de su pedido *A-2612-000031* a la cuenta terminación 1234; además, $700.00 volvieron a su saldo a favor.',
    );
  });

  it('tú pair of the split notice', async () => {
    const h = harness();
    h.state.style = TU;
    await h.service.accept(
      parsed(
        settled({
          settlements: [
            settlement(70000, 'STORE_CREDIT'),
            settlement(9900, 'BANK_TRANSFER'),
          ],
        }),
      ),
    );
    expect(h.texts[0].text).toBe(
      'Listo, el equipo ya te reembolsó $99.00 de tu pedido *A-2612-000031* a la cuenta terminación 1234; además, $700.00 volvieron a tu saldo a favor.',
    );
  });

  it('several bank payments are summed (no balance part: today’s copy)', async () => {
    const h = harness();
    await h.service.accept(
      parsed(
        settled({
          settlements: [
            settlement(40000, 'BANK_TRANSFER'),
            settlement(39900, 'BANK_TRANSFER'),
          ],
        }),
      ),
    );
    expect(h.texts[0].text).toBe(
      'Listo, el equipo ya le reembolsó $799.00 de su pedido *A-2612-000031* a la cuenta terminación 1234.',
    );
  });

  it('part paid to the account, the rest moved to the balance by the team', async () => {
    const h = harness();
    await h.service.accept(
      parsed(
        settled({
          method: 'STORE_CREDIT',
          reference: null,
          destination: { type: 'STORE_CREDIT' },
          settlements: [
            settlement(40000, 'BANK_TRANSFER'),
            settlement(39900, 'STORE_CREDIT'),
          ],
        }),
      ),
    );
    expect(h.texts[0].text).toBe(
      'Listo, el equipo ya le reembolsó $400.00 de su pedido *A-2612-000031*; además, $399.00 volvieron a su saldo a favor.',
    );
  });

  it.each([
    ['absent', undefined],
    ['empty', []],
    ['malformed', [{ amountCents: 'x', method: 'BANK_TRANSFER' }]],
  ])(
    'settlements %s: neutral wording, no possibly wrong amount',
    async (_label, settlements) => {
      const h = harness();
      await h.service.accept(
        parsed(settled(settlements === undefined ? {} : { settlements })),
      );
      expect(h.texts[0].text).toBe(
        'Listo, el equipo ya liquidó el reembolso de su pedido *A-2612-000031*.',
      );
    },
  );

  it('moved to the balance without settlements: neutral, with how to use it', async () => {
    const h = harness();
    h.state.style = TU;
    await h.service.accept(
      parsed(
        settled({
          method: 'STORE_CREDIT',
          reference: null,
          destination: { type: 'STORE_CREDIT' },
        }),
      ),
    );
    expect(h.texts[0].text).toBe(
      'Listo, el equipo abonó a tu saldo a favor el reembolso de tu pedido *A-2612-000031*; lo puedes usar en tu próxima compra.',
    );
  });
});

/**
 * natural-language T19l (S23; backend answer L80): a generic `TRANSFER`
 * settlement is money refunded, but only `BANK_TRANSFER` guarantees the
 * account the customer gave → «por transferencia», never «la cuenta
 * terminación 1234», for the `TRANSFER` part; every non-zero part is named.
 */
describe('refund.settled with a generic TRANSFER part (T19l; L80)', () => {
  beforeEach(() => {
    for (const method of ['log', 'warn', 'debug'] as const)
      jest.spyOn(Logger.prototype, method).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const notice = async (
    settlements: unknown[],
    patch: Record<string, unknown> = {},
  ) => {
    const texts: string[] = [];
    for (const style of [null, TU]) {
      const h = harness();
      h.state.style = style;
      await h.service.accept(parsed(settled({ settlements, ...patch })));
      texts.push(h.texts[0].text);
    }
    return texts;
  };

  it('parser: TRANSFER is its own part (not the account part)', () => {
    expect(
      parseFeedItem(
        settled({
          settlements: [
            settlement(70000, 'STORE_CREDIT'),
            settlement(5000, 'BANK_TRANSFER'),
            settlement(3000, 'TRANSFER'),
            settlement(1900, 'CASH'),
          ],
        }),
      ),
    ).toMatchObject({
      payload: {
        clabeLast4: '1234',
        parts: {
          bankCents: 5000,
          transferCents: 3000,
          creditCents: 70000,
          otherCents: 1900,
        },
      },
    });
  });

  it('only TRANSFER, with a known account: «por transferencia», no account digits', async () => {
    const texts = await notice([settlement(79900, 'TRANSFER')]);
    expect(texts).toEqual([
      'Listo, el equipo ya le reembolsó $799.00 de su pedido *A-2612-000031* por transferencia.',
      'Listo, el equipo ya te reembolsó $799.00 de tu pedido *A-2612-000031* por transferencia.',
    ]);
    for (const text of texts) expect(text).not.toContain('1234');
  });

  it('BANK_TRANSFER + TRANSFER: each part named, the account only for the BANK_TRANSFER part', async () => {
    expect(
      await notice([
        settlement(40000, 'BANK_TRANSFER'),
        settlement(39900, 'TRANSFER'),
      ]),
    ).toEqual([
      'Listo, el equipo ya le reembolsó $799.00 de su pedido *A-2612-000031*: $400.00 a la cuenta terminación 1234 y $399.00 por transferencia.',
      'Listo, el equipo ya te reembolsó $799.00 de tu pedido *A-2612-000031*: $400.00 a la cuenta terminación 1234 y $399.00 por transferencia.',
    ]);
  });

  it('balance + TRANSFER: «por transferencia»; además the balance part', async () => {
    expect(
      await notice([
        settlement(70000, 'STORE_CREDIT'),
        settlement(9900, 'TRANSFER'),
      ]),
    ).toEqual([
      'Listo, el equipo ya le reembolsó $99.00 de su pedido *A-2612-000031* por transferencia; además, $700.00 volvieron a su saldo a favor.',
      'Listo, el equipo ya te reembolsó $99.00 de tu pedido *A-2612-000031* por transferencia; además, $700.00 volvieron a tu saldo a favor.',
    ]);
  });

  it('every part: account, transfer, other means and balance', async () => {
    expect(
      await notice([
        settlement(70000, 'STORE_CREDIT'),
        settlement(5000, 'BANK_TRANSFER'),
        settlement(3000, 'TRANSFER'),
        settlement(1900, 'CASH'),
      ]),
    ).toEqual([
      'Listo, el equipo ya le reembolsó $99.00 de su pedido *A-2612-000031*: $50.00 a la cuenta terminación 1234, $30.00 por transferencia y $19.00 por otro medio; además, $700.00 volvieron a su saldo a favor.',
      'Listo, el equipo ya te reembolsó $99.00 de tu pedido *A-2612-000031*: $50.00 a la cuenta terminación 1234, $30.00 por transferencia y $19.00 por otro medio; además, $700.00 volvieron a tu saldo a favor.',
    ]);
  });

  it('BANK_TRANSFER + other means: both parts named', async () => {
    expect(
      await notice([
        settlement(40000, 'BANK_TRANSFER'),
        settlement(39900, 'CASH'),
      ]),
    ).toEqual([
      'Listo, el equipo ya le reembolsó $799.00 de su pedido *A-2612-000031*: $400.00 a la cuenta terminación 1234 y $399.00 por otro medio.',
      'Listo, el equipo ya te reembolsó $799.00 de tu pedido *A-2612-000031*: $400.00 a la cuenta terminación 1234 y $399.00 por otro medio.',
    ]);
  });

  it('account digits unknown: BANK_TRANSFER + TRANSFER are one transfer part', async () => {
    expect(
      await notice(
        [settlement(40000, 'BANK_TRANSFER'), settlement(39900, 'TRANSFER')],
        { destination: null },
      ),
    ).toEqual([
      'Listo, el equipo ya le reembolsó $799.00 de su pedido *A-2612-000031* por transferencia.',
      'Listo, el equipo ya te reembolsó $799.00 de tu pedido *A-2612-000031* por transferencia.',
    ]);
  });

  it('unchanged: only BANK_TRANSFER (with and without the account) and only other means', async () => {
    expect(await notice([settlement(79900, 'BANK_TRANSFER')])).toEqual([
      'Listo, el equipo ya le reembolsó $799.00 de su pedido *A-2612-000031* a la cuenta terminación 1234.',
      'Listo, el equipo ya te reembolsó $799.00 de tu pedido *A-2612-000031* a la cuenta terminación 1234.',
    ]);
    expect(
      await notice([settlement(79900, 'BANK_TRANSFER')], { destination: null }),
    ).toEqual([
      'Listo, el equipo ya le reembolsó $799.00 de su pedido *A-2612-000031*.',
      'Listo, el equipo ya te reembolsó $799.00 de tu pedido *A-2612-000031*.',
    ]);
    expect(await notice([settlement(79900, 'CASH')])).toEqual([
      'Listo, el equipo ya le reembolsó $799.00 de su pedido *A-2612-000031*.',
      'Listo, el equipo ya te reembolsó $799.00 de tu pedido *A-2612-000031*.',
    ]);
  });

  it('unchanged: only STORE_CREDIT', async () => {
    expect(
      await notice([settlement(79900, 'STORE_CREDIT')], {
        method: 'STORE_CREDIT',
        reference: null,
        destination: { type: 'STORE_CREDIT' },
      }),
    ).toEqual([
      'Listo, el equipo le abonó $799.00 de su pedido *A-2612-000031* como saldo a favor; lo puede usar en su próxima compra.',
      'Listo, el equipo te abonó $799.00 de tu pedido *A-2612-000031* como saldo a favor; lo puedes usar en tu próxima compra.',
    ]);
  });
});
