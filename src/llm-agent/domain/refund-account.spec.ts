import {
  ACCOUNT_NUMBER_PLACEHOLDER,
  containsAccountCandidate,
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

/**
 * natural-language T19g (S23, verify of 081f49d6): every separator a
 * customer types inside a CLABE still reads as ONE number (so it never
 * reaches the model), and only a real refund account (a valid CLABE, or a
 * long number next to «clabe» / «interbancaria» / «reembolso») is treated
 * as one: payment references, tracking numbers, phones and folios keep
 * their normal routes.
 */
describe('T19g: separators inside a CLABE', () => {
  it.each([
    ['double spaces', '0121  8000  0000  0012  34'],
    ['spaced dash', '0121 - 8000 - 0000 - 0012 - 34'],
    ['newline', '0121\n8000\n0000\n0012\n34'],
    ['slash', '0121/8000/0000/0012/34'],
    ['underscore', '0121_8000_0000_0012_34'],
    ['NBSP', '0121 8000 0000 0012 34'],
    ['thin space', '0121 8000 0000 0012 34'],
    ['narrow NBSP', '0121 8000 0000 0012 34'],
    ['en dash', '0121–8000–0000–0012–34'],
    ['em dash', '0121—8000—0000—0012—34'],
  ])('%s: read, redacted and seen as an account', (_label, number) => {
    expect(readRefundAccount(`${number} Juan Pérez`)).toEqual({
      clabe: { kind: 'valid', digits: VALID },
      holderName: 'Juan Pérez',
    });
    expect(containsAccountNumber(number)).toBe(true);
    expect(looksLikeRefundAccount(number)).toBe(true);
    const redacted = redactAccountNumbers(`ahí va ${number} gracias`);
    expect(redacted).toBe(`ahí va ${ACCOUNT_NUMBER_PLACEHOLDER} gracias`);
    expect(redacted.replace(/\D/g, '')).toBe('');
  });
});

describe('T19g: what counts as a refund account', () => {
  it.each([
    [VALID, true],
    [`mi cuenta es ${VALID}`, true],
    [`clabe ${WRONG_CHECK}`, true],
    ['interbancaria 4152313123456789', true],
    ['cuenta para el reembolso 4152 3131 2345 6789', true],
    [`${VALID} es para el reembolso`, true],
    // Not an account: no valid CLABE and no account cue next to the number.
    [WRONG_CHECK, false],
    ['le deposito a 4152313123456789', false],
    ['mi cuenta 4152 3131 2345 6789', false],
    ['ya pagué, referencia 001234567890123456', false],
    // A reference that happens to pass the check digit is still a reference.
    ['ya pagué, referencia 001234567890123450', false],
    ['folio de operación 123456789012345', false],
    ['mi guía es 123456789012345', false],
    ['rastreo 1234567890123456789012', false],
    ['5512345678 5587654321', false],
    ['202612000046 202612000047', false],
  ])('%j → %s', (text, expected) => {
    expect(looksLikeRefundAccount(text)).toBe(expected);
  });

  it('two phones / two folios are not account numbers (not redacted)', () => {
    for (const text of [
      'mis teléfonos 5512345678 5587654321',
      '5512345678\n5587654321',
      'pedidos 202612000046 202612000047',
    ]) {
      expect(containsAccountNumber(text)).toBe(false);
      expect(redactAccountNumbers(text)).toBe(text);
    }
  });

  it('payment references and tracking numbers are redacted (never kept), the words stay', () => {
    expect(
      redactAccountNumbers('ya pagué, referencia 001234567890123450'),
    ).toBe(`ya pagué, referencia ${ACCOUNT_NUMBER_PLACEHOLDER}`);
    expect(redactAccountNumbers('rastreo 1234567890123456789012')).toBe(
      `rastreo ${ACCOUNT_NUMBER_PLACEHOLDER}`,
    );
  });

  it('containsAccountCandidate: 10+ digits (the refund step takes any of them)', () => {
    expect(containsAccountCandidate('mi cuenta es 12345678901')).toBe(true);
    expect(containsAccountCandidate('1234  5678  901')).toBe(true);
    expect(containsAccountCandidate('Juan Pérez')).toBe(false);
    expect(containsAccountCandidate('quiero 2 de 15 kg')).toBe(false);
  });
});

/**
 * natural-language T19h (S23, re-verify of e4e239ae W2): while the refund
 * step is open, any message with 10+ digits in total (whatever separates
 * them, commas included) is an account attempt; a comma-separated CLABE
 * reads as one number.
 */
describe('T19h W2: comma-separated CLABE in the refund step', () => {
  it.each([
    ['012,180,000,000,001,234', true],
    ['0,1,2,1,8,0,0,0,0,0', true],
    ['012;180;000;000;001;234', true],
    ['12,345,678,90', true],
    ['Juan Pérez', false],
    ['quiero 2 de 15 kg, gracias', false],
    ['$1,234.00', false],
  ])('containsAccountCandidate(%j) → %s', (text, expected) => {
    expect(containsAccountCandidate(text)).toBe(expected);
  });

  it('10+ digits split by an unknown separator: a wrong length (the step asks again), never a CLABE', () => {
    expect(readRefundAccount('012;180;000;000;001;234')).toEqual({
      clabe: { kind: 'bad_length' },
      holderName: null,
    });
  });

  it('reads a comma-separated CLABE and its holder', () => {
    expect(readRefundAccount('012,180,000,000,001,234 Juan Pérez')).toEqual({
      clabe: { kind: 'valid', digits: VALID },
      holderName: 'Juan Pérez',
    });
  });
});
