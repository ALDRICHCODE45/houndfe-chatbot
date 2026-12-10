import type { GraphEvent } from './lib/events';
import { talkToHumanPath } from './lib/hours-paths';

/** natural-language T22 (S25d): the talk-to-human answer, both hour paths. */
const WA = '5215550001111';
let seq = 0;
const msg = (turn: number, over: Partial<GraphEvent>): GraphEvent => ({
  seq: (seq += 1),
  turn,
  at: '2026-12-10T00:00:00.000Z',
  kind: 'message',
  to: WA,
  type: 'text',
  ...over,
});
const OFFER =
  'En este momento nuestro equipo ya no está disponible (abrimos mañana a las 9:00), pero con gusto le agendo para que una persona le atienda. ¿Qué horario le queda mejor?\n1. mañana a las 9:00';
const rows = [{ id: 'slot_pick:1', title: 'Mañana', description: '9:00' }];

describe('talkToHumanPath', () => {
  it('in hours: the request answer', () => {
    expect(
      talkToHumanPath(
        [
          msg(1, {
            text: 'Con gusto, ya le pedí a una persona del equipo que le atienda.',
          }),
        ],
        WA,
      ).path,
    ).toBe('in-hours');
  });

  it('after hours: the slot offer with its rows', () => {
    expect(
      talkToHumanPath(
        [
          msg(1, { text: 'x' }),
          msg(2, {
            type: 'interactive',
            text: OFFER,
            list: { button: 'Ver horarios', rows },
          }),
        ],
        WA,
      ),
    ).toEqual({ path: 'after-hours', detail: 'slot offer (1 rows)' });
  });

  it('after hours: the already-booked question and the no-slots request', () => {
    expect(
      talkToHumanPath(
        [
          msg(1, {
            text: 'Ya tiene una cita para mañana a las 9:00. ¿Quiere cambiarla?',
          }),
        ],
        WA,
      ).path,
    ).toBe('after-hours');
    expect(
      talkToHumanPath(
        [
          msg(1, {
            text: 'Por ahora no tenemos horarios disponibles en los próximos días, pero ya dejé su solicitud.',
          }),
        ],
        WA,
      ).path,
    ).toBe('after-hours');
  });

  it.each([
    ['no reply', []],
    [
      '«no entendí»',
      [msg(1, { text: 'Perdón, no entendí qué horario prefiere.' })],
    ],
    ['an offer without rows', [msg(1, { text: OFFER })]],
    [
      'in hours plus an offer',
      [
        msg(1, {
          text: `Ya le pedí a una persona del equipo. ${OFFER}`,
          list: { button: 'Ver horarios', rows },
        }),
      ],
    ],
    ['anything else', [msg(1, { text: 'Hola, ¿en qué le ayudo?' })]],
  ] as Array<[string, GraphEvent[]]>)('fails on %s', (_label, events) => {
    expect(() => talkToHumanPath(events, WA)).toThrow();
  });
});
