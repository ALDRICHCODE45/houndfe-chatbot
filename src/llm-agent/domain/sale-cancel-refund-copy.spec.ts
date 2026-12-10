import { applyCustomerStyle, type CustomerStyle } from './customer-style';
import {
  interactiveReplyText,
  parseInteractiveReplyId,
  refundAccountButtons,
} from './customer-reply';
import {
  REFUND_ACCOUNT_ASK,
  REFUND_ACCOUNT_EXPIRED,
  REFUND_ACCOUNT_FIX,
  REFUND_ACCOUNT_NOT_KEPT,
  REFUND_ACCOUNT_WAIT,
  REFUND_CLABE_ASK,
  REFUND_CLABE_BAD_CHECK,
  REFUND_CLABE_BAD_LENGTH,
  REFUND_HOLDER_ASK,
  refundAccountConfirm,
  refundAccountPrompt,
  refundSettledNotice,
  saleCancelApprovedNotice,
  saleCancelPendingReply,
  saleCanceledByStaffNotice,
  saleCanceledReply,
} from './sale-cancel-copy';

/**
 * natural-language T19f (S23): the refund-account copy (usted base, tú
 * curated pairs) and the masked destination in the cancel replies and the
 * refund.settled notice. Only «terminación 1234» is ever shown.
 */
const TU: CustomerStyle = { register: 'tu', emojis: false, tone: 'casual' };
const SALE = '8c1d0000-1111-4222-8333-444455556666';

