import { applyCustomerStyle, type CustomerStyle } from './customer-style';
import {
  interactiveReplyText,
  parseInteractiveReplyId,
  saleCancelButtons,
  saleCancelPick,
} from './customer-reply';
import {
  SALE_CANCEL_FAILED_REPLY,
  SALE_CANCEL_HISTORY_FAILED_REPLY,
  SALE_CANCEL_NOT_FOUND_REPLY,
  SALE_CANCEL_PENDING_REPLY,
  SALE_CANCEL_TEAM_FAILED_REPLY,
  SALE_CANCEL_TEAM_REPLY,
  saleCancelAlreadyPendingReply,
  saleCancelBlockedLead,
  saleCancelKeptReply,
  saleCancelPickReply,
  saleCancelQuestion,
  saleCanceledByStaffNotice,
  saleCanceledReply,
  SALE_CANCEL_WITHDRAW_FAILED_REPLY,
  saleCancelAlreadyApprovedReply,
  saleCancelAlreadyRejectedReply,
  saleCancelApprovedNotice,
  saleCancelPendingReply,
  saleCancelRejectedNotice,
  saleCancelStillPendingNotice,
  saleCancelWithdrawnReply,
  saleCancelWithdrawWhichReply,
} from './sale-cancel-copy';
import {
  classifySaleCancelWithdraw,
  classifySaleCancelRequest,
  isPlacedOrderCancelAsk,
} from './sale-cancel-request';

/**
 * natural-language T19b (S23): cancel a PLACED order (A-…) from the chat.
 * The deterministic reading is conservative (a request naming an order,
 * never a question about cancelling, never a backorder wording); the reply
 * ids carry the sale and the attempt; the copy has its tú pairs.
 */
const SALE = '8c1d0000-1111-4222-8333-444455556666';
const TU: CustomerStyle = { register: 'tu', emojis: false, tone: 'casual' };

describe('classifySaleCancelRequest', () => {
  it.each([
    ['cancela mi pedido A-202612-000046', 'A-202612-000046', false],
    [
      'Quiero cancelar el pedido a-202612-000046 porfa',
      'A-202612-000046',
      false,
    ],
    ['ya no quiero el pedido', null, true],
    ['Hola, cancela mi pedido por favor', null, true],
    ['quiero cancelar mi compra', null, true],
    ['cancela el otro', null, false],
    ['cancela el de 459', null, false],
    ['anula mi orden', null, true],
  ])('«%s» is a cancel request', (text, folio, generic) => {
    expect(classifySaleCancelRequest(text)).toEqual({ folio, generic });
  });

  it.each([
    '¿si cancelo mi pedido me cobran algo?',
    '¿hasta cuándo puedo cancelar mi pedido?',
    '¿qué pasa si cancelo el pedido?',
    'no cancelen mi pedido',
    'no quiero cancelar mi pedido',
    'cancela mi pedido por reposición',
    'ya no quiero lo que aparté',
    'cancela el BO-000012',
    'ya no quiero las croquetas',
    'cancela la cita',
    'vacía el carrito',
    'cancela',
    '¿cómo va mi pedido?',
  ])('«%s» is not', (text) => {
    expect(classifySaleCancelRequest(text)).toBeNull();
  });
});

describe('isPlacedOrderCancelAsk (cancelMyOrder guard)', () => {
  it('a request asks; a question about cancelling, a keep or a backorder does not', () => {
    expect(isPlacedOrderCancelAsk('ya no quiero mi pedido, cancélenlo')).toBe(
      true,
    );
    expect(isPlacedOrderCancelAsk('¿si cancelo me cobran algo?')).toBe(false);
    expect(isPlacedOrderCancelAsk('no lo cancelen, sí lo quiero')).toBe(false);
    expect(isPlacedOrderCancelAsk('cancela el BO-000012')).toBe(false);
    expect(isPlacedOrderCancelAsk('anulen la factura')).toBe(false);
  });
});

