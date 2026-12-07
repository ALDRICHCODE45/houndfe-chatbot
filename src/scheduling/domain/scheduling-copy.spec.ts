import {
  applyCustomerStyle,
  DEFAULT_CUSTOMER_STYLE,
  type CustomerStyle,
} from '../../llm-agent/domain/customer-style';
import {
  alreadyBookedText,
  appointmentKeptText,
  cancelConfirmButtons,
  cancelConfirmText,
  nearAckStartedText,
  nearAckText,
  rescheduleHintButtons,
  rescheduleHintText,
  waitingText,
  bookedOutOfWindowText,
  bookedText,
  cancelledText,
  hourOfClock,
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

describe('S14a texts (usted), byte-identical with the placeholders filled', () => {
  it('offer', () => {
    expect(offerText('hoy a las 4:00 p. m.', SLOTS)).toBe(
      'En este momento nuestro equipo ya no está disponible (abrimos hoy a las 4:00 p. m.), pero con gusto le agendo para que una persona le atienda. ¿Qué horario le queda mejor?\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.',
    );
  });

  it('offer with one or two slots numbers only what exists', () => {
    expect(offerText('mañana a las 9:00 a. m.', SLOTS.slice(0, 1))).toBe(
      'En este momento nuestro equipo ya no está disponible (abrimos mañana a las 9:00 a. m.), pero con gusto le agendo para que una persona le atienda. ¿Qué horario le queda mejor?\n' +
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
      'En este momento nuestro equipo ya no está disponible (abrimos mañana a las 9:00 a. m.), pero con gusto le agendo para que una persona le atienda. ¿Qué horario le queda mejor?\n' +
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
      'Claro, estos son los horarios disponibles para su cita:\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.',
    );
  });

  it('reschedule offer numbers only the slots given and rejects 0 or more than 10', () => {
    expect(rescheduleOfferText(SLOTS.slice(0, 1))).toBe(
      'Claro, estos son los horarios disponibles para su cita:\n' +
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
      'Perdón, no entendí qué horario prefiere. Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora.',
    );
  });

  it('booked', () => {
    expect(bookedText(SLOT)).toBe(
      '¡Listo! Quedó agendado para mañana a las 9:30 a. m. A esa hora una persona de nuestro equipo le escribe por aquí. ¡Le esperamos!',
    );
  });

  it('booked out of window', () => {
    expect(bookedOutOfWindowText(SLOT)).toBe(
      '¡Listo! Quedó agendado para mañana a las 9:30 a. m. A esa hora le escribimos; cuando le llegue el mensaje, respóndanos para continuar.',
    );
  });

  it('slot taken lists the remaining slots', () => {
    expect(slotTakenText(SLOTS)).toBe(
      'Lo siento, ese horario se acaba de ocupar. Estos siguen disponibles:\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puede tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefiere.',
    );
  });

  it('no slots', () => {
    expect(noSlotsText('mañana a las 9:00 a. m.')).toBe(
      'Por ahora no tenemos horarios disponibles en los próximos días, pero ya dejé su solicitud: una persona de nuestro equipo le escribe en cuanto abramos (mañana a las 9:00 a. m.).',
    );
  });

  it('already booked', () => {
    expect(alreadyBookedText(SLOT)).toBe(
      'Ya tiene una cita para mañana a las 9:30 a. m. ¿Quiere cambiarla?',
    );
  });

  it('rescheduled', () => {
    expect(rescheduledText(SLOT)).toBe(
      '¡Listo! Cambié su cita para mañana a las 9:30 a. m. ¡Le esperamos!',
    );
  });

  it('cancelled', () => {
    expect(cancelledText()).toBe(
      'Listo, cancelé su cita. Si necesita algo más, aquí estoy para ayudarle.',
    );
  });

  it('what time', () => {
    expect(whatTimeText(SLOT)).toBe(
      'Su cita quedó para mañana a las 9:30 a. m. A esa hora una persona de nuestro equipo le escribe por aquí. ¡Le esperamos!',
    );
  });

  it('reminder', () => {
    expect(reminderText('9:30 a. m.', 9)).toBe(
      '¡Buenos días! Le recuerdo que hoy a las 9:30 a. m. una persona de nuestro equipo le atiende por aquí. ¡Le esperamos!',
    );
  });

  it('staff changed', () => {
    expect(staffChangedText(SLOT)).toBe(
      'Le aviso que nuestro equipo cambió su cita para mañana a las 9:30 a. m. ¡Le esperamos!',
    );
  });

  it('uses the singular article only for one o’clock', () => {
    const one = { day: 'hoy', time: '1:00 p. m.' };
    expect(bookedText(one)).toContain(
      'Quedó agendado para hoy a la 1:00 p. m.',
    );
    expect(reminderText('1:00 p. m.', 13)).toBe(
      '¡Buenas tardes! Le recuerdo que hoy a la 1:00 p. m. una persona de nuestro equipo le atiende por aquí. ¡Le esperamos!',
    );
    expect(offerText('x', [one])).toContain('\n1. hoy a la 1:00 p. m.\n');
  });
});

describe('tú variants through the curated phrase pairs', () => {
  const cases: Array<[string, () => string, string]> = [
    [
      'offer',
      () => offerText('hoy a las 4:00 p. m.', SLOTS),
      'En este momento nuestro equipo ya no está disponible (abrimos hoy a las 4:00 p. m.), pero con gusto te agendo para que una persona te atienda. ¿Qué horario te queda mejor?\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puedes tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefieres.',
    ],
    [
      'reschedule offer',
      () => rescheduleOfferText(SLOTS),
      'Claro, estos son los horarios disponibles para tu cita:\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puedes tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefieres.',
    ],
    [
      'reschedule offer with 10 slots',
      () => rescheduleOfferText(slotsOf(10)),
      'Claro, estos son los horarios disponibles para tu cita:\n' +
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
      'Perdón, no entendí qué horario prefieres. Puedes tocar *Ver horarios* y elegir uno, o escribirme el día y la hora.',
    ],
    [
      'booked',
      () => bookedText(SLOT),
      '¡Listo! Quedó agendado para mañana a las 9:30 a. m. A esa hora una persona de nuestro equipo te escribe por aquí. ¡Te esperamos!',
    ],
    [
      'booked out of window',
      () => bookedOutOfWindowText(SLOT),
      '¡Listo! Quedó agendado para mañana a las 9:30 a. m. A esa hora te escribimos; cuando te llegue el mensaje, respóndenos para continuar.',
    ],
    [
      'slot taken',
      () => slotTakenText(SLOTS),
      'Lo siento, ese horario se acaba de ocupar. Estos siguen disponibles:\n' +
        '1. hoy a las 4:00 p. m.\n' +
        '2. mañana a las 9:30 a. m.\n' +
        '3. el lunes 16 de noviembre a las 10:00 a. m.\n' +
        'Puedes tocar *Ver horarios* y elegir uno, o escribirme el día y la hora que prefieres.',
    ],
    [
      'no slots',
      () => noSlotsText('mañana a las 9:00 a. m.'),
      'Por ahora no tenemos horarios disponibles en los próximos días, pero ya dejé tu solicitud: una persona de nuestro equipo te escribe en cuanto abramos (mañana a las 9:00 a. m.).',
    ],
    [
      'already booked',
      () => alreadyBookedText(SLOT),
      'Ya tienes una cita para mañana a las 9:30 a. m. ¿Quieres cambiarla?',
    ],
    [
      'rescheduled',
      () => rescheduledText(SLOT),
      '¡Listo! Cambié tu cita para mañana a las 9:30 a. m. ¡Te esperamos!',
    ],
    [
      'cancelled',
      () => cancelledText(),
      'Listo, cancelé tu cita. Si necesitas algo más, aquí estoy para ayudarte.',
    ],
    [
      'what time',
      () => whatTimeText(SLOT),
      'Tu cita quedó para mañana a las 9:30 a. m. A esa hora una persona de nuestro equipo te escribe por aquí. ¡Te esperamos!',
    ],
    [
      'reminder',
      () => reminderText('9:30 a. m.', 9),
      '¡Buenos días! Te recuerdo que hoy a las 9:30 a. m. una persona de nuestro equipo te atiende por aquí. ¡Te esperamos!',
    ],
    [
      'stale slot tap',
      () => staleSlotTapText(),
      'Esos horarios ya no están disponibles. Si quieres que una persona de nuestro equipo te atienda, dime y con gusto te muestro los horarios de nuevo.',
    ],
    [
      'reminder in the afternoon',
      () => reminderText('1:00 p. m.', 13),
      '¡Buenas tardes! Te recuerdo que hoy a la 1:00 p. m. una persona de nuestro equipo te atiende por aquí. ¡Te esperamos!',
    ],
    [
      'staff changed',
      () => staffChangedText(SLOT),
      'Te aviso que nuestro equipo cambió tu cita para mañana a las 9:30 a. m. ¡Te esperamos!',
    ],
  ];

  it.each(cases)('%s', (_name, build, expected) => {
    expect(applyCustomerStyle(build(), TU)).toBe(expected);
  });

  it.each(cases)('%s keeps no usted marker in tú', (_name, build) => {
    expect(applyCustomerStyle(build(), TU)).not.toMatch(
      /(^|[^\p{L}])(usted|su|sus|le|les|quiere|prefiere|tiene|responda|respóndanos|necesita|ayudarle|dígame)(?![\p{L}])/iu,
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
      '¡Listo! Quedó agendado para el sábado 14 de noviembre a la 1:00 p. m. A esa hora una persona de nuestro equipo te escribe por aquí. ¡Te esperamos!',
    );
  });
});

describe('S14a reminder greeting by the appointment time', () => {
  const body =
    ' Le recuerdo que hoy a las {t} una persona de nuestro equipo le atiende por aquí. ¡Le esperamos!';
  it.each([
    ['12:00 a. m.', 0, 'Buenos días'],
    ['9:00 a. m.', 9, 'Buenos días'],
    ['11:59 a. m.', 11, 'Buenos días'],
    ['12:00 p. m.', 12, 'Buenas tardes'],
    ['6:59 p. m.', 18, 'Buenas tardes'],
    ['7:00 p. m.', 19, 'Buenas noches'],
    ['11:30 p. m.', 23, 'Buenas noches'],
  ])('%s (hour %d) → «¡%s!»', (time, hour, greeting) => {
    expect(reminderText(time, hour)).toBe(
      `¡${greeting}!${body.replace('{t}', time)}`,
    );
  });

  it('one o’clock in the afternoon reads «a la 1:00 p. m.» with «Buenas tardes»', () => {
    expect(reminderText('1:00 p. m.', 13)).toBe(
      '¡Buenas tardes! Le recuerdo que hoy a la 1:00 p. m. una persona de nuestro equipo le atiende por aquí. ¡Le esperamos!',
    );
  });

  it.each([
    ['12:00 a. m.', 'Buenos días'],
    ['11:59 a. m.', 'Buenos días'],
    ['12:00 p. m.', 'Buenas tardes'],
    ['1:00 p. m.', 'Buenas tardes'],
    ['6:59 p. m.', 'Buenas tardes'],
    ['7:00 p. m.', 'Buenas noches'],
  ])(
    'without an explicit hour, it is read from the formatted {hora} %s → «¡%s!»',
    (time, greeting) => {
      expect(reminderText(time)).toBe(reminderText(time, hourOfClock(time)));
      expect(reminderText(time).startsWith(`¡${greeting}! `)).toBe(true);
    },
  );

  it('hourOfClock reads the 12 h {hora} back as 0-23 and rejects anything else', () => {
    expect(hourOfClock('12:00 a. m.')).toBe(0);
    expect(hourOfClock('11:59 a. m.')).toBe(11);
    expect(hourOfClock('12:00 p. m.')).toBe(12);
    expect(hourOfClock('1:00 p. m.')).toBe(13);
    expect(hourOfClock('7:00 p. m.')).toBe(19);
    expect(() => hourOfClock('19:00')).toThrow(RangeError);
    expect(() => hourOfClock('13:00 p. m.')).toThrow(RangeError);
    expect(() => hourOfClock('a las 9:00 a. m.')).toThrow(RangeError);
  });

  it('rejects an hour outside 0-23', () => {
    expect(() => reminderText('9:00 a. m.', 24)).toThrow(RangeError);
    expect(() => reminderText('9:00 a. m.', -1)).toThrow(RangeError);
    expect(() => reminderText('9:00 a. m.', 9.5)).toThrow(RangeError);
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
      'Esos horarios ya no están disponibles. Si quiere que una persona de nuestro equipo le atienda, dígame y con gusto le muestro los horarios de nuevo.',
    );
    expect(applyCustomerStyle(staleSlotTapText(), TU)).toBe(
      'Esos horarios ya no están disponibles. Si quieres que una persona de nuestro equipo te atienda, dime y con gusto te muestro los horarios de nuevo.',
    );
  });
});

