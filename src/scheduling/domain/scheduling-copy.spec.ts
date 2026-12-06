import {
  applyCustomerStyle,
  DEFAULT_CUSTOMER_STYLE,
  type CustomerStyle,
} from '../../llm-agent/domain/customer-style';
import {
  alreadyBookedText,
  bookedOutOfWindowText,
  bookedText,
  cancelledText,
  noSlotsText,
  notUnderstoodText,
  offerText,
  rescheduleOfferText,
  rescheduledText,
  reminderText,
  SLOT_LIST_BUTTON,
  slotList,
  slotTakenText,
  staffChangedText,
  staleSlotTapText,
  whatTimeText,
} from './scheduling-copy';

const TU: CustomerStyle = { ...DEFAULT_CUSTOMER_STYLE, register: 'tu' };
const USTED: CustomerStyle = DEFAULT_CUSTOMER_STYLE;

const SLOT = { day: 'mañana', time: '9:30 a. m.' };
const SLOTS = [
  { day: 'hoy', time: '4:00 p. m.' },
  { day: 'mañana', time: '9:30 a. m.' },
  { day: 'el lunes 16 de noviembre', time: '10:00 a. m.' },
];

const TIMES = [
  '9:00 a. m.',
  '9:30 a. m.',
  '10:00 a. m.',
  '10:30 a. m.',
  '11:00 a. m.',
  '11:30 a. m.',
  '12:00 p. m.',
  '12:30 p. m.',
  '1:00 p. m.',
  '1:30 p. m.',
  '2:00 p. m.',
];
const slotsOf = (count: number) =>
  TIMES.slice(0, count).map((time) => ({
    day: 'el lunes 16 de noviembre',
    time,
  }));

describe('S3 texts (usted), byte-identical with the placeholders filled', () => {
  it('offer', () => {
    expect(offerText('hoy a las 4:00 p. m.', SLOTS)).toBe(
      'Ahorita nuestro equipo no está disponible (abrimos hoy a las 4:00 p. m.). ¿Quiere que una persona le atienda en alguno de estos horarios?\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.',
    );
  });

  it('offer with one or two slots numbers only what exists', () => {
    expect(offerText('mañana a las 9:00 a. m.', SLOTS.slice(0, 1))).toBe(
      'Ahorita nuestro equipo no está disponible (abrimos mañana a las 9:00 a. m.). ¿Quiere que una persona le atienda en alguno de estos horarios?\n' +
        '1. hoy a las 4:00 p. m.\n' +
        'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.',
    );
    expect(offerText('x', SLOTS.slice(0, 2))).toContain('\n2. mañana');
    expect(offerText('x', SLOTS.slice(0, 2))).not.toContain('3.');
  });

  it('offer rejects an empty or oversized (more than 10) list', () => {
    expect(() => offerText('x', [])).toThrow(RangeError);
    expect(() => offerText('x', slotsOf(11))).toThrow(RangeError);
    expect(() => offerText('x', slotsOf(10))).not.toThrow();
  });

  it('offer with 7 slots lists all of them, numbered', () => {
    expect(offerText('mañana a las 9:00 a. m.', slotsOf(7))).toBe(
      'Ahorita nuestro equipo no está disponible (abrimos mañana a las 9:00 a. m.). ¿Quiere que una persona le atienda en alguno de estos horarios?\n' +
        '1. el lunes 16 de noviembre a las 9:00 a. m.\n' +
        '2. el lunes 16 de noviembre a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        '4. el lunes 16 de noviembre a las 10:30 a. m.\n' +
        '5. el lunes 16 de noviembre a las 11:00 a. m.\n' +
        '6. el lunes 16 de noviembre a las 11:30 a. m.\n' +
        '7. el lunes 16 de noviembre a las 12:00 p. m.\n' +
        'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.',
    );
  });

  it('reschedule offer and slot-taken re-offer list up to 10 slots', () => {
    const ten = rescheduleOfferText(slotsOf(10));
    expect(ten).toContain('\n10. el lunes 16 de noviembre a la 1:30 p. m.\n');
    expect(ten.split('\n')).toHaveLength(12);
    const taken = slotTakenText(slotsOf(10));
    expect(
      taken.endsWith(
        '\n10. el lunes 16 de noviembre a la 1:30 p. m.\n' +
          'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.',
      ),
    ).toBe(true);
    expect(() => slotTakenText(slotsOf(11))).toThrow(RangeError);
  });

  it('reschedule offer', () => {
    expect(rescheduleOfferText(SLOTS)).toBe(
      'Estos son los horarios disponibles para su cita:\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.',
    );
  });

  it('reschedule offer numbers only the slots given and rejects 0 or more than 10', () => {
    expect(rescheduleOfferText(SLOTS.slice(0, 1))).toBe(
      'Estos son los horarios disponibles para su cita:\n' +
        '1. hoy a las 4:00 p. m.\n' +
        'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.',
    );
    expect(rescheduleOfferText(SLOTS.slice(0, 2))).not.toContain('3.');
    expect(() => rescheduleOfferText([])).toThrow(RangeError);
    expect(() => rescheduleOfferText(slotsOf(11))).toThrow(RangeError);
    expect(rescheduleOfferText([{ day: 'hoy', time: '1:00 p. m.' }])).toContain(
      '\n1. hoy a la 1:00 p. m.\n',
    );
  });

  it('not understood', () => {
    expect(notUnderstoodText()).toBe(
      'No entendí qué horario prefiere. Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora.',
    );
  });

  it('booked', () => {
    expect(bookedText(SLOT)).toBe(
      'Listo, quedó agendado para mañana a las 9:30 a. m. A esa hora una persona del equipo le escribe por aquí.',
    );
  });

  it('booked out of window', () => {
    expect(bookedOutOfWindowText(SLOT)).toBe(
      'Listo, quedó agendado para mañana a las 9:30 a. m. A esa hora le escribimos; cuando le llegue el mensaje, respóndanos para continuar.',
    );
  });

  it('slot taken lists the remaining slots', () => {
    expect(slotTakenText(SLOTS)).toBe(
      'Ese horario se acaba de ocupar. Estos siguen disponibles:\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.',
    );
  });

  it('no slots', () => {
    expect(noSlotsText('mañana a las 9:00 a. m.')).toBe(
      'Por ahora no tenemos horarios disponibles en los próximos días. Ya dejé su solicitud y le escriben en cuanto abramos (mañana a las 9:00 a. m.).',
    );
  });

  it('already booked', () => {
    expect(alreadyBookedText(SLOT)).toBe(
      'Ya tiene una cita para mañana a las 9:30 a. m. ¿Quiere cambiarla?',
    );
  });

  it('rescheduled', () => {
    expect(rescheduledText(SLOT)).toBe(
      'Listo, cambié su cita para mañana a las 9:30 a. m.',
    );
  });

  it('cancelled', () => {
    expect(cancelledText()).toBe(
      'Listo, cancelé su cita. Si necesita algo más, aquí sigo para ayudarle.',
    );
  });

  it('what time', () => {
    expect(whatTimeText(SLOT)).toBe(
      'Su cita es mañana a las 9:30 a. m. Una persona del equipo le escribe por aquí a esa hora.',
    );
  });

  it('reminder', () => {
    expect(reminderText('9:30 a. m.')).toBe(
      'Le recuerdo que a las 9:30 a. m. una persona del equipo le atiende por aquí.',
    );
  });

  it('staff changed', () => {
    expect(staffChangedText(SLOT)).toBe(
      'El equipo cambió su cita para mañana a las 9:30 a. m.',
    );
  });

  it('uses the singular article only for one o’clock', () => {
    const one = { day: 'hoy', time: '1:00 p. m.' };
    expect(bookedText(one)).toContain(
      'quedó agendado para hoy a la 1:00 p. m.',
    );
    expect(reminderText('1:00 p. m.')).toBe(
      'Le recuerdo que a la 1:00 p. m. una persona del equipo le atiende por aquí.',
    );
    expect(offerText('x', [one])).toContain('\n1. hoy a la 1:00 p. m.\n');
  });
});

