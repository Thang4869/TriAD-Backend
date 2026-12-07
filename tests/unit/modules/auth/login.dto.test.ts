import { describe, expect, it } from "vitest";
import { disable2FASchema, verify2FASchema } from "@modules/auth/dto";

describe("2FA request schemas", () => {
  it("accepts an authenticated disable request with only a six-digit token", () => {
    expect(
      disable2FASchema.safeParse({ body: { token: "123456" } }).success,
    ).toBe(true);
  });

  it("rejects a disable request without a six-digit token", () => {
    expect(disable2FASchema.safeParse({ body: {} }).success).toBe(false);
    expect(
      disable2FASchema.safeParse({ body: { token: "12345" } }).success,
    ).toBe(false);
    expect(
      disable2FASchema.safeParse({ body: { token: "12ab56" } }).success,
    ).toBe(false);
  });

  it("continues requiring the pre-auth token for login verification", () => {
    expect(
      verify2FASchema.safeParse({
        body: { preAuthToken: "pre-auth", token: "123456" },
      }).success,
    ).toBe(true);
    expect(
      verify2FASchema.safeParse({ body: { token: "123456" } }).success,
    ).toBe(false);
  });
});