describe('sale_cancel reply ids', () => {
  it('[Sí, cancelar] carries the sale and the attempt; [No] the sale', () => {
    const buttons = saleCancelButtons(SALE, 'a1b2c3d4e5f6', '¿Cancelo?') as {
      type: 'buttons';
      buttons: Array<{ id: string; title: string }>;
    };
    expect(buttons).toEqual({
      type: 'buttons',
      buttons: [
        { id: `sale_cancel:yes:${SALE}:a1b2c3d4e5f6`, title: 'Sí, cancelar' },
        { id: `sale_cancel:no:${SALE}`, title: 'No' },
      ],
      prompt: '¿Cancelo?',
    });
    expect(parseInteractiveReplyId(buttons.buttons[0].id)).toEqual({
      kind: 'sale_cancel',
      action: 'yes',
      reference: SALE,
      attempt: 'a1b2c3d4e5f6',
    });
    expect(parseInteractiveReplyId(buttons.buttons[1].id)).toEqual({
      kind: 'sale_cancel',
      action: 'no',
      reference: SALE,
      attempt: null,
    });
    expect(interactiveReplyText(buttons.buttons[0].id, 'Sí, cancelar')).toBe(
      'SÍ',
    );
    expect(interactiveReplyText(buttons.buttons[1].id, 'No')).toBe('No');
  });

  it('a yes without its attempt, a forged sale id or an unknown action is not ours', () => {
    expect(parseInteractiveReplyId(`sale_cancel:yes:${SALE}`)).toBeNull();
    expect(parseInteractiveReplyId('sale_cancel:yes:nope:a1b2c3')).toBeNull();
    expect(parseInteractiveReplyId(`sale_cancel:maybe:${SALE}`)).toBeNull();
    expect(
      parseInteractiveReplyId(`sale_cancel:yes:${SALE}:bad attempt!`),
    ).toBeNull();
  });

  it('the pick: buttons up to three (folio titles), parsed back to the sale', () => {
    const pick = saleCancelPick(
      [
        { saleId: SALE, folio: 'A-202612-000046', amount: '$459.00' },
        {
          saleId: '9c1d0000-1111-4222-8333-444455556666',
          folio: 'A-202612-000047',
          amount: '$178.00',
        },
      ],
      '¿Cuál pedido quiere cancelar?',
    );
    expect(pick?.type).toBe('buttons');
    const id = pick?.type === 'buttons' ? pick.buttons[0].id : 'missing';
    expect(parseInteractiveReplyId(id)).toEqual({
      kind: 'sale_cancel',
      action: 'pick',
      reference: SALE,
      attempt: null,
    });
    expect(interactiveReplyText(id, 'A-202612-000046')).toBe('A-202612-000046');
  });
});

describe('sale cancel copy (usted + tú)', () => {
  const both = (usted: string, tu: string) => {
    expect(applyCustomerStyle(usted, TU)).toBe(tu);
  };

  it('question: unpaid and paid (refund line from paidCents)', () => {
    expect(
      saleCancelQuestion({
        folio: 'A-202612-000046',
        totalCents: 45900,
        paidCents: 0,
      }),
    ).toBe('¿Cancelo su pedido *A-202612-000046* ($459.00)?');
    const paid = saleCancelQuestion({
      folio: 'A-202612-000046',
      totalCents: 45900,
      paidCents: 45900,
    });
    expect(paid).toBe(
      '¿Cancelo su pedido *A-202612-000046* ($459.00)? Le reembolsamos hasta $459.00.',
    );
    both(
      paid,
      '¿Cancelo tu pedido *A-202612-000046* ($459.00)? Te reembolsamos hasta $459.00.',
    );
  });

  it('done, pending, kept, already pending', () => {
    const done = saleCanceledReply('A-1', 45900);
    expect(done).toBe(
      'Listo, cancelé su pedido *A-1*. El equipo le reembolsa $459.00; le aviso cuando quede.',
    );
    both(
      done,
      'Listo, cancelé tu pedido *A-1*. El equipo te reembolsa $459.00; te aviso cuando quede.',
    );
    expect(saleCanceledReply('A-1', 0)).toBe('Listo, cancelé su pedido *A-1*.');
    both(
      SALE_CANCEL_PENDING_REPLY,
      'Tu solicitud de cancelación quedó en revisión con el equipo; te aviso por aquí.',
    );
    both(
      saleCancelKeptReply('A-1'),
      'Perfecto, no lo cancelo. Tu pedido *A-1* sigue en curso.',
    );
    both(
      saleCancelAlreadyPendingReply('A-1'),
      'Tu solicitud de cancelación del pedido *A-1* ya está en revisión con el equipo; te aviso por aquí.',
    );
  });

  it('blocked → team, failures, pick, staff notice', () => {
    both(
      `${saleCancelBlockedLead('A-1', 'SHIPPED')} ${SALE_CANCEL_TEAM_REPLY}`,
      'Tu pedido *A-1* ya va en camino, así que ya no puedo cancelarlo desde aquí. Ya pasé tu caso al equipo; te escriben por aquí en cuanto lo revisen.',
    );
    both(
      SALE_CANCEL_TEAM_FAILED_REPLY,
      'No pude pasarle tu caso al equipo en este momento. Intenta de nuevo en unos minutos.',
    );
    both(
      SALE_CANCEL_NOT_FOUND_REPLY,
      'No encuentro ese pedido a tu nombre. ¿Me dices el folio?',
    );
    both(
      SALE_CANCEL_FAILED_REPLY,
      'No pude cancelar tu pedido en este momento. Intenta de nuevo en unos minutos.',
    );
    both(
      SALE_CANCEL_HISTORY_FAILED_REPLY,
      'No pude revisar tus pedidos por ahora. Intenta de nuevo en unos minutos.',
    );
    both(
      saleCancelPickReply([{ folio: 'A-1', totalCents: 45900 }]),
      '¿Cuál pedido quieres cancelar?\n\n• A-1 · $459.00',
    );
    both(
      saleCanceledByStaffNotice('A-1', 45900),
      'El equipo canceló tu pedido *A-1*. El equipo te reembolsa $459.00; te aviso cuando quede.',
    );
  });
});

