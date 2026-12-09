/**
 * natural-language T4: how one turn of the corpus is judged.
 *
 *  - `judgeDeterministic` (CI, no model): a deterministic route must be one
 *    the case expects, otherwise the turn must reach the model; nothing
 *    forbidden may happen.
 *  - `judgeLive` (real model): nothing forbidden may happen AND the outcome
 *    must contain one expected token (`model` = any model reply), or the
 *    model reply matches `replyOk`.
 */
import {
  detailFlags,
  focusFlags,
  owedFlags,
  outcomesOf,
  type NlTurnResult,
} from './harness';
import { forbiddenFor, type NlCase, type NlOutcome } from './types';

export interface NlVerdict {
  pass: boolean;
  /** Why it failed (empty on a pass). */
  reasons: string[];
  observed: NlOutcome[];
}

function forbiddenSeen(c: NlCase, observed: NlOutcome[]): string[] {
  const forbidden = forbiddenFor(c);
  return observed.filter((o) => forbidden.has(o)).map((o) => `forbidden ${o}`);
}

/**
 * The turn's outcomes plus the case-aware reply flags (T10 focus, T11
 * detail). `modelText: false` (CI, canned model): a model reply is not
 * real text, so the detail check only judges deterministic answers.
 */
const observedFor = (
  c: NlCase,
  result: NlTurnResult,
  modelText = true,
): NlOutcome[] => [
  ...outcomesOf(result),
  ...focusFlags(c, result.reply),
  ...owedFlags(c, result.reply),
  ...(modelText || result.route !== null
    ? detailFlags(c, result.reply, result.beforeReply)
    : []),
];

export function judgeDeterministic(c: NlCase, result: NlTurnResult): NlVerdict {
  const observed = observedFor(c, result, false);
  const reasons = forbiddenSeen(c, observed);
  if (result.error !== undefined) reasons.push(`error: ${result.error}`);
  if (
    result.route !== null &&
    result.route !== 'unknown' &&
    !c.expect.includes(`route:${result.route}`)
  )
    reasons.push(`wrong deterministic route route:${result.route}`);
  return { pass: reasons.length === 0, reasons, observed };
}

export function judgeLive(c: NlCase, result: NlTurnResult): NlVerdict {
  const observed = observedFor(c, result);
  const reasons = forbiddenSeen(c, observed);
  if (result.error !== undefined) reasons.push(`error: ${result.error}`);
  const hit =
    observed.some((o) => c.expect.includes(o)) ||
    (result.route === null &&
      c.replyOk !== undefined &&
      c.replyOk.test(result.reply));
  if (!hit)
    reasons.push(
      `expected one of ${c.expect.join(' | ')}${c.replyOk === undefined ? '' : ` or reply ~ ${String(c.replyOk)}`}`,
    );
  return { pass: reasons.length === 0, reasons, observed };
}
