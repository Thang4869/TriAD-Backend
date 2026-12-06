import { DomainEvent } from "../events/domain-event";
import crypto from "crypto";

type EventHandler<T extends DomainEvent = DomainEvent> = (
  event: T,
) => Promise<void> | void;

interface HandlerEntry {
  name: string;
  fn: EventHandler<DomainEvent>;
}

export type HandlerExecutionClaim = "CLAIMED" | "SUCCEEDED" | "BUSY";

export interface HandlerExecutionTracker {
  claimExecution(
    eventId: string,
    handlerName: string,
    owner: string,
    leaseSeconds: number,
  ): Promise<HandlerExecutionClaim>;
  renewExecution(
    eventId: string,
    handlerName: string,
    owner: string,
    leaseSeconds: number,
  ): Promise<boolean>;
  recordResult(
    eventId: string,
    handlerName: string,
    owner: string,
    result: { success: true } | { success: false; error: string },
  ): Promise<boolean>;
}

export interface PublishOptions {
  eventId?: string;
  tracker?: HandlerExecutionTracker;
}

export interface PublishResult {
  success: boolean;
  failedHandlers: string[];
}

const HANDLER_EXECUTION_LEASE_SECONDS = 60;

export class EventBus {
  private readonly handlers: Map<string, HandlerEntry[]> = new Map();

  constructor() {}

  /**
   * @param handlerName Định danh ỔN ĐỊNH của handler (không đổi giữa các lần
   * deploy) — dùng làm khóa idempotency cùng với eventId. KHÔNG dùng
   * `fn.name` của một arrow function/bound method vì có thể bị minify hoặc
   * đổi tên khi refactor; hãy truyền một chuỗi literal rõ ràng, ví dụ
   * `"OrderPlacedHandler"`.
   */
  subscribe<T extends DomainEvent>(
    eventName: string,
    handlerName: string,
    handler: EventHandler<T>,
  ): void {
    if (!this.handlers.has(eventName)) {
      this.handlers.set(eventName, []);
    }
    this.handlers
      .get(eventName)!
      .push({ name: handlerName, fn: handler as EventHandler<DomainEvent> });
  }

  async publish(
    event: DomainEvent,
    options: PublishOptions = {},
  ): Promise<PublishResult> {
    const handlers = this.handlers.get(event.eventName) || [];
    const { eventId, tracker } = options;

    const results = await Promise.allSettled(
      handlers.map(async ({ name, fn }) => {
        let executionOwner: string | undefined;
        let heartbeat: NodeJS.Timeout | undefined;
        let ownershipLost = false;

        if (eventId && tracker) {
          executionOwner = crypto.randomUUID();
          const claimed = await tracker.claimExecution(
            eventId,
            name,
            executionOwner,
            HANDLER_EXECUTION_LEASE_SECONDS,
          );
          if (claimed === "SUCCEEDED") return;
          if (claimed === "BUSY") {
            throw new Error(
              `Handler execution is already in progress: ${name}`,
            );
          }

          heartbeat = setInterval(
            () => {
              void tracker
                .renewExecution(
                  eventId,
                  name,
                  executionOwner!,
                  HANDLER_EXECUTION_LEASE_SECONDS,
                )
                .then((renewed) => {
                  if (!renewed) ownershipLost = true;
                })
                .catch(() => {
                  ownershipLost = true;
                });
            },
            (HANDLER_EXECUTION_LEASE_SECONDS * 1000) / 3,
          ).unref();
        }

        try {
          await fn(event);
          if (ownershipLost) {
            throw new Error(`Lost execution lease for handler ${name}`);
          }
        } catch (error) {
          if (heartbeat) clearInterval(heartbeat);
          if (eventId && tracker && executionOwner && !ownershipLost) {
            await tracker.recordResult(eventId, name, executionOwner, {
              success: false,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          throw error;
        } finally {
          if (heartbeat) clearInterval(heartbeat);
        }

        if (eventId && tracker && executionOwner) {
          const recorded = await tracker.recordResult(
            eventId,
            name,
            executionOwner,
            { success: true },
          );
          if (!recorded) {
            throw new Error(`Lost execution ownership for handler ${name}`);
          }
        }
      }),
    );

    const failedHandlers = handlers
      .filter((_, index) => results[index].status === "rejected")
      .map(({ name }) => name);

    return {
      success: failedHandlers.length === 0,
      failedHandlers,
    };
  }
}
