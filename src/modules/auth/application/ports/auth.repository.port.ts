import type { AuthUser } from "./auth-user";
import type { OAuthIdentity, OAuthResolution } from "./oauth-identity";
import type {
  AuthRefreshToken,
  AuthRefreshTokenWithUser,
} from "./auth-refresh-token";
import type { VerificationEmailResendRequestedEvent } from "@shared/domain/events/user-events";

export interface CreateUserData {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  phone?: string;
}

export interface CreateOAuthUserData {
  email: string;
  firstName: string;
  lastName: string;
}

export interface IAuthRepository {
  findUserByEmail(email: string): Promise<AuthUser | null>;
  findUserById(id: string): Promise<AuthUser | null>;

  createUser(data: CreateUserData): Promise<AuthUser>;
  createOAuthUser(data: CreateOAuthUserData): Promise<AuthUser>;
  resolveOAuthIdentity(data: OAuthIdentity): Promise<OAuthResolution>;

  updateUser(id: string, data: Partial<AuthUser>): Promise<AuthUser>;

  persistVerificationEmailResend(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
    event: VerificationEmailResendRequestedEvent,
  ): Promise<boolean>;

  isCurrentEmailVerificationToken(
    userId: string,
    tokenHash: string,
    checkedAt: Date,
  ): Promise<boolean>;

  issueEmailVerificationToken(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
    mode: "INITIAL" | "RESEND",
  ): Promise<boolean>;

  consumeEmailVerificationToken(
    tokenHash: string,
    consumedAt: Date,
  ): Promise<AuthUser | null>;

  createRefreshToken(
    token: string,
    userId: string,
    familyId: string,
    expiresAt: Date,
  ): Promise<AuthRefreshToken>;

  findRefreshTokenByToken(token: string): Promise<AuthRefreshToken | null>;

  revokeRefreshToken(id: string): Promise<boolean>;

  rotateRefreshToken(
    currentTokenId: string,
    token: string,
    userId: string,
    familyId: string,
    expiresAt: Date,
  ): Promise<boolean>;

  findRefreshTokenWithUser(
    token: string,
  ): Promise<AuthRefreshTokenWithUser | null>;

  deleteRefreshTokenById(id: string): Promise<void>;
  deleteRefreshTokenByToken(token: string): Promise<void>;
  deleteRefreshTokensByUserId(userId: string): Promise<void>;

  findRefreshTokenByFamilyAndToken(
    familyId: string,
    token: string,
  ): Promise<AuthRefreshToken | null>;

  findActiveRefreshTokenByFamily(
    familyId: string,
  ): Promise<AuthRefreshToken | null>;

  revokeAllTokensInFamily(familyId: string): Promise<void>;
}
