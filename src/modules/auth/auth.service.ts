import crypto from "crypto";
import { TokenStorePort } from "./application/ports/token-store.port";
import { AuthUser } from "./application/ports/auth-user";
import {
  ValidationError,
  AuthenticationError,
} from "@shared/errors/application-error";
import { hashPassword, comparePassword } from "@shared/utils/bcrypt";
import type {
  CreateUserData,
  IAuthRepository,
} from "./application/ports/auth.repository.port";
import { EmailService } from "@shared/services/email.service";
import { TokenService } from "./services/token.service";
import { TwoFactorService } from "./services/two-factor.service";
import { AuthUserResponse, toAuthUserResponse } from "./auth.mapper";
import config from "@config";
import { logger } from "@core/logger/winston";
import type { AuditService } from "@modules/admin/audit/application/audit.service";
import type { OAuthIdentity } from "./application/ports/oauth-identity";
import {
  OAuthIdentityUntrustedError,
  OAuthAccountDeletedError,
} from "./application/errors/oauth-identity.errors";
import { VerificationEmailResendRequestedEvent } from "@shared/domain/events/user-events";

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  user: AuthUserResponse;
}

export interface TwoFactorRequired {
  requires2FA: true;
  preAuthToken: string;
  message: string;
}

export class AuthService {
  constructor(
    private readonly repository: IAuthRepository,
    private readonly emailService: EmailService,
    private readonly tokenService: TokenService,
    private readonly twoFactorService: TwoFactorService,
    private readonly tokenStore: TokenStorePort,
    private readonly auditService?: AuditService,
  ) {}

  async generateTokens(user: AuthUser) {
    return this.tokenService.generateTokens(user);
  }

  async register(data: CreateUserData) {
    const existing = await this.repository.findUserByEmail(data.email);
    if (existing)
      throw new ValidationError(
        existing.deletedAt
          ? "This email belongs to a soft-deleted account. Submit a Support Center recovery request."
          : "Email already registered",
      );

    const hashedPassword = await hashPassword(data.password);
    const createdUser = await this.repository.createUser({
      ...data,
      password: hashedPassword,
    });

    // User, cart and the registration event commit atomically.
    // The outbox handler enqueues verification email asynchronously, so no
    // crash window exists between the DB commit and initial email enqueue.
    return {
      user: toAuthUserResponse(createdUser),
      message:
        "Registered successfully. Please check your email to verify your account.",
    };
  }

  async verifyEmail(token: string) {
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const verifiedUser = await this.repository.consumeEmailVerificationToken(
      tokenHash,
      new Date(),
    );

    if (!verifiedUser) {
      throw new ValidationError(
        "Verification link is invalid, expired, or already used",
      );
    }

    if (verifiedUser.is2FAEnabled) {
      return this.createTwoFactorChallenge(verifiedUser.id);
    }

    return this.tokenService.generateTokens(verifiedUser);
  }

  async resendVerificationEmail(email: string) {
    const user = await this.repository.findUserByEmail(email);
    if (user && !user.isVerified && !user.isSuspended && !user.deletedAt) {
      const event = new VerificationEmailResendRequestedEvent(user.id);
      const token = crypto
        .createHmac("sha256", config.JWT_PREAUTH_SECRET)
        .update(
          `verification-resend:v1:${event.aggregateId}:${event.requestId}`,
        )
        .digest("hex");
      const tokenHash = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");

      await this.repository.persistVerificationEmailResend(
        user.id,
        tokenHash,
        new Date(event.occurredAt.getTime() + 15 * 60 * 1000),
        event,
      );
    }
    return {
      message:
        "If that account exists and is not verified yet, a new verification email has been sent.",
    };
  }