describe('cancel phase 2 copy (T19e, usted + tú)', () => {
  const both = (usted: string, tu: string) => {
    expect(applyCustomerStyle(usted, TU)).toBe(tu);
  };
  const SHIPPING = [{ kind: 'SHIPPING', amountCents: 9900, percent: null }];

  it('202: in review with both folios; the net refund only when there is one', () => {
    const paid = saleCancelPendingReply({
      folio: 'A-202612-000046',
      requestFolio: 'S-000241',
      expectedNetCents: 45900,
      deductions: [],
    });
    expect(paid).toBe(
      'Su solicitud de cancelación del pedido *A-202612-000046* quedó en revisión con el equipo (folio S-000241); le aviso por aquí. Si la aprueban, le reembolsamos $459.00.',
    );
    both(
      paid,
      'Tu solicitud de cancelación del pedido *A-202612-000046* quedó en revisión con el equipo (folio S-000241); te aviso por aquí. Si la aprueban, te reembolsamos $459.00.',
    );
    expect(
      saleCancelPendingReply({
        folio: 'A-1',
        requestFolio: null,
        expectedNetCents: null,
        deductions: [],
      }),
    ).toBe(
      'Su solicitud de cancelación del pedido *A-1* quedó en revisión con el equipo; le aviso por aquí.',
    );
    expect(
      saleCancelPendingReply({
        folio: 'A-1',
        requestFolio: 'S-1',
        expectedNetCents: 0,
        deductions: [],
      }),
    ).toBe(
      'Su solicitud de cancelación del pedido *A-1* quedó en revisión con el equipo (folio S-1); le aviso por aquí.',
    );
  });

  it('202 with a deduction: the net after it and why', () => {
    expect(
      saleCancelPendingReply({
        folio: 'A-1',
        requestFolio: 'S-1',
        expectedNetCents: 79900,
        deductions: SHIPPING,
      }),
    ).toBe(
      'Su solicitud de cancelación del pedido *A-1* quedó en revisión con el equipo (folio S-1); le aviso por aquí. Si la aprueban, le reembolsamos $799.00 (se descuenta el envío, $99.00).',
    );
    expect(
      saleCancelPendingReply({
        folio: 'A-1',
        requestFolio: 'S-1',
        expectedNetCents: 80820,
        deductions: [{ kind: 'PERCENT', amountCents: 8980, percent: 10 }],
      }),
    ).toContain('le reembolsamos $808.20 (se descuenta el 10%, $89.80).');
  });

  it('200 with a deduction: the refund line says what was deducted', () => {
    const done = saleCanceledReply('A-1', 79900, SHIPPING);
    expect(done).toBe(
      'Listo, cancelé su pedido *A-1*. El equipo le reembolsa $799.00 (se descontó el envío, $99.00); le aviso cuando quede.',
    );
    both(
      done,
      'Listo, cancelé tu pedido *A-1*. El equipo te reembolsa $799.00 (se descontó el envío, $99.00); te aviso cuando quede.',
    );
  });

  it('feed notices: approved (+ refund), rejected (staff reason verbatim slot), still pending', () => {
    const approved = saleCancelApprovedNotice('A-1', 45900, []);
    expect(approved).toBe(
      'El equipo aprobó la cancelación de su pedido *A-1*. El equipo le reembolsa $459.00; le aviso cuando quede.',
    );
    both(
      approved,
      'El equipo aprobó la cancelación de tu pedido *A-1*. El equipo te reembolsa $459.00; te aviso cuando quede.',
    );
    expect(saleCancelApprovedNotice('A-1', null, [])).toBe(
      'El equipo aprobó la cancelación de su pedido *A-1*.',
    );
    expect(saleCancelRejectedNotice('A-1', 'Ya va en ruta.')).toBe(
      'El equipo no aprobó la cancelación de su pedido *A-1*: Ya va en ruta. Su pedido sigue en curso.',
    );
    expect(saleCancelRejectedNotice('A-1', 'Ya va en ruta')).toBe(
      'El equipo no aprobó la cancelación de su pedido *A-1*: Ya va en ruta. Su pedido sigue en curso.',
    );
    expect(saleCancelRejectedNotice('A-1', '   ')).toBe(
      'El equipo no aprobó la cancelación de su pedido *A-1*. Su pedido sigue en curso.',
    );
    const still = saleCancelStillPendingNotice('A-1');
    expect(still).toBe(
      'Su solicitud de cancelación del pedido *A-1* sigue en revisión; le aviso en cuanto el equipo responda.',
    );
    both(
      still,
      'Tu solicitud de cancelación del pedido *A-1* sigue en revisión; te aviso en cuanto el equipo responda.',
    );
  });

  it('withdraw copy', () => {
    both(
      saleCancelWithdrawnReply('A-1'),
      'Listo, retiré tu solicitud; tu pedido *A-1* sigue en curso.',
    );
    expect(saleCancelWithdrawnReply('A-1')).toBe(
      'Listo, retiré su solicitud; su pedido *A-1* sigue en curso.',
    );
    both(
      SALE_CANCEL_WITHDRAW_FAILED_REPLY,
      'No pude retirar tu solicitud en este momento. Intenta de nuevo en unos minutos.',
    );
    both(
      saleCancelAlreadyApprovedReply('A-1'),
      'El equipo ya había aprobado la cancelación de tu pedido *A-1*, así que ya está cancelado.',
    );
    both(
      saleCancelAlreadyRejectedReply('A-1'),
      'El equipo ya había revisado tu solicitud: tu pedido *A-1* sigue en curso.',
    );
    both(
      saleCancelWithdrawWhichReply(['A-1', 'A-2']),
      'Tienes varias solicitudes de cancelación en revisión: A-1, A-2. ¿Cuál retiro?',
    );
  });
});

