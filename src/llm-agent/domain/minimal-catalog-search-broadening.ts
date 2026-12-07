/**
 * S7: deterministic search broadening for the minimal route.
 *
 * The backend matches the whole query as a substring, so "croquetas pedigree"
 * finds nothing although "Pedigree Dentastix" exists. When a multi-word query
 * returns 0 results the route retries with its significant words alone. The
 * first search is always authoritative: any result means no retry, so the
 * behaviour stays correct if the backend later adds token matching.
 */

/** Hard bound on extra backend calls per customer query. */
export const MAX_BROADEN_CALLS = 3;

/**
 * Words that carry no product identity. Species words (perro, gato, ...) are
 * deliberately NOT here: they appear in product names and often are the only
 * thing that matches ("alimento para gato" → "Inaba Churu ... para Gato").
 */
const FILLER_WORDS: ReadonlySet<string> = new Set([
  // articles, prepositions, conjunctions
  'a',
  'al',
  'con',
  'de',
  'del',
  'el',
  'en',
  'la',
  'las',
  'lo',
  'los',
  'o',
  'para',
  'por',
  'sin',
  'un',
  'una',
  'unas',
  'unos',
  'y',
  // request filler
  'busco',
  'buscando',
  'dame',
  'favor',
  'hay',
  'me',
  'mi',
  'necesito',
  'ocupo',
  'quiero',
  'quisiera',
  'tiene',
  'tienen',
  'tienes',
  'vende',
  'venden',
  'que',
  'algun',
  'alguna',
  'algo',
  'marca',
  'producto',
  'productos',
  'maneja',
  'manejan',
  'manejas',
]);

/**
 * Generic product-category words that fail as exact substrings. They are
 * dropped from broadened queries but, for S13 option classification, they ARE
 * the requested product type ("croquetas pedigree" → type "croquetas").
 */
const CATEGORY_WORDS: ReadonlySet<string> = new Set([
  'alimento',
  'alimentos',
  'comida',
  'croqueta',
  'croquetas',
]);

const UNIT_WORDS: ReadonlySet<string> = new Set([
  'g',
  'gr',
  'grs',
  'kg',
  'kgs',
  'mg',
  'ml',
  'l',
  'lt',
  'lts',
  'pza',
  'pzas',
]);

const MIN_WORD_LENGTH = 3;

