import { Logger } from '@nestjs/common';
import type {
  RestockApplicationCoordinator,
  RestockApplyOutcome,
} from './restock-application-coordinator';
import {
  fingerprintRestockId,
  maskRestockSender,
} from './restock-application-log';

interface Options {
  intervalMs?: number;
  maxPolls?: number;
  maxAgeMs?: number;
  /** Bound on ACTIVE (queued) jobs; finished keys no longer consume it. */
  maxTrackedKeys?: number;
  /** S29a (3): spacing between retries of a transient hold. */
  retryDelayMs?: number;
}
interface Job {
  senderId: string;
  sourceRequestId: string;
  enqueuedAt: number;
  lastObservedAt: number;
  polls: number;
  /** Earliest time of the next attempt (retry spacing). */
  notBefore: number;
  /** The decision's send window end, once a transient hold reported it. */
  retryUntilMs?: number;
  /** Last logged reason, so a repeated hold is logged once. */
  lastReason?: string;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Finished keys remembered to ignore late duplicate hints (FIFO bound). */
const MAX_RETIRED_KEYS = 1_000;

const logger = new Logger('RestockApplicationPoller');

/** Process-local watcher. Fresh send authority stays the coordinator's job.
 * S29a: every no-send outcome is logged once (sanitized); transient holds are
 * retried with spacing, but never after the decision's send window; shutdown
 * drops waiting jobs, which the runtime's boot recovery re-enqueues. */
export class RestockApplicationPoller {
  private readonly options: Required<Options>;
  private readonly active = new Set<string>();
  private readonly retired = new Set<string>();
  private readonly queue: Job[] = [];
  private started = false;
  private stopped = false;
  private timer?: ReturnType<typeof setTimeout>;
  private inFlight?: Promise<void>;
  private stopping?: Promise<void>;

  constructor(
    private readonly coordinator: Pick<
      RestockApplicationCoordinator,
      'applyOnce'
    >,
    options: Options = {},
    private readonly clock: () => number = Date.now,
  ) {
    this.options = {
      intervalMs: 5_000,
      maxPolls: 17_280,
      maxAgeMs: 86_400_000,
      maxTrackedKeys: 100,
      retryDelayMs: 30_000,
      ...options,
    };
    for (const value of Object.values(this.options)) {
      if (!Number.isSafeInteger(value) || value <= 0)
        throw new RangeError('Poller bounds must be positive safe integers');
    }
    if (this.options.intervalMs > 2 ** 31 - 1)
      throw new RangeError('Poller interval exceeds timer range');
  }

  start(): void {
    if (!this.stopped) this.started = true;
  }
  onApplicationBootstrap(): void {
    this.start();
  }

  enqueue(senderId: string, sourceRequestId: string): boolean {
    const refuse = (reason: string): false => {
      const line = `restock notice enqueue refused: reason=${reason} ${label(senderId, sourceRequestId)}`;
      if (reason === 'duplicate') logger.log(line);
      else logger.warn(line);
      return false;
    };
    if (!this.started) return refuse('not_started');
    if (this.stopped) return refuse('stopped');
    if (
      typeof senderId !== 'string' ||
      !senderId ||
      senderId.trim() !== senderId ||
      senderId.length > 200 ||
      typeof sourceRequestId !== 'string' ||
      !UUID.test(sourceRequestId)
    )
      return refuse('invalid_identity');
    const key = JSON.stringify([senderId, sourceRequestId]);
    if (this.active.has(key) || this.retired.has(key))
      return refuse('duplicate');
    if (this.active.size >= this.options.maxTrackedKeys)
      return refuse('capacity');
    const now = this.now();
    if (!Number.isFinite(now)) return refuse('clock_invalid');
    this.active.add(key);
    this.queue.push({
      senderId,
      sourceRequestId,
      enqueuedAt: now,
      lastObservedAt: now,
      polls: 0,
      notBefore: now,
    });
    this.schedule();
    return true;
  }

  stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.queue.length = 0;
    return (this.stopping ??= this.inFlight ?? Promise.resolve());
  }
  onModuleDestroy(): Promise<void> {
    return this.stop();
  }

  private now(): number {
    try {
      return this.clock();
    } catch {
      return NaN;
    }
  }

