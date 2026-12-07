import type { CatalogItemResponse } from '../../chatbot-api/domain/dtos/catalog.dto';
import {
  deriveAvailability,
  type ItemAvailability,
} from './minimal-catalog-availability';
import { MAX_CATALOG_OPTIONS } from './minimal-catalog-relevance';
import { money } from './whatsapp-format';
import {
  fold,
  significantQueryWords,
} from './minimal-catalog-search-broadening';

/**
 * S13: code-rendered catalog options. The model decides WHAT to search; the
 * customer-facing options message (order, labels, agotado line, closing and
 * restock offer) is built here from the search result. Pure, no I/O.
 *
 * Classification (S13b) uses only data the bot has: the significant query
 * words (T4 filler rules, category words such as "croquetas" kept) split
 * into brand tokens (a word of some result item's `brand`) and type tokens
 * (the rest). Each item is:
 *   - exact: backend `match: 'all'`, or every token in name/brand/description
 *     (a `match: 'partial'` item is never exact);
 *   - same_type: a type token in name/description;
 *   - brand_only: a brand token in its brand (or name), no type token;
 *   - other: nothing matches (never offered);
 *   - contradicts (checked first): the query names a life stage or species
 *     and the item's name/description names only the opposing one / only
 *     other species (adult croquetas for "croquetas para cachorro", fish
 *     food for "alimento para aves"). Never offered, never counted, never
 *     mentioned.
 *   - mismatch (L33, checked next): the query names a species AND a type
 *     word, and the item lacks one of them ("Jaula para aves" for
 *     "alimento para aves"), or (S14) its category names only another
 *     product type ("Premios y snacks" for "alimento para gato").
 *     Treated exactly like contradicts.
 *
 * S14: the item's `category.name` (when present) counts as item text with
 * name/description for every check (species, life stage, type, exact), so
 * "Alpiste 1 kg" in «Alimento para aves» is bird food. A null category keeps
 * the word behaviour.
 */

export type CatalogOptionClass =
  | 'exact'
  | 'same_type'
  | 'brand_only'
  | 'other'
  | 'contradicts'
  | 'mismatch';

const stemSet = (words: readonly string[]) => new Set(words.map(stem));

/**
 * S10/S13: opposing life-stage groups, as folded singular stems. "7+" is
 * matched on the raw text (it is not a word).
 */
const STAGE_GROUPS: ReadonlyArray<
  readonly [ReadonlySet<string>, ReadonlySet<string>]
> = [
  [
    new Set(['cachorro', 'puppy', 'junior', 'gatito', 'kitten']),
    new Set(['adulto', 'adult', 'senior', '7+']),
  ],
];

/**
 * T15 (S17b): opposing breed-size groups (folded singular stems); mediana is
 * neutral. Read from the QUERY and the item NAME only («raza grande» in a
 * description, or a size the customer said that the query does not carry,
 * never drops an item).
 */
const SIZE_GROUPS: readonly [ReadonlySet<string>, ReadonlySet<string>] = [
  stemSet([
    'chica',
    'chico',
    'pequeña',
    'pequeño',
    'mini',
    'toy',
    'small',
    // Diminutives customers use («Luna es chiquita»).
    'chiquita',
    'chiquito',
    'chiquitita',
    'chiquitito',
    'pequeñita',
    'pequeñito',
  ]),
  stemSet([
    'grande',
    'large',
    'gigante',
    'giant',
    'maxi',
    'grandote',
    'grandota',
  ]),
];

/** «todas las razas» / «todos los tamaños»: valid for every breed size. */
const ALL_SIZES = /\btod[ao]s\s+(?:las\s+razas|los\s+tama[nñ]os)\b/iu;

/**
 * L33: species groups (folded singular stems). An item naming only species
 * of other groups contradicts the requested one. gatito/kitten and puppy
 * also name their species ("Para gatitos" is cat food).
 */
const SPECIES_GROUPS: ReadonlyArray<ReadonlySet<string>> = [
  stemSet(['perro', 'perros', 'canino', 'caninos', 'dog', 'dogs', 'puppy']),
  stemSet([
    'gato',
    'gatos',
    'felino',
    'felinos',
    'cat',
    'cats',
    'gatito',
    'gatitos',
    'kitten',
  ]),
  stemSet([
    'ave',
    'aves',
    'pájaro',
    'pájaros',
    'pajaro',
    'pajaros',
    'perico',
    'pericos',
    'canario',
    'canarios',
    'bird',
    'birds',
  ]),
  stemSet(['pez', 'peces', 'fish']),
  stemSet([
    'roedor',
    'roedores',
    'hámster',
    'hámsters',
    'hamster',
    'hamsters',
    'cuyo',
    'cuyos',
  ]),
  stemSet(['conejo', 'conejos']),
  stemSet(['reptil', 'reptiles', 'tortuga', 'tortugas']),
];
const SPECIES_STEMS: ReadonlySet<string> = new Set(
  SPECIES_GROUPS.flatMap((group) => [...group]),
);

/**
 * L33: generic food words, interchangeable for the species + type check
 * («croquetas para perro» keeps «Alimento seco para perros»).
 */
const FOOD_STEMS: ReadonlySet<string> = stemSet([
  'alimento',
  'comida',
  'croqueta',
]);

/**
 * S14: product-type groups a POS category can name. A category naming only
 * groups other than the requested type's ("Premios y snacks" when food was
 * asked) makes the item a mismatch for a species + type request.
 */
