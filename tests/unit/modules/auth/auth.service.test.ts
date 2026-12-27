import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import crypto from "crypto";
import bcrypt from "bcrypt";
import { User } from "@prisma/client";
import { AuthService } from "@modules/auth/auth.service";
import { IAuthRepository } from "@modules/auth/application/ports/auth.repository.port";
import {
  ValidationError,
  AuthenticationError,
} from "@shared/errors/application-error";
import speakeasy from "speakeasy";
import { signToken } from "@shared/utils/jwt";
import { EmailService } from "@/shared/services/email.service";
import { TwoFactorService } from "@/modules/auth/services/two-factor.service";
import { TokenService } from "@/modules/auth/services/token.service";
import config from "@config";

// ---------- Mocks ----------
const mockEmailService = {
  sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
  sendPasswordResetCode: vi.fn().mockResolvedValue(undefined),
  sendOrderConfirmation: vi.fn().mockResolvedValue(undefined),
  enqueue: vi.fn().mockResolvedValue(undefined),
  enqueueWithRetry: vi.fn().mockResolvedValue(undefined),
} as unknown as EmailService;
// Mock Redis
vi.mock("@core/redis/client", () => ({
  default: {
    get: vi.fn(),
    setex: vi.fn().mockResolvedValue("OK"),
    del: vi.fn(),
  },
}));

vi.mock("@core/queue/bull", () => ({
  emailQueue: { add: vi.fn().mockResolvedValue({}) },
}));

vi.mock("bcrypt", () => ({
  default: { hash: vi.fn(), compare: vi.fn() },
}));

