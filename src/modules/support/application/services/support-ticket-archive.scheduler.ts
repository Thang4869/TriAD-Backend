import { logger } from "@core/logger/winston";

const DEFAULT_INTERVAL_MS = 60 * 60 * 1000;

export interface SupportTicketArchiver {
  archiveExpiredTickets(now?: Date): Promise<{ count: number }>;
}

export class SupportTicketArchiveScheduler {
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly supportService: SupportTicketArchiver,
    private readonly intervalMs = DEFAULT_INTERVAL_MS,
  ) {
    if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
      throw new RangeError(
        "Archive scheduler interval must be a positive integer",
      );
    }
  }

  start(): void {
    if (this.timer) return;

    this.timer = setInterval(() => {
      void this.runOnce();
    }, this.intervalMs);
    this.timer.unref();

    void this.runOnce();
    logger.info("Support ticket archive scheduler started", {
      intervalMs: this.intervalMs,
    });
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.inFlight) await this.inFlight;
    logger.info("Support ticket archive scheduler stopped");
  }

  runOnce(): Promise<void> {
    if (this.inFlight) return this.inFlight;

    this.inFlight = this.supportService
      .archiveExpiredTickets()
      .then(({ count }) => {
        if (count > 0) {
          logger.info("Expired support tickets archived", { count });
        }
      })
      .catch((error: unknown) => {
        logger.error("Support ticket archive cycle failed", {
          error: error instanceof Error ? error.message : "UNKNOWN_ERROR",
        });
      })
      .finally(() => {
        this.inFlight = null;
      });

    return this.inFlight;
  }
}
