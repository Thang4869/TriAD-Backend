import { z } from "zod";
import dotenv from "dotenv";

dotenv.config();

const configSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(5000),
    DISABLE_EMAIL_WORKER: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    API_URL: z.string().url().optional(),

    DATABASE_URL: z.string().url().min(1, "DATABASE_URL is required"),

    REDIS_URL: z.string().url(),

    JWT_ACCESS_SECRET: z
      .string()
      .min(32, "JWT_ACCESS_SECRET must be at least 32 chars"),
    JWT_REFRESH_SECRET: z
      .string()
      .min(32, "JWT_REFRESH_SECRET must be at least 32 chars"),
    JWT_PREAUTH_SECRET: z
      .string()
      .min(32, "JWT_PREAUTH_SECRET must be at least 32 chars"),
    JWT_ISSUER: z.string().min(1).default("triad-backend"),
    JWT_ACCESS_AUDIENCE: z.string().min(1).default("triad:access"),
    JWT_REFRESH_AUDIENCE: z.string().min(1).default("triad:refresh"),
    JWT_PREAUTH_AUDIENCE: z.string().min(1).default("triad:preauth"),
    JWT_ACCESS_EXPIRY: z.string().default("15m"),
    JWT_REFRESH_EXPIRY: z.string().default("7d"),

    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    GOOGLE_CALLBACK_URL: z.string().url().optional(),
    FACEBOOK_OAUTH_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    FACEBOOK_APP_ID: z.string().optional(),
    FACEBOOK_APP_SECRET: z.string().optional(),
    FACEBOOK_CALLBACK_URL: z.string().url().optional(),

    FRONTEND_URL: z.string().url(),
    COOKIE_DOMAIN: z.string().min(1).optional(),

    CORS_ORIGIN: z
      .string()
      .optional()
      .transform(
        (v) =>
          v
            ?.split(",")
            .map((origin) => origin.trim())
            .filter(Boolean) || [],
      ),

    TRUST_PROXY: z.string().default("0"),
    API_EDGE_SECRET: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().min(32).max(256).optional(),
    ),
    METRICS_BEARER_TOKEN: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .min(32)
        .max(256)
        .regex(/^[A-Za-z0-9_-]+$/)
        .optional(),
    ),

    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60000),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),

    TOTP_ISSUER: z.string().default("TriAD"),
    TOTP_ENCRYPTION_KEY: z
      .string()
      .refine(
        (value) =>
          Buffer.from(value, "base64").length === 32 ||
          /^[0-9a-fA-F]{64}$/.test(value),
        "TOTP_ENCRYPTION_KEY must encode exactly 32 bytes",
      ),

    IDEMPOTENCY_TTL: z.coerce.number().int().positive().default(86400),
    SUPPORT_TICKET_ARCHIVE_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),

    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    LOG_FILE_PATH: z.string().default("./logs"),

    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.string().optional().transform(Number),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    SMTP_FROM: z.string().email().optional(),
    CLOUDINARY_CLOUD_NAME: z.string().optional(),
    CLOUDINARY_API_KEY: z.string().optional(),
    CLOUDINARY_API_SECRET: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.API_EDGE_SECRET && data.TRUST_PROXY !== "0") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TRUST_PROXY"],
        message: "TRUST_PROXY must be 0 when API_EDGE_SECRET is configured",
      });
    }
    if (data.NODE_ENV === "production") {
      if (!data.API_EDGE_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["API_EDGE_SECRET"],
          message: "API_EDGE_SECRET is required in production",
        });
      }
      if (data.CORS_ORIGIN.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CORS_ORIGIN"],
          message: "CORS_ORIGIN must be configured in production",
        });
      }
      const smtpVars = ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"];
      for (const v of smtpVars) {
        if (!data[v as keyof typeof data]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [v],
            message: `${v} is required in production`,
          });
        }
      }
      if (!data.DATABASE_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["DATABASE_URL"],
          message: "DATABASE_URL is required",
        });
      }
      if (!data.REDIS_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["REDIS_URL"],
          message: "REDIS_URL is required",
        });
      }

      const cloudVars = [
        "CLOUDINARY_CLOUD_NAME",
        "CLOUDINARY_API_KEY",
        "CLOUDINARY_API_SECRET",
      ];
      for (const v of cloudVars) {
        if (!data[v as keyof typeof data]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [v],
            message: `${v} is required in production`,
          });
        }
      }
    }
  });

export type Config = z.infer<typeof configSchema>;

const parseResult = configSchema.safeParse(process.env);

if (!parseResult.success) {
  console.error("Invalid environment configuration:");
  parseResult.error.issues.forEach((err) => {
    console.error(`  - ${err.path.join(".")}: ${err.message}`);
  });
  if (process.env.NODE_ENV !== "test") {
    process.exit(1);
  } else {
    throw new Error(
      "Invalid configuration in test environment. Check required test environment variables.",
    );
  }
}

const rawConfig = parseResult.data!;

export const config = {
  ...rawConfig,
  isProduction: rawConfig.NODE_ENV === "production",
  isDevelopment: rawConfig.NODE_ENV === "development",
  isTest: rawConfig.NODE_ENV === "test",
} as const;

export default config;