  private schedule(): void {
    if (
      this.stopped ||
      this.timer !== undefined ||
      this.inFlight ||
      !this.queue.length
    )
      return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      // Defer execution until inFlight is assigned, including synchronous throws.
      this.inFlight = Promise.resolve()
        .then(() => this.tick())
        .finally(() => {
          this.inFlight = undefined;
          this.schedule();
        });
    }, this.options.intervalMs);
  }

  /** Finish a job for good: free its capacity, remember the key, log once. */
  private retire(job: Job, line?: string, warn = true): void {
    const key = JSON.stringify([job.senderId, job.sourceRequestId]);
    this.active.delete(key);
    this.retired.add(key);
    for (const oldest of this.retired) {
      if (this.retired.size <= MAX_RETIRED_KEYS) break;
      this.retired.delete(oldest);
    }
    if (line === undefined) return;
    if (warn) logger.warn(line);
    else logger.log(line);
  }

  private dropReason(job: Job, now: number): string | null {
    if (now < job.lastObservedAt) return 'clock_rollback';
    if (now - job.enqueuedAt >= this.options.maxAgeMs) return 'watch_expired';
    if (job.polls >= this.options.maxPolls) return 'max_polls';
    if (job.retryUntilMs !== undefined && now >= job.retryUntilMs)
      return 'send_window_closed';
    return null;
  }

  private async tick(): Promise<void> {
    if (this.stopped || !this.queue.length) return;
    const now = this.now();
    if (!Number.isFinite(now)) {
      const job = this.queue.shift();
      if (job) this.retire(job, dropped(job, 'clock_invalid'));
      return;
    }
    for (let i = 0; i < this.queue.length; ) {
      const job = this.queue[i];
      const reason = this.dropReason(job, now);
      if (reason === null) i++;
      else {
        this.queue.splice(i, 1);
        this.retire(job, dropped(job, reason));
      }
    }
    const index = this.queue.findIndex((job) => job.notBefore <= now);
    if (index < 0) return;
    const [job] = this.queue.splice(index, 1);
    job.lastObservedAt = now;
    job.polls++;
    let result: RestockApplyOutcome;
    try {
      result = await this.coordinator.applyOnce(
        job.senderId,
        job.sourceRequestId,
      );
    } catch {
      // Errors are terminal here; no send/ACK retry or ambiguous-state recovery.
      this.retire(job, dropped(job, 'coordinator_error'));
      return;
    }
    if (this.stopped) return;
    this.settle(job, result, now);
  }

  private settle(job: Job, result: RestockApplyOutcome, now: number): void {
    const reason = typeof result?.reason === 'string' ? result.reason : null;
    if (result?.sent === true)
      logger.log(
        `restock notice sent: ${label(job.senderId, job.sourceRequestId)}`,
      );
    const action = result?.action;
    if (action === 'pending') {
      // Waiting for the human decision is not a no-send branch; a HUMAN
      // conversation hold is, and is logged once while it lasts.
      if (reason !== null && reason !== 'decision_pending')
        this.noteHeld(job, reason, true);
      if (job.polls < this.options.maxPolls) {
        job.notBefore = now;
        this.queue.push(job);
      } else this.retire(job, dropped(job, 'max_polls'));
      return;
    }
    if (action === 'hold' && result.retry === true && result.sent !== true) {
      const until = result.retryUntilMs;
      if (typeof until === 'number' && Number.isFinite(until))
        job.retryUntilMs = until;
      this.noteHeld(job, reason ?? 'hold', true);
      const window = job.retryUntilMs;
      if (window !== undefined && now >= window) {
        this.retire(job, dropped(job, 'send_window_closed'));
      } else if (job.polls >= this.options.maxPolls) {
        this.retire(job, dropped(job, 'max_polls'));
      } else {
        job.notBefore = now + this.options.retryDelayMs;
        this.queue.push(job);
      }
      return;
    }
    if (action === 'ack_recorded') {
      this.retire(
        job,
        result.sent === true
          ? undefined
          : notSent(job, reason ?? 'acknowledged'),
        false,
      );
      return;
    }
    if (action === 'hold') {
      this.retire(
        job,
        result.sent === true
          ? `restock notice sent but not finished: reason=${reason ?? 'hold'} ${label(job.senderId, job.sourceRequestId)}`
          : notSent(job, reason ?? 'hold'),
      );
      return;
    }
    this.retire(job, dropped(job, 'unexpected_result'));
  }

  private noteHeld(job: Job, reason: string, retry: boolean): void {
    if (job.lastReason === reason) return;
    job.lastReason = reason;
    logger.warn(
      `restock notice held: reason=${reason} ${label(job.senderId, job.sourceRequestId)} retry=${retry ? 'yes' : 'no'}`,
    );
  }
}

function label(senderId: unknown, sourceRequestId: unknown): string {
  return `sender=${maskRestockSender(senderId)} request=${fingerprintRestockId('req', sourceRequestId)}`;
}
function dropped(job: Job, reason: string): string {
  return `restock notice dropped: reason=${reason} ${label(job.senderId, job.sourceRequestId)}`;
}
function notSent(job: Job, reason: string): string {
  return `restock notice not sent: reason=${reason} ${label(job.senderId, job.sourceRequestId)} retry=no`;
}
