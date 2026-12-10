import { z } from "zod";

export const requestPasswordResetSchema = z.object({
  body: z.object({
    email: z.string().trim().email("Invalid email address").max(254),
    fullName: z.string().trim().min(1).max(160).optional(),
    phone: z.string().trim().min(5).max(32).optional(),
  }),
});

export const verifyPasswordResetCodeSchema = z.object({
  body: z.object({
    email: z.string().trim().email("Invalid email address").max(254),
    code: z.string().regex(/^[0-9]{6}$/, "Code must be 6 digits"),
    totpCode: z
      .string()
      .regex(/^[0-9]{6}$/, "TOTP code must be 6 digits")
      .optional(),
  }),
});

export const completePasswordResetSchema = z.object({
  body: z.object({
    resetToken: z.string().min(32).max(256),
    password: z.string().min(8).max(128),
  }),
});
