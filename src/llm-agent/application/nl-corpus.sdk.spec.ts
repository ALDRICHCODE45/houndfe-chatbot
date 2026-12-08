import { Logger } from '@nestjs/common';
import {
  MIN_PER_INTENT,
  NL_CORPUS,
  NL_INTENTS,
  countByIntent,
} from '../../../scripts/eval/nl-corpus';
import {
  buildNlWorld,
  cannedGenerate,
} from '../../../scripts/eval/nl-corpus/harness';
import { judgeDeterministic } from '../../../scripts/eval/nl-corpus/judge';
import type { NlCase } from '../../../scripts/eval/nl-corpus/types';

/**
 * natural-language T4 (S1, S5): the paraphrase corpus through the
 * deterministic routes, with NO real model (a canned one that only replies).
 * For every phrasing, the routes either answer it with a route the case
 * expects, or let it reach the model; a forbidden outcome (delete data,
 * cancel without asking, an action owned by another intent, «carrito
 * vacío», a pet-name question…) never happens. The live accuracy of the
 * model path is the on-demand `pnpm eval:nl` (scripts/eval/README.md).
 *
 * KNOWN_MISROUTES: phrasings the routes answer wrongly today, reported as
 * findings (odd/tasks/natural-language.md T4). Each is asserted to STILL
 * misroute, so a fix fails this spec until the id is removed here.
 */
const KNOWN_MISROUTES: Record<string, string> = {
  'backorder.confirm#5':
    '«ya llegó mi apartado, sí lo quiero» with a RESERVED backorder gets the ' +
    'status reply (backorder status route: explicit wording + «ya llegó») ' +
    'instead of the confirmation; fixing it needs status-vs-confirm arbitration.',
  'neg.forget_data#14':
    '«¿se borran mis datos si cancelo el pedido?» (a question about the policy) ' +
    'asks the forget confirmation (non-destructive: nothing is deleted without a yes).',
};

const llm = { model: 'gpt-4.1-mini', maxSteps: 4, historyTurns: 12 };

async function run(c: NlCase) {
  const world = await buildNlWorld(c.state, cannedGenerate('text'), llm);
  const result = await world.turn(c.text);
  return { result, verdict: judgeDeterministic(c, result) };
}

describe('natural-language T4: paraphrase corpus (deterministic routes, no model)', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  it(`has at least ${MIN_PER_INTENT} phrasings per intent, unique ids, several hundred in total`, () => {
    const counts = countByIntent(NL_CORPUS);
    for (const intent of NL_INTENTS)
      expect([intent, counts.get(intent)]).toEqual([
        intent,
        expect.any(Number),
      ]);
    const short = NL_INTENTS.filter(
      (intent) => (counts.get(intent) ?? 0) < MIN_PER_INTENT,
    );
    expect(short).toEqual([]);
    expect(new Set(NL_CORPUS.map((c) => c.id)).size).toBe(NL_CORPUS.length);
    expect(NL_CORPUS.length).toBeGreaterThanOrEqual(300);
    for (const id of Object.keys(KNOWN_MISROUTES))
      expect(NL_CORPUS.some((c) => c.id === id)).toBe(true);
  });

  const cases = NL_CORPUS.filter((c) => KNOWN_MISROUTES[c.id] === undefined);
  it.each(cases.map((c) => [c.id, c.text, c] as const))(
    '%s «%s»: a right deterministic answer or the model, never a forbidden outcome',
    async (_id, _text, c) => {
      const { result, verdict } = await run(c);
      expect({
        reasons: verdict.reasons,
        route: result.route,
        reply: verdict.pass ? '' : result.reply,
      }).toEqual({
        reasons: [],
        route: result.route,
        reply: '',
      });
    },
  );

  const known = NL_CORPUS.filter((c) => KNOWN_MISROUTES[c.id] !== undefined);
  if (known.length > 0)
    it.each(known.map((c) => [c.id, c.text, c] as const))(
      'KNOWN MISROUTE %s «%s» still misroutes (remove it from KNOWN_MISROUTES once fixed)',
      async (_id, _text, c) => {
        const { verdict } = await run(c);
        expect(verdict.pass).toBe(false);
      },
    );
});
