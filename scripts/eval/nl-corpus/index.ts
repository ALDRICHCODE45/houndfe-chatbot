/**
 * natural-language T4 (S1, S5): the paraphrase corpus. See
 * scripts/eval/README.md («Natural-language eval»).
 */
import { NEGATIVE_CASES } from './corpus-negatives';
import { ORDER_CASES } from './corpus-orders';
import { SERVICE_CASES } from './corpus-service';
import { NL_INTENTS, type NlCase, type NlIntent } from './types';

export const NL_CORPUS: readonly NlCase[] = [
  ...ORDER_CASES,
  ...SERVICE_CASES,
  ...NEGATIVE_CASES,
];

/** Minimum phrasings per intent (task T4). */
export const MIN_PER_INTENT = 15;

export function countByIntent(cases: readonly NlCase[]): Map<NlIntent, number> {
  const counts = new Map<NlIntent, number>();
  for (const intent of NL_INTENTS) counts.set(intent, 0);
  for (const c of cases) counts.set(c.intent, (counts.get(c.intent) ?? 0) + 1);
  return counts;
}

/** Filters by intent (exact, or a prefix ending in «.» / «_») and caps. */
export function selectCases(
  cases: readonly NlCase[],
  options: { intents?: readonly string[]; limit?: number },
): NlCase[] {
  const intents = options.intents ?? [];
  const picked = cases.filter(
    (c) =>
      intents.length === 0 ||
      intents.some(
        (i) =>
          c.intent === i ||
          ((i.endsWith('.') || i.endsWith('_')) && c.intent.startsWith(i)),
      ),
  );
  return options.limit === undefined ? picked : picked.slice(0, options.limit);
}

export { NL_INTENTS } from './types';
export type { NlCase, NlIntent, NlOutcome } from './types';
