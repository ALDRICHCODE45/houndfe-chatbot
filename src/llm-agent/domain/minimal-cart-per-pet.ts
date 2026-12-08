/**
 * odd/tasks/audit-fixes.md T17 (S19): «las dos / los dos / ambas / ambos /
 * una para cada uno / las de los dos» after an options message with two or
 * more pet sections («*Para Max:*», «*Para Luna:*», T15/T16) means one item
 * per pet. Pure reading of the bot's previous message (its pet headings and
 * the product bullets under each) and of the customer's words, plus the
 * server copy (usted base; tú via customer-style pairs).
 *
 * No I/O, no model input; the caller resolves names against the verified
 * selection registry and decides every write.
 */
import { NEGATION_TOKENS } from './minimal-cart-quantity';
import { cartWords, statedUnitCount } from './minimal-cart-request';

export { asksPerPetPick } from './minimal-cart-request';

/** One «*Para {pet}:*» section of an options message and its product names. */
export type PetOptionsSection = { pet: string; productNames: string[] };

const PET_HEADING = /^\*Para (.{1,60}?):\*\s*$/;
const PRODUCT_BULLET = /^•\s*\*(.+?)\*/;

/**
 * The pet sections of a rendered options message, in order (a pet listed
 * twice is merged). Only product bullets («• *Name*: …») count; agotado
 * lines and presentation lines are not options of their own.
 */
export function petOptionsSections(text: string | null): PetOptionsSection[] {
  if (text === null) return [];
  const sections: PetOptionsSection[] = [];
  let current: PetOptionsSection | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const heading = PET_HEADING.exec(line);
    if (heading !== null) {
      const pet = heading[1].trim();
      current = sections.find((section) => section.pet === pet) ?? null;
      if (current === null) {
        current = { pet, productNames: [] };
        sections.push(current);
      }
      continue;
    }
    if (line === '') continue;
    const bullet = PRODUCT_BULLET.exec(line);
    if (bullet !== null && current !== null) {
      const name = bullet[1].trim();
      if (!current.productNames.includes(name)) current.productNames.push(name);
    } else if (!line.startsWith('◦') && current !== null && /[?¿]$/.test(line))
      // The closing question ends the last section.
      current = null;
  }
  return sections;
}

/** Word runs that say «one for each» / «both». */
const BOTH_PHRASES: readonly (readonly string[])[] = [
  ['las', 'dos'],
  ['los', 'dos'],
  ['las', '2'],
  ['los', '2'],
  ['ambas'],
  ['ambos'],
  ['cada', 'uno'],
  ['cada', 'una'],
  ['cada', 'quien'],
];

/** «one» words: one item per pet is what the reading adds anyway. */
const ONE_WORDS: ReadonlySet<string> = new Set(['un', 'una', 'uno', '1']);

/**
 * True when `text` asks for one item for each pet of the sections: a
 * «both» phrase (or «para {pet}» for every pet: «una para Max y una para
 * Luna»), no question, no negation, no count other than one, and either no
 * pet named or every pet named. Naming only some pets («las dos de Luna»)
 * or another count («dos de cada uno») is not.
 */
export function asksOneForEachPet(
  text: string,
  pets: readonly string[],
): boolean {
  if (/[?¿]/.test(text)) return false;
  const words = cartWords(text);
  if (words.some((word) => NEGATION_TOKENS.has(word))) return false;
  const used = new Set<number>();
  const find = (phrase: readonly string[]) => {
    let found = false;
    words.forEach((_, at) => {
      if (
        phrase.length > 0 &&
        phrase.every((part, offset) => words[at + offset] === part)
      ) {
        found = true;
        phrase.forEach((_, offset) => used.add(at + offset));
      }
    });
    return found;
  };
  const both = BOTH_PHRASES.map(find).some(Boolean);
  const named = pets.filter((pet) => find(cartWords(pet)));
  const forEach =
    pets.length > 0 && pets.every((pet) => find(['para', ...cartWords(pet)]));
  if (!both && !forEach) return false;
  if (named.length !== 0 && named.length !== pets.length) return false;
  const rest = words
    .filter((word, index) => !used.has(index) && !ONE_WORDS.has(word))
    .join(' ');
  return statedUnitCount(rest).status === 'none';
}

const COUNT_NAMES = ['', 'una', 'dos', 'tres', 'cuatro', 'cinco', 'seis'];
const countName = (n: number): string => COUNT_NAMES[n] ?? String(n);

const joinOr = (items: readonly string[]): string =>
  items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} o ${items[items.length - 1]}`;

/** Closing of every per-pet pick question (usted; tú «¿Cuál prefieres?»). */
export const PER_PET_PICK_CLOSING = '¿Cuál prefiere?';

/** «Listo, le agregué lo de Max.» / «… lo de Max y lo de Luna.» */
export function perPetAddedLead(pets: readonly string[]): string {
  const parts = pets.map((pet) => `lo de ${pet}`);
  const joined =
    parts.length <= 1
      ? (parts[0] ?? '')
      : `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`;
  return `Listo, le agregué ${joined}.`;
}

/** «Para Luna tengo dos opciones: A o B. ¿Cuál prefiere?» */
export function perPetProductQuestion(
  pet: string,
  names: readonly string[],
): string {
  return `Para ${pet} tengo ${countName(names.length)} opciones: ${joinOr(names)}. ${PER_PET_PICK_CLOSING}`;
}

/** «Para Luna tengo {producto} en tres presentaciones: 1 kg, 3 kg o 7.5 kg. ¿Cuál prefiere?» */
export function perPetPresentationQuestion(
  pet: string,
  productName: string,
  labels: readonly string[],
): string {
  return `Para ${pet} tengo ${productName} en ${countName(labels.length)} presentaciones: ${joinOr(labels)}. ${PER_PET_PICK_CLOSING}`;
}