const TYPE_GROUPS: ReadonlyArray<ReadonlySet<string>> = [
  FOOD_STEMS,
  stemSet([
    'premio',
    'premios',
    'snack',
    'snacks',
    'golosina',
    'golosinas',
    'treat',
    'treats',
  ]),
  stemSet([
    'jaula',
    'jaulas',
    'accesorio',
    'accesorios',
    'juguete',
    'juguetes',
    'correa',
    'correas',
    'collar',
    'collares',
    'cama',
    'camas',
  ]),
  stemSet(['arena', 'arenas']),
];

/** Attribute stems in a text, plus the "7+" marker. */
function attributeStems(text: string | null | undefined): Set<string> {
  const out = stems(text);
  if (typeof text === 'string' && /(?<![\p{N}])7\s*\+/u.test(text))
    out.add('7+');
  return out;
}

const hasAny = (set: ReadonlySet<string>, terms: ReadonlySet<string>) =>
  [...terms].some((term) => set.has(term));

/** S14: the item's category name (null/absent/malformed → none). */
const categoryName = (item: Partial<CatalogItemResponse>): string | null =>
  typeof item.category?.name === 'string' ? item.category.name : null;

/** Name, description and (S14) category name stems of an item. */
const itemTextStems = (item: Partial<CatalogItemResponse>) =>
  new Set([
    ...attributeStems(item.name),
    ...attributeStems(item.description),
    ...attributeStems(categoryName(item)),
  ]);

/**
 * S14: the category names product-type groups and none of them is a group
 * of the requested type words (no category, no known group → false).
 */
function categoryOtherType(
  types: readonly string[],
  item: Partial<CatalogItemResponse>,
): boolean {
  const requested = TYPE_GROUPS.filter((group) =>
    types.some((t) => group.has(t)),
  );
  if (requested.length === 0) return false;
  const named = TYPE_GROUPS.filter((group) =>
    hasAny(stems(categoryName(item)), group),
  );
  return named.length > 0 && !named.some((group) => requested.includes(group));
}

/**
 * Indexes of the species groups (into {@link SPECIES_GROUPS}) a free text
 * names; the eval's species check compares customer and reply with them.
 */
export function speciesGroupsNamedIn(text: string): number[] {
  const named = stems(text);
  return SPECIES_GROUPS.flatMap((group, index) =>
    hasAny(named, group) ? [index] : [],
  );
}

/** Species groups a stem set names. */
const speciesGroups = (set: ReadonlySet<string>) =>
  SPECIES_GROUPS.filter((group) => hasAny(set, group));

/** Stems of every life-stage group (never merged from a context species). */
const STAGE_STEMS: ReadonlySet<string> = new Set(
  STAGE_GROUPS.flatMap(([a, b]) => [...a, ...b]),
);

/**
 * Species-only stems of a context species word (one non-stage stem per
 * species group it names), or none when the query already names a species
 * (the query always wins). Never stage stems: «gatito» must not turn the
 * request into a life-stage one.
 */
function contextSpeciesStems(
  q: string,
  contextSpecies: string | undefined,
): string[] {
  if (typeof contextSpecies !== 'string') return [];
  if (speciesGroups(attributeStems(q)).length > 0) return [];
  return speciesGroups(stems(contextSpecies)).flatMap((group) => {
    const stem = [...group].find((s) => !STAGE_STEMS.has(s));
    return stem === undefined ? [] : [stem];
  });
}

/**
 * The species the customer's product photo names, read from the FIRST field
 * of the synthetic image block (never the whole text: the model-written
 * product name, label text and guidance also live in the block). `null` when
 * there is no block, no species, or more than one species group.
 */
