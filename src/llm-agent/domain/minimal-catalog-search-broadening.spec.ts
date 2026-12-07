import {
  MAX_BROADEN_CALLS,
  broadenedQueries,
  searchWithBroadening,
  sizeSynonymQuery,
} from './minimal-catalog-search-broadening';

const item = (productId: string) => ({ productId });

describe('broadenedQueries', () => {
  it('drops generic words and keeps the brand word of "croquetas pedigree"', () => {
    expect(broadenedQueries('croquetas pedigree')).toEqual(['pedigree']);
  });

  it('keeps species words as significant ("alimento para gato")', () => {
    expect(broadenedQueries('alimento para gato')).toEqual(['gato']);
    expect(broadenedQueries('comida para perro')).toEqual(['perro']);
  });

  it('is accent/case insensitive for generic words and ignores filler requests', () => {
    expect(broadenedQueries('¿Tienen ALIMENTO para Perro?')).toEqual(['perro']);
    expect(broadenedQueries('quiero comida')).toEqual([]);
  });

  it('tries all significant words together first, then longest word first, at most 3', () => {
    expect(broadenedQueries('croquetas pedigree adulto raza grande')).toEqual([
      'pedigree adulto raza grande',
      'pedigree',
      'adulto',
    ]);
    expect(
      broadenedQueries('croquetas pedigree adulto raza grande'),
    ).toHaveLength(MAX_BROADEN_CALLS);
  });

  it('ignores pure numbers and unit tokens and dedupes repeated words', () => {
    expect(broadenedQueries('ibuprofeno de 400 mg')).toEqual(['ibuprofeno']);
    expect(broadenedQueries('pedigree pedigree croquetas')).toEqual([
      'pedigree',
    ]);
  });

  it('never proposes the original query again and skips single-word queries', () => {
    expect(broadenedQueries('pedigree')).toEqual([]);
    expect(broadenedQueries('croquetas')).toEqual([]);
    expect(broadenedQueries('pedigree adulto')).toEqual(['pedigree', 'adulto']);
  });
});

describe('searchWithBroadening', () => {
  it('does not retry when the first search returns results', async () => {
    const search = jest.fn().mockResolvedValue([item('a')]);
    const out = await searchWithBroadening(search, 'croquetas pedigree');
    expect(search).toHaveBeenCalledTimes(1);
    expect(out).toEqual({ items: [item('a')], broadened: null });
  });

  it('does not retry a single-word query with 0 results', async () => {
    const search = jest.fn().mockResolvedValue([]);
    const out = await searchWithBroadening(search, 'pedigree');
    expect(search).toHaveBeenCalledTimes(1);
    expect(out).toEqual({ items: [], broadened: null });
  });

  it('retries with the significant word and reports the broadened words', async () => {
    const search = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([item('a'), item('b')]);
    const out = await searchWithBroadening(search, 'croquetas pedigree');
    expect(search.mock.calls.map((c: [string]) => c[0])).toEqual([
      'croquetas pedigree',
      'pedigree',
    ]);
    expect(out).toEqual({
      items: [item('a'), item('b')],
      broadened: {
        originalQuery: 'croquetas pedigree',
        attempted: ['pedigree'],
        matchedQuery: 'pedigree',
      },
    });
  });

  it('stops at the first retry with results and stays within 3 extra calls', async () => {
    const empty = jest.fn().mockResolvedValue([]);
    const none = await searchWithBroadening(
      empty,
      'croquetas pedigree adulto raza grande',
    );
    expect(empty).toHaveBeenCalledTimes(1 + MAX_BROADEN_CALLS);
    expect(none.items).toEqual([]);
    expect(none.broadened).toEqual({
      originalQuery: 'croquetas pedigree adulto raza grande',
      attempted: ['pedigree adulto raza grande', 'pedigree', 'adulto'],
      matchedQuery: null,
    });

    const second = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([item('a')]);
    const out = await searchWithBroadening(
      second,
      'croquetas pedigree adulto raza grande',
    );
    expect(second).toHaveBeenCalledTimes(3);
    expect(out.broadened?.matchedQuery).toBe('pedigree');
  });

  it('propagates a retry error like the original error', async () => {
    const search = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('boom'));
    await expect(
      searchWithBroadening(search, 'croquetas pedigree'),
    ).rejects.toThrow('boom');
  });

  it('dedupes by productId keeping first-seen order when merging', async () => {
    const search = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([item('a'), item('a'), item('b')]);
    const out = await searchWithBroadening(search, 'croquetas pedigree');
    expect(out.items).toEqual([item('a'), item('b')]);
  });
});

