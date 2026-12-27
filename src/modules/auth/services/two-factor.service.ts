import speakeasy from "speakeasy";
import crypto from "crypto";
import {
  ValidationError,
  AuthenticationError,
  ConflictError,
} from "@shared/errors/application-error";
import { TokenStorePort } from "../application/ports/token-store.port";
import type { IAuthRepository } from "../application/ports/auth.repository.port";
import { TokenService } from "./token.service";
import { AuthUserResponse } from "../auth.mapper";
import config from "@config";
import { decryptTotpSecret, encryptTotpSecret } from "./totp-secret.crypto";

export class TwoFactorService {
  constructor(
    private readonly authRepository: IAuthRepository,
    private readonly tokenService: TokenService,
    private readonly tokenStore: TokenStorePort,
  ) {}

  async enable2FA(
    userId: string,
  ): Promise<{ otpauthUrl: string; secret: string }> {
    const user = await this.authRepository.findUserById(userId);
    if (!user) {
      throw new ValidationError("User not found");
    }
    if (user.is2FAEnabled) {
      throw new ConflictError("2FA is already enabled");
    }

    const issuer = config.TOTP_ISSUER;
    const secret = speakeasy.generateSecret({
      name: `${issuer}:${user.email}`,
      issuer,
    });

    await this.authRepository.updateUser(userId, {
      totpSecret: encryptTotpSecret(secret.base32, config.TOTP_ENCRYPTION_KEY),
      is2FAEnabled: false,
    });

    return {
      otpauthUrl: secret.otpauth_url ?? "",
      secret: secret.base32,
    };
  }

  async verify2FA(
    userId: string,
    token: string,
  ): Promise<{ enabled: boolean }> {
    const user = await this.authRepository.findUserById(userId);
    if (!user || !user.totpSecret) {
      throw new ValidationError("2FA not set up");
    }

    const totpSecret = decryptTotpSecret(
      user.totpSecret,
      config.TOTP_ENCRYPTION_KEY,
    );
    if (this.getTotpDelta(totpSecret, token) === null) {
      throw new ValidationError("Invalid TOTP token");
    }

    await this.authRepository.updateUser(userId, { is2FAEnabled: true });
    return { enabled: true };
  }

  async disable2FA(userId: string, token: string): Promise<{ enabled: false }> {
    const user = await this.authRepository.findUserById(userId);
    if (!user || !user.totpSecret || !user.is2FAEnabled) {
      throw new ValidationError("2FA is not enabled");
    }

    const totpSecret = decryptTotpSecret(
      user.totpSecret,
      config.TOTP_ENCRYPTION_KEY,
    );
    const currentTime = Date.now() / 1000;
    const delta = this.getTotpDelta(totpSecret, token, currentTime);
    if (delta === null) {
      throw new AuthenticationError("Invalid TOTP token");
    }

    const matchedTimeStep = Math.floor(currentTime / 30) + delta;
    const replayKey = `auth:2fa:totp:${userId}:${matchedTimeStep}`;
    const accepted = await this.tokenStore.setIfAbsent(replayKey, "1", 90);
    if (!accepted) {
      throw new AuthenticationError("TOTP token already used");
    }

    await this.authRepository.updateUser(userId, {
      is2FAEnabled: false,
      totpSecret: null,
    });
    return { enabled: false };
  }

  async verifyRecoveryTOTP(userId: string, token: string): Promise<void> {
    const user = await this.authRepository.findUserById(userId);
    if (
      !user ||
      user.isSuspended ||
      user.deletedAt ||
      !user.totpSecret ||
      !user.is2FAEnabled
    ) {
      throw new AuthenticationError(
        "2FA is not enabled or account is unavailable",
      );
    }

    const totpSecret = decryptTotpSecret(
      user.totpSecret,
      config.TOTP_ENCRYPTION_KEY,
    );
    const currentTime = Date.now() / 1000;
    const delta = this.getTotpDelta(totpSecret, token, currentTime);
    if (delta === null) throw new AuthenticationError("Invalid TOTP token");

    const matchedTimeStep = Math.floor(currentTime / 30) + delta;
    const replayKey = "auth:2fa:totp:" + userId + ":" + matchedTimeStep;
    const accepted = await this.tokenStore.setIfAbsent(replayKey, "1", 90);
    if (!accepted) throw new AuthenticationError("TOTP token already used");
  }

  async verifyTOTP(
    preAuthToken: string,
    token: string,
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    user: AuthUserResponse;
  }> {
    const userId =
      await this.tokenService.getTwoFactorPreAuthUserId(preAuthToken);
    const user = await this.authRepository.findUserById(userId);
    if (
      !user ||
      user.isSuspended ||
      user.deletedAt ||
      !user.totpSecret ||
      !user.is2FAEnabled
    ) {
      throw new AuthenticationError(
        "2FA is not enabled or account is unavailable",
      );
    }

    const totpSecret = decryptTotpSecret(
      user.totpSecret,
      config.TOTP_ENCRYPTION_KEY,
    );
    const currentTime = Date.now() / 1000;
    const delta = this.getTotpDelta(totpSecret, token, currentTime);
    if (delta === null) {
      throw new AuthenticationError("Invalid TOTP token");
    }

    const challengeDigest = crypto
      .createHash("sha256")
      .update(preAuthToken)
      .digest("hex");
    const lockKey = `auth:2fa:verify-lock:${challengeDigest}`;
    const lockOwner = crypto.randomUUID();
    // The lease outlives the five-minute pre-auth token.
    const locked = await this.tokenStore.setIfAbsent(lockKey, lockOwner, 310);
    if (!locked) {
      throw new AuthenticationError("Verification already in progress");
    }

    try {
      // Recheck under the lock: another request may have completed meanwhile.
      if (
        (await this.tokenService.getTwoFactorPreAuthUserId(preAuthToken)) !==
        userId
      ) {
        throw new AuthenticationError("Invalid pre-authentication token");
      }

      const matchedTimeStep = Math.floor(currentTime / 30) + delta;
      const replayKey = `auth:2fa:totp:${userId}:${matchedTimeStep}`;
      const replayOwner = crypto.randomUUID();
      const accepted = await this.tokenStore.setIfAbsent(
        replayKey,
        replayOwner,
        90,
      );
      if (!accepted) {
        throw new AuthenticationError("TOTP token already used");
      }

      let session: Awaited<ReturnType<TokenService["generateTokens"]>>;
      try {
        session = await this.tokenService.generateTokens(user);
      } catch (error) {
        // Only the owner may release a reservation after session issuance fails.
        await this.tokenStore.deleteIfValue(replayKey, replayOwner);
        throw error;
      }

      try {
        const consumedUserId =
          await this.tokenService.consumeTwoFactorPreAuthToken(preAuthToken);
        if (consumedUserId !== userId) {
          throw new AuthenticationError("Invalid pre-authentication token");
        }
      } catch (error) {
        // Consumption can be ambiguous. Revoke the undisclosed session and
        // retain replay protection rather than risk issuing a second session.
        await this.tokenService.revokeGeneratedSession(session.refreshToken);
        throw error;
      }

      return session;
    } finally {
      try {
        await this.tokenStore.deleteIfValue(lockKey, lockOwner);
      } catch {
        // The lease expires automatically; never expose a successful session as failed.
      }
    }
  }

  private getTotpDelta(
    secret: string,
    token: string,
    time = Date.now() / 1000,
  ): number | null {
    const verification = speakeasy.totp.verifyDelta({
      secret,
      encoding: "base32",
      token,
      time,
      window: 1,
    });

    return verification?.delta ?? null;
  }
}
