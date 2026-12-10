/**
 * natural-language T23 (S25c): the backorder offered after a RESTOCK estimate
 * for a product sold in bulk. `POST /chatbot-api/backorders` takes the bulk
 * `quantity` in kilos (up to 3 decimals; backend doc 73 §10.7) and answers
 * in grams with `quantityScale` / `displayUnit` / `quantityDisplay`. The bot
 * asks and confirms in kilos («2.5 kg»), never in pieces. A product sold by
 * unit keeps the exact flow (existing behavior).
 */
import type {
  BackorderBot,
  CreateBackorderInput,
  CreateBackorderResult,
} from '../../backorders/domain/backorder';
import { ConversationGates } from '../../conversation-gates/application/conversation-gates';
import { InMemoryConversationGateStore } from '../../conversation-gates/infrastructure/in-memory-conversation-gate.store';
import { BackorderGates } from './gates/backorder.gates';
import { MinimalBackorderOfferService } from './minimal-backorder-offer.service';

const SENDER = '5215512349901';
const DECISION = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const PRODUCT = '99999999-9999-4999-8999-999999999999';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const T0 = Date.parse('2026-11-20T12:00:00.000Z');
const ESTIMATED_AT = '2026-11-27T03:00:00.000Z';
const SCHEDULE = `backorder:schedule:${DECISION}`;

/** Backend read of a bulk backorder: grams + display fields. */
const bulkBackorder = (grams: number, display: string) =>
  ({
    id: '8c1d0000-1111-4222-8333-444455556666',
    folio: 'BO-000020',
    status: 'WAITING',
    productId: PRODUCT,
    productName: 'Croqueta a Granel Cachorro',
    variantId: null,
    variantName: null,
    quantity: grams,
    quantityScale: 1000,
    displayUnit: 'kg',
    quantityDisplay: display,
    referencePriceCents: 8500,
    currentPriceCents: null,
    finalPriceCents: null,
    scheduledAt: '2026-11-20T12:00:00.000Z',
    estimatedAt: ESTIMATED_AT,
    estimatedArrivalDays: 7,
    reservedAt: null,
    reservedUntil: null,
    reminderAt: null,
    queuePosition: 1,
    saleId: null,
    cancelledByKind: null,
    cancelReason: null,
    branchName: 'Centro',
    customerFirstName: 'Rosa',
  }) as BackorderBot;

function world(created: BackorderBot) {
  const store = new InMemoryConversationGateStore(() => new Date(T0));
  const createBackorder = jest
    .fn<Promise<CreateBackorderResult>, [CreateBackorderInput, string]>()
    .mockResolvedValue({ created: true, backorder: created });
  const gates = new ConversationGates(store, () => T0);
  const team = {
    askTeam: jest
      .fn<Promise<never>, [{ question: string }]>()
      .mockResolvedValue({ kind: 'registered' } as never),
  };
  const service = new MinimalBackorderOfferService({
    backorders: {
      createBackorder,
      getBackorder: jest.fn(),
      listBackorders: jest.fn().mockResolvedValue([]),
      cancelBackorder: jest.fn(),
    },
    chatbotApi: {
      getCustomerCheckoutContext: jest.fn().mockResolvedValue({
        status: 'unique',
        customer: { customerId: CUSTOMER, firstName: 'Rosa', lastName: null },
        addresses: [],
        nextAfterAddressId: null,
      }),
    },
    gates: new BackorderGates(gates),
    team,
    clock: () => T0,
  });
  const turn = async (input: { text: string; interactiveReplyId?: string }) => {
    await gates.begin(SENDER);
    const result = await service.handle({ senderId: SENDER, ...input });
    await gates.settle(SENDER);
    return result;
  };
  const arm = (extra: Record<string, unknown>) =>
    service.arm({
      senderId: SENDER,
      decisionId: DECISION,
      productId: PRODUCT,
      variantId: null,
      productName: 'Croqueta a Granel Cachorro',
      estimatedAt: ESTIMATED_AT,
      statedQuantity: null,
      ...extra,
    });
  return { service, gates, store, createBackorder, turn, arm, team };
}
const replyOf = (turn: { kind: string; reply?: string } | null): string =>
  turn?.kind === 'reply' ? (turn.reply ?? '') : '';

const SCHEDULED_BULK =
  'Listo, quedó agendado su pedido *BO-000020*:\n• Croqueta a Granel Cachorro\n   2.5 kg × $85.00 = *$212.50*\n\nLe aviso en cuanto llegue (aprox. el 26 de noviembre); no paga nada hasta entonces.';