  async requestPasswordReset(input: {
    email: string;
    fullName?: string;
    phone?: string;
  }): Promise<{ message: string }> {
    const email = input.email.trim().toLowerCase();
    const genericMessage =
      "Nếu thông tin tài khoản khớp, mã xác minh sẽ được gửi đến email đã đăng ký.";
    const user = await this.repository.findUserByEmail(email);
    if (!user || !user.isVerified || user.isSuspended || user.deletedAt) {
      return { message: genericMessage };
    }

    const normalizeIdentity = (value: string) =>
      value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase();
    if (
      input.fullName &&
      normalizeIdentity(input.fullName) !==
        normalizeIdentity(user.firstName + " " + user.lastName)
    ) {
      return { message: genericMessage };
    }
    if (
      input.phone &&
      user.phone &&
      input.phone.replace(/\D/g, "") !== user.phone.replace(/\D/g, "")
    ) {
      return { message: genericMessage };
    }
    if (input.phone && !user.phone) return { message: genericMessage };

    const emailDigest = crypto.createHash("sha256").update(email).digest("hex");
    const otpKey = "auth:password-reset:otp:" + emailDigest;
    const attemptsKey = "auth:password-reset:attempts:" + emailDigest;
    const currentAttempts = Number((await this.tokenStore.get(attemptsKey)) ?? "0");
    if (currentAttempts >= 5) return { message: genericMessage };
    await this.tokenStore.setIfAbsent(attemptsKey, "0", 10 * 60);
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
    const codeHash = crypto
      .createHmac("sha256", config.JWT_ACCESS_SECRET)
      .update("triad:password-reset:v1:" + user.id + ":" + code)
      .digest("hex");

    try {
      await this.tokenStore.set(
        otpKey,
        JSON.stringify({
          userId: user.id,
          codeHash,
        }),
        10 * 60,
      );
      await this.emailService.sendPasswordResetCode(
        { email: user.email, firstName: user.firstName },
        code,
        "password-reset:" +
          emailDigest +
          ":" +
          crypto.randomBytes(16).toString("hex"),
      );
    } catch (error) {
      await Promise.allSettled([this.tokenStore.delete(otpKey)]);
      logger.warn("Password reset email could not be queued", {
        action: "AUTH_PASSWORD_RESET_EMAIL_FAILED",
        emailDigest,
        error: error instanceof Error ? error.message : "UNKNOWN_ERROR",
      });
    }

    return { message: genericMessage };
  }

  async verifyPasswordResetCode(input: {
    email: string;
    code: string;
    totpCode?: string;
  }): Promise<{ requires2FA: true } | { resetToken: string }> {
    const email = input.email.trim().toLowerCase();
    const emailDigest = crypto.createHash("sha256").update(email).digest("hex");
    const otpKey = "auth:password-reset:otp:" + emailDigest;
    const attemptsKey = "auth:password-reset:attempts:" + emailDigest;
    const verificationLockKey =
      "auth:password-reset:verify-lock:" + emailDigest;
    const verificationLockOwner = crypto.randomBytes(16).toString("hex");
    const lockAcquired = await this.tokenStore.setIfAbsent(
      verificationLockKey,
      verificationLockOwner,
      30,
    );
    if (!lockAcquired) {
      throw new AuthenticationError(
        "Verification is already in progress. Please try again.",
      );
    }

    try {
      const challengeRaw = await this.tokenStore.get(otpKey);
      if (!challengeRaw) {
        throw new AuthenticationError("Invalid or expired verification code");
      }
      const currentAttempts = Number((await this.tokenStore.get(attemptsKey)) ?? "0");
      if (currentAttempts >= 5) {
        await this.tokenStore.delete(otpKey);
        throw new AuthenticationError("Invalid or expired verification code");
      }

      let challenge: { userId: string; codeHash: string };
      try {
        challenge = JSON.parse(challengeRaw);
      } catch {
        await this.tokenStore.delete(otpKey);
        throw new AuthenticationError("Invalid or expired verification code");
      }
      if (
        !challenge ||
        typeof challenge.userId !== "string" ||
        typeof challenge.codeHash !== "string" ||
        !/^[a-f0-9]{64}$/i.test(challenge.codeHash)
      ) {
        await this.tokenStore.delete(otpKey);
        throw new AuthenticationError("Invalid or expired verification code");
      }

      const submittedHash = crypto
        .createHmac("sha256", config.JWT_ACCESS_SECRET)
        .update("triad:password-reset:v1:" + challenge.userId + ":" + input.code)
        .digest("hex");
      const expected = Buffer.from(challenge.codeHash, "hex");
      const submitted = Buffer.from(submittedHash, "hex");
      const validCode =
        expected.length === submitted.length &&
        crypto.timingSafeEqual(expected, submitted);
      if (!validCode) {
        const attempts = await this.tokenStore.incrementWithExpiry(
          attemptsKey,
          10 * 60,
        );
        if (attempts >= 5) {
          await this.tokenStore.delete(otpKey);
        }
        throw new AuthenticationError("Invalid or expired verification code");
      }

      const user = await this.repository.findUserById(challenge.userId);
      if (!user || user.isSuspended || user.deletedAt || !user.isVerified) {
        throw new AuthenticationError("Account is unavailable");
      }
      if (user.is2FAEnabled) {
        if (!input.totpCode) return { requires2FA: true };
        try {
          await this.twoFactorService.verifyRecoveryTOTP(
            challenge.userId,
            input.totpCode,
          );
        } catch (error) {
          const attempts = await this.tokenStore.incrementWithExpiry(
            attemptsKey,
            10 * 60,
          );
          if (attempts >= 5) {
            await this.tokenStore.delete(otpKey);
          }
          throw error;
        }
      }

      const consumed = await this.tokenStore.getAndDelete(otpKey);
      if (consumed !== challengeRaw) {
        throw new AuthenticationError("Verification code has already been used");
      }
      await this.tokenStore.delete(attemptsKey);

      const resetToken = crypto.randomBytes(32).toString("hex");
      const resetTokenDigest = crypto
        .createHash("sha256")
        .update(resetToken)
        .digest("hex");
      await this.tokenStore.set(
        "auth:password-reset:verified:" + resetTokenDigest,
        user.id,
        5 * 60,
      );
      return { resetToken };

    } finally {
      try {
        await this.tokenStore.deleteIfValue(
          verificationLockKey,
          verificationLockOwner,
        );
      } catch (lockCleanupError) {
        logger.warn("Password reset verification lock will expire automatically", {
          action: "AUTH_PASSWORD_RESET_VERIFY_LOCK_CLEANUP_FAILED",
          emailDigest,
          error:
            lockCleanupError instanceof Error
              ? lockCleanupError.message
              : "UNKNOWN_ERROR",
        });
      }
    }
  }

