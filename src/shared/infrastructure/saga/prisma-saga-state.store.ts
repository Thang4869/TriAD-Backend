import prisma from "@core/database/prisma";
import type { SagaStateStore } from "@shared/application/saga/saga-state";
import { toPrismaJsonInput } from "@shared/infrastructure/prisma-json";
import type { ZodType } from "zod";

type SagaStateWithStep = {
  step?: string;
};

export class PrismaSagaStateStore<
  TState extends SagaStateWithStep,
> implements SagaStateStore<TState> {
  constructor(
    private readonly sagaType: string,
    private readonly stateSchema: ZodType<TState>,
  ) {}

  async load(sagaId: string): Promise<TState | undefined> {
    const record = await prisma.sagaState.findUnique({
      where: { id: sagaId },
    });

    if (!record || record.sagaType !== this.sagaType) {
      return undefined;
    }

    return this.stateSchema.parse(record.state);
  }

  async save(sagaId: string, state: TState): Promise<void> {
    const validatedState = this.stateSchema.parse(state);
    const jsonState = toPrismaJsonInput(validatedState);
    const completedAt =
      validatedState.step === "COMPLETED" ||
      validatedState.step === "COMPENSATED"
        ? new Date()
        : null;

    await prisma.sagaState.upsert({
      where: { id: sagaId },
      create: {
        id: sagaId,
        sagaType: this.sagaType,
        state: jsonState,
        completedAt,
      },
      update: {
        state: jsonState,
        completedAt,
        version: { increment: 1 },
      },
    });
  }
}