describe('bulk backorder offer in kilos (T23/S25c)', () => {
  it('a tap schedules the stated 2.5 kg as quantity 2.5 and confirms in kilos', async () => {
    const w = world(bulkBackorder(2500, '2.500'));
    await expect(
      w.arm({ statedQuantity: 2.5, quantityUnit: 'kg' }),
    ).resolves.toBe(true);
    const turn = await w.turn({
      text: 'Sí, apártamelo',
      interactiveReplyId: SCHEDULE,
    });
    expect(w.createBackorder).toHaveBeenCalledTimes(1);
    expect(w.createBackorder.mock.calls[0][0].quantity).toBe(2.5);
    expect(replyOf(turn)).toBe(SCHEDULED_BULK);
  });

  it('the offer keeps the unit across a restart (durable row)', async () => {
    const w = world(bulkBackorder(500, '0.500'));
    await w.arm({ statedQuantity: 0.5, quantityUnit: 'kg' });
    await expect(w.store.get(SENDER, 'backorder_offer')).resolves.toMatchObject(
      {
        payload: { statedQuantity: 0.5, quantityUnit: 'kg' },
      },
    );
  });

  it('no stated amount: asks in kilos, and «medio kilo» schedules 0.5', async () => {
    const w = world(bulkBackorder(500, '0.500'));
    await w.arm({ quantityUnit: 'kg' });
    const asked = await w.turn({ text: 'sí', interactiveReplyId: SCHEDULE });
    expect(replyOf(asked)).toBe('¿Cuántos kilos le aparto?');
    const done = await w.turn({ text: 'medio kilo' });
    expect(w.createBackorder.mock.calls[0][0].quantity).toBe(0.5);
    expect(replyOf(done)).toContain('0.5 kg × $85.00 = *$42.50*');
  });

  it('a bare number answering «¿Cuántos kilos?» is kilos (1.5)', async () => {
    const w = world(bulkBackorder(1500, '1.500'));
    await w.arm({ quantityUnit: 'kg' });
    await w.turn({ text: 'sí', interactiveReplyId: SCHEDULE });
    await w.turn({ text: '1.5' });
    expect(w.createBackorder.mock.calls[0][0].quantity).toBe(1.5);
  });

  it('«sí, 2 kilos» carries the amount in the yes', async () => {
    const w = world(bulkBackorder(2000, '2.000'));
    await w.arm({ quantityUnit: 'kg' });
    await w.turn({ text: 'sí, 2 kilos' });
    expect(w.createBackorder.mock.calls[0][0].quantity).toBe(2);
  });

  it('the team request after a failure states kilos, not pieces', async () => {
    const w = world(bulkBackorder(2500, '2.500'));
    w.createBackorder.mockRejectedValue(new Error('boom'));
    await w.arm({ statedQuantity: 2.5, quantityUnit: 'kg' });
    await w.turn({ text: 'sí', interactiveReplyId: SCHEDULE });
    expect(w.team.askTeam).toHaveBeenCalledTimes(1);
    const question = w.team.askTeam.mock.calls[0][0].question;
    expect(question).toContain('(2.5 kg)');
    expect(question).not.toContain('pieza');
  });

  describe('existing behavior: a unit product is unchanged', () => {
    const unit = () =>
      ({
        ...bulkBackorder(2, '2'),
        productName: 'Croquetas Adulto 18 kg',
        quantity: 2,
        quantityScale: undefined,
        displayUnit: undefined,
        quantityDisplay: undefined,
        referencePriceCents: 114900,
      }) as unknown as BackorderBot;

    it('asks in pieces and a decimal answer is no count', async () => {
      const w = world(unit());
      await w.arm({});
      const asked = await w.turn({ text: 'sí', interactiveReplyId: SCHEDULE });
      expect(replyOf(asked)).toBe('¿Cuántas piezas le aparto?');
      await w.turn({ text: '1.5' });
      expect(w.createBackorder).not.toHaveBeenCalled();
      await w.turn({ text: '2' });
      expect(w.createBackorder.mock.calls[0][0].quantity).toBe(2);
    });

    it('confirms in units (2 × price)', async () => {
      const w = world(unit());
      await w.arm({ statedQuantity: 2 });
      const turn = await w.turn({ text: 'sí', interactiveReplyId: SCHEDULE });
      expect(replyOf(turn)).toContain('2 × $1,149.00 = *$2,298.00*');
    });
  });
});
