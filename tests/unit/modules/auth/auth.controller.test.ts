import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { AuthController } from "@modules/auth/auth.controller";
import type { AuthService } from "@modules/auth/auth.service";
import config from "@config";
import { readCsrfSessionId } from "@shared/utils/csrf-token";
import { AuthenticationError } from "@shared/errors/application-error";

vi.mock("@shared/utils/csrf-token", () => ({
  readCsrfSessionId: vi.fn(() => "session-1"),
  generateCsrfToken: vi.fn(() => "csrf-token"),
}));

function response() {
  const res = {} as Response;
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  res.cookie = vi.fn().mockReturnValue(res);
  res.clearCookie = vi.fn().mockReturnValue(res);
  res.set = vi.fn().mockReturnValue(res);
  res.redirect = vi.fn().mockReturnValue(res);
  return res;
}
function request(overrides: Record<string, unknown> = {}) {
  return {
    body: {},
    query: {},
    params: {},
    cookies: {},
    headers: {},
    user: { id: "user-1" },
    ...overrides,
  } as unknown as Request;
}
describe("AuthController", () => {
  beforeEach(() => vi.clearAllMocks());

  it("register returns created user and message", async () => {
    const service = {
      register: vi
        .fn()
        .mockResolvedValue({ user: { id: "u1" }, message: "Registered" }),
    } as unknown as AuthService;
    const res = response();
    await new AuthController(service).register(
      request({ body: { email: "a@b.com" } }),
      res,
      vi.fn(),
    );
    expect(service.register).toHaveBeenCalledWith({ email: "a@b.com" });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { user: { id: "u1" } },
      message: "Registered",
    });
  });

  it("login returns a pre-auth challenge and sets a short-lived HttpOnly fallback cookie", async () => {
    const service = {
      login: vi.fn().mockResolvedValue({
        requires2FA: true,
        preAuthToken: "pre",
        message: "Verify",
      }),
    } as unknown as AuthService;
    const res = response();
    await new AuthController(service).login(
      request({ body: { email: "a@b.com", password: "pw" } }),
      res,
      vi.fn(),
    );
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { requires2FA: true, preAuthToken: "pre", message: "Verify" },
    });
    expect(res.cookie).toHaveBeenCalledWith(
      "oauth2fa",
      "pre",
      expect.objectContaining({
        httpOnly: true,
        path: "/api/auth/verify-totp",
        maxAge: 5 * 60 * 1000,
      }),
    );
    expect(res.cookie).not.toHaveBeenCalledWith(
      "accessToken",
      expect.anything(),
      expect.anything(),
    );
  });

  it("rejects an unexpected login service result", async () => {
    const service = {
      login: vi.fn().mockResolvedValue({ unexpected: true }),
    } as unknown as AuthService;
    const next = vi.fn();
    new AuthController(service).login(request(), response(), next);
    await vi.waitFor(() => {
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({ message: "Unexpected result from login" }),
      );
    });
  });

  it("requires refresh token before calling service", async () => {
    const service = { refreshToken: vi.fn() } as unknown as AuthService;
    const next = vi.fn();
    await new AuthController(service).refresh(request(), response(), next);
    expect(service.refreshToken).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Refresh token required" }),
    );
  });

  it("requires a token when verifying 2FA", async () => {
    const service = { verify2FA: vi.fn() } as unknown as AuthService;
    const next = vi.fn();
    await new AuthController(service).verify2FA(
      request({ body: {} }),
      response(),
      next,
    );
    expect(service.verify2FA).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Token is required" }),
    );
  });

  it("requires both pre-auth token and TOTP token", async () => {
    const service = { verifyTOTP: vi.fn() } as unknown as AuthService;
    const next = vi.fn();
    await new AuthController(service).verifyTOTP(
      request({ body: { token: "123456" } }),
      response(),
      next,
    );
    expect(service.verifyTOTP).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "A pre-authentication challenge and TOTP token are required",
      }),
    );
  });

  it("redirects OAuth callback failures to the frontend error URL", async () => {
    const service = {} as AuthService;
    const res = response();
    await new AuthController(service).googleCallback(
      request({ user: null }),
      res,
    );
    expect(res.redirect).toHaveBeenCalledWith(
      expect.stringMatching(/\?error=auth_failed$/),
    );
  });

  it("verifies an email and issues authentication cookies", async () => {
    const service = {
      verifyEmail: vi.fn().mockResolvedValue({
        accessToken: "access",
        refreshToken: "refresh",
        user: { id: "u1" },
      }),
    } as unknown as AuthService;
    const res = response();

    await new AuthController(service).verifyEmail(
      request({ query: { token: "verification-token" } }),
      res,
      vi.fn(),
    );

    expect(service.verifyEmail).toHaveBeenCalledWith("verification-token");
    expect(res.cookie).toHaveBeenCalledTimes(3);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { user: { id: "u1" }, csrfToken: "csrf-token" },
      }),
    );
  });

  it("returns a TOTP challenge after email verification for 2FA accounts", async () => {
    const service = {
      verifyEmail: vi.fn().mockResolvedValue({
        requires2FA: true,
        preAuthToken: "pre-auth",
        message: "2FA required",
      }),
    } as unknown as AuthService;
    const res = response();

    await new AuthController(service).verifyEmail(
      request({ query: { token: "stale-verification-token" } }),
      res,
      vi.fn(),
    );

    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: {
        requires2FA: true,
        preAuthToken: "pre-auth",
        message: "2FA required",
      },
    });
    expect(res.cookie).toHaveBeenCalledWith(
      "oauth2fa",
      "pre-auth",
      expect.objectContaining({
        httpOnly: true,
        path: "/api/auth/verify-totp",
      }),
    );
  });

  it("rejects email verification without a token", async () => {
    const service = { verifyEmail: vi.fn() } as unknown as AuthService;
    const next = vi.fn();

    await new AuthController(service).verifyEmail(request(), response(), next);

    expect(service.verifyEmail).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Verification token is required" }),
    );
  });

  it("resends email verification", async () => {
    const service = {
      resendVerificationEmail: vi.fn().mockResolvedValue({ message: "Sent" }),
    } as unknown as AuthService;
    const res = response();

    await new AuthController(service).resendVerification(
      request({ body: { email: "user@example.com" } }),
      res,
      vi.fn(),
    );

    expect(service.resendVerificationEmail).toHaveBeenCalledWith(
      "user@example.com",
    );
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: "Sent",
    });
  });

  it("login issues cookies when credentials produce auth tokens", async () => {
    const service = {
      login: vi.fn().mockResolvedValue({
        accessToken: "access",
        refreshToken: "refresh",
        user: { id: "u1" },
      }),
    } as unknown as AuthService;
    const res = response();

    await new AuthController(service).login(
      request({ body: { email: "user@example.com", password: "pw" } }),
      res,
      vi.fn(),
    );

    expect(res.cookie).toHaveBeenCalledTimes(3);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { user: { id: "u1" }, csrfToken: "csrf-token" },
      }),
    );
  });

  it("rejects auth cookie issuance when the access token has no CSRF session", async () => {
    vi.mocked(readCsrfSessionId).mockReturnValueOnce(null);
    const service = {
      login: vi.fn().mockResolvedValue({
        accessToken: "access",
        refreshToken: "refresh",
        user: { id: "u1" },
      }),
    } as unknown as AuthService;
    const next = vi.fn();

    await new AuthController(service).login(
      request({ body: { email: "user@example.com", password: "pw" } }),
      response(),
      next,
    );

    await vi.waitFor(() => {
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Sign in again to renew the session",
        }),
      );
    });
  });

  it("applies production cookie security and configured cookie domain", async () => {
    const productionDescriptor = Object.getOwnPropertyDescriptor(
      config,
      "isProduction",
    );
    const domainDescriptor = Object.getOwnPropertyDescriptor(
      config,
      "COOKIE_DOMAIN",
    );
    Object.defineProperty(config, "isProduction", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(config, "COOKIE_DOMAIN", {
      value: ".example.com",
      configurable: true,
    });
    const service = {
      login: vi.fn().mockResolvedValue({
        accessToken: "access",
        refreshToken: "refresh",
        user: { id: "u1" },
      }),
    } as unknown as AuthService;
    const res = response();

    try {
      await new AuthController(service).login(
        request({ body: { email: "user@example.com", password: "pw" } }),
        res,
        vi.fn(),
      );

      expect(res.cookie).toHaveBeenCalledWith(
        "accessToken",
        "access",
        expect.objectContaining({
          secure: true,
          sameSite: "none",
          domain: ".example.com",
        }),
      );
    } finally {
      if (productionDescriptor)
        Object.defineProperty(config, "isProduction", productionDescriptor);
      if (domainDescriptor)
        Object.defineProperty(config, "COOKIE_DOMAIN", domainDescriptor);
    }
  });

  it("refreshes using the refresh cookie before the body token", async () => {
    const service = {
      refreshToken: vi.fn().mockResolvedValue({
        accessToken: "new-access",
        refreshToken: "new-refresh",
        user: { id: "u1" },
      }),
    } as unknown as AuthService;
    const res = response();

    await new AuthController(service).refresh(
      request({
        cookies: { refreshToken: "cookie-token" },
        body: { refreshToken: "body-token" },
      }),
      res,
      vi.fn(),
    );

    expect(service.refreshToken).toHaveBeenCalledWith("cookie-token");
    expect(res.cookie).toHaveBeenCalledTimes(3);
  });

  it("refreshes using the body token when no refresh cookie exists", async () => {
    const service = {
      refreshToken: vi.fn().mockResolvedValue({
        accessToken: "new-access",
        refreshToken: "new-refresh",
        user: { id: "u1" },
      }),
    } as unknown as AuthService;

    await new AuthController(service).refresh(
      request({ body: { refreshToken: "body-token" } }),
      response(),
      vi.fn(),
    );

    expect(service.refreshToken).toHaveBeenCalledWith("body-token");
  });

  it("logs out and clears all authentication cookies", async () => {
    const service = {
      logout: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthService;
    const res = response();

    await new AuthController(service).logout(
      request({
        headers: { authorization: "Bearer access-token" },
        cookies: { refreshToken: "refresh-token" },
      }),
      res,
      vi.fn(),
    );

    expect(service.logout).toHaveBeenCalledWith(
      "user-1",
      "access-token",
      "refresh-token",
    );
    expect(res.clearCookie).toHaveBeenCalledTimes(3);
    expect(res.json).toHaveBeenCalled();
  });

  it("clears authentication cookies even when logout fails", async () => {
    const service = {
      logout: vi.fn().mockRejectedValue(new Error("logout failed")),
    } as unknown as AuthService;
    const res = response();
    const next = vi.fn();

    await new AuthController(service).logout(request(), res, next);

    expect(res.clearCookie).toHaveBeenCalledTimes(3);
    await vi.waitFor(() => {
      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  it("renews the CSRF cookie for a valid access session", async () => {
    const res = response();

    await new AuthController({} as AuthService).csrf(
      request({ cookies: { accessToken: "access-token" } }),
      res,
      vi.fn(),
    );

    expect(readCsrfSessionId).toHaveBeenCalledWith("access-token", "access");
    expect(res.set).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(res.cookie).toHaveBeenCalledOnce();
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { csrfToken: "csrf-token", user: { id: "user-1" } },
    });
  });

  it("uses the bearer access token when renewing CSRF", async () => {
    const res = response();

    await new AuthController({} as AuthService).csrf(
      request({ headers: { authorization: "Bearer bearer-token" } }),
      res,
      vi.fn(),
    );

    expect(readCsrfSessionId).toHaveBeenCalledWith("bearer-token", "access");
  });

  it("falls back to the access cookie when the bearer value is empty", async () => {
    const res = response();

    await new AuthController({} as AuthService).csrf(
      request({
        headers: { authorization: "Bearer " },
        cookies: { accessToken: "cookie-token" },
      }),
      res,
      vi.fn(),
    );

    expect(readCsrfSessionId).toHaveBeenCalledWith("cookie-token", "access");
  });

  it("rejects CSRF renewal when the access token has no session", async () => {
    vi.mocked(readCsrfSessionId).mockReturnValueOnce(null);
    const next = vi.fn();

    await new AuthController({} as AuthService).csrf(
      request(),
      response(),
      next,
    );

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Sign in again to renew the session",
      }),
    );
  });

  it("enables two-factor authentication", async () => {
    const result = { secret: "secret", qrCode: "qr" };
    const service = {
      enable2FA: vi.fn().mockResolvedValue(result),
    } as unknown as AuthService;
    const res = response();

    await new AuthController(service).enable2FA(request(), res, vi.fn());

    expect(service.enable2FA).toHaveBeenCalledWith("user-1");
    expect(res.json).toHaveBeenCalledWith({ success: true, data: result });
  });

  it("verifies a two-factor token", async () => {
    const result = { enabled: true };
    const service = {
      verify2FA: vi.fn().mockResolvedValue(result),
    } as unknown as AuthService;
    const res = response();

    await new AuthController(service).verify2FA(
      request({ body: { token: "123456" } }),
      res,
      vi.fn(),
    );

    expect(service.verify2FA).toHaveBeenCalledWith("user-1", "123456");
    expect(res.json).toHaveBeenCalledWith({ success: true, data: result });
  });

  it("disables two-factor authentication with a verified code", async () => {
    const result = { enabled: false };
    const service = {
      disable2FA: vi.fn().mockResolvedValue(result),
    } as unknown as AuthService;
    const res = response();
    await new AuthController(service).disable2FA(
      request({ body: { token: "123456" } }),
      res,
      vi.fn(),
    );
    expect(service.disable2FA).toHaveBeenCalledWith("user-1", "123456");
    expect(res.json).toHaveBeenCalledWith({ success: true, data: result });
  });

  it("rejects disabling 2FA without a token", async () => {
    const service = { disable2FA: vi.fn() } as unknown as AuthService;
    const next = vi.fn();
    await new AuthController(service).disable2FA(request(), response(), next);
    await vi.waitFor(() =>
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({ message: "Token is required" }),
      ),
    );
    expect(service.disable2FA).not.toHaveBeenCalled();
  });

  it("rejects an unexpected TOTP verification result", async () => {
    const service = {
      verifyTOTP: vi.fn().mockResolvedValue({ unexpected: true }),
    } as unknown as AuthService;
    const next = vi.fn();

    await new AuthController(service).verifyTOTP(
      request({ body: { preAuthToken: "pre", token: "123456" } }),
      response(),
      next,
    );

    await vi.waitFor(() => {
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Unexpected result from TOTP verification",
        }),
      );
    });
  });

  it("verifies TOTP and issues authentication cookies", async () => {
    const service = {
      verifyTOTP: vi.fn().mockResolvedValue({
        accessToken: "access",
        refreshToken: "refresh",
        user: { id: "u1" },
      }),
    } as unknown as AuthService;
    const res = response();

    await new AuthController(service).verifyTOTP(
      request({ body: { preAuthToken: "pre", token: "123456" } }),
      res,
      vi.fn(),
    );

    expect(service.verifyTOTP).toHaveBeenCalledWith("pre", "123456");
    expect(res.cookie).toHaveBeenCalledTimes(3);
  });

  it("verifies OAuth TOTP with a one-time exchange code instead of a cross-site cookie", async () => {
    const service = {
      verifyTOTP: vi.fn(),
      verifyOAuthTOTPExchangeCode: vi.fn().mockResolvedValue({
        accessToken: "access",
        refreshToken: "refresh",
        user: { id: "u1" },
      }),
    } as unknown as AuthService;
    const res = response();

    await new AuthController(service).verifyTOTP(
      request({
        body: { token: "123456", oauthChallengeCode: "c".repeat(43) },
      }),
      res,
      vi.fn(),
    );

    expect(service.verifyOAuthTOTPExchangeCode).toHaveBeenCalledWith(
      "c".repeat(43),
      "123456",
    );
    expect(service.verifyTOTP).not.toHaveBeenCalled();
    expect(res.clearCookie).not.toHaveBeenCalled();
    expect(res.cookie).toHaveBeenCalledTimes(3);
  });

  it("keeps the OAuth challenge cookie after an incorrect TOTP so the user can retry", async () => {
    const service = {
      verifyTOTP: vi
        .fn()
        .mockRejectedValue(new AuthenticationError("Invalid TOTP token")),
    } as unknown as AuthService;
    const res = response();
    const next = vi.fn();

    await new AuthController(service).verifyTOTP(
      request({
        body: { token: "000000" },
        cookies: { oauth2fa: "oauth-pre-auth" },
      }),
      res,
      next,
    );

    await vi.waitFor(() => {
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({ message: "Invalid TOTP token" }),
      );
    });
    expect(res.clearCookie).not.toHaveBeenCalled();
  });

  it("redirects successful Google and Facebook OAuth callbacks", async () => {
    const service = {} as AuthService;
    const user = {
      tokens: { accessToken: "access", refreshToken: "refresh" },
    };
    const googleResponse = response();
    const facebookResponse = response();
    const controller = new AuthController(service);

    await controller.googleCallback(request({ user }), googleResponse);
    await controller.facebookCallback(request({ user }), facebookResponse);

    expect(googleResponse.redirect).toHaveBeenCalledWith(
      expect.stringContaining("#oauth=success"),
    );
    expect(facebookResponse.redirect).toHaveBeenCalledWith(
      expect.stringContaining("#oauth=success"),
    );
    expect(googleResponse.cookie).toHaveBeenCalledTimes(3);
    expect(facebookResponse.cookie).toHaveBeenCalledTimes(3);
  });

  it("redirects unverified OAuth identities to the email-verification message", async () => {
    const res = response();
    await new AuthController({} as AuthService).facebookCallback(
      request({ user: { emailVerificationRequired: true } }),
      res,
    );

    expect(res.clearCookie).toHaveBeenCalledWith(
      "oauth2fa",
      expect.objectContaining({ path: "/api/auth/verify-totp" }),
    );
    expect(res.redirect).toHaveBeenCalledWith(
      expect.stringContaining("error=email_verification_required"),
    );
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it("redirects OAuth 2FA through a short-lived opaque one-time exchange code", async () => {
    const res = response();
    const service = {
      createOAuthTOTPExchangeCode: vi.fn().mockResolvedValue("c".repeat(43)),
    } as unknown as AuthService;
    await new AuthController(service).googleCallback(
      request({
        user: {
          twoFactor: {
            requires2FA: true,
            preAuthToken: "oauth-pre-auth",
          },
        },
      }),
      res,
    );

    expect(service.createOAuthTOTPExchangeCode).toHaveBeenCalledWith(
      "oauth-pre-auth",
    );
    expect(res.cookie).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith(
      expect.stringContaining("#oauth2fa=1&provider=google&challenge=" + "c".repeat(43)),
    );
    expect(res.redirect).not.toHaveBeenCalledWith(
      expect.stringContaining("oauth-pre-auth"),
    );
  });

  it("rejects malformed OAuth token payloads without setting auth cookies", async () => {
    const res = response();

    await new AuthController({} as AuthService).googleCallback(
      request({ user: { tokens: { accessToken: 123, refreshToken: "" } } }),
      res,
    );

    expect(res.cookie).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith(
      expect.stringMatching(/\\?error=auth_failed$/),
    );
  });

  it("redirects Facebook OAuth callback failures to the frontend error URL", async () => {
    const res = response();

    await new AuthController({} as AuthService).facebookCallback(
      request({ user: null }),
      res,
    );

    expect(res.redirect).toHaveBeenCalledWith(
      expect.stringMatching(/\?error=auth_failed$/),
    );
  });
});