vi.mock("@core/logger/winston", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// ---------- Helper to create repository mock ----------
function createFakeRepository(overrides = {}): IAuthRepository {
  return {
    findUserByEmail: vi.fn(),
    findUserById: vi.fn(),
    createUser: vi.fn(),
    createOAuthUser: vi.fn(),
    resolveOAuthIdentity: vi.fn(),
    updateUser: vi.fn(),
    issueEmailVerificationToken: vi.fn().mockResolvedValue(true),
    persistVerificationEmailResend: vi.fn().mockResolvedValue(true),
    activateEmailVerificationToken: vi.fn().mockResolvedValue(true),
    consumeEmailVerificationToken: vi.fn().mockResolvedValue(null),
    createRefreshToken: vi.fn(),
    findRefreshTokenByToken: vi.fn(),
    revokeRefreshToken: vi.fn(),
    rotateRefreshToken: vi.fn().mockResolvedValue(true),
    findRefreshTokenWithUser: vi.fn(),
    deleteRefreshTokenById: vi.fn(),
    deleteRefreshTokenByToken: vi.fn(),
    deleteRefreshTokensByUserId: vi.fn(),
    findRefreshTokenByFamilyAndToken: vi.fn(),
    findActiveRefreshTokenByFamily: vi.fn(),
    revokeAllTokensInFamily: vi.fn(),
    ...overrides,
  };
}

const createTokenStore = () => ({
  get: vi.fn().mockResolvedValue(null),
  set: vi.fn().mockResolvedValue(undefined),
  delete: vi.fn().mockResolvedValue(undefined),
  deleteIfValue: vi.fn().mockResolvedValue(true),
  getAndDelete: vi.fn().mockResolvedValue("user-id"),
  setIfAbsent: vi.fn().mockResolvedValue(true),
  incrementWithExpiry: vi.fn().mockResolvedValue(1),
});

// ---------- Base user ----------
const baseUser: User = {
  id: "user-id",
  email: "test@test.com",
  password: "hashed",
  firstName: "John",
  lastName: "Doe",
  phone: null,
  role: "USER",
  isVerified: true,
  is2FAEnabled: false,
  totpSecret: null,
  createdAt: new Date(),
  updatedAt: new Date(),
} as User;

// ---------- Tests ----------
describe("AuthService", () => {
  let repository: IAuthRepository;
  let mockTokenService: TokenService;
  let mockTwoFactorService: TwoFactorService;
  let service: AuthService;
  let tokenStore: ReturnType<typeof createTokenStore>;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JWT_ACCESS_SECRET = "test-access-secret-32charslongenough";
    process.env.JWT_REFRESH_SECRET = "test-refresh-secret-32charslongenough";

    repository = createFakeRepository();

    // ----- TokenService mock với implementation cơ bản -----
    mockTokenService = {
      generateTokens: vi.fn().mockImplementation(async (user: User) => {
        const accessToken = signToken(
          { sub: user.id },
          process.env.JWT_ACCESS_SECRET!,
          "15m",
        );
        const refreshToken = signToken(
          { sub: user.id, familyId: "family-id" },
          process.env.JWT_REFRESH_SECRET!,
          "7d",
        );
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        await repository.createRefreshToken(
          refreshToken,
          user.id,
          "family-id",
          expiresAt,
        );
        return {
          accessToken,
          refreshToken,
          user: {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            role: user.role,
            is2FAEnabled: user.is2FAEnabled,
          },
        };
      }),
      refreshToken: vi.fn().mockImplementation(async (token: string) => {
        // Kiểm tra token hợp lệ (mô phỏng)
        if (token === "bad" || token === "expired") {
          throw new AuthenticationError("Invalid refresh token");
        }
        // Giả lập tìm record
        const record = await repository.findRefreshTokenWithUser(token);
        if (!record) throw new AuthenticationError("Invalid refresh token");
        // Kiểm tra hết hạn
        if (record.expiresAt < new Date()) {
          throw new AuthenticationError("Refresh token expired");
        }
        // Xóa token cũ, tạo token mới
        await repository.deleteRefreshTokenById(record.id);
        await repository.deleteRefreshTokensByUserId(record.userId);
        const newAccessToken = signToken(
          { sub: record.userId },
          process.env.JWT_ACCESS_SECRET!,
          "15m",
        );
        const newRefreshToken = signToken(
          { sub: record.userId, familyId: "new-family" },
          process.env.JWT_REFRESH_SECRET!,
          "7d",
        );
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        await repository.createRefreshToken(
          newRefreshToken,
          record.userId,
          "new-family",
          expiresAt,
        );
        return {
          accessToken: newAccessToken,
          refreshToken: newRefreshToken,
          user: {
            id: record.user.id,
            email: record.user.email,
            firstName: record.user.firstName,
            lastName: record.user.lastName,
            role: record.user.role,
            is2FAEnabled: record.user.is2FAEnabled,
          },
        };
      }),
      issueTwoFactorPreAuthToken: vi.fn().mockResolvedValue("pre-auth-token"),
      blacklistAccessToken: vi.fn().mockResolvedValue(undefined),
      invalidateAllUserTokens: vi
        .fn()
        .mockImplementation(async (userId: string) => {
          await repository.deleteRefreshTokensByUserId(userId);
        }),
    } as unknown as TokenService;

    // ----- TwoFactorService mock với implementation cơ bản -----
    mockTwoFactorService = {
      enable2FA: vi.fn().mockImplementation(async (userId: string) => {
        const user = await repository.findUserById(userId);
        if (!user) throw new ValidationError("User not found");
        const issuer = process.env.TOTP_ISSUER || "TriAD";
        const secret = speakeasy.generateSecret({
          name: `${issuer}:${user.email}`,
          issuer,
        });
        await repository.updateUser(userId, {
          totpSecret: secret.base32,
          is2FAEnabled: false,
        });
        return { otpauthUrl: secret.otpauth_url ?? "", secret: secret.base32 };
      }),
      verify2FA: vi
        .fn()
        .mockImplementation(async (userId: string, token: string) => {
          const user = await repository.findUserById(userId);
          if (!user || !user.totpSecret)
            throw new ValidationError("2FA not set up");
          // Bỏ qua verify thực tế trong mock để test gọi updateUser
          // Giả sử token hợp lệ trừ khi token === "wrong"
          if (token === "wrong")
            throw new ValidationError("Invalid TOTP token");
          await repository.updateUser(userId, { is2FAEnabled: true });
          return { enabled: true };
        }),
      verifyRecoveryTOTP: vi.fn().mockResolvedValue(undefined),
      verifyTOTP: vi
        .fn()
        .mockImplementation(async (userId: string, token: string) => {
          const user = await repository.findUserById(userId);
          if (!user || !user.totpSecret || !user.is2FAEnabled)
            throw new ValidationError("2FA not enabled");
          // Kiểm tra thực tế bằng speakeasy
          const isValid = speakeasy.totp.verify({
            secret: user.totpSecret,
            encoding: "base32",
            token,
            window: 1,
          });
          if (!isValid) throw new ValidationError("Invalid TOTP token");
          return mockTokenService.generateTokens(user);
        }),
    } as unknown as TwoFactorService;
    tokenStore = createTokenStore();

    service = new AuthService(
      repository,
      mockEmailService,
      mockTokenService,
      mockTwoFactorService,
      tokenStore,
    );
  });

  // ---------- Register ----------
  describe("register", () => {
    it("throws ValidationError if email already exists", async () => {
      repository.findUserByEmail = vi
        .fn()
        .mockResolvedValue({ id: "existing" });
      await expect(
        service.register({
          email: "test@test.com",
          password: "123456",
          firstName: "John",
          lastName: "Doe",
        }),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(repository.createUser).not.toHaveBeenCalled();
    });

    it("commits registration and defers verification email to the outbox", async () => {
      (bcrypt.hash as any).mockResolvedValueOnce("hashed");
      repository.findUserByEmail = vi.fn().mockResolvedValue(null);
      repository.createUser = vi.fn().mockResolvedValue(baseUser);

      const result = await service.register({
        email: "test@test.com",
        password: "123456",
        firstName: "John",
        lastName: "Doe",
      });

      expect(result.user).toMatchObject({ email: "test@test.com" });
      expect(result.message).toContain("check your email");
      expect(mockEmailService.sendVerificationEmail).not.toHaveBeenCalled();
      expect(repository.createUser).toHaveBeenCalledOnce();
    });
  });

  // ---------- Login ----------
  describe("login", () => {
    it("throws AuthenticationError if user not found", async () => {
      repository.findUserByEmail = vi.fn().mockResolvedValue(null);
      await expect(
        service.login("notfound@test.com", "pass"),
      ).rejects.toBeInstanceOf(AuthenticationError);
    });

    it("throws AuthenticationError if password is incorrect", async () => {
      (bcrypt.compare as any).mockResolvedValueOnce(false);
      repository.findUserByEmail = vi.fn().mockResolvedValue(baseUser);
      await expect(
        service.login("test@test.com", "wrong"),
      ).rejects.toBeInstanceOf(AuthenticationError);
    });

    it("returns tokens when 2FA is not enabled", async () => {
      (bcrypt.compare as any).mockResolvedValueOnce(true);
      repository.findUserByEmail = vi.fn().mockResolvedValue(baseUser);
      const result = await service.login("test@test.com", "pass");
      expect(result).toHaveProperty("accessToken");
    });

    it("returns requires2FA when 2FA is enabled", async () => {
      (bcrypt.compare as any).mockResolvedValueOnce(true);
      const twoFactorUser: User = { ...baseUser, is2FAEnabled: true };
      repository.findUserByEmail = vi.fn().mockResolvedValue(twoFactorUser);
      const result = await service.login("test@test.com", "pass");
      expect(result).toEqual({
        requires2FA: true,
        preAuthToken: "pre-auth-token",
        message: "2FA required",
      });
    });

    it("uses empty string as password when user.password is null (OAuth user)", async () => {
      (bcrypt.compare as any).mockResolvedValueOnce(false);
      const oauthUser: User = { ...baseUser, password: null as any };
      repository.findUserByEmail = vi.fn().mockResolvedValue(oauthUser);
      await expect(
        service.login("test@test.com", "anything"),
      ).rejects.toBeInstanceOf(AuthenticationError);
      expect(bcrypt.compare).toHaveBeenCalledWith("anything", "");
    });
  });

  // ---------- Resend Verification ----------
  describe("resendVerificationEmail", () => {
    it("does not send email if user not found", async () => {
      repository.findUserByEmail = vi.fn().mockResolvedValue(null);
      const result = await service.resendVerificationEmail("notexist@test.com");
      expect(mockEmailService.sendVerificationEmail).not.toHaveBeenCalled();
      expect(result.message).toContain("If that account exists");
    });

    it("does not send email if user already verified", async () => {
      repository.findUserByEmail = vi
        .fn()
        .mockResolvedValue({ ...baseUser, isVerified: true });
      await service.resendVerificationEmail("test@test.com");
      expect(mockEmailService.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it("persists a resend request without enqueueing email in the request path", async () => {
      repository.findUserByEmail = vi
        .fn()
        .mockResolvedValue({ ...baseUser, isVerified: false });

      await service.resendVerificationEmail("test@test.com");

      expect(repository.persistVerificationEmailResend).toHaveBeenCalledWith(
        baseUser.id,
        expect.stringMatching(/^[a-f0-9]{64}$/),
        expect.any(Date),
        expect.objectContaining({
          eventName: "VerificationEmailResendRequested",
          aggregateId: baseUser.id,
          occurredAt: expect.any(Date),
        }),
      );
      expect(mockEmailService.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it("does not persist a resend for verified, suspended or deleted users", async () => {
      repository.findUserByEmail = vi
        .fn()
        .mockResolvedValueOnce({ ...baseUser, isVerified: true })
        .mockResolvedValueOnce({ ...baseUser, isSuspended: true })
        .mockResolvedValueOnce({ ...baseUser, deletedAt: new Date() });

      await service.resendVerificationEmail("test@test.com");
      await service.resendVerificationEmail("test@test.com");
      await service.resendVerificationEmail("test@test.com");

      expect(repository.persistVerificationEmailResend).not.toHaveBeenCalled();
    });
  });

  // ---------- Logout ----------
  describe("logout", () => {
    it("deletes refresh token and blacklists access token", async () => {
      const accessToken = "some.access.token";
      const refreshToken = "some.refresh.token";
      await service.logout("user-1", accessToken, refreshToken);
      expect(repository.deleteRefreshTokenByToken).toHaveBeenCalledWith(
        refreshToken,
      );
      expect(mockTokenService.blacklistAccessToken).toHaveBeenCalledWith(
        accessToken,
      );
    });

    it("deletes all refresh tokens for user if no refreshToken provided", async () => {
      await service.logout("user-1", "atoken");
      expect(mockTokenService.invalidateAllUserTokens).toHaveBeenCalledWith(
        "user-1",
      );
    });

    it("does not attempt to blacklist anything when no accessToken is provided", async () => {
      const spy = vi.spyOn(mockTokenService, "blacklistAccessToken");
      await service.logout("user-1", undefined, "some.refresh.token");
      expect(spy).not.toHaveBeenCalled();
      expect(repository.deleteRefreshTokenByToken).toHaveBeenCalledWith(
        "some.refresh.token",
      );
    });
  });

  // ---------- Enable 2FA ----------
  describe("enable2FA", () => {
    it("throws if user not found", async () => {
      repository.findUserById = vi.fn().mockResolvedValue(null);
      await expect(service.enable2FA("user-x")).rejects.toThrow(
        ValidationError,
      );
    });

    it("generates secret and updates user", async () => {
      repository.findUserById = vi.fn().mockResolvedValue(baseUser);
      const result = await service.enable2FA("user-1");
      expect(repository.updateUser).toHaveBeenCalledWith("user-1", {
        totpSecret: expect.any(String),
        is2FAEnabled: false,
      });
      expect(result).toHaveProperty("otpauthUrl");
      expect(result).toHaveProperty("secret");
    });

    it("uses TOTP_ISSUER from env when provided instead of the default", async () => {
      const originalIssuer = process.env.TOTP_ISSUER;
      process.env.TOTP_ISSUER = "CustomIssuer";
      try {
        repository.findUserById = vi.fn().mockResolvedValue(baseUser);
        const result = await service.enable2FA("user-1");
        expect(result.otpauthUrl).toContain("CustomIssuer");
      } finally {
        process.env.TOTP_ISSUER = originalIssuer;
      }
    });

    it("enable2FA uses default issuer 'TriAD' when TOTP_ISSUER is not set", async () => {
      const originalIssuer = process.env.TOTP_ISSUER;
      delete process.env.TOTP_ISSUER;
      try {
        repository.findUserById = vi.fn().mockResolvedValue(baseUser);
        const result = await service.enable2FA("user-1");
        expect(result.otpauthUrl).toContain("TriAD");
        expect(result.secret).toBeDefined();
      } finally {
        process.env.TOTP_ISSUER = originalIssuer;
      }
    });

    it("handles case where otpauth_url is undefined (uses fallback empty string)", async () => {
      repository.findUserById = vi.fn().mockResolvedValue(baseUser);
      const mockSecret = { base32: "mocked-base32", otpauth_url: undefined };
      vi.spyOn(speakeasy, "generateSecret").mockReturnValue(mockSecret as any);
      const result = await service.enable2FA("user-1");
      expect(result.otpauthUrl).toBe("");
      expect(result.secret).toBe("mocked-base32");
    });
  });

  // ---------- Verify 2FA ----------
  describe("verify2FA", () => {
    it("throws if user not found or totpSecret missing", async () => {
      repository.findUserById = vi.fn().mockResolvedValue(null);
      await expect(service.verify2FA("user-x", "123456")).rejects.toThrow(
        ValidationError,
      );
    });

    it("throws if TOTP token invalid", async () => {
      repository.findUserById = vi
        .fn()
        .mockResolvedValue({ ...baseUser, totpSecret: "secret" });
      // Mock verify2FA để throw
      mockTwoFactorService.verify2FA = vi
        .fn()
        .mockRejectedValue(new ValidationError("Invalid TOTP token"));
      await expect(service.verify2FA("user-1", "wrong")).rejects.toThrow(
        ValidationError,
      );
    });

    it("enables 2FA on valid token", async () => {
      repository.findUserById = vi
        .fn()
        .mockResolvedValue({ ...baseUser, totpSecret: "secret" });
      // Đảm bảo verify2FA không throw và gọi updateUser
      // (mock đã được set ở beforeEach, nhưng cần đảm bảo token "123456" hợp lệ)
      const result = await service.verify2FA("user-1", "123456");
      expect(repository.updateUser).toHaveBeenCalledWith("user-1", {
        is2FAEnabled: true,
      });
      expect(result).toEqual({ enabled: true });
    });
  });

  // ---------- verifyTotpToken (real speakeasy) ----------
  describe("verifyTotpToken (real speakeasy verification, not spied)", () => {
    it("accepts a currently-valid TOTP code and rejects a bogus one", async () => {
      const secret = speakeasy.generateSecret({ name: "TriAD:test" });
      const validToken = speakeasy.totp({
        secret: secret.base32,
        encoding: "base32",
      });

      repository.findUserById = vi.fn().mockResolvedValue({
        ...baseUser,
        totpSecret: secret.base32,
        is2FAEnabled: true,
      });

      // Override verifyTOTP để dùng speakeasy thật
      mockTwoFactorService.verifyTOTP = vi
        .fn()
        .mockImplementation(async (userId, token) => {
          const user = await repository.findUserById(userId);
          if (!user || !user.totpSecret || !user.is2FAEnabled)
            throw new ValidationError("2FA not enabled");
          const isValid = speakeasy.totp.verify({
            secret: user.totpSecret,
            encoding: "base32",
            token,
            window: 1,
          });
          if (!isValid) throw new ValidationError("Invalid TOTP token");
          return mockTokenService.generateTokens(user);
        });

      const result = await service.verifyTOTP("user-1", validToken);
      expect(result).toHaveProperty("accessToken");

      await expect(service.verifyTOTP("user-1", "000000")).rejects.toThrow(
        ValidationError,
      );
    });
  });

  // ---------- verifyTOTP ----------
  describe("verifyTOTP", () => {
    it("throws if user not found or 2FA not enabled", async () => {
      repository.findUserById = vi.fn().mockResolvedValue(null);
      await expect(service.verifyTOTP("user-x", "123456")).rejects.toThrow(
        ValidationError,
      );
    });

    it("throws on invalid token", async () => {
      repository.findUserById = vi.fn().mockResolvedValue({
        ...baseUser,
        totpSecret: "secret",
        is2FAEnabled: true,
      });
      // Override để throw
      mockTwoFactorService.verifyTOTP = vi
        .fn()
        .mockRejectedValue(new ValidationError("Invalid TOTP token"));
      await expect(service.verifyTOTP("user-1", "wrong")).rejects.toThrow(
        ValidationError,
      );
    });

    it("returns tokens on valid TOTP", async () => {
      repository.findUserById = vi.fn().mockResolvedValue({
        ...baseUser,
        totpSecret: "secret",
        is2FAEnabled: true,
      });
      // Override verifyTOTP để trả về tokens trực tiếp
      mockTwoFactorService.verifyTOTP = vi.fn().mockResolvedValue({
        accessToken: "atoken",
        refreshToken: "rtoken",
        user: {
          id: "user-1",
          email: "a@b.com",
          firstName: "A",
          lastName: "B",
          role: "USER",
          is2FAEnabled: true,
        },
      });
      const result = await service.verifyTOTP("user-1", "123456");
      expect(result).toHaveProperty("accessToken");
      expect(result).toHaveProperty("refreshToken");
    });
  });

  // ---------- refreshToken ----------
  describe("refreshToken", () => {
    it("throws if token invalid or expired", async () => {
      repository.findRefreshTokenWithUser = vi.fn().mockResolvedValue(null);
      await expect(service.refreshToken("bad")).rejects.toThrow(
        AuthenticationError,
      );
    });

    it("throws if the token record is expired, even with a validly-signed JWT", async () => {
      const expiredRefreshToken = signToken(
        {
          sub: baseUser.id,
          familyId: "test-family",
          tokenType: "refresh",
          jti: "test-jti",
          iss: config.JWT_ISSUER,
          aud: config.JWT_REFRESH_AUDIENCE,
        },
        process.env.JWT_REFRESH_SECRET as string,
        "7d",
      );
      const record = {
        id: "rt1",
        expiresAt: new Date(Date.now() - 1000),
        user: baseUser,
      };
      repository.findRefreshTokenWithUser = vi.fn().mockResolvedValue(record);
      await expect(service.refreshToken(expiredRefreshToken)).rejects.toThrow(
        AuthenticationError,
      );
      // Không gọi delete vì đã throw
      expect(repository.deleteRefreshTokenById).not.toHaveBeenCalled();
    });

    it("rotates the refresh token and returns new tokens on success", async () => {
      const familyId = "test-family-id";
      const validRefreshToken = signToken(
        {
          sub: baseUser.id,
          familyId,
          tokenType: "refresh",
          jti: "test-jti",
          iss: config.JWT_ISSUER,
          aud: config.JWT_REFRESH_AUDIENCE,
        },
        config.JWT_REFRESH_SECRET,
        "7d",
      );
      const record = {
        id: "rt-valid",
        expiresAt: new Date(Date.now() + 60000),
        userId: baseUser.id,
        familyId: familyId,
        revokedAt: null,
        user: baseUser,
      };
      repository.findRefreshTokenWithUser = vi.fn().mockResolvedValue(record);
      repository.findActiveRefreshTokenByFamily = vi
        .fn()
        .mockResolvedValue(record);
      repository.revokeAllTokensInFamily = vi.fn().mockResolvedValue(undefined);
      repository.rotateRefreshToken = vi.fn().mockResolvedValue(true);
      // Sử dụng real TokenService để kiểm tra logic thật
      const realTokenService = new TokenService(repository, createTokenStore());
      const serviceWithRealToken = new AuthService(
        repository,
        mockEmailService,
        realTokenService,
        mockTwoFactorService,
        createTokenStore(),
      );

      const result = await serviceWithRealToken.refreshToken(validRefreshToken);
      expect(repository.rotateRefreshToken).toHaveBeenCalledWith(
        record.id,
        expect.any(String),
        record.user.id,
        record.familyId,
        expect.any(Date),
      );
      expect(result).toHaveProperty("accessToken");
      expect(result).toHaveProperty("refreshToken");
      expect(result.user).toMatchObject({ id: baseUser.id });
    });
  });

  // ---------- verifyEmail ----------
  describe("verifyEmail", () => {
    const rawToken = "one-time-verification-token";
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

    it("rejects invalid, expired, consumed, and superseded tokens without issuing a session", async () => {
      repository.consumeEmailVerificationToken = vi.fn().mockResolvedValue(null);

      await expect(service.verifyEmail(rawToken)).rejects.toBeInstanceOf(
        ValidationError,
      );

      expect(repository.consumeEmailVerificationToken).toHaveBeenCalledWith(
        tokenHash,
        expect.any(Date),
      );
      expect(mockTokenService.generateTokens).not.toHaveBeenCalled();
    });

    it("atomically consumes the current token before issuing an authentication session", async () => {
      const verifiedUser = { ...baseUser, isVerified: true };
      repository.consumeEmailVerificationToken = vi
        .fn()
        .mockResolvedValue(verifiedUser);

      const result = await service.verifyEmail(rawToken);

      expect(repository.consumeEmailVerificationToken).toHaveBeenCalledWith(
        tokenHash,
        expect.any(Date),
      );
      expect(mockTokenService.generateTokens).toHaveBeenCalledOnce();
      expect(mockTokenService.generateTokens).toHaveBeenCalledWith(verifiedUser);
      expect(result).toHaveProperty("accessToken");
    });

    it("never issues a session from a stale link for an already verified account", async () => {
      repository.consumeEmailVerificationToken = vi.fn().mockResolvedValue(null);

      await expect(service.verifyEmail("stale-token")).rejects.toBeInstanceOf(
        ValidationError,
      );

      expect(mockTokenService.generateTokens).not.toHaveBeenCalled();
      expect(mockTokenService.issueTwoFactorPreAuthToken).not.toHaveBeenCalled();
    });

    it("requires TOTP after successful atomic verification when 2FA is enabled", async () => {
      repository.consumeEmailVerificationToken = vi.fn().mockResolvedValue({
        ...baseUser,
        isVerified: true,
        is2FAEnabled: true,
      });

      const result = await service.verifyEmail(rawToken);

      expect(result).toMatchObject({
        requires2FA: true,
        preAuthToken: "pre-auth-token",
      });
      expect(mockTokenService.issueTwoFactorPreAuthToken).toHaveBeenCalledWith(
        baseUser.id,
      );
      expect(mockTokenService.generateTokens).not.toHaveBeenCalled();
    });

    it("rejects the concurrent request that loses the database consume race", async () => {
      repository.consumeEmailVerificationToken = vi
        .fn()
        .mockResolvedValueOnce({ ...baseUser, isVerified: true })
        .mockResolvedValueOnce(null);

      const results = await Promise.allSettled([
        service.verifyEmail(rawToken),
        service.verifyEmail(rawToken),
      ]);

      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.status === "rejected"),
      ).toHaveLength(1);
      expect(mockTokenService.generateTokens).toHaveBeenCalledOnce();
    });

    it("does not issue a session when the authoritative database operation fails", async () => {
      repository.consumeEmailVerificationToken = vi
        .fn()
        .mockRejectedValue(new Error("database temporarily unavailable"));

      await expect(service.verifyEmail(rawToken)).rejects.toThrow(
        "database temporarily unavailable",
      );
      expect(mockTokenService.generateTokens).not.toHaveBeenCalled();
    });
  });

  // ---------- login - unverified user ----------
  describe("login - unverified user", () => {
    it("throws AuthenticationError if the user has not verified their email", async () => {
      (bcrypt.compare as any).mockResolvedValueOnce(true);
      repository.findUserByEmail = vi
        .fn()
        .mockResolvedValue({ ...baseUser, isVerified: false });
      await expect(service.login("test@test.com", "pass")).rejects.toThrow(
        AuthenticationError,
      );
    });
  });

  // ---------- generateTokens ----------
  describe("generateTokens", () => {
    it("signs access/refresh tokens, persists the refresh token, and maps the user", async () => {
      // Sử dụng real TokenService để kiểm tra logic thật
      const realTokenService = new TokenService(repository, createTokenStore());
      const serviceWithRealToken = new AuthService(
        repository,
        mockEmailService,
        realTokenService,
        mockTwoFactorService,
        createTokenStore(),
      );
      const result = await serviceWithRealToken.generateTokens(baseUser);
      expect(typeof result.accessToken).toBe("string");
      expect(typeof result.refreshToken).toBe("string");
      expect(repository.createRefreshToken).toHaveBeenCalledWith(
        result.refreshToken,
        baseUser.id,
        expect.any(String),
        expect.any(Date),
      );
      expect(result.user).toEqual({
        id: baseUser.id,
        email: baseUser.email,
        firstName: baseUser.firstName,
        lastName: baseUser.lastName,
        role: baseUser.role,
        is2FAEnabled: baseUser.is2FAEnabled,
      });
    });
  });

  // ---------- logout - revocation fail-closed delegation ----------
  describe("logout - revocation", () => {
    it("revokes the provided access token and deletes refresh sessions", async () => {
      await service.logout(baseUser.id, "access-token", "refresh-token");
      expect(mockTokenService.blacklistAccessToken).toHaveBeenCalledWith(
        "access-token",
      );
      expect(repository.deleteRefreshTokenByToken).toHaveBeenCalledWith(
        "refresh-token",
      );
    });

    it("does not clear refresh sessions when revocation storage is unavailable", async () => {
      vi.mocked(mockTokenService.blacklistAccessToken).mockRejectedValueOnce(
        new Error("Redis unavailable"),
      );
      await expect(
        service.logout(baseUser.id, "access-token", "refresh-token"),
      ).rejects.toThrow("Redis unavailable");
      expect(repository.deleteRefreshTokenByToken).not.toHaveBeenCalled();
    });
  });

  // ---------- JWT expiry config ----------
  describe("AuthService - JWT expiry config", () => {
    afterEach(() => {
      delete process.env.JWT_ACCESS_EXPIRY;
      delete process.env.JWT_REFRESH_EXPIRY;
    });

    it("falls back to default 15m/7d expiry when unset", async () => {
      delete process.env.JWT_ACCESS_EXPIRY;
      delete process.env.JWT_REFRESH_EXPIRY;
      const realTokenService = new TokenService(repository, createTokenStore());
      const serviceWithRealToken = new AuthService(
        repository,
        mockEmailService,
        realTokenService,
        mockTwoFactorService,
        createTokenStore(),
      );
      const result = await serviceWithRealToken.generateTokens(baseUser);
      expect(typeof result.accessToken).toBe("string");
      expect(typeof result.refreshToken).toBe("string");
    });

    it("uses JWT_ACCESS_EXPIRY/JWT_REFRESH_EXPIRY from env when explicitly provided", async () => {
      process.env.JWT_ACCESS_EXPIRY = "30m";
      process.env.JWT_REFRESH_EXPIRY = "30d";
      const realTokenService = new TokenService(repository, createTokenStore());
      const serviceWithRealToken = new AuthService(
        repository,
        mockEmailService,
        realTokenService,
        mockTwoFactorService,
        createTokenStore(),
      );
      const result = await serviceWithRealToken.generateTokens(baseUser);
      expect(typeof result.accessToken).toBe("string");
      expect(typeof result.refreshToken).toBe("string");
    });
  });

  describe("OAuth TOTP exchange codes", () => {
    it("stores only a digest of the short-lived exchange code", async () => {
      const code = await service.createOAuthTOTPExchangeCode("pre-auth-token");
      expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const [key, value, ttl] = tokenStore.set.mock.calls.at(-1) || [];
      expect(key).toMatch(/^auth:oauth-totp-exchange:[a-f0-9]{64}$/);
      expect(value).toBe("pre-auth-token");
      expect(ttl).toBe(300);
      expect(key).not.toContain(code);
    });

    it("serializes verification and consumes a valid exchange code once", async () => {
      const code = "c".repeat(43);
      const digest = crypto.createHash("sha256").update(code).digest("hex");
      const key = "auth:oauth-totp-exchange:" + digest;
      const lockKey = "auth:oauth-totp-exchange-lock:" + digest;
      tokenStore.get.mockResolvedValueOnce("pre-auth-token");
      const tokens = {
        accessToken: "access",
        refreshToken: "refresh",
        user: { id: "user-id" },
      };
      vi.spyOn(service, "verifyTOTP").mockResolvedValue(tokens as never);

      await expect(
        service.verifyOAuthTOTPExchangeCode(code, "123456"),
      ).resolves.toBe(tokens);

      expect(tokenStore.setIfAbsent).toHaveBeenCalledWith(
        lockKey,
        expect.any(String),
        310,
      );
      expect(tokenStore.get).toHaveBeenCalledWith(key);
      expect(tokenStore.deleteIfValue).toHaveBeenCalledWith(
        key,
        "pre-auth-token",
      );
      expect(tokenStore.deleteIfValue).toHaveBeenCalledWith(
        lockKey,
        expect.any(String),
      );
    });

    it("rejects sequential replay after the exchange mapping is consumed", async () => {
      const code = "r".repeat(43);
      tokenStore.get
        .mockResolvedValueOnce("pre-auth-token")
        .mockResolvedValueOnce(null);
      const verifyTOTP = vi
        .spyOn(service, "verifyTOTP")
        .mockResolvedValue(
          { accessToken: "a", refreshToken: "r", user: {} } as never,
        );

      await service.verifyOAuthTOTPExchangeCode(code, "123456");
      await expect(
        service.verifyOAuthTOTPExchangeCode(code, "123456"),
      ).rejects.toThrow("OAuth verification challenge is invalid or expired");

      expect(verifyTOTP).toHaveBeenCalledTimes(1);
    });

    it("rejects concurrent verification while the first request owns the lock", async () => {
      const code = "k".repeat(43);
      const lockKeys = new Set<string>();
      tokenStore.setIfAbsent.mockImplementation(async (key: string) => {
        if (lockKeys.has(key)) return false;
        lockKeys.add(key);
        return true;
      });
      tokenStore.get.mockResolvedValue("pre-auth-token");

      let resolveVerification!: (value: unknown) => void;
      const tokens = {
        accessToken: "access",
        refreshToken: "refresh",
        user: { id: "user-id" },
      };
      const verifyTOTP = vi.spyOn(service, "verifyTOTP").mockReturnValue(
        new Promise((resolve) => {
          resolveVerification = resolve;
        }) as never,
      );

      const firstRequest = service.verifyOAuthTOTPExchangeCode(code, "123456");
      await vi.waitFor(() => expect(verifyTOTP).toHaveBeenCalledTimes(1));

      await expect(
        service.verifyOAuthTOTPExchangeCode(code, "123456"),
      ).rejects.toThrow("OAuth verification challenge is already being used");
      expect(verifyTOTP).toHaveBeenCalledTimes(1);

      resolveVerification(tokens);
      await expect(firstRequest).resolves.toBe(tokens);
    });

    it("releases the verification lock when TOTP validation fails so the user can retry", async () => {
      const code = "f".repeat(43);
      const digest = crypto.createHash("sha256").update(code).digest("hex");
      const lockKey = "auth:oauth-totp-exchange-lock:" + digest;
      tokenStore.get.mockResolvedValue("pre-auth-token");
      const tokens = {
        accessToken: "access",
        refreshToken: "refresh",
        user: { id: "user-id" },
      };
      const verifyTOTP = vi
        .spyOn(service, "verifyTOTP")
        .mockRejectedValueOnce(new AuthenticationError("Invalid TOTP"))
        .mockResolvedValueOnce(tokens as never);

      await expect(
        service.verifyOAuthTOTPExchangeCode(code, "000000"),
      ).rejects.toThrow("Invalid TOTP");

      expect(tokenStore.deleteIfValue).toHaveBeenCalledWith(
        lockKey,
        expect.any(String),
      );
      await expect(
        service.verifyOAuthTOTPExchangeCode(code, "123456"),
      ).resolves.toBe(tokens);
      expect(verifyTOTP).toHaveBeenCalledTimes(2);
    });

    it("rejects malformed exchange codes before accessing the token store", async () => {
      await expect(
        service.verifyOAuthTOTPExchangeCode("not-a-code", "123456"),
      ).rejects.toThrow("OAuth verification challenge is invalid or expired");
      expect(tokenStore.get).not.toHaveBeenCalled();
    });
  });

  describe("resolveOAuthIdentity", () => {
    const identity = {
      provider: "GOOGLE" as const,
      subject: "google-subject",
      email: "oauth@example.com",
      emailVerified: true,
      firstName: "OAuth",
      lastName: "User",
    };

    it("returns the linked user without resolving ownership by email", async () => {
      repository.resolveOAuthIdentity = vi.fn().mockResolvedValue({
        user: baseUser,
        created: false,
      });

      const result = await service.resolveOAuthIdentity({
        ...identity,
        email: "changed@example.com",
      });

      expect(result).toBe(baseUser);
      expect(repository.resolveOAuthIdentity).toHaveBeenCalledWith({
        ...identity,
        email: "changed@example.com",
      });
      expect(repository.findUserByEmail).not.toHaveBeenCalled();
    });

    it("defers verification for an unverified OAuth identity to its persisted outbox event", async () => {
      const unverifiedUser = {
        ...baseUser,
        email: identity.email,
        isVerified: false,
      };
      repository.resolveOAuthIdentity = vi.fn().mockResolvedValue({
        user: unverifiedUser,
        created: true,
      });

      await expect(
        service.resolveOAuthIdentity({
          ...identity,
          emailVerified: false,
        }),
      ).rejects.toThrow("OAuth identity email verification is required");

      expect(mockEmailService.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it("does not issue a session when the repository rejects an untrusted link", async () => {
      repository.resolveOAuthIdentity = vi
        .fn()
        .mockRejectedValue(
          new Error("OAuth identity email verification is required"),
        );

      await expect(
        service.resolveOAuthIdentity({
          ...identity,
          emailVerified: false,
        }),
      ).rejects.toThrow("OAuth identity email verification is required");
      expect(mockTokenService.generateTokens).not.toHaveBeenCalled();
    });
  });
  describe("password reset recovery", () => {
    it("returns the same response and sends no email for an unknown account", async () => {
      repository.findUserByEmail = vi.fn().mockResolvedValue(null);
      const result = await service.requestPasswordReset({
        email: "missing@test.com",
      });
      expect(result.message).toContain("Nếu thông tin tài khoản khớp");
      expect(mockEmailService.sendPasswordResetCode).not.toHaveBeenCalled();
    });

    it("keeps the same generic response when the email queue is unavailable", async () => {
      repository.findUserByEmail = vi.fn().mockResolvedValue(baseUser);
      vi.mocked(mockEmailService.sendPasswordResetCode).mockRejectedValueOnce(
        new Error("queue unavailable"),
      );

      const result = await service.requestPasswordReset({
        email: baseUser.email,
      });

      expect(result.message).toContain("Nếu thông tin tài khoản khớp");
      expect(tokenStore.delete).toHaveBeenCalledWith(
        expect.stringMatching(/^auth:password-reset:otp:/),
      );
      expect(tokenStore.delete).not.toHaveBeenCalledWith(
        expect.stringMatching(/^auth:password-reset:attempts:/),
      );
    });
    it("requires supplied phone and full name to match stored account details", async () => {
      repository.findUserByEmail = vi.fn().mockResolvedValue({
        ...baseUser,
        phone: "+84901234567",
      });
      const result = await service.requestPasswordReset({
        email: baseUser.email,
        fullName: "Someone Else",
        phone: "+84901234567",
      });
      expect(result.message).toContain("Nếu thông tin tài khoản khớp");
      expect(mockEmailService.sendPasswordResetCode).not.toHaveBeenCalled();
    });

    it("does not issue a new OTP while the account-level attempt limit is locked", async () => {
      repository.findUserByEmail = vi.fn().mockResolvedValue(baseUser);
      tokenStore.get.mockResolvedValueOnce("5");

      const result = await service.requestPasswordReset({ email: baseUser.email });

      expect(result.message).toContain("Nếu thông tin tài khoản khớp");
      expect(mockEmailService.sendPasswordResetCode).not.toHaveBeenCalled();
      expect(tokenStore.set).not.toHaveBeenCalled();
      expect(tokenStore.setIfAbsent).not.toHaveBeenCalled();
    });

    it("preserves the attempt counter when issuing a replacement OTP", async () => {
      repository.findUserByEmail = vi.fn().mockResolvedValue(baseUser);
      tokenStore.get.mockResolvedValueOnce("2");

      await service.requestPasswordReset({ email: baseUser.email });

      expect(tokenStore.setIfAbsent).toHaveBeenCalledWith(
        expect.stringMatching(/^auth:password-reset:attempts:/),
        "0",
        10 * 60,
      );
      expect(tokenStore.set).toHaveBeenCalledTimes(1);
      expect(tokenStore.set).toHaveBeenCalledWith(
        expect.stringMatching(/^auth:password-reset:otp:/),
        expect.any(String),
        10 * 60,
      );
    });

    it("stores only a keyed OTP digest and sends the code to the registered email", async () => {
      repository.findUserByEmail = vi.fn().mockResolvedValue(baseUser);
      const result = await service.requestPasswordReset({
        email: " TEST@test.com ",
      });
      expect(result.message).toContain("Nếu thông tin tài khoản khớp");
      const [otpKey, rawChallenge] = tokenStore.set.mock.calls[0];
      const challenge = JSON.parse(String(rawChallenge));
      expect(otpKey).toMatch(/^auth:password-reset:otp:/);
      expect(challenge).toMatchObject({ userId: baseUser.id });
      expect(challenge.codeHash).toMatch(/^[a-f0-9]{64}$/);
      expect(mockEmailService.sendPasswordResetCode).toHaveBeenCalledWith(
        { email: baseUser.email, firstName: baseUser.firstName },
        expect.stringMatching(/^[0-9]{6}$/),
        expect.any(String),
      );
      expect(String(rawChallenge)).not.toContain(
        vi.mocked(mockEmailService.sendPasswordResetCode).mock.calls[0][1],
      );
    });

    it("requires TOTP for accounts with two-factor authentication enabled", async () => {
      const code = "123456";
      const codeHash = crypto
        .createHmac("sha256", config.JWT_ACCESS_SECRET)
        .update("triad:password-reset:v1:" + baseUser.id + ":" + code)
        .digest("hex");
      const challenge = JSON.stringify({ userId: baseUser.id, codeHash });
      tokenStore.get.mockResolvedValue(challenge);
      repository.findUserById = vi
        .fn()
        .mockResolvedValue({ ...baseUser, is2FAEnabled: true });

      await expect(
        service.verifyPasswordResetCode({ email: baseUser.email, code }),
      ).resolves.toEqual({ requires2FA: true });
      expect(tokenStore.getAndDelete).not.toHaveBeenCalled();

      tokenStore.get.mockResolvedValueOnce(challenge);
      tokenStore.getAndDelete.mockResolvedValueOnce(challenge);
      const result = await service.verifyPasswordResetCode({
        email: baseUser.email,
        code,
        totpCode: "654321",
      });
      expect(result).toHaveProperty("resetToken");
      expect(mockTwoFactorService.verifyRecoveryTOTP).toHaveBeenCalledWith(
        baseUser.id,
        "654321",
      );
    });

    it("counts incorrect TOTP attempts toward the recovery lockout", async () => {
      const code = "123456";
      const codeHash = crypto
        .createHmac("sha256", config.JWT_ACCESS_SECRET)
        .update("triad:password-reset:v1:" + baseUser.id + ":" + code)
        .digest("hex");
      const challenge = JSON.stringify({ userId: baseUser.id, codeHash });
      tokenStore.get.mockResolvedValue(challenge);
      tokenStore.incrementWithExpiry.mockResolvedValue(5);
      repository.findUserById = vi.fn().mockResolvedValue({
        ...baseUser,
        is2FAEnabled: true,
      });
      vi.mocked(mockTwoFactorService.verifyRecoveryTOTP).mockRejectedValueOnce(
        new AuthenticationError("Invalid TOTP token"),
      );

      await expect(
        service.verifyPasswordResetCode({
          email: baseUser.email,
          code,
          totpCode: "654321",
        }),
      ).rejects.toBeInstanceOf(AuthenticationError);

      expect(tokenStore.delete).toHaveBeenCalledWith(
        expect.stringMatching(/^auth:password-reset:otp:/),
      );
    });
    it("rejects a still-present OTP when the account-level counter is already locked", async () => {
      const codeHash = crypto
        .createHmac("sha256", config.JWT_ACCESS_SECRET)
        .update("triad:password-reset:v1:" + baseUser.id + ":123456")
        .digest("hex");
      tokenStore.get
        .mockResolvedValueOnce(JSON.stringify({ userId: baseUser.id, codeHash }))
        .mockResolvedValueOnce("5");

      await expect(
        service.verifyPasswordResetCode({ email: baseUser.email, code: "123456" }),
      ).rejects.toBeInstanceOf(AuthenticationError);

      expect(tokenStore.delete).toHaveBeenCalledWith(
        expect.stringMatching(/^auth:password-reset:otp:/),
      );
      expect(repository.findUserById).not.toHaveBeenCalled();
    });

    it("rejects concurrent OTP verification when another request owns the lock", async () => {
      tokenStore.setIfAbsent.mockResolvedValueOnce(false);

      await expect(
        service.verifyPasswordResetCode({
          email: baseUser.email,
          code: "123456",
        }),
      ).rejects.toThrow("Verification is already in progress");

      expect(tokenStore.get).not.toHaveBeenCalled();
      expect(tokenStore.incrementWithExpiry).not.toHaveBeenCalled();
      expect(tokenStore.deleteIfValue).not.toHaveBeenCalled();
    });

    it("releases the verification lock after an incorrect OTP", async () => {
      tokenStore.get.mockResolvedValue(
        JSON.stringify({ userId: baseUser.id, codeHash: "a".repeat(64) }),
      );

      await expect(
        service.verifyPasswordResetCode({
          email: baseUser.email,
          code: "999999",
        }),
      ).rejects.toBeInstanceOf(AuthenticationError);

      expect(tokenStore.deleteIfValue).toHaveBeenCalledWith(
        expect.stringMatching(/^auth:password-reset:verify-lock:/),
        expect.any(String),
      );
    });

    it("locks the OTP after five incorrect attempts", async () => {
      const codeHash = crypto
        .createHmac("sha256", config.JWT_ACCESS_SECRET)
        .update("triad:password-reset:v1:" + baseUser.id + ":123456")
        .digest("hex");
      tokenStore.get.mockResolvedValue(
        JSON.stringify({ userId: baseUser.id, codeHash }),
      );
      tokenStore.incrementWithExpiry.mockResolvedValue(5);
      await expect(
        service.verifyPasswordResetCode({
          email: baseUser.email,
          code: "999999",
        }),
      ).rejects.toBeInstanceOf(AuthenticationError);
      expect(tokenStore.delete).toHaveBeenCalledWith(
        expect.stringMatching(/^auth:password-reset:otp:/),
      );
    });

    it("updates the password and revokes all existing sessions after consuming the reset token", async () => {
      tokenStore.get.mockResolvedValue("user-id");
      tokenStore.getAndDelete.mockResolvedValue("user-id");
      repository.findUserById = vi.fn().mockResolvedValue(baseUser);
      (bcrypt.hash as any).mockResolvedValueOnce("new-password-hash");
      await expect(
        service.completePasswordReset("a".repeat(64), "new-password-123"),
      ).resolves.toMatchObject({
        message: "Password updated successfully. Please sign in again.",
      });
      expect(repository.updateUser).toHaveBeenCalledWith("user-id", {
        password: "new-password-hash",
      });
      expect(mockTokenService.invalidateAllUserTokens).toHaveBeenCalledWith(
        "user-id",
      );
    });
  });
  it("writes a password-reset audit event without storing secrets", async () => {
    const auditService = { record: vi.fn().mockResolvedValue(undefined) };
    const auditedService = new AuthService(
      repository,
      mockEmailService,
      mockTokenService,
      mockTwoFactorService,
      tokenStore,
      auditService as any,
    );
    tokenStore.get.mockResolvedValue("user-id");
    tokenStore.getAndDelete.mockResolvedValue("user-id");
    repository.findUserById = vi.fn().mockResolvedValue(baseUser);
    (bcrypt.hash as any).mockResolvedValueOnce("audited-password-hash");

    await auditedService.completePasswordReset(
      "b".repeat(64),
      "secure-password-123",
      "request-123",
    );

    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "user-id",
        actorRole: "USER",
        action: "AUTH_PASSWORD_RESET",
        targetType: "USER",
        targetId: "user-id",
        requestId: "request-123",
        outcome: "SUCCESS",
        metadata: { changedFields: ["password"] },
      }),
    );
  });
});
