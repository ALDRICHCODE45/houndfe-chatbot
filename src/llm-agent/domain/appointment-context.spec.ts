import {
  APPOINTMENT_CONTEXT_RULE,
  appointmentContext,
} from './appointment-context';

/**
 * S15b: the agent context line about the customer's open appointment, in the
 * scheduling copy's day/time format (`slotLabel` / `atTime`).
 */
const ZONE = 'America/Mexico_City';
// 2026-12-07 is a Monday; 9:30 a. m. in Mexico City = 15:30 UTC.
const AT = '2026-12-08T15:30:00.000Z';
const appointment = { scheduledFor: AT, timeZone: ZONE };
const LINE_TOMORROW =
  'El cliente tiene una cita para que una persona del equipo le atienda mañana a las 9:30 a. m.';
const LINE_TODAY =
  'El cliente tiene una cita para que una persona del equipo le atienda hoy a las 9:30 a. m.';

describe('appointmentContext (S15b)', () => {
  it('an upcoming appointment gives the exact line and the rule', () => {
    const now = new Date('2026-12-07T20:00:00.000Z');
    const context = appointmentContext(appointment, now);
    expect(context).toBe(`\n\n${LINE_TOMORROW}\n${APPOINTMENT_CONTEXT_RULE}`);
  });

  it('the rule forbids a fresh greeting and the unavailable line, and keeps product help', () => {
    expect(APPOINTMENT_CONTEXT_RULE).toContain('no es nueva');
    expect(APPOINTMENT_CONTEXT_RULE).toContain(
      '«Esa función aún no está disponible»',
    );
    expect(APPOINTMENT_CONTEXT_RULE).toContain(
      'una persona del equipo le escribe por aquí a esa hora',
    );
    expect(APPOINTMENT_CONTEXT_RULE).toMatch(/productos/);
  });

  // llm-cost-caching T3 (S3): live eval 2026-12-10 (gpt-4.1-mini) answered
  // «¿me la pueden pasar más tarde?» with the appointment time instead of
  // offering the free slots: a request to move it is not «talking about it».
  it('a request to move the appointment (even as a question) goes to the change / cancel action, not the time answer', () => {
    expect(APPOINTMENT_CONTEXT_RULE).toMatch(
      /mover(la)?, adelantarla.*(aunque lo pregunte|en pregunta)/i,
    );
    expect(APPOINTMENT_CONTEXT_RULE).toContain('changeAppointment');
    expect(APPOINTMENT_CONTEXT_RULE).toContain('cancelAppointment');
  });

  it('within 3 h after the time: the line plus the in-a-moment note', () => {
    const now = new Date('2026-12-08T16:00:00.000Z');
    const context = appointmentContext(appointment, now);
    expect(context).toContain(`\n\n${LINE_TODAY}\n`);
    expect(context).toContain(APPOINTMENT_CONTEXT_RULE);
    expect(context).toContain(
      'La hora de la cita ya pasó: si el cliente habla de la cita, dígale que en breve una persona del equipo le escribe por aquí.',
    );
  });

  it('more than 3 h after the time: nothing', () => {
    const now = new Date('2026-12-08T18:31:00.000Z');
    expect(appointmentContext(appointment, now)).toBe('');
  });

  it('no appointment or an unreadable time: nothing', () => {
    const now = new Date('2026-12-07T20:00:00.000Z');
    expect(appointmentContext(null, now)).toBe('');
    expect(
      appointmentContext({ scheduledFor: 'nope', timeZone: ZONE }, now),
    ).toBe('');
  });

  it("an unknown zone uses the branch default (Mexico City) and one o'clock reads «a la»", () => {
    const now = new Date('2026-12-07T20:00:00.000Z');
    const context = appointmentContext(
      { scheduledFor: '2026-12-08T19:00:00.000Z', timeZone: null },
      now,
    );
    expect(context).toContain('le atienda mañana a la 1:00 p. m.');
  });
});
