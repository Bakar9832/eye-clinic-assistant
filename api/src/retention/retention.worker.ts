import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { EvaluationsService } from '../evaluations/evaluations.service.js';
import { RetentionService } from './retention.service.js';

/**
 * Runs the cleanup when the API starts and then every RETENTION_EVERY_HOURS (default 24).
 * Starting with a run means a PC that is switched off at night still gets cleaned.
 * 0 switches it off: tests and evals do.
 */
@Injectable()
export class RetentionWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Retention');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly retention: RetentionService,
    private readonly evaluations: EvaluationsService,
  ) {}

  onApplicationBootstrap() {
    const hours = Number(process.env.RETENTION_EVERY_HOURS ?? 24);
    if (!(hours > 0)) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), hours * 3_600_000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  private async tick() {
    try {
      const deleted = await this.retention.runOnce();
      this.logger.log(`Deleted ${deleted.chats} chat(s), ${deleted.handoffs} handoff(s), ${deleted.loginCodes} login code(s), ${deleted.loginFailures} failed login(s), ${deleted.guardrailEvents} guardrail event(s), ${deleted.sessions} session(s)`);
    } catch (error) {
      this.logger.error(`Cleanup failed: ${(error as Error).message}`);
    }
    // Apart from the clinic's own cleanup: neither may stop the other.
    try {
      const refreshed = await this.evaluations.refreshMetrics();
      if (refreshed) this.logger.log(`Worked out the numbers of ${refreshed} evaluation run(s) again`);
      const days = evaluationRetentionDays(process.env.EVAL_RETENTION_DAYS);
      if (days) this.logger.log(`Deleted ${await this.evaluations.deleteOldRuns(days)} old evaluation run(s)`);
    } catch (error) {
      this.logger.error(`Evaluation cleanup failed: ${(error as Error).message}`);
    }
  }
}

/** Days to keep evaluation runs. Empty, 0 or anything that isn't a whole number keeps them all. */
export function evaluationRetentionDays(setting: string | undefined): number | null {
  return /^[1-9]\d{0,4}$/.test(setting?.trim() ?? '') ? Number(setting) : null;
}
