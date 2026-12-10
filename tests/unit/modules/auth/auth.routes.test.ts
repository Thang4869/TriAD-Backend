import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response, NextFunction } from "express";

const mocks = vi.hoisted(() => ({
  config: {
    FRONTEND_URL: "https://frontend.example",
    GOOGLE_CLIENT_ID: undefined as string | undefined,
    GOOGLE_CLIENT_SECRET: undefined as string | undefined,
    FACEBOOK_APP_ID: undefined as string | undefined,
    FACEBOOK_APP_SECRET: undefined as string | undefined,
    FACEBOOK_OAUTH_ENABLED: false,
  },
  issue: vi.fn(),
  authenticate: vi.fn(() => vi.fn()),
  authController: {
    register: vi.fn(),
    verifyEmail: vi.fn(),
    resendVerification: vi.fn(),
    requestPasswordReset: vi.fn(),
    verifyPasswordResetCode: vi.fn(),
    completePasswordReset: vi.fn(),
    login: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(),
    csrf: vi.fn(),
    enable2FA: vi.fn(),
    verify2FA: vi.fn(),
    disable2FA: vi.fn(),
    verifyTOTP: vi.fn(),
    googleCallback: vi.fn(),
    facebookCallback: vi.fn(),
  },
  authMiddleware: vi.fn(),
  totpIpRateLimiter: vi.fn(),
  totpRateLimiter: vi.fn(),
  totpDisableRateLimiter: vi.fn(),
}));

vi.mock("@config/index", () => ({ config: mocks.config }));
vi.mock("@/container", () => ({
  authController: mocks.authController,
  authMiddleware: mocks.authMiddleware,
  oauthStateStore: { issue: mocks.issue },
}));
vi.mock("@shared/middlewares/validation.middleware", () => ({
  validate: vi.fn(() => vi.fn()),
}));
vi.mock("@shared/middlewares/rate-limit.middleware", () => ({
  authRateLimiter: vi.fn(),
  authIpRateLimiter: vi.fn(),
  totpRateLimiter: mocks.totpRateLimiter,
  totpIpRateLimiter: mocks.totpIpRateLimiter,
  totpDisableRateLimiter: mocks.totpDisableRateLimiter,
  refreshRateLimiter: vi.fn(),
  passwordResetRateLimiter: vi.fn(),
}));
vi.mock("@shared/middlewares/csrf.middleware", () => ({
  csrfProtection: vi.fn(),
}));
vi.mock("@modules/auth/strategies/oauth2.strategy", () => ({
  default: { authenticate: mocks.authenticate },
}));

import { authRoutes } from "@modules/auth/auth.routes";

function routeHandler(path: string) {
  const layer = (
    authRoutes as unknown as {
      stack: Array<{
        route?: {
          path: string;
          stack: Array<{
            handle: (
              req: Request,
              res: Response,
              next: NextFunction,
            ) => unknown;
          }>;
        };
      }>;
    }
  ).stack.find((entry) => entry.route?.path === path);
  if (!layer?.route) throw new Error(`Route not found: ${path}`);
  return layer.route.stack[0].handle;
}

describe("authRoutes security middleware", () => {
  it("uses an authenticated account-scoped limiter for 2FA disable", () => {
    const route = (
      authRoutes as unknown as {
        stack: Array<{
          route?: {
            path: string;
            stack: Array<{ handle: unknown }>;
          };
        }>;
      }
    ).stack.find((entry) => entry.route?.path === "/2fa/disable")?.route;

    expect(route).toBeDefined();
    const handlers = route!.stack.map((layer) => layer.handle);
    expect(handlers.indexOf(mocks.authMiddleware)).toBeLessThan(
      handlers.indexOf(mocks.totpDisableRateLimiter),
    );
    expect(handlers).toContain(mocks.totpIpRateLimiter);
    expect(handlers).toContain(mocks.totpDisableRateLimiter);
    expect(handlers).not.toContain(mocks.totpRateLimiter);
  });
});

