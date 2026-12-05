import * as businessTime from './business-time';
import * as slotTime from '../scheduling/domain/slot-time';

const MX = 'America/Mexico_City';
/** Saturday 2026-12-05 20:00 in Mexico City. */
const NOW = new Date('2026-12-06T02:00:00.000Z');

describe('business-time (shared branch-zone formatting)', () => {
  it.each([
    ['2026-12-06T15:00:00.000Z', 'mañana a las 9:00 a. m.'],
    ['2026-12-07T15:00:00.000Z', 'el lunes a las 9:00 a. m.'],
    ['2026-12-14T15:00:00.000Z', 'el lunes 14 de diciembre a las 9:00 a. m.'],
  ])('formatWhen(%s) = %s', (iso, expected) => {
    expect(businessTime.formatWhen(iso, MX, NOW)).toBe(expected);
  });

  it('scheduling/domain/slot-time re-exports the same functions (no duplicate)', () => {
    expect(slotTime.formatWhen).toBe(businessTime.formatWhen);
    expect(slotTime.slotLabel).toBe(businessTime.slotLabel);
    expect(slotTime.formatClock).toBe(businessTime.formatClock);
    expect(slotTime.zonedParts).toBe(businessTime.zonedParts);
    expect(slotTime.dayOffset).toBe(businessTime.dayOffset);
  });
});
