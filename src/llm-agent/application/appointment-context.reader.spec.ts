import { Logger } from '@nestjs/common';
import { whatTimeText } from '../../scheduling/domain/scheduling-copy';
import { AppointmentContextReader } from './appointment-context.reader';

/**
 * S15b: the read-only port the agent asks for the appointment context. The
 * LOCAL appointment only (never a backend call per turn); a request the
 * registry knows as closed has no context; any failure is no context.
 */
const SENDER = '5215550003333';
const NOW = new Date('2026-12-07T20:00:00.000Z');
const APPOINTMENT = {
  requestId: 'req-1',
  subtype: 'GENERAL',
  scheduledFor: '2026-12-08T15:30:00.000Z',
  scheduleVersion: 1,
  timeZone: 'America/Mexico_City',
  rescheduleCount: 0,
};
const LINE =
  'El cliente tiene una cita para que una persona del equipo le atienda mañana a las 9:30 a. m.';

function reader(parts: {
  find?: () => Promise<typeof APPOINTMENT | null>;
  status?: () => Promise<{ status: string } | null>;
}) {
  const findAppointment = jest.fn(
    parts.find ?? (() => Promise.resolve(APPOINTMENT)),
  );
  const getRequest = jest.fn(parts.status ?? (() => Promise.resolve(null)));
  return {
    findAppointment,
    getRequest,
    reader: new AppointmentContextReader({
      state: { findAppointment },
      registry: { getRequest } as never,
      clock: () => NOW,
    }),
  };
}

describe('AppointmentContextReader (S15b)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('an OPEN upcoming appointment gives the context line', async () => {
    const h = reader({ status: () => Promise.resolve({ status: 'OPEN' }) });
    const context = await h.reader.contextFor(SENDER);
    expect(context).toContain(LINE);
    expect(h.findAppointment).toHaveBeenCalledWith(SENDER);
    expect(h.getRequest).toHaveBeenCalledWith('req-1');
  });

  it('a request unknown to the registry still counts', async () => {
    const h = reader({});
    expect(await h.reader.contextFor(SENDER)).toContain(LINE);
  });

  it.each(['RESOLVED', 'CANCELLED'])(
    'a %s request gives no context',
    async (status) => {
      const h = reader({ status: () => Promise.resolve({ status }) });
      expect(await h.reader.contextFor(SENDER)).toBe('');
    },
  );

  it('no appointment gives no context (and no registry read)', async () => {
    const h = reader({ find: () => Promise.resolve(null) });
    expect(await h.reader.contextFor(SENDER)).toBe('');
    expect(h.getRequest).not.toHaveBeenCalled();
  });

  it('a failed state read gives no context (never throws)', async () => {
    const h = reader({ find: () => Promise.reject(new Error('db down')) });
    await expect(h.reader.contextFor(SENDER)).resolves.toBe('');
  });

  it('a failed registry read keeps the appointment', async () => {
    const h = reader({ status: () => Promise.reject(new Error('db down')) });
    expect(await h.reader.contextFor(SENDER)).toContain(LINE);
  });

  // natural-language T6 (S7): the model's getMyAppointment tool answers
  // «a q hora me toca» with the scheduling copy (same as the what-time route).
  describe('timeAnswerFor', () => {
    it('an upcoming open appointment: the what-time copy with its day and time', async () => {
      const h = reader({});
      expect(await h.reader.timeAnswerFor(SENDER)).toBe(
        whatTimeText({ day: 'mañana', time: '9:30 a. m.' }),
      );
    });

    it('no appointment, a closed request, a past time or a failed read: null', async () => {
      expect(
        await reader({
          find: () => Promise.resolve(null),
        }).reader.timeAnswerFor(SENDER),
      ).toBeNull();
      expect(
        await reader({
          status: () => Promise.resolve({ status: 'RESOLVED' }),
        }).reader.timeAnswerFor(SENDER),
      ).toBeNull();
      expect(
        await reader({
          find: () =>
            Promise.resolve({
              ...APPOINTMENT,
              scheduledFor: '2026-12-07T19:00:00.000Z',
            }),
        }).reader.timeAnswerFor(SENDER),
      ).toBeNull();
      await expect(
        reader({
          find: () => Promise.reject(new Error('db down')),
        }).reader.timeAnswerFor(SENDER),
      ).resolves.toBeNull();
    });
  });
});