describe('tú variants through the curated phrase pairs', () => {
  const cases: Array<[string, () => string, string]> = [
    [
      'offer',
      () => offerText('hoy a las 4:00 p. m.', SLOTS),
      'Ahorita nuestro equipo no está disponible (abrimos hoy a las 4:00 p. m.). ¿Quieres que una persona te atienda en alguno de estos horarios?\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puedes tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefieres.',
    ],
    [
      'reschedule offer',
      () => rescheduleOfferText(SLOTS),
      'Estos son los horarios disponibles para tu cita:\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puedes tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefieres.',
    ],
    [
      'reschedule offer with 10 slots',
      () => rescheduleOfferText(slotsOf(10)),
      'Estos son los horarios disponibles para tu cita:\n' +
        slotsOf(10)
          .map(
            (slot, index) =>
              `${index + 1}. el lunes 16 de noviembre ${slot.time.startsWith('1:') ? 'a la' : 'a las'} ${slot.time}`,
          )
          .join('\n') +
        '\nPuedes tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefieres.',
    ],
    [
      'not understood',
      () => notUnderstoodText(),
      'No entendí qué horario prefieres. Puedes tocar *Ver horarios* y elegir uno, o escribirme el día y la hora.',
    ],
    [
      'booked',
      () => bookedText(SLOT),
      'Listo, quedó agendado para mañana a las 9:30 a. m. A esa hora una persona del equipo te escribe por aquí.',
    ],
    [
      'booked out of window',
      () => bookedOutOfWindowText(SLOT),
      'Listo, quedó agendado para mañana a las 9:30 a. m. A esa hora te escribimos; cuando te llegue el mensaje, respóndenos para continuar.',
    ],
    [
      'slot taken',
      () => slotTakenText(SLOTS),
      'Ese horario se acaba de ocupar. Estos siguen disponibles:\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puedes tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefieres.',
    ],
    [
      'no slots',
      () => noSlotsText('mañana a las 9:00 a. m.'),
      'Por ahora no tenemos horarios disponibles en los próximos días. Ya dejé tu solicitud y te escriben en cuanto abramos (mañana a las 9:00 a. m.).',
    ],
    [
      'already booked',
      () => alreadyBookedText(SLOT),
      'Ya tienes una cita para mañana a las 9:30 a. m. ¿Quieres cambiarla?',
    ],
    [
      'rescheduled',
      () => rescheduledText(SLOT),
      'Listo, cambié tu cita para mañana a las 9:30 a. m.',
    ],
    [
      'cancelled',
      () => cancelledText(),
      'Listo, cancelé tu cita. Si necesitas algo más, aquí sigo para ayudarte.',
    ],
    [
      'what time',
      () => whatTimeText(SLOT),
      'Tu cita es mañana a las 9:30 a. m. Una persona del equipo te escribe por aquí a esa hora.',
    ],
    [
      'reminder',
      () => reminderText('9:30 a. m.'),
      'Te recuerdo que a las 9:30 a. m. una persona del equipo te atiende por aquí.',
    ],
    [
      'staff changed',
      () => staffChangedText(SLOT),
      'El equipo cambió tu cita para mañana a las 9:30 a. m.',
    ],
  ];

  it.each(cases)('%s', (_name, build, expected) => {
    expect(applyCustomerStyle(build(), TU)).toBe(expected);
  });

  it.each(cases)('%s keeps no usted marker in tú', (_name, build) => {
    expect(applyCustomerStyle(build(), TU)).not.toMatch(
      /\b(usted|su|sus|le|les|quiere|prefiere|tiene|responda|respóndanos|necesita|ayudarle)\b/i,
    );
  });

  it.each(cases)(
    '%s stays byte-identical for usted customers',
    (_name, build) => {
      expect(applyCustomerStyle(build(), USTED)).toBe(build());
    },
  );

  it('never rewrites the interpolated day/time pieces', () => {
    const slot = { day: 'el sábado 14 de noviembre', time: '1:00 p. m.' };
    expect(applyCustomerStyle(bookedText(slot), TU)).toBe(
      'Listo, quedó agendado para el sábado 14 de noviembre a la 1:00 p. m. A esa hora una persona del equipo te escribe por aquí.',
    );
  });
});

