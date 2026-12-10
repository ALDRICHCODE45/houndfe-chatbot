/**
 * natural-language T7 (S8): the customer-facing label of ONE presentation of a
 * product, from TRUSTED catalog names only — «Arnés Reflejante (Mediano)», or
 * with option/value when two presentations share a name
 * («Croquetas (Clásico: Tamaño 3 kg)»). Shared by the restock consent question
 * and the RESTOCK intake `productName`, so the estimate notice, the backorder
 * offer and the POS request all name the same presentation the customer was
 * asked about. `null` when the variant is not uniquely present or a repeated
 * name has no detail to disambiguate it. Pure, no I/O.
 */
export interface LabelVariant {
  readonly variantId: string;
  readonly name: string;
  readonly option: string | null;
  readonly value: string | null;
}

/**
 * The presentation's own name: a catalog that prefixes the product name
 * («Pro Plan Adulto 15 kg» under «Pro Plan Adulto») keeps only «15 kg».
 */
export function presentationName(productName: string, name: string): string {
  const trimmed = name.trim();
  const product = productName.trim();
  if (product.length === 0 || !trimmed.startsWith(product)) return trimmed;
  const rest = trimmed.slice(product.length).trim();
  return rest.length === 0 ? trimmed : rest;
}

export function restockVariantLabel(
  productName: string,
  variants: readonly LabelVariant[],
  variantId: string,
): string | null {
  const seen = variants.filter((v) => v.variantId === variantId);
  if (seen.length !== 1) return null;
  const v = seen[0];
  const sameName = variants.filter((x) => x.name === v.name);
  if (sameName.length <= 1)
    return `${productName} (${presentationName(productName, v.name)})`;
  const detail = [v.option, v.value]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(' ');
  if (detail.length === 0) return null;
  return `${productName} (${v.name}: ${detail})`;
}
