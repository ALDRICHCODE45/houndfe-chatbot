import {
  validBulkQuantity,
  type BulkDisplayUnit,
} from '../../chatbot-api/domain/dtos/bulk-quantity';

/**
 * natural-language T23 (S25c): the amount a customer states for a product
 * sold in bulk, in the product's display unit (kilos / litres, up to three
 * decimals): «quiero 2 kilos» → 2, «2,5 kg» → 2.5, «medio kilo» → 0.5,
 * «kilo y medio» → 1.5, «un cuarto de kilo» → 0.25, «500 gramos» → 0.5.
 *
 * Closed and cautious: one amount only (two different amounts are
 * ambiguous), a size of a package («la bolsa de 2 kg», «el costal de 5
 * kilos») is not an amount to buy and makes the message ambiguous, another
 * dimension («2 litros» for a product in kg) is not read. A bare number
 * («2», «medio») is only read when `bare` is set (the answer to «¿Cuántos
 * kilos…?»). `null` otherwise.
 */
const TEXT_MAX = 300;

const WORDS: Record<string, number> = {
  un: 1,
  uno: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  doce: 12,
  quince: 15,
  veinte: 20,
};
const NUM = `(\\d{1,4}(?:[.,]\\d{1,4})?|${Object.keys(WORDS).join('|')})`;

const UNITS: Record<BulkDisplayUnit, { major: string; minor: string }> = {
  kg: { major: '(?:kilogramos?|kilos?|kgs?)', minor: '(?:gramos?|grs?|g)' },
  l: { major: '(?:litros?|lts?|l)', minor: '(?:mililitros?|ml)' },
};

const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

function numberOf(token: string): number | null {
  if (token in WORDS) return WORDS[token];
  const value = Number(token.replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

interface Found {
  readonly start: number;
  readonly end: number;
  readonly value: number | null;
  readonly packageSize: boolean;
}

/** Ordered patterns: longer phrasings first so their spans win. */
function patterns(
  unit: BulkDisplayUnit,
): Array<{ re: RegExp; value: (m: RegExpExecArray) => number | null }> {
  const { major, minor } = UNITS[unit];
  const B = '(?<![\\w.,])';
  const E = '(?![a-z0-9])';
  return [
    {
      // «dos kilos y medio», «kilo y medio», «un kilo y medio»
      re: new RegExp(`${B}(?:${NUM} )?${major} y medio${E}`, 'g'),
      value: (m) => {
        const n = m[1] === undefined ? 1 : numberOf(m[1]);
        return n === null ? null : n + 0.5;
      },
    },
    {
      // «dos y medio kilos», «uno y medio kilos»
      re: new RegExp(`${B}${NUM} y medio ${major}${E}`, 'g'),
      value: (m) => {
        const n = numberOf(m[1]);
        return n === null ? null : n + 0.5;
      },
    },
    {
      re: new RegExp(`${B}tres cuartos de ${major}${E}`, 'g'),
      value: () => 0.75,
    },
    {
      re: new RegExp(`${B}(?:un )?cuarto de ${major}${E}`, 'g'),
      value: () => 0.25,
    },
    { re: new RegExp(`${B}medio ${major}${E}`, 'g'), value: () => 0.5 },
    {
      re: new RegExp(`${B}${NUM} ?${major}${E}`, 'g'),
      value: (m) => numberOf(m[1]),
    },
    {
      re: new RegExp(`${B}${NUM} ?${minor}${E}`, 'g'),
      value: (m) => {
        const n = numberOf(m[1]);
        return n === null ? null : n / 1000;
      },
    },
  ];
}

/** «… de 2 kg» / «… del de 5 kilos»: the size of a package, not an amount. */
const PACKAGE_LEAD = /(?:^|\s)(?:de|del)\s$/;

function findAll(folded: string, unit: BulkDisplayUnit): Found[] {
  const found: Found[] = [];
  const taken = (start: number, end: number) =>
    found.some((f) => start < f.end && end > f.start);
  for (const { re, value } of patterns(unit)) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(folded)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (taken(start, end)) continue;
      found.push({
        start,
        end,
        value: value(m),
        packageSize: PACKAGE_LEAD.test(folded.slice(0, start)),
      });
    }
  }
  return found;
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** A bare answer: «2», «2.5», «medio», «uno y medio» (optional «sí,»). */
function bareAmount(folded: string): number | null {
  const text = folded.replace(/[.!¡¿?]+$/g, '').trim();
  const m = new RegExp(`^(?:si,? )?(?:(medio)|${NUM}( y medio)?)$`).exec(text);
  if (m === null) return null;
  if (m[1] !== undefined) return 0.5;
  const n = numberOf(m[2]);
  if (n === null) return null;
  return m[3] === undefined ? n : n + 0.5;
}

export function statedBulkQuantity(
  text: unknown,
  unit: BulkDisplayUnit,
  options: { readonly bare?: boolean } = {},
): number | null {
  try {
    if (typeof text !== 'string' || text.length > TEXT_MAX) return null;
    if (unit !== 'kg' && unit !== 'l') return null;
    const folded = fold(text);
    if (folded === '') return null;
    const found = findAll(folded, unit);
    if (found.length === 0) {
      if (options.bare !== true) return null;
      const bare = bareAmount(folded);
      return bare !== null && validBulkQuantity(round3(bare))
        ? round3(bare)
        : null;
    }
    if (found.some((f) => f.packageSize || f.value === null)) return null;
    const values = [...new Set(found.map((f) => f.value as number))];
    if (values.length !== 1) return null;
    // More than three decimals is not a stated amount (never rounded up).
    return validBulkQuantity(values[0]) ? round3(values[0]) : null;
  } catch {
    return null;
  }
}