export function fold(word: string): string {
  return word.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

function isMeaningful(folded: string): boolean {
  return (
    folded.length >= MIN_WORD_LENGTH &&
    !/^\p{N}+$/u.test(folded) &&
    !FILLER_WORDS.has(folded) &&
    !UNIT_WORDS.has(folded)
  );
}

function isSignificant(word: string): boolean {
  const folded = fold(word);
  return isMeaningful(folded) && !CATEGORY_WORDS.has(folded);
}

/** A query word with its position in the original text. */
export interface QueryWord {
  word: string;
  start: number;
  end: number;
}

/**
 * S13b: the words of a query that say WHAT the customer wants (same filler,
 * number and unit rules as broadening), keeping product-category words such
 * as "croquetas", with their offsets in `q`, in the customer's order.
 */
export function significantQueryWords(q: string): QueryWord[] {
  const out: QueryWord[] = [];
  for (const match of q.matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = match[0];
    if (!isMeaningful(fold(word))) continue;
    out.push({ word, start: match.index, end: match.index + word.length });
  }
  return out;
}

/**
 * Broader queries to try, in order, after a 0-result multi-word query: all
 * significant words together (original order) when there are two or more,
 * then each significant word alone, longest first (ties by position, the
 * longest word is the most brand-like). Never the original query; at most
 * {@link MAX_BROADEN_CALLS}. Single-word queries never broaden.
 */
export function broadenedQueries(q: string): string[] {
  const all = words(q);
  if (all.length < 2) return [];
  const original = all.join(' ');
  const significant: string[] = [];
  for (const word of all) {
    if (isSignificant(word) && !significant.includes(word))
      significant.push(word);
  }
  const alone = significant
    .map((word, index) => ({ word, index }))
    .sort((a, b) => b.word.length - a.word.length || a.index - b.index)
    .map(({ word }) => word);
  const candidates =
    significant.length >= 2 ? [significant.join(' '), ...alone] : alone;
  const out: string[] = [];
  for (const candidate of candidates) {
    if (candidate === original || out.includes(candidate)) continue;
    out.push(candidate);
    if (out.length === MAX_BROADEN_CALLS) break;
  }
  return out;
}

/**
 * T16 (S18a): breed-size words (folded singular) and the catalog synonym the
 * ONE extra search uses. Small sizes go to «chica» (the catalog writes
 * «Raza Chica»), «chica»/«chico» to «pequeña»/«pequeño»; large ones to
 * «grande», «grande» to «gigante». mediana has no synonym.
 */
const SIZE_SYNONYMS: ReadonlyMap<string, string> = new Map([
  ['pequena', 'chica'],
  ['pequeno', 'chico'],
  ['chica', 'pequeña'],
  ['chico', 'pequeño'],
  ['mini', 'chica'],
  ['toy', 'chica'],
  ['small', 'chica'],
  ['chiquita', 'chica'],
  ['chiquito', 'chico'],
  ['chiquitita', 'chica'],
  ['chiquitito', 'chico'],
  ['pequenita', 'chica'],
  ['pequenito', 'chico'],
  ['grande', 'gigante'],
  ['large', 'grande'],
  ['maxi', 'grande'],
  ['gigante', 'grande'],
  ['giant', 'grande'],
  ['grandote', 'grande'],
  ['grandota', 'grande'],
]);

const plural = (word: string) =>
  /[aeiouáéíóú]$/u.test(word) ? `${word}s` : `${word}es`;

/**
 * T16 (S18a): the synonym query for the first breed-size word of `q`
 * («raza pequeña» → «raza chica», «perro mini» → «chica»), or null when `q`
 * states no breed size. A preceding «raza»/«razas» is kept, plural kept.
 */
export function sizeSynonymQuery(q: string): string | null {
  const all = words(q);
  for (const [index, word] of all.entries()) {
    const folded = fold(word);
    const singular =
      folded.length > 3 && folded.endsWith('s') && !SIZE_SYNONYMS.has(folded)
        ? folded.slice(0, -1)
        : folded;
    const synonym = SIZE_SYNONYMS.get(singular);
    if (synonym === undefined) continue;
    const previous = index > 0 ? fold(all[index - 1]) : '';
    const isPlural = singular !== folded || previous === 'razas';
    const size = isPlural ? plural(synonym) : synonym;
    return previous === 'raza' || previous === 'razas'
      ? `${previous} ${size}`
      : size;
  }
  return null;
}

export interface BroadenedSearchInfo {
  originalQuery: string;
  /** Broader queries actually sent to the backend, in order. */
  attempted: string[];
  /** The retry that produced the results, or null when none did. */
  matchedQuery: string | null;
}

export interface BroadenedSearchResult<T> {
  items: T[];
  /** null when the first search answered (no retry happened). */
  broadened: BroadenedSearchInfo | null;
}

/**
 * Runs `search(q)` and, only when it returns 0 results, the bounded broader
 * retries. Stops at the first retry with results; items are merged deduped by
 * productId keeping first-seen (backend) order. A retry error propagates, so
 * the caller treats it exactly like an error of the original search.
 */
export async function searchWithBroadening<T extends { productId: string }>(
  search: (q: string) => Promise<T[]>,
  q: string,
  relevant?: (items: T[]) => boolean,
): Promise<BroadenedSearchResult<T>> {
  const first = await search(q);
  const result = await broaden(search, q, first);
  return relevant === undefined
    ? result
    : withSizeSynonym(search, q, result, relevant);
}

async function broaden<T extends { productId: string }>(
  search: (q: string) => Promise<T[]>,
  q: string,
  first: T[],
): Promise<BroadenedSearchResult<T>> {
  if (first.length > 0) return { items: first, broadened: null };
  const queries = broadenedQueries(q);
  if (queries.length === 0) return { items: first, broadened: null };
  const merged: T[] = [];
  const seen = new Set<string>();
  const attempted: string[] = [];
  let matchedQuery: string | null = null;
  for (const query of queries) {
    attempted.push(query);
    const found = await search(query);
    for (const item of found) {
      if (seen.has(item.productId)) continue;
      seen.add(item.productId);
      merged.push(item);
    }
    if (merged.length > 0) {
      matchedQuery = query;
      break;
    }
  }
  return {
    items: merged,
    broadened: { originalQuery: q, attempted, matchedQuery },
  };
}

/**
 * T16 (S18a): when nothing `relevant` came back and `q` states a breed size,
 * ONE extra search with the size synonym; its new items are appended
 * (deduped by productId). Never repeats a query already sent.
 */
async function withSizeSynonym<T extends { productId: string }>(
  search: (q: string) => Promise<T[]>,
  q: string,
  result: BroadenedSearchResult<T>,
  relevant: (items: T[]) => boolean,
): Promise<BroadenedSearchResult<T>> {
  if (relevant(result.items)) return result;
  const synonym = sizeSynonymQuery(q);
  const attempted = result.broadened?.attempted ?? [];
  if (synonym === null || synonym === q || attempted.includes(synonym))
    return result;
  const seen = new Set(result.items.map((item) => item.productId));
  const added = (await search(synonym)).filter((item) => {
    if (seen.has(item.productId)) return false;
    seen.add(item.productId);
    return true;
  });
  return {
    items: [...result.items, ...added],
    broadened: {
      originalQuery: q,
      attempted: [...attempted, synonym],
      matchedQuery:
        added.length > 0 ? synonym : (result.broadened?.matchedQuery ?? null),
    },
  };
}
