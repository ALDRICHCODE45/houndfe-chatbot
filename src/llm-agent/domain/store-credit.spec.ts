import { customerStateContext, type CustomerState } from './customer-state';
import { applyCustomerStyle } from './customer-style';
import {
  STORE_CREDIT_NONE_REPLY,
  STORE_CREDIT_REST_PENDING_REPLY,
  STORE_CREDIT_REST_UNREAD_REPLY,
  isStoreCreditBalanceQuestion,
  storeCreditBalanceReply,
  storeCreditOfferQuestion,
  storeCreditSummaryLines,
} from './store-credit';

/**
 * natural-language T19i (S23; owner L41): the store credit balance is told
 * deterministically («¿tengo saldo a favor?» / «¿cuánto saldo tengo?»),
 * travels in the customer-state snapshot, and the checkout offers it.
 */
const TU = { register: 'tu', emojis: false, tone: 'casual' } as const;
const USTED = { register: 'usted', emojis: false, tone: 'formal' } as const;

describe('store credit balance question (T19i)', () => {
  it.each([
    ['¿tengo saldo a favor?'],
    ['¿cuánto saldo tengo?'],
    ['cuanto saldo tengo a favor'],
    ['Hola, ¿me quedó saldo a favor?'],
    ['oye tengo saldo?'],
    ['¿cuál es mi saldo?'],
    ['¿Tengo crédito a favor?'],
    ['quiero saber mi saldo a favor'],
  ])('«%s» is a balance question', (text) => {
    expect(isStoreCreditBalanceQuestion(text)).toBe(true);
  });

  it.each([
    ['¿cuánto debo?'],
    ['¿tengo saldo pendiente?'],
    ['¿cuál es mi saldo pendiente de pagar?'],
    ['¿cuánto saldo me falta pagar?'],
    ['el saldo de mi tarjeta no alcanza'],
    ['hola'],
    ['¿tienen croquetas?'],
  ])('«%s» is not', (text) => {
    expect(isStoreCreditBalanceQuestion(text)).toBe(false);
  });

  it('copy (usted and tú)', () => {
    expect(storeCreditBalanceReply(45900)).toBe(
      'Tiene $459.00 de saldo a favor.',
    );
    expect(storeCreditBalanceReply(0)).toBe(STORE_CREDIT_NONE_REPLY);
    expect(STORE_CREDIT_NONE_REPLY).toBe('No tiene saldo a favor por ahora.');
    expect(applyCustomerStyle(storeCreditBalanceReply(45900), TU)).toBe(
      'Tienes $459.00 de saldo a favor.',
    );
    expect(applyCustomerStyle(STORE_CREDIT_NONE_REPLY, TU)).toBe(
      'No tienes saldo a favor por ahora.',
    );
    expect(storeCreditOfferQuestion(45900)).toBe(
      'Tiene $459.00 de saldo a favor. ¿Lo usamos en este pedido?',
    );
    expect(applyCustomerStyle(storeCreditOfferQuestion(45900), TU)).toBe(
      'Tienes $459.00 de saldo a favor. ¿Lo usamos en este pedido?',
    );
    expect(applyCustomerStyle(storeCreditOfferQuestion(45900), USTED)).toBe(
      'Tiene $459.00 de saldo a favor. ¿Lo usamos en este pedido?',
    );
  });

  it('checkout copy in tú (offer prompt, balance changed, paid, failure)', () => {
    expect(applyCustomerStyle('¿Usamos su saldo a favor?', TU)).toBe(
      '¿Usamos tu saldo a favor?',
    );
    expect(
      applyCustomerStyle(
        'Su saldo a favor cambió; no se creó ningún pedido.',
        TU,
      ),
    ).toBe('Tu saldo a favor cambió; no se creó ningún pedido.');
    expect(
      applyCustomerStyle('Su pedido quedó pagado con su saldo a favor.', TU),
    ).toBe('Tu pedido quedó pagado con tu saldo a favor.');
    expect(
      applyCustomerStyle(
        'No pude revisar su saldo a favor por ahora. Intente de nuevo en unos minutos.',
        TU,
      ),
    ).toBe(
      'No pude revisar tu saldo a favor por ahora. Intenta de nuevo en unos minutos.',
    );
  });

  it('T19k W-b: the unknown-rest copy in tú (no proactive promise)', () => {
    expect(applyCustomerStyle(STORE_CREDIT_REST_PENDING_REPLY, TU)).toBe(
      'Tu pedido quedó registrado con tu saldo a favor; cuando quieras pagar lo que resta, escríbeme y te confirmo el monto.',
    );
    expect(applyCustomerStyle(STORE_CREDIT_REST_UNREAD_REPLY, TU)).toBe(
      'Tu pedido ya tiene aplicado tu saldo a favor, pero en este momento no pude consultar cuánto resta por pagar. Escríbeme de nuevo en unos minutos y te lo confirmo.',
    );
    expect(applyCustomerStyle(STORE_CREDIT_REST_PENDING_REPLY, USTED)).toBe(
      STORE_CREDIT_REST_PENDING_REPLY,
    );
  });

  it('summary lines: applied credit and what is left to pay (fully covered says so)', () => {
    expect(storeCreditSummaryLines(20000, 45900)).toEqual([
      '*Saldo a favor:* -$200.00',
      '*Resta por pagar: $259.00*',
    ]);
    expect(storeCreditSummaryLines(45900, 45900)).toEqual([
      '*Saldo a favor:* -$459.00',
      '*Resta por pagar: $0.00* (se paga completo con su saldo a favor)',
    ]);
  });
});

describe('store credit in the customer-state snapshot (T19i)', () => {
  const base: CustomerState = {
    readAt: new Date('2026-12-10T18:00:00.000Z'),
    backorders: [],
    orders: [],
    restockRequests: [],
  };

  it('a positive balance is a fact; 0 says none; not wired adds nothing; unknown is listed as not read (T19j W5)', () => {
    expect(
      customerStateContext({ ...base, storeCreditBalanceCents: 45900 }, null),
    ).toContain('- Saldo a favor: $459.00 (lo puede usar en sus pedidos).');
    expect(
      customerStateContext({ ...base, storeCreditBalanceCents: 0 }, null),
    ).toContain('- Sin saldo a favor.');
    const unchanged = customerStateContext(base, null);
    expect(unchanged).not.toContain('saldo');
    expect(
      customerStateContext({ ...base, storeCreditBalanceCents: null }, null),
    ).toBe(`${unchanged}\n- No se pudo consultar: saldo a favor.`);
  });
});