describe('S15a: near-appointment copy (usted base, tú via customer-style)', () => {
  it.each([
    [
      'case 1 before the time',
      () => nearAckText('9:30 a. m.'),
      '¡Perfecto! A las 9:30 a. m. una persona de nuestro equipo le escribe por aquí. ¡Le esperamos!',
      '¡Perfecto! A las 9:30 a. m. una persona de nuestro equipo te escribe por aquí. ¡Te esperamos!',
    ],
    [
      'case 1 at one o’clock',
      () => nearAckText('1:00 p. m.'),
      '¡Perfecto! A la 1:00 p. m. una persona de nuestro equipo le escribe por aquí. ¡Le esperamos!',
      '¡Perfecto! A la 1:00 p. m. una persona de nuestro equipo te escribe por aquí. ¡Te esperamos!',
    ],
    [
      'case 1 at or after the time',
      () => nearAckStartedText(),
      '¡Perfecto! En unos minutos una persona de nuestro equipo le escribe por aquí.',
      '¡Perfecto! En unos minutos una persona de nuestro equipo te escribe por aquí.',
    ],
    [
      'case 2',
      () => waitingText(),
      'Una disculpa por la espera. Su solicitud ya está con nuestro equipo y en breve una persona le escribe por aquí. Mientras tanto, si busca algún producto, con gusto le ayudo.',
      'Una disculpa por la espera. Tu solicitud ya está con nuestro equipo y en breve una persona te escribe por aquí. Mientras tanto, si buscas algún producto, con gusto te ayudo.',
    ],
    [
      'case 3/5',
      () => rescheduleHintText(),
      '¿Quiere que cambiemos su cita a otro horario?',
      '¿Quieres que cambiemos tu cita a otro horario?',
    ],
    [
      'case 4 question',
      () => cancelConfirmText({ day: 'hoy', time: '9:30 a. m.' }),
      '¿Quiere que cancele su cita de hoy a las 9:30 a. m.?',
      '¿Quieres que cancele tu cita de hoy a las 9:30 a. m.?',
    ],
    [
      'case 4 no',
      () => appointmentKeptText(),
      'Perfecto, su cita sigue en pie. ¡Le esperamos!',
      'Perfecto, tu cita sigue en pie. ¡Te esperamos!',
    ],
  ])('%s', (_name, build, usted, tu) => {
    expect(build()).toBe(usted);
    expect(applyCustomerStyle(build(), USTED)).toBe(usted);
    expect(applyCustomerStyle(build(), TU)).toBe(tu);
  });

  it('case 3/5 buttons: [Cambiar horario] [Cancelar cita], ids bound to the request', () => {
    expect(rescheduleHintButtons('req-77')).toEqual({
      buttons: [
        { id: 'appt_change:req-77', title: 'Cambiar horario' },
        { id: 'appt_cancel:req-77', title: 'Cancelar cita' },
      ],
    });
  });

  it('case 4 buttons: [Sí, cancelarla] [No, mantenerla]', () => {
    expect(cancelConfirmButtons('req-77')).toEqual({
      buttons: [
        { id: 'appt_cancel_yes:req-77', title: 'Sí, cancelarla' },
        { id: 'appt_cancel_no:req-77', title: 'No, mantenerla' },
      ],
    });
  });

  it('button titles fit Meta’s 20 chars and read the same in tú', () => {
    for (const { title } of [
      ...rescheduleHintButtons('r').buttons,
      ...cancelConfirmButtons('r').buttons,
    ]) {
      expect(title.length).toBeLessThanOrEqual(20);
      expect(applyCustomerStyle(title, TU)).toBe(title);
    }
  });
});