  async completePasswordReset(
    resetToken: string,
    password: string,
    requestId = "missing-request-id",
  ): Promise<{ message: string }> {
    const resetTokenDigest = crypto
      .createHash("sha256")
      .update(resetToken)
      .digest("hex");
    const resetKey = "auth:password-reset:verified:" + resetTokenDigest;
    const lockKey = "auth:password-reset:lock:" + resetTokenDigest;
    const userId = await this.tokenStore.get(resetKey);
    if (!userId) {
      throw new AuthenticationError(
        "Password reset session is invalid or expired",
      );
    }
    const locked = await this.tokenStore.setIfAbsent(lockKey, "1", 60);
    if (!locked) {
      throw new AuthenticationError(
        "Password reset session is already being used",
      );
    }

    try {
      const consumedUserId = await this.tokenStore.getAndDelete(resetKey);
      if (consumedUserId !== userId) {
        throw new AuthenticationError(
          "Password reset session is invalid or expired",
        );
      }
      const user = await this.repository.findUserById(userId);
      if (!user || user.isSuspended || user.deletedAt || !user.isVerified) {
        throw new AuthenticationError("Account is unavailable");
      }

      const hashedPassword = await hashPassword(password);
      await this.tokenService.invalidateAllUserTokens(userId);
      await this.repository.updateUser(userId, { password: hashedPassword });
      try {
        await this.auditService?.record({
          actorId: userId,
          actorRole: user.role,
          action: "AUTH_PASSWORD_RESET",
          targetType: "USER",
          targetId: userId,
          requestId,
          outcome: "SUCCESS",
          metadata: { changedFields: ["password"] },
        });
      } catch (auditError) {
        logger.error("Password reset committed but audit persistence failed", {
          action: "AUTH_PASSWORD_RESET",
          userId,
          requestId,
          error:
            auditError instanceof Error ? auditError.message : "UNKNOWN_ERROR",
        });
      }
      logger.info("Authentication password reset completed", {
        action: "AUTH_PASSWORD_RESET",
        userId,
        requestId,
      });
      return {
        message: "Password updated successfully. Please sign in again.",
      };
    } finally {
      try {
        await this.tokenStore.delete(lockKey);
      } catch (lockCleanupError) {
        logger.warn("Password reset lock will expire automatically", {
          action: "AUTH_PASSWORD_RESET_LOCK_CLEANUP_FAILED",
          userId,
          requestId,
          error:
            lockCleanupError instanceof Error
              ? lockCleanupError.message
              : "UNKNOWN_ERROR",
        });
      }
    }
  }

  async login(email: string, password: string) {
    const user = await this.repository.findUserByEmail(email);
    if (!user) throw new AuthenticationError("Invalid credentials");
    const isValid = await comparePassword(password, user.password || "");
    if (!isValid) throw new AuthenticationError("Invalid credentials");
    if (user.isSuspended || user.deletedAt) {
      throw new AuthenticationError("Account is locked or unavailable");
    }

    if (!user.isVerified)
      throw new AuthenticationError("Please verify your email");

    if (user.is2FAEnabled) {
      return this.createTwoFactorChallenge(user.id);
    }

    return this.tokenService.generateTokens(user);
  }

