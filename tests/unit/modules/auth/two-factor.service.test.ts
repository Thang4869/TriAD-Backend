import { beforeEach, describe, expect, it, vi } from "vitest";
import speakeasy from "speakeasy";
import { TwoFactorService } from "@modules/auth/services/two-factor.service";
import type { IAuthRepository } from "@modules/auth/application/ports/auth.repository.port";
import type { TokenService } from "@modules/auth/services/token.service";
import type { TokenStorePort } from "@modules/auth/application/ports/token-store.port";
import {
  ValidationError,
  AuthenticationError,
  ConflictError,
} from "@shared/errors/application-error";
import config from "@config";
import { encryptTotpSecret } from "@modules/auth/services/totp-secret.crypto";

const secret = "JBSWY3DPEHPK3PXP";
const user = {
  id: "user-1",
  email: "user@example.com",
  firstName: "Test",
  lastName: "User",
  role: "USER",
  is2FAEnabled: true,
  totpSecret: encryptTotpSecret(secret, config.TOTP_ENCRYPTION_KEY),
};
function setup(userResult: unknown = user, accepted = true) {
  const repository = {
    findUserById: vi.fn().mockResolvedValue(userResult),
    updateUser: vi.fn().mockResolvedValue(undefined),
  } as unknown as IAuthRepository;
  const tokenService = {
    getTwoFactorPreAuthUserId: vi.fn().mockResolvedValue("user-1"),
    consumeTwoFactorPreAuthToken: vi.fn().mockResolvedValue("user-1"),
    revokeGeneratedSession: vi.fn().mockResolvedValue(undefined),
    generateTokens: vi
      .fn()
      .mockResolvedValue({ accessToken: "a", refreshToken: "r", user }),
  } as unknown as TokenService;
  const tokenStore = {
    setIfAbsent: vi.fn(async (key: string) =>
      key.includes("auth:2fa:verify-lock:") ? true : accepted,
    ),
    deleteIfValue: vi.fn().mockResolvedValue(true),
    incrementWithExpiry: vi.fn().mockResolvedValue(1),
  } as unknown as TokenStorePort;
  return {
    service: new TwoFactorService(repository, tokenService, tokenStore),
    repository,
    tokenService,
    tokenStore,
  };
}
function validCode() {
  return speakeasy.totp({
    secret,
    encoding: "base32",
    time: Math.floor(Date.now() / 1000),
  });
}

