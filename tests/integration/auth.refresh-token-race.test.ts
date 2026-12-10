import { describe, expect, it } from "vitest";
import { TokenService } from "@modules/auth/services/token.service";
import { PrismaAuthRepository } from "@modules/auth/infrastructure/repositories/prisma-auth.repository";
import type { TokenStorePort } from "@modules/auth/application/ports/token-store.port";
import {
  readCsrfSessionId,
  generateCsrfToken,
  isCsrfTokenForSession,
} from "@shared/utils/csrf-token";

function createTokenStore(): TokenStorePort {
  return {
    get: async () => null,
    set: async () => undefined,
    delete: async () => undefined,
    deleteIfValue: async () => false,
    getAndDelete: async () => null,
    setIfAbsent: async () => true,
    incrementWithExpiry: async () => 1,
  };
}

describe("Refresh token rotation race (integration)", () => {
  it("allows only one concurrent refresh request to rotate the same token", async () => {
    const repository = new PrismaAuthRepository();
    const service = new TokenService(repository, createTokenStore());

    const suffix = `${Date.now()}-${Math.random()}`;

    const user = await repository.createUser({
      email: `refresh-race-${suffix}@test.com`,
      password: "hashed",
      firstName: "Refresh",
      lastName: "Race",
    });

    const issued = await service.generateTokens(user);
    const originalSessionId = readCsrfSessionId(issued.accessToken, "access");
    expect(originalSessionId).toBeTruthy();
    expect(readCsrfSessionId(issued.refreshToken, "refresh")).toBe(
      originalSessionId,
    );
    const csrf = generateCsrfToken(originalSessionId!);

    const results = await Promise.allSettled([
      service.refreshToken(issued.refreshToken),
      service.refreshToken(issued.refreshToken),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");

    const rejected = results.filter((result) => result.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const succeeded =
      fulfilled[0].status === "fulfilled" ? fulfilled[0].value : null;

    expect(succeeded).not.toBeNull();
    expect(readCsrfSessionId(succeeded?.accessToken, "access")).toBe(
      originalSessionId,
    );
    expect(readCsrfSessionId(succeeded?.refreshToken, "refresh")).toBe(
      originalSessionId,
    );
    expect(isCsrfTokenForSession(csrf, originalSessionId!)).toBe(true);

    const anotherLogin = await service.generateTokens(user);
    const anotherSessionId = readCsrfSessionId(
      anotherLogin.accessToken,
      "access",
    );
    expect(anotherSessionId).not.toBe(originalSessionId);
    expect(isCsrfTokenForSession(csrf, anotherSessionId!)).toBe(false);

    const activeTokens = await repository.findActiveRefreshTokenByFamily(
      (await repository.findRefreshTokenWithUser(succeeded?.refreshToken ?? ""))
        ?.familyId ?? "",
    );

    expect(activeTokens).not.toBeNull();

    // A sequential retry with the already-rotated token must not revoke the
    // successor session while the 30-second replay grace period is active.
    await expect(service.refreshToken(issued.refreshToken)).rejects.toThrow(
      /already used/i,
    );

    const successor = await repository.findRefreshTokenWithUser(
      succeeded?.refreshToken ?? "",
    );
    expect(successor).not.toBeNull();
    expect(successor?.revokedAt).toBeNull();

    const stillActive = await repository.findActiveRefreshTokenByFamily(
      successor?.familyId ?? "",
    );
    expect(stillActive?.id).toBe(successor?.id);
  });
});
