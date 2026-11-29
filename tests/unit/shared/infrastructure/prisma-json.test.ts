import { describe, expect, it } from "vitest";
import { toPrismaJsonInput } from "@shared/infrastructure/prisma-json";

describe("toPrismaJsonInput", () => {
  it("accepts JSON-compatible objects and arrays", () => {
    expect(
      toPrismaJsonInput({
        actor: "admin",
        tags: ["product", "update"],
        count: 2,
        enabled: true,
        optional: null,
      }),
    ).toEqual({
      actor: "admin",
      tags: ["product", "update"],
      count: 2,
      enabled: true,
      optional: null,
    });
  });

  it.each([undefined, () => "not-json", 1n])(
    "rejects non-JSON values",
    (value) => {
      expect(() => toPrismaJsonInput(value)).toThrow();
    },
  );

  it("rejects top-level JSON null for Prisma InputJsonValue", () => {
    expect(() => toPrismaJsonInput(null)).toThrow(
      "Prisma JSON input cannot be null",
    );
  });
});
