import type { Prisma } from "@prisma/client";
import { z } from "zod";

const jsonValueSchema = z.json();

/**
 * Validate values before crossing the application-to-Prisma JSON boundary.
 * Prisma JSON columns cannot accept a top-level JSON null as InputJsonValue.
 */
export function toPrismaJsonInput(value: unknown): Prisma.InputJsonValue {
  const parsed = jsonValueSchema.parse(value);
  if (parsed === null) {
    throw new TypeError("Prisma JSON input cannot be null");
  }
  return parsed as Prisma.InputJsonValue;
}
