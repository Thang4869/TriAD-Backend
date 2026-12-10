import { afterEach, describe, expect, it, vi } from "vitest";
import { SupportTicketArchiveScheduler } from "@modules/support/application/services/support-ticket-archive.scheduler";

describe("SupportTicketArchiveScheduler", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("runs once on startup and then at the configured interval", async () => {
    vi.useFakeTimers();
    const archiveExpiredTickets = vi.fn().mockResolvedValue({ count: 2 });
    const scheduler = new SupportTicketArchiveScheduler(
      { archiveExpiredTickets },
      1_000,
    );

    scheduler.start();
    scheduler.start();
    expect(archiveExpiredTickets).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(archiveExpiredTickets).toHaveBeenCalledTimes(2);

    await scheduler.stop();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(archiveExpiredTickets).toHaveBeenCalledTimes(2);
  });

  it("does not overlap archive cycles while a previous cycle is running", async () => {
    vi.useFakeTimers();
    const pendingArchives: Array<(value: { count: number }) => void> = [];
    const archiveExpiredTickets = vi.fn(
      () =>
        new Promise<{ count: number }>((resolve) => {
          pendingArchives.push(resolve);
        }),
    );
    const scheduler = new SupportTicketArchiveScheduler(
      { archiveExpiredTickets },
      1_000,
    );

    scheduler.start();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(archiveExpiredTickets).toHaveBeenCalledTimes(1);

    pendingArchives[0]({ count: 0 });
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(archiveExpiredTickets).toHaveBeenCalledTimes(2);

    pendingArchives[1]({ count: 0 });
    await Promise.resolve();
    await Promise.resolve();
    await scheduler.stop();
  });

  it("rejects invalid scheduling intervals", () => {
    expect(
      () =>
        new SupportTicketArchiveScheduler(
          { archiveExpiredTickets: vi.fn() },
          0,
        ),
    ).toThrow(RangeError);
  });
});
