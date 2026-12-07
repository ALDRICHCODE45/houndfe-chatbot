import { Logger } from '@nestjs/common';
import { describeError } from '../../common/log-safe';
import type { HumanRequestFeedStore } from '../../human-requests/domain/human-request-feed';
import type { SchedulingStateService } from '../../scheduling/application/scheduling-state.service';
import { appointmentContext } from '../domain/appointment-context';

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
