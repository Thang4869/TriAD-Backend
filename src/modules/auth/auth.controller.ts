import { Request, Response } from "express";
import { z } from "zod";
import { AuthService, TwoFactorRequired, AuthTokens } from "./auth.service";
import { logger } from "@core/logger/winston";
import {
  AuthenticationError,
  ValidationError,
} from "@shared/errors/application-error";
import { readCsrfSessionId } from "@shared/utils/csrf-token";
import config from "@config";
import { asyncHandler } from "@shared/utils/async-handler";
import {
  CSRF_COOKIE_NAME,
  csrfCookieOptions,
  generateCsrfToken,
} from "@shared/middlewares/csrf.middleware";
import {
  sendSuccess,
  sendCreated,
  sendMessage,
} from "@shared/utils/api-response";

const OAuthCallbackUserSchema = z
  .object({
    tokens: z
      .object({
        accessToken: z.string().min(1),
        refreshToken: z.string().min(1),
      })
      .optional(),
    twoFactor: z
      .object({
        requires2FA: z.literal(true),
        preAuthToken: z.string().min(1),
      })
      .optional(),
    emailVerificationRequired: z.literal(true).optional(),
    accountRecoveryRequired: z.literal(true).optional(),
  })
  .refine(
    (value) =>
      [
        value.tokens,
        value.twoFactor,
        value.emailVerificationRequired,
        value.accountRecoveryRequired,
      ].filter(Boolean).length === 1,
  );

const OAUTH_2FA_COOKIE = "oauth2fa";
const OAUTH_2FA_COOKIE_PATH = "/api/auth/verify-totp";

const cookieOptions = (maxAge: number, path = "/") => ({
  httpOnly: true,
  secure: config.isProduction,
  sameSite: (config.isProduction ? "none" : "lax") as "none" | "lax",
  path,
  maxAge,
  ...(config.COOKIE_DOMAIN && {
    domain: config.COOKIE_DOMAIN,
  }),
});

function is2FAResult(result: unknown): result is TwoFactorRequired {
  return (
    typeof result === "object" &&
    result !== null &&
    "requires2FA" in result &&
    result.requires2FA === true
  );
}

function isAuthTokens(result: unknown): result is AuthTokens {
  return (
    typeof result === "object" &&
    result !== null &&
    "accessToken" in result &&
    "refreshToken" in result &&
    "user" in result
  );
}

export class AuthController {
  constructor(private readonly service: AuthService) {}

  register = asyncHandler(async (req: Request, res: Response) => {
    const result = await this.service.register(req.body);
    sendCreated(res, { user: result.user }, result.message);
  });

  verifyEmail = asyncHandler(async (req: Request, res: Response) => {
    const token = req.query.token as string;
    if (!token) throw new ValidationError("Verification token is required");
    const result = await this.service.verifyEmail(token);
    if (is2FAResult(result)) {
      res.set("Cache-Control", "no-store");
      res.cookie(
        OAUTH_2FA_COOKIE,
        result.preAuthToken,
        cookieOptions(5 * 60 * 1000, OAUTH_2FA_COOKIE_PATH),
      );
      sendSuccess(res, {
        requires2FA: true,
        preAuthToken: result.preAuthToken,
        message: result.message,
      });
      return;
    }
    const csrfToken = this.setAuthCookies(
      res,
      result.accessToken,
      result.refreshToken,
    );
    sendSuccess(
      res,
      { user: result.user, csrfToken },
      "Email verified successfully",
    );
  });

  resendVerification = asyncHandler(async (req: Request, res: Response) => {
    const { email } = req.body;
    const result = await this.service.resendVerificationEmail(email);
    sendMessage(res, result.message);
  });

  requestPasswordReset = asyncHandler(async (req: Request, res: Response) => {
    const result = await this.service.requestPasswordReset(req.body);
    res.set("Cache-Control", "no-store");
    sendSuccess(res, result, result.message);
  });

  verifyPasswordResetCode = asyncHandler(
    async (req: Request, res: Response) => {
      const result = await this.service.verifyPasswordResetCode(req.body);
      res.set("Cache-Control", "no-store");
      sendSuccess(res, result);
    },
  );

