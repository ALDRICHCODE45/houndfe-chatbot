import { orderPayPick, parseInteractiveReplyId } from './customer-reply';
import { reservedBackorderConfirm } from './backorder-status-confirm';
import {
  mentionsOrderReference,
  orderPayWhichReply,
  withoutLeadingYes,
} from './order-payment';

/** natural-language T18 (S22b/S22c): the pure parts of the pay offer and
 *  the reserved-status buttons. */
const SALE = 'f0000000-0000-4000-8000-000000000003';

describe('withoutLeadingYes / mentionsOrderReference (T18, S22b)', () => {
  it.each([
    ['sí, el primero', 'el primero'],
    ['Sí el de 459', 'el de 459'],
    ['va, el segundo', 'el segundo'],
    ['el de 459', 'el de 459'],
    ['sí', ''],
    ['siii', ''],
    ['sin prisa', 'sin prisa'],
  ])('«%s» → «%s»', (text, rest) => {
    expect(withoutLeadingYes(text)).toBe(rest);
  });

  it.each([
    'el primero',
    'el de 459',
    'la de las croquetas',
    'el A-202612-000043',
    'A-202612-000043',
    'ese',
  ])('«%s» only names an order → true', (text) => {
    expect(mentionsOrderReference(text)).toBe(true);
  });

  it.each([
    '¿ya quedó pagado el A-202612-000046?',
    'y el otro, ¿lo puedo pagar en la tienda?',
    'el otro lo pago en tienda',
    'el primero ya lo pagué',
    'el primero mañana te lo transfiero',
    'gracias',
    'no',
    'ya lo pagué, el primero',
  ])('«%s» is not a bare reference → false', (text) => {
    expect(mentionsOrderReference(text)).toBe(false);
  });
});

describe('orderPayWhichReply / orderPayPick (T18, S22b)', () => {
  it('the question with «folio · amount» per order', () => {
    expect(
      orderPayWhichReply([
        { folio: 'A-1', debtCents: 45900, totalCents: 45900 },
        { folio: null, debtCents: 0, totalCents: 17800 },
      ]),
    ).toBe(
      '¿Cuál quiere pagar?\n\n• A-1 · $459.00\n• Pedido sin folio · $178.00',
    );
  });

  it('four or more → a list (folio title, amount description); ids parse back', () => {
    const options = [1, 2, 3, 4].map((n) => ({
      saleId: `f0000000-0000-4000-8000-00000000000${n}`,
      folio: `A-202612-00004${n}`,
      amount: '$459.00',
    }));
    const pick = orderPayPick(options, '¿Cuál quiere pagar?');
    expect(pick).toMatchObject({ type: 'list', buttonText: 'Ver pedidos' });
    if (pick?.type !== 'list') throw new Error('list expected');
    expect(pick.rows[0]).toEqual({
      id: 'order_pay:f0000000-0000-4000-8000-000000000001',
      title: 'A-202612-000041',
      description: '$459.00',
    });
    expect(parseInteractiveReplyId(pick.rows[3].id)).toEqual({
      kind: 'order_pay',
      reference: 'f0000000-0000-4000-8000-000000000004',
    });
  });

  it('one option → null; a forged id → null', () => {
    expect(
      orderPayPick([{ saleId: SALE, folio: 'A-1', amount: '$1.00' }], '?'),
    ).toBeNull();
    expect(parseInteractiveReplyId('order_pay:../../x')).toBeNull();
    expect(parseInteractiveReplyId('order_pay:')).toBeNull();
  });
});

describe('reservedBackorderConfirm (T18, S22c)', () => {
  const now = new Date('2026-12-10T03:00:00Z');
  const id = '8a7aced6-a37e-4ca0-9a12-a23bfb5ac72c';

  it('a live hold → «¿Lo confirmamos?» with the notice buttons', () => {
    expect(
      reservedBackorderConfirm(
        { id, status: 'RESERVED', reservedUntil: '2026-12-11T02:23:18.123Z' },
        now,
      ),
    ).toEqual({
      question: '¿Lo confirmamos?',
      interactive: {
        type: 'buttons',
        buttons: [
          { id: `backorder_confirm:${id}`, title: 'Confirmar pedido' },
          { id: `backorder_cancel:pick:${id}`, title: 'Ya no lo quiero' },
        ],
        prompt: '¿Lo confirmamos?',
      },
    });
  });

  it.each([
    ['WAITING', { status: 'WAITING' as const, reservedUntil: null }],
    [
      'an expired hold',
      { status: 'RESERVED' as const, reservedUntil: '2026-12-09T00:00:00Z' },
    ],
    ['no deadline', { status: 'RESERVED' as const, reservedUntil: null }],
  ])('%s → null', (_name, over) => {
    expect(reservedBackorderConfirm({ id, ...over }, now)).toBeNull();
  });
});
