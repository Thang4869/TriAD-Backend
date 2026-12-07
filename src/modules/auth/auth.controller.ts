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

const OAuthCallbackUserSchema = z.object({
  tokens: z.object({
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1),
  }),
});

const cookieOptions = (maxAge: number) => ({
  httpOnly: true,
  secure: config.isProduction,
  sameSite: (config.isProduction ? "none" : "lax") as "none" | "lax",
  path: "/",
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

  login = asyncHandler(async (req: Request, res: Response) => {
    const { email, password } = req.body;
    const result = await this.service.login(email, password);

    if (is2FAResult(result)) {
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

    sendSuccess(res, { csrfToken });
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
    const { preAuthToken, token } = req.body;
    if (!preAuthToken || !token)
      throw new ValidationError("preAuthToken and token are required");
    const result = await this.service.verifyTOTP(preAuthToken, token);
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
    try {
      const { tokens } = OAuthCallbackUserSchema.parse(req.user);
      this.setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
      res.redirect(config.FRONTEND_URL);
    } catch (error) {
      logger.error("Google callback error:", error);
      res.redirect(`${config.FRONTEND_URL}?error=auth_failed`);
    }
  };

  facebookCallback = async (req: Request, res: Response) => {
    try {
      const { tokens } = OAuthCallbackUserSchema.parse(req.user);
      this.setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
      res.redirect(config.FRONTEND_URL);
    } catch (error) {
      logger.error("Facebook callback error:", error);
      res.redirect(`${config.FRONTEND_URL}?error=auth_failed`);
    }
  };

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
