/**
 * natural-language T23 (S25c): products sold in bulk («a granel», backend doc
 * 73 §10.5). The catalog reads carry `soldInBulk`, `quantityScale` (1000:
 * 1 kg = 1000 g) and `displayUnit` (`kg` / `l`); stock quantities are in the
 * BASE unit (grams / millilitres). The bot states amounts in the display
 * unit (kilos, up to 3 decimals): the RESTOCK intake sends base units, a
 * backorder / sale sends kilos. Every helper is tolerant: anything that is
 * not a complete, known bulk shape means «not bulk».
 */

export type BulkDisplayUnit = 'kg' | 'l';

export interface BulkUnit {
  /** Base units per display unit (1000). */
  readonly scale: number;
  readonly unit: BulkDisplayUnit;
}

/** The display units the backend documents; anything else is ignored. */
export const isBulkDisplayUnit = (value: unknown): value is BulkDisplayUnit =>
  value === 'kg' || value === 'l';

/** A base-unit scale: a whole number above 1 (1 means sold by unit). */
const isBulkScale = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value > 1 &&
  value <= 1_000_000;

/** Largest amount the bot states from a chat message (display unit). */
export const BULK_QUANTITY_MAX = 999;
const DECIMALS = 1000;

/**
 * The bulk unit of a catalog product (search item or stock check), or `null`
 * when it is not sold in bulk or the flags are incomplete / unknown.
 */
export function bulkUnitOf(product: unknown): BulkUnit | null {
  try {
    if (typeof product !== 'object' || product === null) return null;
    const { soldInBulk, quantityScale, displayUnit } = product as Record<
      string,
      unknown
    >;
    if (soldInBulk !== true) return null;
    if (!isBulkScale(quantityScale) || !isBulkDisplayUnit(displayUnit))
      return null;
    return { scale: quantityScale, unit: displayUnit };
  } catch {
    return null;
  }
}

/** A stated bulk amount: > 0, ≤ 999, at most 3 decimals. */
export function validBulkQuantity(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  if (value <= 0 || value > BULK_QUANTITY_MAX) return false;
  const thousandths = value * DECIMALS;
  return Math.abs(thousandths - Math.round(thousandths)) < 1e-6;
}

/** Display amount → base units (2.5 kg × 1000 = 2500 g), no float drift. */
export function toBaseQuantity(value: number, scale: number): number {
  return Math.round(Math.round(value * DECIMALS) * (scale / DECIMALS));
}

/** «2 kg», «2.5 kg», «0.5 kg», «1.25 l» (trailing zeros trimmed). */
export function formatBulkQuantity(
  value: number,
  unit: BulkDisplayUnit,
): string {
  const rounded = Math.round(value * DECIMALS) / DECIMALS;
  return `${String(rounded)} ${unit}`;
}

export interface BulkBackorderQuantity {
  /** The amount in the display unit (2.5). */
  readonly amount: number;
  readonly unit: BulkDisplayUnit;
  /** «2.5 kg». */
  readonly text: string;
  /** Base units per display unit (1000). */
  readonly scale: number;
}

/**
 * A backorder read of a bulk product (backend doc 73 §10.7): `quantity` in
 * base units plus `quantityScale` / `displayUnit` (`quantityDisplay` is the
 * backend's 3-decimal text). `null` for a unit backorder.
 */
export function bulkBackorderOf(
  backorder: unknown,
): BulkBackorderQuantity | null {
  try {
    if (typeof backorder !== 'object' || backorder === null) return null;
    const { quantity, quantityScale, displayUnit } = backorder as Record<
      string,
      unknown
    >;
    if (
      typeof quantity !== 'number' ||
      !Number.isSafeInteger(quantity) ||
      quantity < 0 ||
      !isBulkScale(quantityScale) ||
      !isBulkDisplayUnit(displayUnit)
    )
      return null;
    const amount = quantity / quantityScale;
    return {
      amount,
      unit: displayUnit,
      text: formatBulkQuantity(amount, displayUnit),
      scale: quantityScale,
    };
  } catch {
    return null;
  }
}

/**
 * Line total of a bulk amount at a price per display unit, rounded half up
 * on the base units (the backend's per-kg rounding, never qty × price).
 */
export function bulkLineCents(
  amount: number,
  scale: number,
  unitPriceCents: number,
): number {
  const base = toBaseQuantity(amount, scale);
  return Math.round((base * unitPriceCents) / scale);
}
