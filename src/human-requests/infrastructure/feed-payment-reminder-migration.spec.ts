import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Pgm = {
  dropConstraint: (...args: unknown[]) => void;
  addConstraint: (...args: unknown[]) => void;
  sql: (sql: string) => void;
};
const migration =
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- CommonJS node-pg-migrate file lives outside the TypeScript project
  require('../../../migrations/6100000000000_human_request_feed_payment_reminder') as {
    up: (pgm: Pgm) => void;
    down: (pgm: Pgm) => void;
  };

function run(direction: 'up' | 'down') {
  const calls: Array<[string, ...unknown[]]> = [];
  migration[direction]({
    dropConstraint: (...args) => calls.push(['drop', ...args]),
    addConstraint: (...args) => calls.push(['add', ...args]),
    sql: (sql) => calls.push(['sql', sql]),
  });
  return calls;
}

const quotedValues = (check: string): string[] =>
  [...check.matchAll(/'([A-Z_]+)'/g)].map((match) => match[1]);

/** The `DeliveryDecision` union of the ledger domain, read from source. */
const codeDecisions = (): string[] => {
  const source = readFileSync(
    join(__dirname, '..', 'domain', 'human-request-feed.ts'),
    'utf8',
  );
  const start = source.indexOf('export type DeliveryDecision =');
  const end = source.indexOf('export type AckState');
  return quotedValues(source.slice(start, end));
};

const DELIVERIES = 'human_request_deliveries';
const NEW = ['PAYMENT_REMINDER', 'PAYMENT_NOT_PENDING', 'CUSTOMER_REPLIED'];

describe('feed payment reminder migration (6100, audit S25a)', () => {
  it('up widens the decision CHECK to exactly the decisions of the code', () => {
    const calls = run('up');
    expect(calls[0]).toEqual([
      'drop',
      DELIVERIES,
      `${DELIVERIES}_decision_check`,
    ]);
    const add = calls.find(
      (call) => call[0] === 'add' && call[2] === `${DELIVERIES}_decision_check`,
    )!;
    const migrated = quotedValues(String(add[3]));
    expect([...migrated].sort()).toEqual([...codeDecisions()].sort());
    expect(migrated).toEqual(
      expect.arrayContaining([
        ...NEW,
        // Reused, never dropped.
        'SALE_CLOSED',
        'SALE_UNKNOWN',
        'WINDOW_CLOSED',
        'NO_CONVERSATION',
        'HUMAN_SESSION',
        'UNKNOWN_TYPE',
        'TEMPLATE_NOT_APPROVED',
      ]),
    );
    expect(migrated.length).toBe(new Set(migrated).size);
    // Only the decision CHECK changes.
    expect(calls.filter((call) => call[0] !== 'sql')).toHaveLength(2);
  });

  it('down locks the ledger and refuses while a payment reminder decision is in use', () => {
    const calls = run('down');
    const sql = calls
      .filter((call) => call[0] === 'sql')
      .map((call) => String(call[1]));
    expect(sql[0]).toMatch(/LOCK TABLE human_request_deliveries/);
    for (const decision of NEW) expect(sql[1]).toContain(`'${decision}'`);
    expect(sql[1]).toMatch(/RAISE EXCEPTION 'refusing to roll back/);
  });

  it('down restores the 5600 decision CHECK', () => {
    const add = run('down').find(
      (call) => call[0] === 'add' && call[2] === `${DELIVERIES}_decision_check`,
    )!;
    const restored = quotedValues(String(add[3]));
    for (const decision of NEW) expect(restored).not.toContain(decision);
    expect(restored).toEqual(
      expect.arrayContaining(['TEMPLATE_NOT_APPROVED', 'BACKORDER_OVERTAKEN']),
    );
    expect([...restored, ...NEW].sort()).toEqual([...codeDecisions()].sort());
  });
});