  async logout(userId: string, accessToken?: string, refreshToken?: string) {
    if (accessToken) await this.tokenService.blacklistAccessToken(accessToken);
    if (refreshToken) {
      await this.repository.deleteRefreshTokenByToken(refreshToken);
    } else {
      await this.tokenService.invalidateAllUserTokens(userId);
    }
  }

  async enable2FA(userId: string) {
    return this.twoFactorService.enable2FA(userId);
  }

  async verify2FA(userId: string, token: string) {
    return this.twoFactorService.verify2FA(userId, token);
  }

  async disable2FA(userId: string, token: string) {
    return this.twoFactorService.disable2FA(userId, token);
  }

  async verifyTOTP(preAuthToken: string, token: string) {
    return this.twoFactorService.verifyTOTP(preAuthToken, token);
  }

  async refreshToken(refreshToken: string) {
    return this.tokenService.refreshToken(refreshToken);
  }

  async createOAuthTwoFactorChallenge(
    userId: string,
  ): Promise<TwoFactorRequired> {
    return this.createTwoFactorChallenge(userId);
  }

  async createOAuthTOTPExchangeCode(preAuthToken: string): Promise<string> {
    const code = crypto.randomBytes(32).toString("base64url");
    const digest = crypto.createHash("sha256").update(code).digest("hex");
    await this.tokenStore.set(
      `auth:oauth-totp-exchange:${digest}`,
      preAuthToken,
      5 * 60,
    );
    return code;
  }

  async verifyOAuthTOTPExchangeCode(code: string, token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) {
      throw new AuthenticationError(
        "OAuth verification challenge is invalid or expired",
      );
    }

    const digest = crypto.createHash("sha256").update(code).digest("hex");
    const key = `auth:oauth-totp-exchange:${digest}`;
    const lockKey = `auth:oauth-totp-exchange-lock:${digest}`;
    const lockOwner = crypto.randomBytes(16).toString("hex");
    // The lock outlives the five-minute exchange code, so a slow verification
    // cannot let a second request acquire the same challenge while it is valid.
    const lockAcquired = await this.tokenStore.setIfAbsent(
      lockKey,
      lockOwner,
      310,
    );

    if (!lockAcquired) {
      throw new AuthenticationError(
        "OAuth verification challenge is already being used. Please try again.",
      );
    }

    try {
      const preAuthToken = await this.tokenStore.get(key);
      if (!preAuthToken) {
        throw new AuthenticationError(
          "OAuth verification challenge is invalid or expired",
        );
      }

      const result = await this.verifyTOTP(preAuthToken, token);
      const consumed = await this.tokenStore.deleteIfValue(key, preAuthToken);
      if (!consumed) {
        throw new AuthenticationError(
          "OAuth verification challenge is invalid or expired",
        );
      }

      return result;
    } finally {
      try {
        await this.tokenStore.deleteIfValue(lockKey, lockOwner);
      } catch (lockCleanupError) {
        logger.warn("OAuth TOTP verification lock will expire automatically", {
          action: "AUTH_OAUTH_TOTP_VERIFY_LOCK_CLEANUP_FAILED",
          challengeDigest: digest,
          error:
            lockCleanupError instanceof Error
              ? lockCleanupError.message
              : "UNKNOWN_ERROR",
        });
      }
    }
  }

  private async createTwoFactorChallenge(
    userId: string,
  ): Promise<TwoFactorRequired> {
    return {
      requires2FA: true,
      preAuthToken: await this.tokenService.issueTwoFactorPreAuthToken(userId),
      message: "2FA required",
    };
  }

  async resolveOAuthIdentity(data: OAuthIdentity): Promise<AuthUser> {
    const resolution = await this.repository.resolveOAuthIdentity(data);

    // New unverified identities receive their verification message through
    // the already-committed UserRegistered outbox event, never inline here.
    if (resolution.user.deletedAt) throw new OAuthAccountDeletedError();
    if (resolution.user.isSuspended) {
      throw new AuthenticationError("Account is locked or unavailable");
    }
    if (!resolution.user.isVerified) {
      throw new OAuthIdentityUntrustedError();
    }

    return resolution.user;
  }

}