  completePasswordReset = asyncHandler(async (req: Request, res: Response) => {
    const result = await this.service.completePasswordReset(
      req.body.resetToken,
      req.body.password,
      req.requestId ?? "missing-request-id",
    );
    res.set("Cache-Control", "no-store");
    sendSuccess(res, result, result.message);
  });

  login = asyncHandler(async (req: Request, res: Response) => {
    const { email, password } = req.body;
    const result = await this.service.login(email, password);

    if (is2FAResult(result)) {
      res.set("Cache-Control", "no-store");
      res.cookie(
        OAUTH_2FA_COOKIE,
        result.preAuthToken,
        cookieOptions(5 * 60 * 1000, OAUTH_2FA_COOKIE_PATH),
      );
      sendSuccess(res, {
        requires2FA: true,
        preAuthToken: result.preAuthToken,
        message: result.message,
      });
      return;
    }
    if (!isAuthTokens(result))
      throw new ValidationError("Unexpected result from login");

    const csrfToken = this.setAuthCookies(
      res,
      result.accessToken,
      result.refreshToken,
    );
    sendSuccess(res, { user: result.user, csrfToken });
  });

  refresh = asyncHandler(async (req: Request, res: Response) => {
    const refreshToken = req.cookies?.refreshToken || req.body.refreshToken;
    if (!refreshToken) throw new ValidationError("Refresh token required");
    const result = await this.service.refreshToken(refreshToken);
    const csrfToken = this.setAuthCookies(
      res,
      result.accessToken,
      result.refreshToken,
    );
    sendSuccess(res, { user: result.user, csrfToken });
  });

  logout = asyncHandler(async (req: Request, res: Response) => {
    const userId = (req.user as { id: string }).id;
    const accessToken = req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.substring(7)
      : req.cookies?.accessToken;
    const refreshToken = req.cookies?.refreshToken;
    try {
      await this.service.logout(userId, accessToken, refreshToken);
    } finally {
      res.clearCookie("accessToken", cookieOptions(0));
      res.clearCookie("refreshToken", cookieOptions(0));
      res.clearCookie(CSRF_COOKIE_NAME, csrfCookieOptions(0));
    }
    sendMessage(res, "Logged out successfully");
  });

  csrf = asyncHandler(async (req: Request, res: Response) => {
    const accessToken = req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.substring(7) || req.cookies?.accessToken
      : req.cookies?.accessToken;
    const sessionId = readCsrfSessionId(accessToken, "access");
    if (!sessionId)
      throw new AuthenticationError("Sign in again to renew the session");
    const csrfToken = generateCsrfToken(sessionId);
    res.set("Cache-Control", "no-store");

    res.cookie(
      CSRF_COOKIE_NAME,
      csrfToken,
      csrfCookieOptions(7 * 24 * 60 * 60 * 1000),
    );

    sendSuccess(res, {
      csrfToken,
      user: req.user as { id: string; email: string; role: string },
    });
  });

  enable2FA = asyncHandler(async (req: Request, res: Response) => {
    const userId = (req.user as { id: string }).id;
    const result = await this.service.enable2FA(userId);
    sendSuccess(res, result);
  });

  verify2FA = asyncHandler(async (req: Request, res: Response) => {
    const userId = (req.user as { id: string }).id;
    const { token } = req.body;
    if (!token) throw new ValidationError("Token is required");
    const result = await this.service.verify2FA(userId, token);
    sendSuccess(res, result);
  });

  disable2FA = asyncHandler(async (req: Request, res: Response) => {
    const userId = (req.user as { id: string }).id;
    const { token } = req.body;
    if (!token) throw new ValidationError("Token is required");
    const result = await this.service.disable2FA(userId, token);
    sendSuccess(res, result);
  });

