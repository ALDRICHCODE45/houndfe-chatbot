import { applyCustomerStyle } from '../../llm-agent/domain/customer-style';
import {
  BusinessHoursOutOfHoursPolicy,
  outOfHoursReplyFor,
  TALK_TO_HUMAN_IN_HOURS_REPLY,
  TALK_TO_HUMAN_OUT_OF_HOURS_FALLBACK_REPLY,
} from './out-of-hours-policy';

const MX = 'America/Mexico_City';
/** Saturday 2026-12-05 20:00 in Mexico City (after closing). */
const NOW = new Date('2026-12-06T02:00:00.000Z');
/** Sunday 2026-12-06 9:00 MX. */
const TOMORROW_9 = '2026-12-06T15:00:00.000Z';
/** Monday 2026-12-07 9:00 MX (2 days ahead). */
const MONDAY_9 = '2026-12-07T15:00:00.000Z';
/** Tuesday 2026-12-08 9:00 MX (3 days ahead). */
const TUESDAY_9 = '2026-12-08T15:00:00.000Z';
/** Monday 2026-12-14 9:00 MX (9 days ahead: closed for a holiday week). */
const FAR_MONDAY_9 = '2026-12-14T15:00:00.000Z';

const FALLBACK =
  'En este momento estamos fuera de horario. Ya dejé su solicitud y le escriben en cuanto abramos.';
const usted = (when: string): string =>
  `En este momento estamos fuera de horario. Volvemos a atender ${when}; ya dejé su solicitud y le escriben en cuanto abramos.`;
const tu = (when: string): string =>
  `En este momento estamos fuera de horario. Volvemos a atender ${when}; ya dejé tu solicitud y te escriben en cuanto abramos.`;

const closed = (nextOpenAt: string | null, timeZone?: string) => ({
  openNow: false,
  nextOpenAt,
  ...(timeZone === undefined ? {} : { timeZone }),
});

const tuStyle = { register: 'tu', tone: 'neutral', emojis: false } as const;
const ustedStyle = {
  register: 'usted',
  tone: 'neutral',
  emojis: false,
} as const;

describe('talk-to-human copy (S5, owner-approved, usted)', () => {
  it('in hours (R5: byte-identical)', () => {
    expect(TALK_TO_HUMAN_IN_HOURS_REPLY).toBe(
      'Con gusto, ya le pedí a una persona del equipo que le atienda. En cuanto alguien esté disponible, le escribe por aquí.',
    );
  });

  it('out-of-hours fallback never quotes a weekly schedule (R2)', () => {
    expect(TALK_TO_HUMAN_OUT_OF_HOURS_FALLBACK_REPLY).toBe(FALLBACK);
  });
});

describe('outOfHoursReplyFor (R1: reopening from nextOpenAt in the branch zone)', () => {
  it.each([
    ['tomorrow', TOMORROW_9, 'mañana a las 9:00 a. m.'],
    ['next Monday', MONDAY_9, 'el lunes a las 9:00 a. m.'],
    ['in 3 days', TUESDAY_9, 'el martes a las 9:00 a. m.'],
    [
      'a far date (holiday)',
      FAR_MONDAY_9,
      'el lunes 14 de diciembre a las 9:00 a. m.',
    ],
  ])('%s', (_label, nextOpenAt, when) => {
    expect(outOfHoursReplyFor(closed(nextOpenAt, MX), NOW)).toBe(usted(when));
  });
});

describe('outOfHoursReplyFor (R2: fallback, never a hardcoded schedule)', () => {
  it.each([
    ['nextOpenAt null', closed(null, MX)],
    ['timeZone absent', closed(TOMORROW_9)],
    ['timeZone empty', closed(TOMORROW_9, '')],
    ['timeZone unknown (formatting fails)', closed(TOMORROW_9, 'Not/AZone')],
    ['nextOpenAt unparsable (formatting fails)', closed('not-a-date', MX)],
  ])('%s', (_label, hours) => {
    expect(outOfHoursReplyFor(hours, NOW)).toBe(FALLBACK);
  });
});

describe('customer register (R4)', () => {
  it.each([
    [TOMORROW_9, 'mañana a las 9:00 a. m.'],
    [MONDAY_9, 'el lunes a las 9:00 a. m.'],
    [FAR_MONDAY_9, 'el lunes 14 de diciembre a las 9:00 a. m.'],
  ])('%s in tú and usted', (nextOpenAt, when) => {
    const text = outOfHoursReplyFor(closed(nextOpenAt, MX), NOW);
    expect(applyCustomerStyle(text, tuStyle)).toBe(tu(when));
    expect(applyCustomerStyle(text, ustedStyle)).toBe(usted(when));
  });

  it('the fallback in tú and usted', () => {
    expect(applyCustomerStyle(FALLBACK, tuStyle)).toBe(
      'En este momento estamos fuera de horario. Ya dejé tu solicitud y te escriben en cuanto abramos.',
    );
    expect(applyCustomerStyle(FALLBACK, ustedStyle)).toBe(FALLBACK);
  });
});

describe('BusinessHoursOutOfHoursPolicy (R3: default policy)', () => {
  const context = (businessHours: ReturnType<typeof closed>) => ({
    senderId: '5215550001111',
    requestId: 'r-1',
    merged: false,
    businessHours,
  });

  it('builds the reply from businessHours with the injected clock', async () => {
    const policy = new BusinessHoursOutOfHoursPolicy({ clock: () => NOW });
    await expect(
      policy.outOfHoursReply(context(closed(MONDAY_9, MX))),
    ).resolves.toBe(usted('el lunes a las 9:00 a. m.'));
    await expect(
      policy.outOfHoursReply(context(closed(FAR_MONDAY_9, MX))),
    ).resolves.toBe(usted('el lunes 14 de diciembre a las 9:00 a. m.'));
  });

  it('falls back without nextOpenAt or timeZone', async () => {
    const policy = new BusinessHoursOutOfHoursPolicy({ clock: () => NOW });
    await expect(
      policy.outOfHoursReply(context(closed(null, MX))),
    ).resolves.toBe(FALLBACK);
    await expect(
      policy.outOfHoursReply(context(closed(TOMORROW_9))),
    ).resolves.toBe(FALLBACK);
  });

  it('defaults to the real clock', async () => {
    const policy = new BusinessHoursOutOfHoursPolicy();
    // A date far from any plausible "now" keeps the absolute wording.
    await expect(
      policy.outOfHoursReply(context(closed('2030-03-04T15:00:00.000Z', MX))),
    ).resolves.toBe(usted('el lunes 4 de marzo a las 9:00 a. m.'));
  });
});
