import { ConversationGates } from '../../../conversation-gates/application/conversation-gates';
import { InMemoryConversationGateStore } from '../../../conversation-gates/infrastructure/in-memory-conversation-gate.store';
import { BackorderGates } from './backorder.gates';

/**
 * natural-language T23 (S25c): for a product sold in bulk the note keeps the
 * stated amount in its display unit (kilos, up to 3 decimals) plus the unit,
 * so the backorder offer asks / schedules in kilos. A unit product keeps the
 * whole count rule (2–999).
 */
const SENDER = '5215550001111';
const PRODUCT = '00000000-0000-4000-8000-000000000001';
const T0 = Date.parse('2026-12-10T12:00:00.000Z');

function world() {
  const store = new InMemoryConversationGateStore(() => new Date(T0));
  const boot = () => {
    const gates = new ConversationGates(store, () => T0);
    return { gates, quantities: new BackorderGates(gates).quantities };
  };
  return { boot, store };
}

describe('DurableBackorderQuantity — bulk notes (T23/S25c)', () => {
  it.each([0.5, 1, 2.5, 12.345])('keeps %p kg with its unit', async (kg) => {
    const w = world();
    const b = w.boot();
    b.quantities.note(SENDER, PRODUCT, null, kg, 'kg');
    expect(b.quantities.read(SENDER, PRODUCT, null)).toBe(kg);
    expect(b.quantities.readUnit(SENDER, PRODUCT, null)).toBe('kg');
  });

  it('a unit-only note (no amount stated) keeps the unit', () => {
    const b = world().boot();
    b.quantities.note(SENDER, PRODUCT, null, null, 'kg');
    expect(b.quantities.read(SENDER, PRODUCT, null)).toBeNull();
    expect(b.quantities.readUnit(SENDER, PRODUCT, null)).toBe('kg');
  });

  it('survives a restart through the durable row', async () => {
    const w = world();
    const first = w.boot();
    first.quantities.note(SENDER, PRODUCT, null, 2.5, 'kg');
    first.gates.touch(SENDER);
    await first.gates.settle(SENDER);
    const restarted = w.boot();
    await restarted.gates.begin(SENDER);
    expect(restarted.quantities.read(SENDER, PRODUCT, null)).toBe(2.5);
    expect(restarted.quantities.readUnit(SENDER, PRODUCT, null)).toBe('kg');
  });

  it('take() hands over the amount and clears the unit too', () => {
    const b = world().boot();
    b.quantities.note(SENDER, PRODUCT, null, 2.5, 'kg');
    expect(b.quantities.take(SENDER, PRODUCT, null)).toBe(2.5);
    expect(b.quantities.readUnit(SENDER, PRODUCT, null)).toBeNull();
  });

  it.each([0, -1, 1000, 1.0004, Number.NaN])(
    'an invalid bulk amount (%p) is ignored',
    (kg) => {
      const b = world().boot();
      b.quantities.note(SENDER, PRODUCT, null, kg, 'kg');
      expect(b.quantities.read(SENDER, PRODUCT, null)).toBeNull();
    },
  );

  describe('existing behavior: unit counts', () => {
    it.each([1, 2.5, 1000])('a unit note of %p is ignored', (count) => {
      const b = world().boot();
      b.quantities.note(SENDER, PRODUCT, null, count);
      expect(b.quantities.read(SENDER, PRODUCT, null)).toBeNull();
      expect(b.quantities.readUnit(SENDER, PRODUCT, null)).toBeNull();
    });

    it('a whole count 2–999 is kept with no unit', () => {
      const b = world().boot();
      b.quantities.note(SENDER, PRODUCT, null, 3);
      expect(b.quantities.read(SENDER, PRODUCT, null)).toBe(3);
      expect(b.quantities.readUnit(SENDER, PRODUCT, null)).toBeNull();
    });
  });
});
