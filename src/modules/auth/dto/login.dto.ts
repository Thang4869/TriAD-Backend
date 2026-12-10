import { z } from "zod";

export const loginSchema = z.object({
  body: z.object({
    email: z.string().email("Invalid email address"),
    password: z.string().min(6, "Password must be at least 6 characters"),
  }),
});

export const registerSchema = z.object({
  body: z.object({
    email: z.string().email("Invalid email address"),
    password: z.string().min(6, "Password must be at least 6 characters"),
    firstName: z.string().min(1, "First name is required"),
    lastName: z.string().min(1, "Last name is required"),
    phone: z.string().optional(),
  }),
});

export const refreshSchema = z.object({
  body: z.object({
    refreshToken: z.string().min(1, "Refresh token is required").optional(),
  }),
});

export const verify2FASchema = z.object({
  body: z.object({
    preAuthToken: z.string().min(1, "Pre-authentication token is required").optional(),
    oauthChallengeCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
    token: z.string().length(6, "Token must be 6 digits"),
  }),
});

export const disable2FASchema = z.object({
  body: z.object({
    token: z.string().regex(/^[0-9]{6}$/, "Token must be 6 digits"),
  }),
});

export const enable2FASchema = z.object({
  body: z.object({}),
});

export const verifyEmailSchema = z.object({
  query: z.object({
    token: z.string().min(1, "Verification token is required"),
  }),
});

export const resendVerificationSchema = z.object({
  body: z.object({
    email: z.string().email("Invalid email address"),
  }),
});
