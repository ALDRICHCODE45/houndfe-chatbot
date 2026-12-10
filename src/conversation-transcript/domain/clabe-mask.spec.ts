import {
  clabeCheckDigit,
  digitRuns,
  isValidClabe,
  maskClabes,
  maskedClabe,
} from './clabe-mask';

/**
 * natural-language T19g (S23, verify of 081f49d6): a valid CLABE never
 * reaches the transcript (12 months) or the MESSAGE_MIRROR to the backend
 * POS; only «CLABE •••• 1234» does. Other long numbers (payment references,
 * tracking numbers) stay visible to staff. Synthetic CLABEs only.
 */
const VALID = '012180000000001234';
const VALID_2 = '012180001234567899';
const WRONG_CHECK = '012180000000001235';
const SPACED = '0121 8000 0000 0012 34';

describe('CLABE check digit', () => {
  it('known values', () => {
    expect(clabeCheckDigit('01218000000000123')).toBe(4);
    expect(isValidClabe(VALID)).toBe(true);
    expect(isValidClabe(VALID_2)).toBe(true);
    expect(isValidClabe(WRONG_CHECK)).toBe(false);
  });
});

describe('digitRuns: separators inside one number', () => {
  it.each([
    ['single spaces', SPACED],
    ['double spaces', '0121  8000  0000  0012  34'],
    ['spaced dash « - »', '0121 - 8000 - 0000 - 0012 - 34'],
    ['newline', '0121\n8000\n0000\n0012\n34'],
    ['slash', '0121/8000/0000/0012/34'],
    ['underscore', '0121_8000_0000_0012_34'],
    ['NBSP U+00A0', '0121 8000 0000 0012 34'],
    ['thin space U+2009', '0121 8000 0000 0012 34'],
    ['narrow NBSP U+202F', '0121 8000 0000 0012 34'],
    ['en dash', '0121–8000–0000–0012–34'],
    ['em dash', '0121—8000—0000—0012—34'],
    ['dots', '0121.8000.0000.0012.34'],
    ['tab', '0121\t8000\t0000\t0012\t34'],
  ])('%s → one 18-digit run', (_label, text) => {
    const runs = digitRuns(`mi clabe ${text} gracias`);
    expect(runs.map((r) => r.digits)).toEqual([VALID]);
  });

  it('two phones / two bare folios stay two numbers', () => {
    expect(digitRuns('5512345678 5587654321').map((r) => r.digits)).toEqual([
      '5512345678',
      '5587654321',
    ]);
    expect(digitRuns('5512345678\n5587654321').map((r) => r.digits)).toEqual([
      '5512345678',
      '5587654321',
    ]);
    expect(
      digitRuns('202612000046 / 202612000047').map((r) => r.digits),
    ).toEqual(['202612000046', '202612000047']);
  });
});

describe('maskClabes (transcript + mirror, unconditional)', () => {
  it('maskedClabe keeps only the last 4', () => {
    expect(maskedClabe(VALID)).toBe('CLABE •••• 1234');
  });

  it.each([
    [VALID, 'CLABE •••• 1234'],
    [
      `mi clabe es ${VALID}, Juan Pérez`,
      'mi clabe es CLABE •••• 1234, Juan Pérez',
    ],
    [`${SPACED} a nombre de Juan`, 'CLABE •••• 1234 a nombre de Juan'],
    ['0121 8000 0000 0012 34', 'CLABE •••• 1234'],
    ['0121\n8000\n0000\n0012\n34', 'CLABE •••• 1234'],
    // A wrong check digit next to an account word is still an account.
    [`mi clabe ${WRONG_CHECK}`, 'mi clabe CLABE •••• 1235'],
    ['cuenta 4152 3131 2345 6789', 'cuenta CLABE •••• 6789'],
    ['interbancaria: 41523131234567890', 'interbancaria: CLABE •••• 7890'],
    [`${VALID} y ${VALID_2}`, 'CLABE •••• 1234 y CLABE •••• 7899'],
  ])('%j → %j', (text, masked) => {
    expect(maskClabes(text)).toBe(masked);
  });

  it.each([
    'ya pagué, referencia 001234567890123456',
    `ya pagué, referencia ${WRONG_CHECK}`,
    'folio de operación 123456789012345',
    'mi guía 123456789012345',
    'rastreo 1234567890123456789012',
    'mis teléfonos 5512345678 y 5587654321',
    '5512345678 5587654321',
    'pedidos 202612000046 202612000047',
    'quiero 2 bultos de 15 kg',
    'A-202612-000046',
    '',
  ])('%j stays as is', (text) => {
    expect(maskClabes(text)).toBe(text);
  });

  it('never leaves the full CLABE anywhere in the text', () => {
    for (const text of [
      `${VALID_2} 5512345678`,
      `${VALID_2} - 500`,
      '012,180,001,234,567,899',
    ])
      expect(maskClabes(text).replace(/\D/g, '')).not.toContain(VALID_2);
    for (const text of [
      VALID,
      SPACED,
      '0121 - 8000 - 0000 - 0012 - 34',
      `CLABE:\n${VALID}\nJuan`,
    ])
      expect(maskClabes(text).replace(/\D/g, '')).not.toContain(VALID);
  });
});

