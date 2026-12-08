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
import {
  AuthUserResponse,
  toAuthUserResponse,
  toEntityData,
} from "./auth.mapper";
import config from "@config";
import { User as UserEntity } from "../users/domain/user.entity";
import type { OAuthIdentity } from "./application/ports/oauth-identity";
import {
  OAuthIdentityUntrustedError,
  OAuthAccountDeletedError,
} from "./application/errors/oauth-identity.errors";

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
    const userId = await this.tokenStore.get(`email-verify:${token}`);
    if (!userId)
      throw new ValidationError("Verification link is invalid or has expired");

    const foundUser = await this.repository.findUserById(userId);
    if (!foundUser) throw new ValidationError("User not found");
    if (foundUser.isSuspended || foundUser.deletedAt) {
      throw new AuthenticationError("Account is locked or unavailable");
    }

    if (foundUser.isVerified) {
      const consumedUserId = await this.tokenStore.getAndDelete(
        `email-verify:${token}`,
      );
      if (consumedUserId !== userId) {
        throw new ValidationError(
          "Verification link is invalid or has expired",
        );
      }
      if (foundUser.is2FAEnabled) {
        return this.createTwoFactorChallenge(foundUser.id);
      }
      return this.tokenService.generateTokens(foundUser);
    }

    const user = UserEntity.hydrate(toEntityData(foundUser));
    user.verify();

    // Persist verification before atomically consuming the one-use link.
    // If persistence fails, the token remains available for a safe retry.
    const updatedUser = await this.repository.updateUser(user.id, {
      isVerified: true,
    });
    const consumedUserId = await this.tokenStore.getAndDelete(
      `email-verify:${token}`,
    );
    if (consumedUserId !== userId) {
      throw new ValidationError("Verification link is invalid or has expired");
    }
    // UserEmailVerified has no durable subscriber; do not publish best-effort events.
    if (updatedUser.is2FAEnabled) {
      return this.createTwoFactorChallenge(updatedUser.id);
    }
    return this.tokenService.generateTokens(updatedUser);
  }

  async resendVerificationEmail(email: string) {
    const user = await this.repository.findUserByEmail(email);
    if (user && !user.isVerified && !user.isSuspended && !user.deletedAt) {
      await this.sendVerificationEmail(user);
    }
    return {
      message:
        "If that account exists and is not verified yet, a new verification email has been sent.",
    };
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

  private async sendVerificationEmail(user: AuthUser) {
    const verificationToken = crypto.randomBytes(32).toString("hex");
    await this.tokenStore.set(
      `email-verify:${verificationToken}`,
      user.id,
      15 * 60,
    );
    const verifyUrl = `${config.FRONTEND_URL}/verify-email?token=${verificationToken}`;
    await this.emailService.sendVerificationEmail(
      { email: user.email, firstName: user.firstName },
      verifyUrl,
    );
  }
}