describe('S9a slot list (interactive LIST next to every slot offer)', () => {
  it('button «Ver horarios», one row per slot in offer order, id slot_pick:<n>', () => {
    expect(SLOT_LIST_BUTTON).toBe('Ver horarios');
    expect(slotList(SLOTS)).toEqual({
      buttonText: 'Ver horarios',
      rows: [
        { id: 'slot_pick:1', title: 'Hoy', description: '4:00 p. m.' },
        { id: 'slot_pick:2', title: 'Mañana', description: '9:30 a. m.' },
        {
          id: 'slot_pick:3',
          title: 'El lunes 16 de noviembre',
          description: '10:00 a. m.',
        },
      ],
    });
  });

  it('a row title never exceeds 24 chars (long day labels are shortened)', () => {
    const rows = slotList([
      { day: 'el miércoles 30 de septiembre', time: '12:30 p. m.' },
      { day: 'el sábado 14 de noviembre', time: '1:00 p. m.' },
    ]).rows;
    expect(rows.map((row) => row.title)).toEqual([
      'Miércoles 30 de sep.',
      'Sábado 14 de noviembre',
    ]);
    for (const row of rows) {
      expect(row.title.length).toBeLessThanOrEqual(24);
      expect(row.description.length).toBeLessThanOrEqual(72);
    }
  });

  it('lists up to 10 rows and rejects an empty or oversized list', () => {
    expect(slotList(slotsOf(10)).rows.map((row) => row.id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `slot_pick:${index + 1}`),
    );
    expect(() => slotList([])).toThrow(RangeError);
    expect(() => slotList(slotsOf(11))).toThrow(RangeError);
  });

  it('every slot-offer text invites to tap *Ver horarios* or say the day and time (never «Responda con el número»)', () => {
    for (const text of [
      offerText('x', SLOTS),
      rescheduleOfferText(SLOTS),
      slotTakenText(SLOTS),
      notUnderstoodText(),
    ]) {
      expect(text).toContain('Puede tocar *Ver horarios* y elegir uno');
      expect(text).not.toContain('número');
    }
  });
});

describe('S9a: stale slot tap', () => {
  it('usted and tú', () => {
    expect(staleSlotTapText()).toBe(
      'Esos horarios ya no están disponibles. Si quiere que una persona del equipo le atienda, dígame y le muestro los horarios de nuevo.',
    );
    expect(applyCustomerStyle(staleSlotTapText(), TU)).toBe(
      'Esos horarios ya no están disponibles. Si quieres que una persona del equipo te atienda, dime y te muestro los horarios de nuevo.',
    );
  });
});