/**
 * natural-language T19h (S23, re-verify of e4e239ae W1): a valid CLABE
 * joined to another number by separators (no account word) forms one long
 * run; the CLABE part is still masked and the other number stays visible.
 */
describe('T19h W1: a CLABE merged with another number', () => {
  it.each([
    [`${VALID_2} 5512345678`, 'CLABE •••• 7899 5512345678'],
    [`${VALID_2} - 500`, 'CLABE •••• 7899 - 500'],
    [`5512345678 ${VALID}`, '5512345678 CLABE •••• 1234'],
    [`${SPACED} 5512345678`, 'CLABE •••• 1234 5512345678'],
    [`${VALID} / 202612000046`, 'CLABE •••• 1234 / 202612000046'],
    [`500 - ${SPACED} - 20`, '500 - CLABE •••• 1234 - 20'],
    [`${VALID} ${VALID_2}`, 'CLABE •••• 1234 CLABE •••• 7899'],
  ])('%j → %j', (text, masked) => {
    expect(maskClabes(text)).toBe(masked);
  });

  it.each([
    // No 18-digit group of pieces passes the check digit.
    'rastreo 1234567890123456789012',
    '1234 5678 9012 3456 7890 12',
    '9876 5432 1098 7654 3210 98',
    `${WRONG_CHECK} 5512345678`,
    '1234567890 12345678 9012',
    '202612000046 202612000046',
  ])('ordinary long number %j stays visible', (text) => {
    expect(maskClabes(text)).toBe(text);
  });
});

/**
 * natural-language T19h (S23, re-verify of e4e239ae W2): a comma between
 * digit groups («012,180,…») is a separator for the CLABE mask; comma lists
 * of phones / folios and prices stay as typed.
 */
describe('T19h W2: comma-separated digits', () => {
  it.each([
    ['012,180,001,234,567,899', 'CLABE •••• 7899'],
    ['mi clabe 012,180,000,000,001,234 Juan', 'mi clabe CLABE •••• 1234 Juan'],
    ['0121, 8000, 0000, 0012, 34', 'CLABE •••• 1234'],
  ])('%j → %j', (text, masked) => {
    expect(maskClabes(text)).toBe(masked);
  });

  it.each([
    '$1,234.00',
    'son $1,234.00 y $5,678.50',
    '1,200 pesos',
    'quiero 2, 3 y 5 piezas',
    '5512345678,5587654321',
    'mis teléfonos 5512345678, 5587654321, 5511112222',
    'pedidos 202612000046, 202612000047',
    'cuenta 1,200 pesos',
  ])('%j stays as is', (text) => {
    expect(maskClabes(text)).toBe(text);
  });

  it('comma phone / folio lists stay separate numbers', () => {
    expect(digitRuns('5512345678,5587654321').map((r) => r.digits)).toEqual([
      '5512345678',
      '5587654321',
    ]);
    expect(
      digitRuns('5512345678, 5587654321, 5511112222').map((r) => r.digits),
    ).toEqual(['5512345678', '5587654321', '5511112222']);
    expect(
      digitRuns('202612000046, 202612000047').map((r) => r.digits),
    ).toEqual(['202612000046', '202612000047']);
  });
});
