import { Logger } from '@nestjs/common';
import { describeError } from '../../common/log-safe';
import type { HumanRequestFeedStore } from '../../human-requests/domain/human-request-feed';
import type { SchedulingStateService } from '../../scheduling/application/scheduling-state.service';
import { whatTimeText } from '../../scheduling/domain/scheduling-copy';
import { slotLabel } from '../../scheduling/domain/slot-time';
import { appointmentContext } from '../domain/appointment-context';

/** The branch zone when the appointment's own zone is not known yet. */
const DEFAULT_ZONE = 'America/Mexico_City';

export interface AppointmentContextReaderPorts {
  /** The LOCAL appointment (never the backend); rejects on a store failure. */
  state: Pick<SchedulingStateService, 'findAppointment'>;
  /** The request status: a closed request is no appointment. */
  registry?: Pick<HumanRequestFeedStore, 'getRequest'>;
  clock?: () => Date;
}

/**
 * S15b: the read-only port the minimal-catalog agent asks, once per turn,
 * for the open-appointment context (`appointmentContext`). Reads the local
 * scheduling state only, so a turn never pays a backend call for it (the
 * deterministic scheduling path recovers a missing appointment itself);
 * writes nothing. A request the registry knows as not OPEN has no context;
 * an unreadable registry row does not disqualify it. Never throws: any
 * failure is `''` (the turn runs with today's prompt).
 */
export class AppointmentContextReader {
  private readonly logger = new Logger(AppointmentContextReader.name);
  private readonly clock: () => Date;

  constructor(private readonly ports: AppointmentContextReaderPorts) {
    this.clock = ports.clock ?? (() => new Date());
  }

  async contextFor(senderId: string): Promise<string> {
    try {
      const appointment = await this.ports.state.findAppointment(senderId);
      if (appointment === null) return '';
      if (!(await this.open(appointment.requestId))) return '';
      return appointmentContext(appointment, this.clock());
    } catch (error) {
      this.logger.warn(`appointment context not read: ${describeError(error)}`);
      return '';
    }
  }

  /**
   * natural-language T6 (S7): the answer to «¿a qué hora es mi cita?» for
   * the model's getMyAppointment tool: the scheduling what-time copy for the
   * OPEN, upcoming appointment (local state only). `null` with none, a
   * closed request, a time already past, or any failure (never throws).
   */
  async timeAnswerFor(senderId: string): Promise<string | null> {
    try {
      const appointment = await this.ports.state.findAppointment(senderId);
      if (appointment === null) return null;
      const now = this.clock();
      const at = Date.parse(appointment.scheduledFor);
      if (Number.isNaN(at) || at < now.getTime()) return null;
      if (!(await this.open(appointment.requestId))) return null;
      const zone = appointment.timeZone ?? DEFAULT_ZONE;
      let slot: ReturnType<typeof slotLabel>;
      try {
        slot = slotLabel(appointment.scheduledFor, zone, now);
      } catch {
        slot = slotLabel(appointment.scheduledFor, DEFAULT_ZONE, now);
      }
      return whatTimeText(slot);
    } catch (error) {
      this.logger.warn(`appointment time not read: ${describeError(error)}`);
      return null;
    }
  }

  private async open(requestId: string): Promise<boolean> {
    if (this.ports.registry === undefined) return true;
    try {
      const record = await this.ports.registry.getRequest(requestId);
      return record === null || record.status === 'OPEN';
    } catch (error) {
      this.logger.warn(
        `appointment request status not read: ${describeError(error)}`,
      );
      return true;
    }
  }
}