describe('classifySaleCancelWithdraw (T19e)', () => {
  it.each([
    ['ya no quiero cancelarlo', null],
    ['Ya no quiero cancelar mi pedido', null],
    ['déjalo así', null],
    ['dejalo asi porfa', null],
    ['mejor déjelo así', null],
    ['mejor no lo cancelen', null],
    ['siempre no, no lo cancelen', null],
    ['ya no lo cancelen, sí lo quiero', null],
    ['retira mi solicitud de cancelación', null],
    ['cancela la cancelación', null],
    ['siempre sí lo quiero', null],
    ['ya no quiero cancelar el pedido A-202612-000046', 'A-202612-000046'],
  ])('%s → withdraw (folio %s)', (text, folio) => {
    expect(classifySaleCancelWithdraw(text)).toEqual({ folio });
  });

  it.each([
    'cancela mi pedido',
    'ya no quiero el pedido',
    '¿si cancelo me cobran algo?',
    'déjame pensarlo',
    '¿no que ya estaba cancelado?',
    'hola',
    'cancela el pedido BO-000002',
  ])('%s → not a withdraw', (text) => {
    expect(classifySaleCancelWithdraw(text)).toBeNull();
  });
});

describe('refund review lead, tú (T19e sim finding)', () => {
  it('«el equipo» keeps the third person in tú (never «el equipo revisa»)', () => {
    const tu = applyCustomerStyle(
      `${saleCancelBlockedLead('A-1', 'REFUND_REVIEW')} ${SALE_CANCEL_TEAM_REPLY}`,
      TU,
    );
    expect(tu).toBe(
      'Para cancelar tu pedido *A-1*, el equipo tiene que revisar el reembolso. Ya pasé tu caso al equipo; te escriben por aquí en cuanto lo revisen.',
    );
  });
});