export function contextSpeciesFromImageBlock(text: string): string | null {
  const match =
    /\[Imagen enviada por el cliente:\s*([^,\]"]*?)(?:\.\s|,|\]|"|$)/.exec(
      text,
    );
  if (match === null) return null;
  const words = [...match[1].matchAll(/[\p{L}\p{N}]+/gu)].map((m) => m[0]);
  const named = words.filter((word) => SPECIES_STEMS.has(stem(word)));
  const groups = new Set(
    named.flatMap((word) => speciesGroups(new Set([stem(word)]))),
  );
  return groups.size === 1 ? named[0] : null;
}

/**
 * Defense in depth for a search the plan could not classify: items whose
 * text names only species other than the photo's are dropped.
 */
export function dropContextSpeciesContradictions<
  T extends Partial<CatalogItemResponse>,
>(items: readonly T[], q: string, contextSpecies: string | undefined): T[] {
  const added = contextSpeciesStems(q, contextSpecies);
  if (added.length === 0) return [...items];
  const query = new Set(added);
  return items.filter((item) => !contradicts(query, item));
}

/**
 * The item names only the opposing side of a life-stage group the query
 * asked for, or only species other than the requested ones.
 */
function contradicts(
  query: ReadonlySet<string>,
  item: Partial<CatalogItemResponse>,
): boolean {
  const text = itemTextStems(item);
  if (stageContradicts(query, item)) return true;
  if (sizeContradicts(query, item)) return true;
  const asked = speciesGroups(query);
  const named = speciesGroups(text);
  return (
    asked.length > 0 &&
    named.length > 0 &&
    !named.some((group) => asked.includes(group))
  );
}

/** The item names only the opposing side of the life stage the query asked. */
function stageContradicts(
  query: ReadonlySet<string>,
  item: Partial<CatalogItemResponse>,
): boolean {
  const text = itemTextStems(item);
  return STAGE_GROUPS.some(([a, b]) =>
    [
      [a, b],
      [b, a],
    ].some(
      ([asked, opposing]) =>
        hasAny(query, asked) &&
        !hasAny(query, opposing) &&
        hasAny(text, opposing) &&
        !hasAny(text, asked),
    ),
  );
}

/**
 * S17b: the query states one breed size (not both) and the item NAME states
 * only the other one; «todas las razas» never contradicts.
 */
function sizeContradicts(
  query: ReadonlySet<string>,
  item: Partial<CatalogItemResponse>,
): boolean {
  const name = typeof item.name === 'string' ? item.name : '';
  if (ALL_SIZES.test(fold(name))) return false;
  const named = stems(name);
  const [small, large] = SIZE_GROUPS;
  return [
    [small, large],
    [large, small],
  ].some(
    ([asked, opposing]) =>
      hasAny(query, asked) &&
      !hasAny(query, opposing) &&
      hasAny(named, opposing) &&
      !hasAny(named, asked),
  );
}

/**
 * T15 (S17c): the searchCatalog `forPet` label, accepted only as a short
 * name (one word, letters, 3–20 chars) the customer wrote in this
 * conversation; returned with the first letter upper-cased. Anything else
 * → null (the search renders without a heading).
 */
export function catalogPetLabel(
  forPet: unknown,
  customerTexts: readonly string[],
): string | null {
  if (typeof forPet !== 'string') return null;
  const name = forPet.trim();
  if (!/^[\p{L}]{3,20}$/u.test(name)) return null;
  const wanted = fold(name);
  const said = customerTexts.some((text) =>
    [...text.matchAll(/[\p{L}\p{N}]+/gu)].some((m) => fold(m[0]) === wanted),
  );
  if (!said) return null;
  return name.charAt(0).toLocaleUpperCase('es-MX') + name.slice(1);
}

/**
 * L33: the query names a species AND a type word (any significant word that
 * is neither a brand nor a species): the item must name a requested species
 * (unless it is of a requested brand) AND carry a type word (food words
 * interchangeable). A backend `match: 'all'` is trusted.
 */
function speciesTypeCheck(
  tokens: QueryTokens,
  item: Partial<CatalogItemResponse>,
): 'inactive' | 'pass' | 'fail' {
  const asked = speciesGroups(new Set(tokens.type));
  const types = tokens.type.filter((t) => !SPECIES_STEMS.has(t));
  if (asked.length === 0 || types.length === 0) return 'inactive';
  // S14: a category of another type wins over the backend flag (category
  // tokens take part in the backend match).
  if (categoryOtherType(types, item)) return 'fail';
  if (item.match === 'all') return 'pass';
  const text = itemTextStems(item);
  const itemBrand = stems(item.brand);
  const brandExempt = tokens.brand.some((t) => itemBrand.has(t));
  const speciesOk =
    brandExempt || speciesGroups(text).some((group) => asked.includes(group));
  const typeOk = types.some(
    (t) =>
      text.has(t) ||
      (FOOD_STEMS.has(t) && [...FOOD_STEMS].some((f) => text.has(f))),
  );
  return speciesOk && typeOk ? 'pass' : 'fail';
}

/** S13c/d: fixed copy (usted; tú via customer-style phrase pairs). */
export const CATALOG_EXACT_OPENING = 'Encontré estas opciones:';
/** Owner 2026-11-17: nothing offerable (all results contradict the request). */
export const CATALOG_NOTHING_QUESTION =
  '¿Quiere que le pregunte al equipo si lo pueden conseguir, o le busco otra cosa?';
export const CATALOG_NOTHING_TAIL = ` no tengo por ahora. ${CATALOG_NOTHING_QUESTION}`;
export const CATALOG_ALTERNATIVES_OPENING =
  ' no tengo, pero tengo estas opciones:';
export const CATALOG_CHOOSE_QUESTION = '¿Cuál le gustaría llevar?';
/** T15 (S17c): two or more sections (one per pet) close with this. */
export const CATALOG_CHOOSE_SEVERAL_QUESTION = '¿Cuáles le gustaría llevar?';
/**
 * One available option and a cart: the existing cart offer copy, so a bare
 * "sí" keeps adding it (cart grounding reads an add verb in the question).
 */
export const CATALOG_ADD_QUESTION = '¿Se lo agrego al carrito?';
/** T16 (S18d): the add offer under pet sections says for whom. */
export const CATALOG_ADD_FOR_PET_LEAD = '¿Se lo agrego al carrito para ';
export const CATALOG_RESTOCK_LEAD = 'Y si la que busca es ';
export const CATALOG_RESTOCK_TAIL =
  ', con gusto le averiguo cuándo nos vuelve a llegar.';
export const CATALOG_RESTOCK_QUESTION =
  '¿Quiere que le pregunte al equipo cuándo vuelve a llegar?';
/** S13f: replaces the choose question when more relevant products exist. */
export const CATALOG_NARROWING_QUESTION =
  'Tengo más opciones. ¿Qué marca, tamaño o presentación busca?';
/** L31: one emoji on the closing when the customer style allows emojis. */
export const CATALOG_CLOSING_EMOJI = '😊';
const OTHER_BRAND_LABEL = ' (de otra marca)';
const DESCRIPTION_MAX = 90;
/** Presentations listed per option line; the rest are counted. */
const PRESENTATIONS_MAX = 6;

type OfferedClass = Exclude<
  CatalogOptionClass,
  'other' | 'contradicts' | 'mismatch'
>;

const RANK: Record<OfferedClass, number> = {
  exact: 0,
  same_type: 1,
  brand_only: 2,
};

/** Folded, singular-ish token for comparisons ("Croquetas" → "croqueta"). */
function stem(word: string): string {
  const folded = fold(word);
  return folded.length > 3 && folded.endsWith('s')
    ? folded.slice(0, -1)
    : folded;
}

function stems(text: string | null | undefined): Set<string> {
  const out = new Set<string>();
  if (typeof text !== 'string') return out;
  for (const match of text.matchAll(/[\p{L}\p{N}]+/gu)) out.add(stem(match[0]));
  return out;
}

/** Stems of every brand word among the result items. */
function brandStems(
  items: readonly Partial<CatalogItemResponse>[],
): Set<string> {
  const out = new Set<string>();
  for (const item of items) for (const s of stems(item.brand)) out.add(s);
  return out;
}

interface QueryTokens {
  brand: string[];
  type: string[];
  /** Life-stage / species stems the query states (S10 contradictions). */
  attributes: Set<string>;
}

function queryTokens(
  q: string,
  brands: ReadonlySet<string>,
  contextStems: readonly string[] = [],
): QueryTokens {
  const brand: string[] = [];
  const type: string[] = [];
  for (const { word } of significantQueryWords(q)) {
    const s = stem(word);
    const bucket = brands.has(s) ? brand : type;
    if (!bucket.includes(s)) bucket.push(s);
  }
  const attributes = attributeStems(q);
  for (const s of contextStems) attributes.add(s);
  return { brand, type, attributes };
}

function classify(
  tokens: QueryTokens,
  item: Partial<CatalogItemResponse>,
): CatalogOptionClass {
  const all = [...tokens.brand, ...tokens.type];
  if (all.length === 0) return 'other';
  if (contradicts(tokens.attributes, item)) return 'contradicts';
  const speciesType = speciesTypeCheck(tokens, item);
  if (speciesType === 'fail') return 'mismatch';
  const name = stems(item.name);
  const description = stems(item.description);
  const category = stems(categoryName(item));
  const brand = stems(item.brand);
  const everywhere = new Set([...name, ...description, ...category, ...brand]);
  if (
    item.match !== 'partial' &&
    (item.match === 'all' || all.every((t) => everywhere.has(t)))
  )
    return 'exact';
  if (
    speciesType === 'pass' ||
    tokens.type.some(
      (t) => name.has(t) || description.has(t) || category.has(t),
    )
  )
    return 'same_type';
  if (tokens.brand.some((t) => brand.has(t) || name.has(t)))
    return 'brand_only';
  return 'other';
}

/** S13b: the class of one item for query `q` among the result `items`. */
export function classifyCatalogItem(
  q: string,
  item: Partial<CatalogItemResponse>,
  items: readonly Partial<CatalogItemResponse>[],
): CatalogOptionClass {
  return classify(queryTokens(q, brandStems([...items, item])), item);
}

export interface CatalogOption {
  item: CatalogItemResponse;
  cls: OfferedClass;
  availability: ItemAvailability;
  agotado: boolean;
  /** A brand was requested and this item's brand is a different one. */
  otherBrand: boolean;
  /**
   * L31: a brand was requested and this item is that brand's product of the
   * requested type (or the brand alone when no type was asked).
   */
  brandMatch: boolean;
}

export interface CatalogOptionsPlan {
  /** The customer's significant words as asked ("Croquetas Pedigree"). */
  requested: string;
  /** L31: the query names a brand token (a word of some result's brand). */
  brandRequested: boolean;
  /** Offered options in render order (≤ 3, available first). */
  options: CatalogOption[];
  /** Relevant products not shown (S13f narrowing question). */
  moreResults: number;
  /**
   * Some items contradicted a stated life stage / species, or missed a
   * species + type request (L33 mismatch). With no option left the section
   * is the «{lo pedido} no tengo por ahora…» dead end (no false match).
   */
  contradicted: boolean;
  /**
   * T15 (S17c): the pet this search is for (a validated name the customer
   * used). Labeled sections get a bold «*Para {pet}:*» heading when two or
   * more pets are shown, and products are deduped only within a pet.
   */
  forPet?: string;
  /**
   * T16 (S18b): the product type of the query and the stage / breed size it
   * stated, for the per-pet copy (never the raw query).
   */
  wanted?: WantedTraits;
  /**
   * T16 (S18c): with no option, the items excluded ONLY by the stated life
   * stage (same type and size), and the stage they are for. Shown only for a
   * pet plan, through {@link catalogPlanForPet}.
   */
  stageAlternatives?: { stage: string; options: CatalogOption[] };
  /** T16 (S18c): set by catalogPlanForPet: `options` are the alternative. */
  alternativeStage?: string;
}

/** T16 (S18b): what a request asked for, in customer words. */
export interface WantedTraits {
  /** «croquetas»; «ese producto» when the query names no product type. */
  product: string;
  /** «cachorro», «gatito», «adulto», «senior» — only when the query says it. */
  stage: string | null;
  /** «chica», «grande», «mediana» — only when the query says it. */
  size: string | null;
}

/** Stems that describe the pet, never the product type (S18b). */
const PET_TRAIT_STEMS: ReadonlySet<string> = stemSet([
  'raza',
  'razas',
  'tamaño',
  'tamano',
  'etapa',
  'edad',
  'mediana',
  'mediano',
  'mes',
  'meses',
  'año',
  'años',
]);
const SIZE_STEMS: ReadonlySet<string> = new Set([
  ...SIZE_GROUPS[0],
  ...SIZE_GROUPS[1],
]);
const CAT_GROUP = 1;

function wantedTraits(
  q: string,
  attributes: ReadonlySet<string>,
  items: readonly Partial<CatalogItemResponse>[],
): WantedTraits {
  const [young, old] = STAGE_GROUPS[0];
  const saysYoung = hasAny(attributes, young);
  const saysOld = hasAny(attributes, old);
  let stage: string | null = null;
  if (saysYoung && !saysOld)
    stage =
      attributes.has('gatito') || attributes.has('kitten')
        ? 'gatito'
        : 'cachorro';
  else if (saysOld && !saysYoung)
    stage =
      attributes.has('adulto') || attributes.has('adult') ? 'adulto' : 'senior';
  const [small, large] = SIZE_GROUPS;
  const saysSmall = hasAny(attributes, small);
  const saysLarge = hasAny(attributes, large);
  let size: string | null = null;
  if (saysSmall && !saysLarge) size = 'chica';
  else if (saysLarge && !saysSmall) size = 'grande';
  else if (
    !saysSmall &&
    (attributes.has('mediana') || attributes.has('mediano'))
  )
    size = 'mediana';
  const brandCase = new Map<string, string>();
  for (const item of items)
    for (const match of (item.brand ?? '').matchAll(/[\p{L}\p{N}]+/gu))
      brandCase.set(stem(match[0]), match[0]);
  const product = significantQueryWords(q)
    .map((w) => w.word)
    .filter((word) => {
      const s = stem(word);
      return (
        !SPECIES_STEMS.has(s) &&
        !STAGE_STEMS.has(s) &&
        !SIZE_STEMS.has(s) &&
        !PET_TRAIT_STEMS.has(s) &&
        !/^\p{N}/u.test(word)
      );
    })
    .map((word) => brandCase.get(stem(word)) ?? word.toLocaleLowerCase('es-MX'))
    .join(' ');
  return {
    product: product.length > 0 ? product : 'ese producto',
    stage,
    size,
  };
}

/** « de cachorro de raza chica» (only the stated parts). */
function traitsPhrase(stage: string | null, size: string | null): string {
  return `${stage === null ? '' : ` de ${stage}`}${size === null ? '' : ` de raza ${size}`}`;
}

/** The opposing stage label for an alternative (S18c). */
function opposingStage(stage: string, attributes: ReadonlySet<string>): string {
  if (stage === 'cachorro' || stage === 'gatito') return 'adulto';
  return hasAny(attributes, SPECIES_GROUPS[CAT_GROUP]) ? 'gatito' : 'cachorro';
}

/**
 * T16 (S18c): the request with the life stage removed (gatito/kitten/puppy
 * keep their species), to find the items only the stage excluded.
 */
function withoutStage(tokens: QueryTokens): QueryTokens {
  const species = [...tokens.attributes].flatMap((s) => {
    if (s === 'gatito' || s === 'kitten') return ['gato'];
    if (s === 'puppy') return ['perro'];
    return [];
  });
  const keep = (s: string) => !STAGE_STEMS.has(s);
  return {
    brand: tokens.brand,
    type: [...new Set([...tokens.type.filter(keep), ...species])],
    attributes: new Set([...[...tokens.attributes].filter(keep), ...species]),
  };
}

/**
 * T16 (S17c/S18c): labels a plan with its pet. A pet plan with no option but
 * items excluded only by the stage presents them as the alternative.
 */
export function catalogPlanForPet(
  plan: CatalogOptionsPlan,
  pet: string,
): CatalogOptionsPlan {
  const alternative = plan.stageAlternatives;
  if (
    plan.options.length > 0 ||
    alternative === undefined ||
    alternative.options.length === 0
  )
    return { ...plan, forPet: pet };
  return {
    ...plan,
    forPet: pet,
    options: alternative.options.slice(0, MAX_CATALOG_OPTIONS),
    moreResults: 0,
    alternativeStage: alternative.stage,
  };
}

/**
 * L31: the span of the customer's own message that carries the query's
 * significant words, first to last, connectors between them kept
 * ("croquetas para cachorro tienen?" for q "croquetas cachorro" →
 * "croquetas para cachorro"). `null` when the message does not carry every
 * significant query word (the model rephrased or the turn is about something
 * else): the model query is used instead.
 */
function customerSpan(q: string, customerText: string | undefined) {
  if (typeof customerText !== 'string') return null;
  const wanted = new Set(significantQueryWords(q).map((w) => stem(w.word)));
  const hits = significantQueryWords(customerText).filter((w) =>
    wanted.has(stem(w.word)),
  );
  const found = new Set(hits.map((w) => stem(w.word)));
  if (hits.length === 0 || [...wanted].some((s) => !found.has(s))) return null;
  return customerText.slice(hits[0].start, hits[hits.length - 1].end);
}

/** "croquetas de pedigree" → "Croquetas de Pedigree" (brand casing kept). */
function requestedPhrase(
  q: string,
  items: readonly Partial<CatalogItemResponse>[],
  customerText?: string,
): string {
  const words = significantQueryWords(q);
  const span =
    customerSpan(q, customerText) ??
    q.slice(words[0].start, words[words.length - 1].end);
  const brandCase = new Map<string, string>();
  for (const item of items)
    for (const match of (item.brand ?? '').matchAll(/[\p{L}\p{N}]+/gu))
      brandCase.set(stem(match[0]), match[0]);
  const cased = span.replace(
    /[\p{L}\p{N}]+/gu,
    (word) => brandCase.get(stem(word)) ?? word,
  );
  return cased.charAt(0).toUpperCase() + cased.slice(1);
}

/**
 * S13b: classifies every search item and picks the options to present:
 * available before agotado, then exact → same_type → brand_only (stable in
 * backend order), at most {@link MAX_CATALOG_OPTIONS}. `null` when nothing is
 * classifiable (no significant word or no relevant item): the model answers
 * as before. `customerText` (the customer's own message of this turn) words
 * {lo pedido} when it carries the query's words (L31). `contextSpecies` (the
 * species of the customer's product photo, only when `q` names none) makes
 * items of other species contradict, like a species stated in `q`.
 */
export function planCatalogOptions(
  q: string,
  items: readonly CatalogItemResponse[],
  customerText?: string,
  contextSpecies?: string,
): CatalogOptionsPlan | null {
  if (significantQueryWords(q).length === 0) return null;
  const contextStems = contextSpeciesStems(q, contextSpecies);
  const tokens = queryTokens(q, brandStems(items), contextStems);
  const relevant: CatalogOption[] = [];
  let contradicted = false;
  for (const item of items) {
    const cls = classify(tokens, item);
    if (cls === 'contradicts' || cls === 'mismatch') contradicted = true;
    if (cls === 'other' || cls === 'contradicts' || cls === 'mismatch')
      continue;
    relevant.push(toOption(item, cls, tokens));
  }
  const asked = requestedPhrase(q, items, customerText);
  const requested =
    contextStems.length > 0 && speciesGroups(stems(asked)).length === 0
      ? `${asked} para ${contextSpecies}`
      : asked;
  const brandRequested = tokens.brand.length > 0;
  const wanted = wantedTraits(q, tokens.attributes, items);
  if (relevant.length === 0) {
    if (!contradicted) return null;
    // T16 (S18c): items excluded only by the stage (same type and size).
    const loose = withoutStage(tokens);
    const alternatives =
      wanted.stage === null
        ? []
        : items.flatMap((item) => {
            if (!stageContradicts(tokens.attributes, item)) return [];
            const cls = classify(loose, item);
            return cls === 'other' ||
              cls === 'contradicts' ||
              cls === 'mismatch'
              ? []
              : [toOption(item, cls, loose)];
          });
    return {
      requested,
      brandRequested,
      options: [],
      moreResults: 0,
      contradicted,
      wanted,
      ...(alternatives.length === 0 || wanted.stage === null
        ? {}
        : {
            stageAlternatives: {
              stage: opposingStage(wanted.stage, tokens.attributes),
              options: orderOptions(alternatives),
            },
          }),
    };
  }
  const ordered = orderOptions(relevant);
  return {
    requested,
    brandRequested,
    options: ordered.slice(0, MAX_CATALOG_OPTIONS),
    moreResults: Math.max(0, ordered.length - MAX_CATALOG_OPTIONS),
    contradicted,
    wanted,
  };
}

function toOption(
  item: CatalogItemResponse,
  cls: OfferedClass,
  tokens: QueryTokens,
): CatalogOption {
  const availability = deriveAvailability(item);
  const itemBrand = stems(item.brand);
  const hasBrand = tokens.brand.some((t) => itemBrand.has(t));
  const itemText = new Set([
    ...stems(item.name),
    ...stems(item.description),
    ...stems(categoryName(item)),
  ]);
  const hasType =
    tokens.type.length === 0 || tokens.type.some((t) => itemText.has(t));
  return {
    item,
    cls,
    availability,
    agotado: availability.status === 'out_of_stock',
    otherBrand: tokens.brand.length > 0 && !hasBrand,
    brandMatch:
      tokens.brand.length > 0 && (cls === 'exact' || (hasBrand && hasType)),
  };
}

/** Available before agotado, then exact → same_type → brand_only, stable. */
function orderOptions(options: readonly CatalogOption[]): CatalogOption[] {
  return options
    .map((option, index) => ({ option, index }))
    .sort(
      (a, b) =>
        Number(a.option.agotado) - Number(b.option.agotado) ||
        RANK[a.option.cls] - RANK[b.option.cls] ||
        a.index - b.index,
    )
    .map(({ option }) => option);
}

const isCents = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function shortDescription(item: CatalogItemResponse): string | null {
  const raw = typeof item.description === 'string' ? item.description : '';
  const first = raw
    .split(/\n|(?<=[.!?])\s/)[0]
    .replace(/\s+/g, ' ')
    .trim();
  if (first.length === 0 || fold(first) === fold(item.name)) return null;
  const bounded =
    first.length > DESCRIPTION_MAX
      ? `${first.slice(0, DESCRIPTION_MAX - 1).trimEnd()}…`
      : first;
  return /[.!?…]$/.test(bounded) ? bounded : `${bounded}.`;
}

/** S4 (audit): marker for a presentation on its own line under the product. */
const PRESENTATION_BULLET = '   ◦ ';

/** A product's presentations, one entry each (plus the «y N más» count). */
function presentationTexts(option: CatalogOption): string[] {
  const { item, availability } = option;
  const variants = Array.isArray(item.variants) ? item.variants : [];
  const status = new Map(
    availability.variants.map((v) => [v.variantId, v.status]),
  );
  const listed = variants.slice(0, PRESENTATIONS_MAX).map((variant) => {
    const price = isCents(variant.priceCents)
      ? ` ${money(variant.priceCents)}`
      : '';
    const gone =
      status.get(variant.variantId) === 'out_of_stock' ? ' (agotada)' : '';
    return `${variant.name}${price}${gone}`;
  });
  const rest = variants.length - PRESENTATIONS_MAX;
  return rest > 0 ? [...listed, `y ${rest} presentaciones más`] : listed;
}

function priceText(option: CatalogOption): string | null {
  const { item } = option;
  if (isCents(item.price?.priceCents)) return money(item.price.priceCents);
  if (isCents(item.price?.fromPriceCents))
    return `desde ${money(item.price.fromPriceCents)}`;
  return null;
}

/**
 * S13e: bold name, short description, presentations with prices.
 * S4 (audit): several presentations go one per line under the product;
 * a single one stays on the product line.
 */
function optionLine(option: CatalogOption): string {
  const label = `• *${option.item.name}*${option.otherBrand ? OTHER_BRAND_LABEL : ''}`;
  const presentations = presentationTexts(option);
  const inline = presentations.length === 1 ? presentations[0] : null;
  const head = [
    shortDescription(option.item),
    presentations.length === 0 ? priceText(option) : inline,
  ]
    .filter((part): part is string => part !== null)
    .join(' ');
  const line = head.length === 0 ? label : `${label}: ${head}`;
  if (presentations.length < 2) return line;
  const opener = head.length === 0 ? `${label}:` : line;
  return [
    opener,
    ...presentations.map((p) => `${PRESENTATION_BULLET}${p}`),
  ].join('\n');
}

/** The exact product name, plus its presentations when it has several. */
function agotadoName(option: CatalogOption): string {
  const names = option.availability.agotadoPresentations;
  if (names.length < 2) return option.item.name;
  const list = `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
  return `${option.item.name} (${list})`;
}

/** T16 (S18b): «Por ahora no tengo croquetas de cachorro de raza chica para Luna.» */
function petNothingLine(plan: CatalogOptionsPlan, pet: string): string {
  const wanted = plan.wanted ?? {
    product: 'ese producto',
    stage: null,
    size: null,
  };
  return `Por ahora no tengo ${wanted.product}${traitsPhrase(wanted.stage, wanted.size)} para ${pet}.`;
}

/**
 * T16 (S18b/S18c): «No tengo croquetas de cachorro de raza chica. La más
 * cercana es para adulto de raza chica:».
 */
function stageAlternativeLine(plan: CatalogOptionsPlan, stage: string): string {
  const wanted = plan.wanted ?? {
    product: 'ese producto',
    stage: null,
    size: null,
  };
  const size = wanted.size === null ? '' : ` de raza ${wanted.size}`;
  return `No tengo ${wanted.product}${traitsPhrase(wanted.stage, wanted.size)}. La más cercana es para ${stage}${size}:`;
}

export interface CatalogRestockOffer {
  productId: string;
  variantId?: string;
  name: string;
}

/** A restock subject the existing flow can prepare (no presentation choice). */
function restockSubject(option: CatalogOption): CatalogRestockOffer | null {
  const variants = Array.isArray(option.item.variants)
    ? option.item.variants
    : [];
  if (variants.length > 1) return null;
  return {
    productId: option.item.productId,
    ...(variants.length === 1 ? { variantId: variants[0].variantId } : {}),
    name: option.item.name,
  };
}

export interface RenderedCatalogOptions {
  text: string;
  /** The ONE agotado product the closing offers to ask about, if any. */
  restockOffer: CatalogRestockOffer | null;
  /**
   * The restock offer is the message's only yes/no question, so a bare "sí"
   * accepts it (false when the closing also offers a cart add).
   */
  restockAcceptsYes: boolean;
  /** Every product the text presents, in order (registry/photos/cart). */
  shown: CatalogItemResponse[];
}

/**
 * S13a/c/d/e/f: the customer-facing options message for one turn's catalog
 * reads (one section per search, products deduped across sections, one
 * closing). `style` styles ONLY the fixed copy (usted/tú via customer-style);
 * product names and descriptions are data and never rewritten.
 */
export function renderCatalogOptions(
  plans: readonly CatalogOptionsPlan[],
  opts: {
    restockAvailable: boolean;
    style: (fixed: string) => string;
    /** A cart exists: one available option closes with the add offer. */
    cartAvailable?: boolean;
    /**
     * L31: the customer style allows emojis (CustomerStyle.emojis): the
     * message ends with exactly one emoji on its closing question.
     */
    emoji?: boolean;
  },
): RenderedCatalogOptions {
  const { style } = opts;
  // S17c: products are deduped within one pet label (unlabeled plans share
  // one namespace), so a product valid for two pets is listed under each.
  const seen = new Set<string>();
  const sections = plans
    .map((plan) => ({
      plan,
      options: plan.options.filter((option) => {
        const key = `${plan.forPet ?? ''}\u0000${option.item.productId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }),
    }))
    .filter(
      (section) =>
        section.options.length > 0 || section.plan.options.length === 0,
    );
  const all = sections.flatMap((section) => section.options);
  const pets = new Set(
    sections.flatMap((section) =>
      section.plan.forPet === undefined ? [] : [section.plan.forPet],
    ),
  );
  const headed = pets.size >= 2;
  const anyAvailable = all.some((option) => !option.agotado);
  const target = opts.restockAvailable
    ? (all
        .filter((option) => option.agotado)
        .map((option) => ({ option, subject: restockSubject(option) }))
        .find((candidate) => candidate.subject !== null) ?? null)
    : null;
  const nothingOffered = sections.every(
    (section) => section.plan.options.length === 0,
  );
  const blocks: string[] = [];
  let previousPet: string | undefined;
  for (const { plan, options } of sections) {
    // S17c: one bold heading per pet (only with two or more pets shown).
    const heading =
      headed && plan.forPet !== undefined && plan.forPet !== previousPet
        ? `*Para ${plan.forPet}:*`
        : null;
    previousPet = plan.forPet;
    if (plan.options.length === 0) {
      // Only contradicting items: say so, list none of them. When nothing at
      // all is offerable the reply keeps the customer in the conversation
      // (owner 2026-11-17): ask the team, or search something else.
      // T16 (S18b): a pet section never echoes the model query.
      let nothing: string;
      if (plan.forPet !== undefined)
        nothing = petNothingLine(plan, plan.forPet);
      else if (nothingOffered)
        nothing = `${plan.requested}${style(CATALOG_NOTHING_TAIL)}`;
      else nothing = `${plan.requested} no tengo.`;
      blocks.push(heading === null ? nothing : `${heading}\n${nothing}`);
      continue;
    }
    const exact = options.some((option) => option.cls === 'exact');
    const available = options.filter((option) => !option.agotado);
    const agotado = options.filter((option) => option.agotado);
    const lines: string[] = [];
    if (available.length > 0) {
      // L31: «no tengo» only for a requested brand that no available option
      // offers in the requested type; anything else is what was asked.
      const brandMissing =
        plan.brandRequested && !available.some((option) => option.brandMatch);
      // S17c: under a pet heading the generic opening is dropped.
      if (heading !== null) lines.push(heading);
      // T16 (S18b/S18c): the stage alternative is announced, never silent.
      if (plan.alternativeStage !== undefined)
        lines.push(stageAlternativeLine(plan, plan.alternativeStage));
      else if (brandMissing)
        lines.push(`${plan.requested}${style(CATALOG_ALTERNATIVES_OPENING)}`);
      else if (heading === null) lines.push(style(CATALOG_EXACT_OPENING));
      lines.push(...available.map(optionLine));
      lines.push(
        ...agotado.map(
          (option) =>
            `Además, tengo ${agotadoName(option)}, pero está agotado.`,
        ),
      );
    } else {
      if (heading !== null) lines.push(heading);
      if (plan.alternativeStage !== undefined)
        lines.push(stageAlternativeLine(plan, plan.alternativeStage));
      else if (!exact) lines.push(`${plan.requested} no tengo.`);
      lines.push(
        ...agotado
          .filter((option) => option !== target?.option)
          .map((option) => `${agotadoName(option)} está agotado.`),
      );
    }
    if (lines.length > 0) blocks.push(lines.join('\n'));
  }
  let closing: string | null;
  let addOffer = false;
  if (anyAvailable) {
    // S17c: two or more sections with something to pick close in plural,
    // never with the single add offer or the narrowing question.
    // T16 (S18d): under pet headings, two or more items shown overall.
    const availableOptions = all.filter((option) => !option.agotado);
    const several = headed
      ? availableOptions.length >= 2
      : sections.filter((section) =>
          section.options.some((option) => !option.agotado),
        ).length >= 2;
    const narrowing =
      !several && sections.some((section) => section.plan.moreResults > 0);
    addOffer =
      !several &&
      !narrowing &&
      opts.cartAvailable === true &&
      availableOptions.length === 1 &&
      (availableOptions[0].item.variants?.length ?? 0) <= 1;
    let question = CATALOG_CHOOSE_QUESTION;
    if (several) question = CATALOG_CHOOSE_SEVERAL_QUESTION;
    else if (narrowing) question = CATALOG_NARROWING_QUESTION;
    else if (addOffer && headed) {
      // T16 (S18d): the one item's pet («¿Se lo agrego al carrito para Max?»).
      const pet = sections.find((section) =>
        section.options.includes(availableOptions[0]),
      )?.plan.forPet;
      question =
        pet === undefined
          ? CATALOG_ADD_QUESTION
          : `${CATALOG_ADD_FOR_PET_LEAD}${pet}?`;
    } else if (addOffer) question = CATALOG_ADD_QUESTION;
    closing = style(question);
    if (target !== null)
      closing += ` ${style(CATALOG_RESTOCK_LEAD)}${target.option.item.name}${style(CATALOG_RESTOCK_TAIL)}`;
  } else if (target !== null) {
    closing = `${agotadoName(target.option)} está agotado. ${style(CATALOG_RESTOCK_QUESTION)}`;
  } else {
    // T16 (S18b): pet sections with nothing keep the customer talking once.
    closing =
      nothingOffered &&
      sections.length > 0 &&
      sections.every((section) => section.plan.forPet !== undefined)
        ? style(CATALOG_NOTHING_QUESTION)
        : null;
  }
  if (closing !== null) blocks.push(closing);
  const text = blocks.join('\n\n');
  return {
    text:
      opts.emoji === true && text.length > 0
        ? `${text} ${CATALOG_CLOSING_EMOJI}`
        : text,
    restockOffer: target?.subject ?? null,
    restockAcceptsYes: target !== null && !addOffer,
    // One entry per product (S17c may list a product under two pets).
    shown: [
      ...new Map(all.map((option) => [option.item.productId, option.item])),
    ].map(([, shownItem]) => shownItem),
  };
}
