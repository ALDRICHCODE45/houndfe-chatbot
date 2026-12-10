import {
  ACCOUNT_NUMBER_PLACEHOLDER,
  CLABE_PLACEHOLDER,
  looksLikeRefundAccount,
  redactAccountNumbers,
  clabeCheckDigit,
  clabeLast4,
  containsAccountNumber,
  isValidClabe,
  readRefundAccount,
} from './refund-account';

/**
 * natural-language T19f (S23; backend sale-cancel contract §4.3): the
 * refund account (CLABE + holder) is read deterministically, never by the
 * model. Test CLABEs are synthetic (bank 012, account zeros + 1234) with a
 * correct check digit; `…1235` is the same with a wrong one.
 */
const VALID = '012180000000001234';
const WRONG_CHECK = '012180000000001235';

describe('CLABE check digit (weights 3, 7, 1)', () => {
  it('computes the 18th digit of known values', () => {
    expect(clabeCheckDigit('01218000000000123')).toBe(4);
    // The contract's example CLABE (§4.2).
    expect(clabeCheckDigit('01218000123456789')).toBe(9);
    expect(clabeCheckDigit('00218000000000567')).toBe(7);
  });

  it.each([
    [VALID, true],
    ['012180001234567899', true],
    [WRONG_CHECK, false],
    ['01218000000000123', false], // 17 digits
    ['0121800000000012345', false], // 19 digits
    ['01218000000000123a', false],
    ['', false],
  ])('isValidClabe(%s) → %s', (value, expected) => {
    expect(isValidClabe(value)).toBe(expected);
  });

  it('last four digits only', () => {
    expect(clabeLast4(VALID)).toBe('1234');
  });
});

describe('readRefundAccount', () => {
  it.each([
    [`${VALID} Juan Pérez López`, VALID, 'Juan Pérez López'],
    ['0121 8000 0000 0012 34, a nombre de Juan Pérez', VALID, 'Juan Pérez'],
    ['012-180-00000000123-4 Juan Pérez', VALID, 'Juan Pérez'],
    [
      `Mi CLABE es ${VALID} y el titular es María de la Luz Gómez`,
      VALID,
      'María de la Luz Gómez',
    ],
    [`Juan Pérez López\n${VALID}`, VALID, 'Juan Pérez López'],
    [`BBVA ${VALID} Juan Pérez`, VALID, 'Juan Pérez'],
    [`clabe: ${VALID}`, VALID, null],
    [`aquí está la clabe ${VALID}`, VALID, null],
    [VALID, VALID, null],
  ])('%j → clabe %s, holder %j', (text, clabe, holder) => {
    const read = readRefundAccount(text);
    expect(read.clabe).toEqual({ kind: 'valid', digits: clabe });
    expect(read.holderName).toBe(holder);
  });

  it('a wrong check digit or length is reported, never accepted', () => {
    expect(readRefundAccount(`${WRONG_CHECK} Juan Pérez`)).toEqual({
      clabe: { kind: 'bad_check' },
      holderName: 'Juan Pérez',
    });
    expect(readRefundAccount('4152 3131 2345 6789').clabe).toEqual({
      kind: 'bad_length',
    });
    expect(readRefundAccount('mi cuenta es 12345678901').clabe).toEqual({
      kind: 'bad_length',
    });
  });

  it.each([
    ['Juan Pérez López', 'Juan Pérez López'],
    ['a nombre de Juan Pérez', 'Juan Pérez'],
    ['El titular es Ana Gómez.', 'Ana Gómez'],
    ['titular: Ana', 'Ana'],
    ['Juan Mercado Ruiz', 'Juan Mercado Ruiz'],
  ])('a holder-only message %j → %j (no clabe)', (text, holder) => {
    expect(readRefundAccount(text)).toEqual({
      clabe: null,
      holderName: holder,
    });
  });

  it.each([
    'déjeme buscarla',
    'ok',
    'un momento',
    '¿dónde veo mi CLABE?',
    'no tengo clabe',
    'Juan',
    'gracias',
    'ahorita se la mando',
    'mejor no',
  ])('%j has no holder and no clabe', (text) => {
    expect(readRefundAccount(text)).toEqual({ clabe: null, holderName: null });
  });
});

describe('containsAccountNumber (redaction trigger)', () => {
  it.each([
    [VALID, true],
    ['0121 8000 0000 0012 34', true],
    [WRONG_CHECK, true],
    ['4152 3131 2345 6789', true], // a card number is never sent either
    ['mi teléfono es 55 1234 5678', false],
    ['quiero 2 bultos de 15 kg', false],
    ['A-202612-000046', false],
    ['', false],
  ])('%j → %s', (text, expected) => {
    expect(containsAccountNumber(text)).toBe(expected);
  });

  it('the placeholder itself has no account number', () => {
    expect(CLABE_PLACEHOLDER).toBe('[CLABE capturada]');
    expect(containsAccountNumber(CLABE_PLACEHOLDER)).toBe(false);
  });
});

describe('redactAccountNumbers / looksLikeRefundAccount', () => {
  it('replaces every 15+ digit run, keeps the rest', () => {
    expect(
      redactAccountNumbers(
        'ya pagué, referencia 0012 3456 7890 1234 567, gracias',
      ),
    ).toBe(`ya pagué, referencia ${ACCOUNT_NUMBER_PLACEHOLDER}, gracias`);
    expect(redactAccountNumbers('mi teléfono es 55 1234 5678')).toBe(
      'mi teléfono es 55 1234 5678',
    );
  });

  it.each([
    [VALID, true],
    ['te paso mi clabe 4152 3131 2345 6789', true],
    ['para el reembolso: 4152313123456789', true],
    ['ya pagué, referencia 0012 3456 7890 1234 567', false],
    ['mi teléfono es 55 1234 5678', false],
  ])('%j looks like a refund account → %s', (text, expected) => {
    expect(looksLikeRefundAccount(text)).toBe(expected);
  });
});