/**
 * T16 (S18a): «raza pequeña» must also find «Raza Chica» (live retest
 * 2026-12-07) with ONE extra search, only when nothing relevant came back.
 */
describe('S18a size synonyms', () => {
  it('maps a breed-size word to its catalog synonym (raza kept)', () => {
    expect(sizeSynonymQuery('croquetas perro cachorro raza pequeña')).toBe(
      'raza chica',
    );
    expect(sizeSynonymQuery('croquetas raza chica')).toBe('raza pequeña');
    expect(sizeSynonymQuery('croquetas perro mini')).toBe('chica');
    expect(sizeSynonymQuery('croquetas perro adulto raza grande')).toBe(
      'raza gigante',
    );
    expect(sizeSynonymQuery('croquetas razas maxi')).toBe('razas grandes');
    expect(sizeSynonymQuery('croquetas perro adulto')).toBeNull();
    expect(sizeSynonymQuery('croquetas raza mediana')).toBeNull();
  });

  const NAMES = [
    { productId: 'grande', name: 'Croquetas Perros Adultos de Raza Grande' },
    { productId: 'chica', name: 'Croquetas Perros Adultos de Raza Chica' },
  ];
  // Substring backend: every query word must be in the name.
  const substring = jest.fn(async (q: string) =>
    NAMES.filter((n) =>
      q
        .toLowerCase()
        .split(' ')
        .every((w) => n.name.toLowerCase().includes(w)),
    ),
  );
  beforeEach(() => substring.mockClear());

  it('«raza pequeña» finds «Raza Chica» with one extra search after the broadening', async () => {
    const out = await searchWithBroadening(
      substring,
      'croquetas perro cachorro raza pequeña',
      (items) => items.length > 0,
    );
    expect(substring.mock.calls.map((c) => c[0])).toEqual([
      'croquetas perro cachorro raza pequeña',
      'perro cachorro raza pequeña',
      'cachorro',
      'pequeña',
      'raza chica',
    ]);
    expect(out.items.map((i) => i.productId)).toEqual(['chica']);
    expect(out.broadened).toEqual({
      originalQuery: 'croquetas perro cachorro raza pequeña',
      attempted: [
        'perro cachorro raza pequeña',
        'cachorro',
        'pequeña',
        'raza chica',
      ],
      matchedQuery: 'raza chica',
    });
  });

  it('results that are not relevant also get the one synonym search (merged, deduped)', async () => {
    const search = jest
      .fn()
      .mockResolvedValueOnce([NAMES[0]])
      .mockResolvedValueOnce([NAMES[0], NAMES[1]]);
    const out = await searchWithBroadening(
      search,
      'croquetas raza pequeña',
      (items) => items.some((i) => i.productId === 'chica'),
    );
    expect(search.mock.calls.map((c: [string]) => c[0])).toEqual([
      'croquetas raza pequeña',
      'raza chica',
    ]);
    expect(out.items.map((i) => i.productId)).toEqual(['grande', 'chica']);
  });

  it('no extra search when the result is relevant, when no predicate is given, or without a size word', async () => {
    const found = jest.fn().mockResolvedValue([NAMES[1]]);
    await searchWithBroadening(found, 'croquetas raza pequeña', () => true);
    expect(found).toHaveBeenCalledTimes(1);
    const empty = jest.fn().mockResolvedValue([]);
    await searchWithBroadening(empty, 'raza pequeña');
    expect(empty.mock.calls.map((c: [string]) => c[0])).toEqual([
      'raza pequeña',
      'pequeña',
      'raza',
    ]);
    const noSize = jest.fn().mockResolvedValue([]);
    await searchWithBroadening(noSize, 'croquetas perro', () => false);
    expect(noSize.mock.calls.map((c: [string]) => c[0])).toEqual([
      'croquetas perro',
      'perro',
    ]);
  });
});