describe("TwoFactorService uncovered branches", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rejects enabling 2FA for an unknown user", async () => {
    const { service, repository } = setup(null);
    await expect(service.enable2FA("missing")).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(repository.updateUser).not.toHaveBeenCalled();
  });

  it("prevents replacing an active 2FA secret", async () => {
    const activeUser = { ...user, is2FAEnabled: true };
    const { service, repository } = setup(activeUser);

    await expect(service.enable2FA("user-1")).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(repository.updateUser).not.toHaveBeenCalled();
    expect(activeUser.totpSecret).toBe(user.totpSecret);
    expect(activeUser.is2FAEnabled).toBe(true);
  });

  it("stores an encrypted secret while leaving 2FA disabled until verified", async () => {
    const { service, repository } = setup({
      ...user,
      is2FAEnabled: false,
      totpSecret: null,
    });
    const result = await service.enable2FA("user-1");
    expect(result.secret).toBeTruthy();
    expect(repository.updateUser).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        is2FAEnabled: false,
        totpSecret: expect.any(String),
      }),
    );
  });

  it("rejects verification when the user has no 2FA secret", async () => {
    const { service } = setup({ ...user, totpSecret: null });
    await expect(service.verify2FA("user-1", "123456")).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it("rejects an invalid setup TOTP", async () => {
    const { service, repository } = setup();
    await expect(service.verify2FA("user-1", "000000")).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(repository.updateUser).not.toHaveBeenCalled();
  });

  it("enables 2FA after a valid setup code", async () => {
    const { service, repository } = setup({
      ...user,
      is2FAEnabled: false,
    });

    await expect(service.verify2FA("user-1", validCode())).resolves.toEqual({
      enabled: true,
    });

    expect(repository.updateUser).toHaveBeenCalledWith("user-1", {
      is2FAEnabled: true,
    });
  });

  it("disables 2FA only after a valid current TOTP and clears the stored secret", async () => {
    const { service, repository } = setup();
    await expect(service.disable2FA("user-1", validCode())).resolves.toEqual({
      enabled: false,
    });
    expect(repository.updateUser).toHaveBeenCalledWith("user-1", {
      is2FAEnabled: false,
      totpSecret: null,
    });
  });

  it("rejects disabling 2FA with an invalid TOTP", async () => {
    const { service, repository } = setup();
    await expect(service.disable2FA("user-1", "000000")).rejects.toBeInstanceOf(
      AuthenticationError,
    );
    expect(repository.updateUser).not.toHaveBeenCalled();
  });

  it("rejects a replayed TOTP when disabling 2FA", async () => {
    const { service, repository, tokenStore } = setup(user, false);
    await expect(service.disable2FA("user-1", validCode())).rejects.toThrow(
      "already used",
    );
    expect(tokenStore.setIfAbsent).toHaveBeenCalledWith(
      expect.stringMatching(/^auth:2fa:totp:user-1:\d+$/),
      expect.any(String),
      90,
    );
    expect(repository.updateUser).not.toHaveBeenCalled();
  });

  it("rejects disabling 2FA when it is not enabled", async () => {
    const { service, repository } = setup({ ...user, is2FAEnabled: false });
    await expect(
      service.disable2FA("user-1", validCode()),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(repository.updateUser).not.toHaveBeenCalled();
  });

  it("rejects login verification when the account no longer has 2FA enabled", async () => {
    const { service, tokenStore } = setup({ ...user, is2FAEnabled: false });
    await expect(
      service.verifyTOTP("pre-auth", validCode()),
    ).rejects.toBeInstanceOf(AuthenticationError);
    expect(tokenStore.setIfAbsent).not.toHaveBeenCalled();
  });

  it("rejects a replayed TOTP before generating tokens", async () => {
    const { service, tokenService, tokenStore } = setup(user, false);
    await expect(service.verifyTOTP("pre-auth", validCode())).rejects.toThrow(
      "already used",
    );
    expect(tokenStore.setIfAbsent).toHaveBeenCalledWith(
      expect.stringContaining("auth:2fa:totp:user-1:"),
      expect.any(String),
      90,
    );
    expect(tokenService.generateTokens).not.toHaveBeenCalled();
  });

  it("keys a previous-window TOTP by its matched timestep", async () => {
    const currentTime = Math.floor(Date.now() / 30_000) * 30_000 + 1_000;
    const currentTimeStep = Math.floor(currentTime / 30_000);
    const matchedTimeStep = currentTimeStep - 1;
    const token = speakeasy.totp({
      secret,
      encoding: "base32",
      time: matchedTimeStep * 30,
    });
    const { service, tokenStore } = setup(user, true);

    vi.useFakeTimers();
    vi.setSystemTime(currentTime);
    try {
      await service.verifyTOTP("pre-auth", token);
    } finally {
      vi.useRealTimers();
    }

    expect(tokenStore.setIfAbsent).toHaveBeenCalledWith(
      `auth:2fa:totp:user-1:${matchedTimeStep}`,
      expect.any(String),
      90,
    );
  });
});

describe("TwoFactorService successful and fallback paths", () => {
  it("returns an empty otpauth URL when the authenticator omits it", async () => {
    const generateSecret = vi
      .spyOn(speakeasy, "generateSecret")
      .mockReturnValue({ base32: secret } as ReturnType<
        typeof speakeasy.generateSecret
      >);
    try {
      const { service } = setup({ ...user, is2FAEnabled: false });
      const result = await service.enable2FA("user-1");
      expect(result).toEqual({ otpauthUrl: "", secret });
    } finally {
      generateSecret.mockRestore();
    }
  });

  it("rejects setup verification when the user no longer exists", async () => {
    const { service, repository } = setup(null);

    await expect(
      service.verify2FA("missing", validCode()),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(repository.updateUser).not.toHaveBeenCalled();
  });

  it("rejects login verification when the user has no stored TOTP secret", async () => {
    const { service, tokenStore } = setup({ ...user, totpSecret: null });

    await expect(
      service.verifyTOTP("pre-auth", validCode()),
    ).rejects.toBeInstanceOf(AuthenticationError);
    expect(tokenStore.setIfAbsent).not.toHaveBeenCalled();
  });

  it("rejects login verification when the TOTP code is invalid", async () => {
    const { service, tokenStore, tokenService } = setup(user);

    await expect(
      service.verifyTOTP("pre-auth", "000000"),
    ).rejects.toBeInstanceOf(AuthenticationError);
    expect(tokenStore.setIfAbsent).not.toHaveBeenCalled();
    expect(tokenService.consumeTwoFactorPreAuthToken).not.toHaveBeenCalled();
    expect(tokenService.generateTokens).not.toHaveBeenCalled();
  });

  it("consumes a valid TOTP once and issues tokens", async () => {
    const { service, tokenStore, tokenService } = setup(user, true);

    await expect(service.verifyTOTP("pre-auth", validCode())).resolves.toEqual({
      accessToken: "a",
      refreshToken: "r",
      user,
    });

    expect(tokenStore.setIfAbsent).toHaveBeenCalledWith(
      expect.stringMatching(/^auth:2fa:totp:user-1:\d+$/),
      expect.any(String),
      90,
    );
    expect(tokenService.generateTokens).toHaveBeenCalledWith(user);
  });
  it("does not consume the challenge when replay protection rejects the code", async () => {
    const { service, tokenService } = setup(user, false);
    await expect(
      service.verifyTOTP("challenge-2", validCode()),
    ).rejects.toThrow("already used");
    expect(tokenService.consumeTwoFactorPreAuthToken).not.toHaveBeenCalled();
    expect(tokenService.generateTokens).not.toHaveBeenCalled();
  });

  it("preserves the challenge when session issuance fails", async () => {
    const { service, tokenService, tokenStore } = setup();
    vi.mocked(tokenService.generateTokens).mockRejectedValue(
      new Error("database unavailable"),
    );
    await expect(
      service.verifyTOTP("challenge-2", validCode()),
    ).rejects.toThrow("database unavailable");
    expect(tokenService.consumeTwoFactorPreAuthToken).not.toHaveBeenCalled();
    expect(tokenStore.deleteIfValue).toHaveBeenCalledWith(
      expect.stringMatching(/^auth:2fa:totp:user-1:/),
      expect.any(String),
    );
  });

  it("does not consume the challenge when Redis cannot reserve replay protection", async () => {
    const { service, tokenService, tokenStore } = setup();
    vi.mocked(tokenStore.setIfAbsent)
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(new Error("Redis unavailable"));
    await expect(
      service.verifyTOTP("challenge-2", validCode()),
    ).rejects.toThrow("Redis unavailable");
    expect(tokenService.consumeTwoFactorPreAuthToken).not.toHaveBeenCalled();
    expect(tokenService.generateTokens).not.toHaveBeenCalled();
  });

  it("revokes an undisclosed session when challenge consumption fails", async () => {
    const { service, tokenService } = setup();
    vi.mocked(tokenService.consumeTwoFactorPreAuthToken).mockRejectedValue(
      new Error("Redis unavailable"),
    );
    await expect(service.verifyTOTP("challenge-2", validCode())).rejects.toThrow("Redis unavailable");
    expect(tokenService.revokeGeneratedSession).toHaveBeenCalledWith("r");
  });

  it("rejects a concurrent request for the same challenge", async () => {
    const { service, tokenService, tokenStore } = setup();
    vi.mocked(tokenStore.setIfAbsent).mockResolvedValueOnce(false);
    await expect(
      service.verifyTOTP("challenge-2", validCode()),
    ).rejects.toThrow("already in progress");
    expect(tokenService.generateTokens).not.toHaveBeenCalled();
  });

  it("verifies an email-recovery TOTP and prevents replay", async () => {
    const { service, tokenStore, tokenService } = setup(user, true);

    await expect(
      service.verifyRecoveryTOTP("user-1", validCode()),
    ).resolves.toBeUndefined();

    expect(tokenStore.setIfAbsent).toHaveBeenCalledWith(
      expect.stringMatching(/^auth:2fa:totp:user-1:\d+$/),
      expect.any(String),
      90,
    );
    expect(tokenService.generateTokens).not.toHaveBeenCalled();
  });

  it("rejects an invalid or replayed recovery TOTP", async () => {
    const invalid = setup(user, true);
    await expect(
      invalid.service.verifyRecoveryTOTP("user-1", "000000"),
    ).rejects.toBeInstanceOf(AuthenticationError);

    const replayed = setup(user, false);
    await expect(
      replayed.service.verifyRecoveryTOTP("user-1", validCode()),
    ).rejects.toThrow("already used");
  });

  it("does not allow recovery TOTP when 2FA is no longer enabled", async () => {
    const { service, tokenStore } = setup({ ...user, is2FAEnabled: false });
    await expect(
      service.verifyRecoveryTOTP("user-1", validCode()),
    ).rejects.toBeInstanceOf(AuthenticationError);
    expect(tokenStore.setIfAbsent).not.toHaveBeenCalled();
  });
});
