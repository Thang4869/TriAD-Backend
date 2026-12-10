import { Router } from "express";
import { validate } from "@shared/middlewares/validation.middleware";
import { authMiddleware, oauthStateStore } from "@/container";
import {
  authRateLimiter,
  authIpRateLimiter,
  totpRateLimiter,
  totpIpRateLimiter,
  totpDisableRateLimiter,
  refreshRateLimiter,
  passwordResetRateLimiter,
} from "@shared/middlewares/rate-limit.middleware";
import { csrfProtection } from "@shared/middlewares/csrf.middleware";
import { authController } from "@/container";
import passport from "./strategies/oauth2.strategy";
import { config } from "@config/index";
import type { OAuthProvider } from "./application/ports/oauth-identity";
import {
  registerSchema,
  loginSchema,
  refreshSchema,
  verify2FASchema,
  disable2FASchema,
  verifyEmailSchema,
  resendVerificationSchema,
  requestPasswordResetSchema,
  verifyPasswordResetCodeSchema,
  completePasswordResetSchema,
} from "./dto";

const router = Router();

const oauthStart =
  (provider: OAuthProvider) =>
  async (
    req: Parameters<import("express").RequestHandler>[0],
    res: Parameters<import("express").RequestHandler>[1],
    next: Parameters<import("express").RequestHandler>[2],
  ) => {
    const configured =
      provider === "GOOGLE"
        ? config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET
        : config.FACEBOOK_OAUTH_ENABLED &&
          config.FACEBOOK_APP_ID &&
          config.FACEBOOK_APP_SECRET;
    if (!configured) {
      res.redirect(`${config.FRONTEND_URL}?error=oauth_unavailable`);
      return;
    }
    try {
      const state = await oauthStateStore.issue(provider);
      passport.authenticate(provider.toLowerCase(), {
        scope: provider === "GOOGLE" ? ["profile", "email"] : ["email"],
        session: false,
        state,
      })(req, res, next);
    } catch (error) {
      next(error);
    }
  };

router.post(
  "/register",
  authIpRateLimiter,
  authRateLimiter,
  validate(registerSchema),
  authController.register,
);
router.get(
  "/verify-email",
  validate(verifyEmailSchema),
  authController.verifyEmail,
);
router.post(
  "/resend-verification",
  authIpRateLimiter,
  authRateLimiter,
  validate(resendVerificationSchema),
  authController.resendVerification,
);
router.post(
  "/password-reset/request",
  authIpRateLimiter,
  passwordResetRateLimiter,
  validate(requestPasswordResetSchema),
  authController.requestPasswordReset,
);
router.post(
  "/password-reset/verify",
  authIpRateLimiter,
  passwordResetRateLimiter,
  validate(verifyPasswordResetCodeSchema),
  authController.verifyPasswordResetCode,
);
router.post(
  "/password-reset/complete",
  authIpRateLimiter,
  passwordResetRateLimiter,
  validate(completePasswordResetSchema),
  authController.completePasswordReset,
);
router.post(
  "/login",
  authIpRateLimiter,
  authRateLimiter,
  validate(loginSchema),
  authController.login,
);
router.post(
  "/refresh",
  refreshRateLimiter,
  csrfProtection,
  validate(refreshSchema),
  authController.refresh,
);
router.post("/logout", authMiddleware, csrfProtection, authController.logout);
router.get("/csrf", authMiddleware, authController.csrf);
router.post("/2fa/enable", authMiddleware, authController.enable2FA);
router.post("/2fa/verify", authMiddleware, authController.verify2FA);
router.post(
  "/2fa/disable",
  authMiddleware,
  totpIpRateLimiter,
  totpDisableRateLimiter,
  validate(disable2FASchema),
  authController.disable2FA,
);
router.post(
  "/verify-totp",
  totpIpRateLimiter,
  totpRateLimiter,
  validate(verify2FASchema),
  authController.verifyTOTP,
);

// OAuth
router.get("/google", oauthStart("GOOGLE"));
router.get(
  "/google/callback",
  passport.authenticate("google", {
    session: false,
    failureRedirect: `${config.FRONTEND_URL}?error=oauth_failed`,
  }),
  authController.googleCallback,
);
router.get("/facebook", oauthStart("FACEBOOK"));
router.get(
  "/facebook/callback",
  passport.authenticate("facebook", {
    session: false,
    failureRedirect: `${config.FRONTEND_URL}?error=oauth_failed`,
  }),
  authController.facebookCallback,
);

export { router as authRoutes };
