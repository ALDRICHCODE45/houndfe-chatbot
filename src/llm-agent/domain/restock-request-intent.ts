/**
 * natural-language T6 (S7): the customer asks to be told when a product is
 * back, or to get it for them («avísenme», «¿cuándo les llega…?», «¿van a
 * volver a tener…?», «¿me lo pueden conseguir / traer / pedir?», «quisiera
 * encargar…»). Used only together with a live catalog read that shows the
 * product (or the presentation) agotado: the restock consent question then
 * answers instead of «¿Cuál le gustaría llevar?». Never registers anything:
 * the existing restock flow still asks the customer first. Pure, no I/O.
 */
import { customerOwnText } from './customer-style';

const fold = (text: string): string =>
  customerOwnText(text)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}.]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const RESTOCK: readonly RegExp[] = [
  // «avísenme», «me avisan», «avísame», «me avisas cuando haya».
  /\b(?:avis\w*|me avisa\w*)\b/,
  // «¿cuándo les llega…?», «¿cuándo vuelve?», «cuando surtan».
  /\bcuando (?:les |te |le )?(?:llega|llegan|llegue|lleguen|vuelve|vuelven|vuelva|surten|surtan|resurten|tengan|tienen de nuevo|haya)\b/,
  // «¿van a volver a tener…?», «¿lo vuelven a traer?».
  /\b(?:volver|vuelven|vuelve|van a volver) a (?:tener|traer|llegar|surtir)\b/,
  // «¿me pueden conseguir / traer / pedir…?», «que me consigan».
  /\b(?:consegui\w*|consig\w*|traer\w*|traiga\w*)\b/,
  /\b(?:me|nos) (?:lo |la |los |las )?(?:pueden|puedes|podrian|podrias|puede) pedir\b/,
  // «quisiera encargar…», «¿se puede encargar…?».
  /\bencargar\w*\b/,
  // «¿no les ha llegado…?», «sale agotado».
  /\bno (?:les |te )?ha llegado\b/,
  /\b(?:sale|esta|aparece) agotad[oa]\b/,
];

/** Wording about the customer's own orders, not a product («mi pedido»). */
const OWN_ORDER =
  /\b(?:mi|el|su) (?:pedido|encargo|apartado)\b|\blo que (?:encargue|aparte|pedi)\b/;

/** «¿me lo pueden traer a mi casa?» is the delivery. */
const DELIVERY = /\b(?:a|hasta) (?:mi |la )?(?:casa|domicilio|direccion)\b/;

export function isRestockRequest(text: unknown): boolean {
  if (typeof text !== 'string' || text.length > 400) return false;
  const own = fold(text);
  if (OWN_ORDER.test(own) || DELIVERY.test(own)) return false;
  return RESTOCK.some((pattern) => pattern.test(own));
}

/** «15 kilos» / «15kg» / «15 kgs» → «15 kg»; «3,2» → «3.2». */
const units = (text: string): string =>
  text
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/(\d)\s*(?:kilos?|kgs?|kilogramos?)\b/g, '$1 kg')
    .replace(/(\d)\s*(?:gramos?|grs?|g)\b/g, '$1 g');

/**
 * True when the customer's message names the presentation `label` («15 kg»,
 * «Grande», «3.2 kg»): every word of the label is a whole word of the text
 * (numbers compared exactly, so «1.5 kg» never names «15 kg»).
 */
export function namesPresentation(text: string, label: string): boolean {
  const said = ` ${units(fold(text)).replace(/\.(?!\d)/g, ' ')} `.replace(
    /\s+/g,
    ' ',
  );
  const words = units(fold(label))
    .replace(/\.(?!\d)/g, ' ')
    .split(' ')
    .filter((word) => word !== '');
  if (words.length === 0) return false;
  return words.every((word) => said.includes(` ${word} `));
}

/** The catalog-option facts the subject choice reads (a `CatalogOption`). */
export interface RestockCandidateOption {
  item: {
    productId: string;
    name?: string;
    variants?: ReadonlyArray<{
      variantId: string;
      name: string;
      value?: string | null;
    }> | null;
  };
  availability: {
    /** Product level: `out_of_stock` only when every presentation is. */
    status: string;
    variants: ReadonlyArray<{ variantId: string; status: string }>;
  };
}

/**
 * The presentation's own label: its `value` («15 kg»), else its name
 * without the product name the catalog may prefix («Pro Plan … 15 kg»).
 */
function presentationOf(
  productName: string | undefined,
  variant: { name: string; value?: string | null },
): string {
  if (typeof variant.value === 'string' && variant.value.trim() !== '')
    return variant.value;
  const name = variant.name.trim();
  return productName !== undefined && name.startsWith(productName)
    ? name.slice(productName.length).trim() || name
    : name;
}

/**
 * The ONE agotado presentation of this turn's catalog read that the
 * customer's message names («Pro Plan de 15 kg» → the agotado «15 kg»), or
 * `null` (none, or more than one: the options message then asks). Only
 * presentations: an agotado product without presentations is already
 * offered by the options message itself. Only products agotado in EVERY
 * presentation: the restock flow refuses a presentation whose siblings are
 * in stock (the backend's product-level stock is then not depleted), so
 * asking for it would only end in «no alcancé a identificar…».
 */
export function requestedAgotadoPresentation(
  options: readonly RestockCandidateOption[],
  text: string,
): { productId: string; variantId: string } | null {
  const found = new Map<string, { productId: string; variantId: string }>();
  for (const option of options) {
    const variants = option.item.variants ?? [];
    if (variants.length < 2 || option.availability.status !== 'out_of_stock')
      continue;
    for (const variant of variants) {
      const status = option.availability.variants.find(
        (v) => v.variantId === variant.variantId,
      )?.status;
      if (
        status === 'out_of_stock' &&
        namesPresentation(text, presentationOf(option.item.name, variant))
      )
        found.set(variant.variantId, {
          productId: option.item.productId,
          variantId: variant.variantId,
        });
    }
  }
  return found.size === 1 ? [...found.values()][0] : null;
}