  verifyTOTP = asyncHandler(async (req: Request, res: Response) => {
    const { token, oauthChallengeCode } = req.body;
    const preAuthToken =
      req.body.preAuthToken || req.cookies?.[OAUTH_2FA_COOKIE];
    if (!token || (!oauthChallengeCode && !preAuthToken)) {
      throw new ValidationError(
        "A pre-authentication challenge and TOTP token are required",
      );
    }

    let result: Awaited<ReturnType<AuthService["verifyTOTP"]>>;
    try {
      result = oauthChallengeCode
        ? await this.service.verifyOAuthTOTPExchangeCode(
            oauthChallengeCode,
            token,
          )
        : await this.service.verifyTOTP(preAuthToken, token);
    } catch (error) {
      const invalidatesChallenge =
        error instanceof AuthenticationError &&
        error.message !== "Invalid TOTP token" &&
        error.message !== "TOTP token already used";
      if (req.cookies?.[OAUTH_2FA_COOKIE] && invalidatesChallenge) {
        res.clearCookie(
          OAUTH_2FA_COOKIE,
          cookieOptions(0, OAUTH_2FA_COOKIE_PATH),
        );
      }
      throw error;
    }
    if (req.cookies?.[OAUTH_2FA_COOKIE]) {
      res.clearCookie(
        OAUTH_2FA_COOKIE,
        cookieOptions(0, OAUTH_2FA_COOKIE_PATH),
      );
    }
    if (!isAuthTokens(result))
      throw new ValidationError("Unexpected result from TOTP verification");
    const csrfToken = this.setAuthCookies(
      res,
      result.accessToken,
      result.refreshToken,
    );
    sendSuccess(res, { user: result.user, csrfToken });
  });

  googleCallback = async (req: Request, res: Response) => {
    await this.handleOAuthCallback("google", req, res);
  };

  facebookCallback = async (req: Request, res: Response) => {
    await this.handleOAuthCallback("facebook", req, res);
  };

  private async handleOAuthCallback(
    provider: "google" | "facebook",
    req: Request,
    res: Response,
  ) {
    try {
      const result = OAuthCallbackUserSchema.parse(req.user);
      if (result.accountRecoveryRequired) {
        const redirectUrl = new URL(config.FRONTEND_URL);
        redirectUrl.searchParams.set("error", "account_recovery_required");
        res.redirect(redirectUrl.toString());
        return;
      }
      if (result.emailVerificationRequired) {
        res.clearCookie(
          OAUTH_2FA_COOKIE,
          cookieOptions(0, OAUTH_2FA_COOKIE_PATH),
        );
        const redirectUrl = new URL(config.FRONTEND_URL);
        redirectUrl.searchParams.set("error", "email_verification_required");
        res.redirect(redirectUrl.toString());
        return;
      }
      if (result.twoFactor) {
        res.set("Cache-Control", "no-store");
        const challengeCode = await this.service.createOAuthTOTPExchangeCode(
          result.twoFactor.preAuthToken,
        );
        const redirectUrl = new URL(config.FRONTEND_URL);
        redirectUrl.hash = new URLSearchParams({
          oauth2fa: "1",
          provider,
          challenge: challengeCode,
        }).toString();
        res.redirect(redirectUrl.toString());
        return;
      }
      if (!result.tokens)
        throw new ValidationError("OAuth callback did not return credentials");
      res.clearCookie(
        OAUTH_2FA_COOKIE,
        cookieOptions(0, OAUTH_2FA_COOKIE_PATH),
      );
      this.setAuthCookies(
        res,
        result.tokens.accessToken,
        result.tokens.refreshToken,
      );
      const redirectUrl = new URL(config.FRONTEND_URL);
      redirectUrl.hash = "oauth=success";
      res.redirect(redirectUrl.toString());
    } catch (error) {
      logger.error(`${provider} callback error:`, error);
      res.clearCookie(
        OAUTH_2FA_COOKIE,
        cookieOptions(0, OAUTH_2FA_COOKIE_PATH),
      );
      const redirectUrl = new URL(config.FRONTEND_URL);
      redirectUrl.searchParams.set("error", "auth_failed");
      res.redirect(redirectUrl.toString());
    }
  }

  private setAuthCookies(
    res: Response,
    accessToken: string,
    refreshToken: string,
  ): string {
    const sessionId = readCsrfSessionId(accessToken, "access");
    if (!sessionId)
      throw new AuthenticationError("Sign in again to renew the session");
    const csrfToken = generateCsrfToken(sessionId);
    res.set("Cache-Control", "no-store");

    res.cookie("accessToken", accessToken, cookieOptions(15 * 60 * 1000));
    res.cookie(
      "refreshToken",
      refreshToken,
      cookieOptions(7 * 24 * 60 * 60 * 1000),
    );
    res.cookie(
      CSRF_COOKIE_NAME,
      csrfToken,
      csrfCookieOptions(7 * 24 * 60 * 60 * 1000),
    );

    return csrfToken;
  }
}