describe('refund account copy (T19f, usted + tú)', () => {
  it.each([
    [
      REFUND_ACCOUNT_ASK,
      'Para el reembolso necesito una cuenta: mándeme la CLABE (18 dígitos) y el nombre del titular.',
      'Para el reembolso necesito una cuenta: mándame la CLABE (18 dígitos) y el nombre del titular.',
    ],
    [
      REFUND_HOLDER_ASK,
      'Gracias. ¿A nombre de quién está la cuenta?',
      'Gracias. ¿A nombre de quién está la cuenta?',
    ],
    [
      REFUND_CLABE_ASK,
      'Gracias. Ahora mándeme la CLABE (18 dígitos).',
      'Gracias. Ahora mándame la CLABE (18 dígitos).',
    ],
    [
      REFUND_CLABE_BAD_LENGTH,
      'La CLABE tiene 18 dígitos (no es el número de tarjeta ni de cuenta). Revísela y mándemela otra vez.',
      'La CLABE tiene 18 dígitos (no es el número de tarjeta ni de cuenta). Revísala y mándamela otra vez.',
    ],
    [
      REFUND_CLABE_BAD_CHECK,
      'Esa CLABE no es válida. Revise los 18 dígitos y mándemela otra vez.',
      'Esa CLABE no es válida. Revisa los 18 dígitos y mándamela otra vez.',
    ],
    [
      REFUND_ACCOUNT_WAIT,
      'Claro, aquí espero la CLABE (18 dígitos) y el nombre del titular.',
      'Claro, aquí espero la CLABE (18 dígitos) y el nombre del titular.',
    ],
    [
      REFUND_ACCOUNT_FIX,
      'Va, mándeme otra vez la CLABE (18 dígitos) y el nombre del titular.',
      'Va, mándame otra vez la CLABE (18 dígitos) y el nombre del titular.',
    ],
    [
      REFUND_ACCOUNT_EXPIRED,
      'Por seguridad ya no tengo la cuenta que me mandó. Para el reembolso necesito una cuenta: mándeme la CLABE (18 dígitos) y el nombre del titular.',
      'Por seguridad ya no tengo la cuenta que me mandaste. Para el reembolso necesito una cuenta: mándame la CLABE (18 dígitos) y el nombre del titular.',
    ],
    [
      REFUND_ACCOUNT_NOT_KEPT,
      'Por seguridad no guardé ese número de cuenta. Si quiere cancelar un pedido pagado, dígame cuál y ahí le pido la cuenta.',
      'Por seguridad no guardé ese número de cuenta. Si quieres cancelar un pedido pagado, dime cuál y ahí te pido la cuenta.',
    ],
    [
      refundAccountConfirm('1234', 'Juan Pérez'),
      'La cuenta para su reembolso es la CLABE con terminación 1234, a nombre de Juan Pérez. ¿Es correcta?',
      'La cuenta para tu reembolso es la CLABE con terminación 1234, a nombre de Juan Pérez. ¿Es correcta?',
    ],
    [
      saleCanceledReply('A-202612-000046', 45900, [], '1234'),
      'Listo, cancelé su pedido *A-202612-000046*. El equipo le reembolsa $459.00 a la cuenta terminación 1234; le aviso cuando quede.',
      'Listo, cancelé tu pedido *A-202612-000046*. El equipo te reembolsa $459.00 a la cuenta terminación 1234; te aviso cuando quede.',
    ],
    [
      saleCanceledReply(
        'A-202612-000046',
        79900,
        [{ kind: 'SHIPPING', amountCents: 9900, percent: null }],
        '1234',
      ),
      'Listo, cancelé su pedido *A-202612-000046*. El equipo le reembolsa $799.00 (se descontó el envío, $99.00) a la cuenta terminación 1234; le aviso cuando quede.',
      'Listo, cancelé tu pedido *A-202612-000046*. El equipo te reembolsa $799.00 (se descontó el envío, $99.00) a la cuenta terminación 1234; te aviso cuando quede.',
    ],
    [
      saleCancelPendingReply({
        folio: 'A-202612-000046',
        requestFolio: 'S-000241',
        expectedNetCents: 45900,
        deductions: [],
        clabeLast4: '1234',
      }),
      'Su solicitud de cancelación del pedido *A-202612-000046* quedó en revisión con el equipo (folio S-000241); le aviso por aquí. Si la aprueban, le reembolsamos $459.00 a la cuenta terminación 1234.',
      'Tu solicitud de cancelación del pedido *A-202612-000046* quedó en revisión con el equipo (folio S-000241); te aviso por aquí. Si la aprueban, te reembolsamos $459.00 a la cuenta terminación 1234.',
    ],
    [
      saleCancelApprovedNotice('A-202612-000046', 45900, [], '1234'),
      'El equipo aprobó la cancelación de su pedido *A-202612-000046*. El equipo le reembolsa $459.00 a la cuenta terminación 1234; le aviso cuando quede.',
      'El equipo aprobó la cancelación de tu pedido *A-202612-000046*. El equipo te reembolsa $459.00 a la cuenta terminación 1234; te aviso cuando quede.',
    ],
    [
      refundSettledNotice('A-202612-000046', 45900, '1234'),
      'Listo, el equipo ya le reembolsó $459.00 de su pedido *A-202612-000046* a la cuenta terminación 1234.',
      'Listo, el equipo ya te reembolsó $459.00 de tu pedido *A-202612-000046* a la cuenta terminación 1234.',
    ],
    [
      refundSettledNotice('A-202612-000046', 45900, null),
      'Listo, el equipo ya le reembolsó $459.00 de su pedido *A-202612-000046*.',
      'Listo, el equipo ya te reembolsó $459.00 de tu pedido *A-202612-000046*.',
    ],
  ])('%#: usted and tú', (copy, usted, tu) => {
    expect(copy).toBe(usted);
    expect(applyCustomerStyle(usted, TU)).toBe(tu);
  });

  it('without a destination the T19e copy is unchanged', () => {
    expect(saleCanceledReply('A-1', 45900)).toBe(
      'Listo, cancelé su pedido *A-1*. El equipo le reembolsa $459.00; le aviso cuando quede.',
    );
    expect(saleCancelApprovedNotice('A-1', 45900, [])).toBe(
      'El equipo aprobó la cancelación de su pedido *A-1*. El equipo le reembolsa $459.00; le aviso cuando quede.',
    );
  });

  it('the confirm buttons: [Sí, es correcta] [Corregir], bound to sale + attempt + read-back (T19g)', () => {
    const buttons = refundAccountButtons(
      SALE,
      'attempt1',
      refundAccountPrompt('1234'),
      'rb1',
    );
    expect(buttons).toEqual({
      type: 'buttons',
      buttons: [
        {
          id: `sale_cancel:account_ok:${SALE}:attempt1:rb1`,
          title: 'Sí, es correcta',
        },
        {
          id: `sale_cancel:account_fix:${SALE}:attempt1:rb1`,
          title: 'Corregir',
        },
      ],
      prompt: '¿La cuenta terminación 1234 es correcta?',
    });
    expect(
      parseInteractiveReplyId(`sale_cancel:account_ok:${SALE}:attempt1:rb1`),
    ).toEqual({
      kind: 'sale_cancel',
      action: 'account_ok',
      reference: SALE,
      attempt: 'attempt1',
      readBack: 'rb1',
    });
    expect(
      parseInteractiveReplyId(`sale_cancel:account_fix:${SALE}:attempt1:rb1`),
    ).toEqual({
      kind: 'sale_cancel',
      action: 'account_fix',
      reference: SALE,
      attempt: 'attempt1',
      readBack: 'rb1',
    });
    // T19f ids (no read-back) still parse, as a read-back that matches none.
    expect(
      parseInteractiveReplyId(`sale_cancel:account_ok:${SALE}:attempt1`),
    ).toEqual({
      kind: 'sale_cancel',
      action: 'account_ok',
      reference: SALE,
      attempt: 'attempt1',
      readBack: null,
    });
    expect(
      parseInteractiveReplyId(`sale_cancel:account_ok:${SALE}`),
    ).toBeNull();
    expect(
      parseInteractiveReplyId(`sale_cancel:account_ok:${SALE}:attempt1:r!`),
    ).toBeNull();
    expect(
      parseInteractiveReplyId(`sale_cancel:yes:${SALE}:attempt1:rb1`),
    ).toBeNull();
    expect(
      interactiveReplyText(
        `sale_cancel:account_fix:${SALE}:attempt1:rb1`,
        'Corregir',
      ),
    ).toBe('Corregir');
  });
});

/**
 * natural-language T19l (L80): a full return to the balance emits no
 * refund.settled (the amount comes in the cancel response / approved /
 * canceled_by_staff), so those notices never promise a later notice.
 */
describe('full return to the balance never waits for refund.settled (T19l)', () => {
  it.each([
    [
      saleCanceledReply('A-1', 0, [], null, 45900),
      'Listo, cancelé su pedido *A-1*. Le abonamos $459.00 como saldo a favor; lo puede usar en su próxima compra.',
    ],
    [
      saleCancelApprovedNotice('A-1', 0, [], null, 45900),
      'El equipo aprobó la cancelación de su pedido *A-1*. Le abonamos $459.00 como saldo a favor; lo puede usar en su próxima compra.',
    ],
    [
      saleCanceledByStaffNotice('A-1', 0, 45900),
      'El equipo canceló su pedido *A-1*. Le abonamos $459.00 como saldo a favor; lo puede usar en su próxima compra.',
    ],
  ])('%#: done now, no «le aviso cuando quede»', (copy, usted) => {
    expect(copy).toBe(usted);
    expect(copy).not.toContain('aviso');
    expect(applyCustomerStyle(copy, TU)).not.toContain('aviso');
  });
});