describe("authRoutes OAuth start handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.config.GOOGLE_CLIENT_ID = undefined;
    mocks.config.GOOGLE_CLIENT_SECRET = undefined;
    mocks.config.FACEBOOK_APP_ID = undefined;
    mocks.config.FACEBOOK_APP_SECRET = undefined;
    mocks.config.FACEBOOK_OAUTH_ENABLED = false;
    mocks.issue.mockResolvedValue("issued-state");
    mocks.authenticate.mockReturnValue(vi.fn());
  });

  it.each([
    ["/google", "GOOGLE"],
    ["/facebook", "FACEBOOK"],
  ] as const)(
    "redirects %s when provider credentials are unavailable",
    async (path, _provider) => {
      const redirect = vi.fn();
      await routeHandler(path)(
        {} as Request,
        { redirect } as unknown as Response,
        vi.fn(),
      );

      expect(redirect).toHaveBeenCalledWith(
        "https://frontend.example?error=oauth_unavailable",
      );
      expect(mocks.issue).not.toHaveBeenCalled();
      expect(mocks.authenticate).not.toHaveBeenCalled();
    },
  );

  it("keeps Facebook OAuth disabled even when credentials exist without the feature flag", async () => {
    mocks.config.FACEBOOK_APP_ID = "facebook-client";
    mocks.config.FACEBOOK_APP_SECRET = "facebook-secret";
    const redirect = vi.fn();

    await routeHandler("/facebook")(
      {} as Request,
      { redirect } as unknown as Response,
      vi.fn(),
    );

    expect(redirect).toHaveBeenCalledWith(
      "https://frontend.example?error=oauth_unavailable",
    );
    expect(mocks.issue).not.toHaveBeenCalled();
    expect(mocks.authenticate).not.toHaveBeenCalled();
  });

  it("issues Google state and starts authentication with profile and email scopes", async () => {
    mocks.config.GOOGLE_CLIENT_ID = "google-client";
    mocks.config.GOOGLE_CLIENT_SECRET = "google-secret";
    const middleware = vi.fn();
    mocks.authenticate.mockReturnValue(middleware);
    const req = {} as Request;
    const res = {} as Response;
    const next = vi.fn();

    await routeHandler("/google")(req, res, next);

    expect(mocks.issue).toHaveBeenCalledWith("GOOGLE");
    expect(mocks.authenticate).toHaveBeenCalledWith("google", {
      scope: ["profile", "email"],
      session: false,
      state: "issued-state",
    });
    expect(middleware).toHaveBeenCalledWith(req, res, next);
  });

  it("issues Facebook state and starts authentication with email scope", async () => {
    mocks.config.FACEBOOK_APP_ID = "facebook-client";
    mocks.config.FACEBOOK_APP_SECRET = "facebook-secret";
    mocks.config.FACEBOOK_OAUTH_ENABLED = true;
    const middleware = vi.fn();
    mocks.authenticate.mockReturnValue(middleware);
    const req = {} as Request;
    const res = {} as Response;
    const next = vi.fn();

    await routeHandler("/facebook")(req, res, next);

    expect(mocks.issue).toHaveBeenCalledWith("FACEBOOK");
    expect(mocks.authenticate).toHaveBeenCalledWith("facebook", {
      scope: ["email"],
      session: false,
      state: "issued-state",
    });
    expect(middleware).toHaveBeenCalledWith(req, res, next);
  });

  it("forwards OAuth state-store failures to Express error handling", async () => {
    const error = new Error("state store unavailable");
    mocks.config.GOOGLE_CLIENT_ID = "google-client";
    mocks.config.GOOGLE_CLIENT_SECRET = "google-secret";
    mocks.issue.mockRejectedValue(error);
    const next = vi.fn();

    await routeHandler("/google")({} as Request, {} as Response, next);

    expect(next).toHaveBeenCalledWith(error);
    expect(mocks.authenticate).not.toHaveBeenCalled();
  });
});
