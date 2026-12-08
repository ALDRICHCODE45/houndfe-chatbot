/**
 * USD per 1M tokens (input, cached input, output), shared by the eval
 * scripts. VERIFY against https://openai.com/api/pricing before trusting the
 * totals; these are the published list prices as last known when the
 * harness was written.
 */
export const PRICES: Record<
  string,
  { input: number; cached: number; output: number }
> = {
  'gpt-4.1-nano': { input: 0.1, cached: 0.025, output: 0.4 },
  'gpt-4.1-mini': { input: 0.4, cached: 0.1, output: 1.6 },
  'gpt-4.1': { input: 2.0, cached: 0.5, output: 8.0 },
  'gpt-4o-mini': { input: 0.15, cached: 0.075, output: 0.6 },
  'gpt-4o': { input: 2.5, cached: 1.25, output: 10.0 },
};

export type Price = (typeof PRICES)[string];

/** Longest prefix wins, so "gpt-4.1-mini-2025-04-14" maps to gpt-4.1-mini. */
export function priceFor(model: string): Price | null {
  const key = Object.keys(PRICES)
    .sort((a, b) => b.length - a.length)
    .find((k) => model.startsWith(k));
  return key === undefined ? null : PRICES[key];
}

export interface TokenUsage {
  input: number;
  cached: number;
  output: number;
}

export function usdOf(price: Price | null, u: TokenUsage): number {
  if (price === null) return 0;
  const fresh = Math.max(0, u.input - u.cached);
  return (
    (fresh * price.input + u.cached * price.cached + u.output * price.output) /
    1e6
  );
}
