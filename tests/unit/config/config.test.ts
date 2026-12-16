import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("dotenv", () => ({
  default: {
    config: vi.fn(),
  },
}));

describe("Config validation", () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...OLD_ENV };
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
    process.env.REDIS_URL = "redis://localhost";
    process.env.JWT_ACCESS_SECRET = "test-access-secret-32charslongenough";
    process.env.JWT_REFRESH_SECRET = "test-refresh-secret-32charslongenough";
    process.env.JWT_PREAUTH_SECRET = "test-preauth-secret-32charslongenough";
    process.env.TOTP_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FRONTEND_URL = "http://localhost:3000";
    process.env.CORS_ORIGIN = "http://localhost:3000";
    process.env.API_EDGE_SECRET = "test-api-edge-secret-at-least-32-characters";
    delete process.env.METRICS_BEARER_TOKEN;
    process.env.SMTP_HOST = "smtp.test.com";
    process.env.SMTP_USER = "user";
    process.env.SMTP_PASS = "pass";
    process.env.SMTP_FROM = "noreply@test.com";
  });

  afterEach(() => {
    process.env = OLD_ENV;
    vi.restoreAllMocks();
  });

  it("throws when missing DATABASE_URL in production", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.DATABASE_URL;
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit called");
    }) as any);
    await expect(async () => {
      await import("@config");
    }).rejects.toThrow("process.exit called");
    expect(exitSpy).toHaveBeenCalledWith(1);
  }, 15_000);

  it("logs error and exits when validation fails (non-test env)", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit called");
    }) as any);
    process.env.NODE_ENV = "development";
    process.env.JWT_ACCESS_SECRET = "short";
    await expect(async () => {
      await import("@config");
    }).rejects.toThrow("process.exit called");
    expect(consoleErrorSpy).toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("throws (instead of exiting) when validation fails while NODE_ENV=test", async () => {
    process.env.JWT_ACCESS_SECRET = "short";
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit should not be called in test env");
    });

    await expect(async () => {
      await import("@config");
    }).rejects.toThrow(
      "Invalid configuration in test environment. Check required test environment variables.",
    );
    expect(consoleErrorSpy).toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it("adds a DATABASE_URL issue in production when DATABASE_URL is an empty string", async () => {
    process.env.NODE_ENV = "production";
    process.env.DATABASE_URL = "";
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit called");
    }) as any);

    await expect(async () => {
      await import("@config");
    }).rejects.toThrow("process.exit called");
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("DATABASE_URL"),
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("adds a REDIS_URL issue in production when REDIS_URL is an empty string", async () => {
    process.env.NODE_ENV = "production";
    process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/db";
    process.env.REDIS_URL = "";
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit called");
    }) as any);

    await expect(async () => {
      await import("@config");
    }).rejects.toThrow("process.exit called");
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("REDIS_URL"),
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("không thêm lỗi nào khi ở production và đã có đủ DATABASE_URL, REDIS_URL, SMTP_*", async () => {
    process.env.NODE_ENV = "production";
    process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/db";
    process.env.REDIS_URL = "redis://localhost:6379";
    process.env.JWT_PREAUTH_SECRET = "test-preauth-secret-32charslongenough";
    process.env.TOTP_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.CLOUDINARY_CLOUD_NAME = "test-cloud";
    process.env.CLOUDINARY_API_KEY = "test-key";
    process.env.CLOUDINARY_API_SECRET = "test-secret";

    const { config } = await import("@config");

    expect(config.isProduction).toBe(true);
    expect(config.DATABASE_URL).toBe(
      "postgresql://user:pass@localhost:5432/db",
    );
  });

  it("thêm lỗi cho từng biến SMTP còn thiếu khi ở production", async () => {
    process.env.NODE_ENV = "production";
    process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/db";
    process.env.REDIS_URL = "redis://localhost:6379";
    process.env.JWT_PREAUTH_SECRET = "test-preauth-secret-32charslongenough";
    process.env.TOTP_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.SMTP_FROM;

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit called");
    }) as any);

    await expect(async () => {
      await import("@config");
    }).rejects.toThrow("process.exit called");

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("SMTP_HOST"),
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("normalizes an empty API_EDGE_SECRET to undefined", async () => {
    process.env.API_EDGE_SECRET = "";

    const { config } = await import("@config");

    expect(config.API_EDGE_SECRET).toBeUndefined();
  });

  it("rejects production configuration when API_EDGE_SECRET is missing", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.API_EDGE_SECRET;
    process.env.CLOUDINARY_CLOUD_NAME = "test-cloud";
    process.env.CLOUDINARY_API_KEY = "test-key";
    process.env.CLOUDINARY_API_SECRET = "test-secret";

    const messages: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
      messages.push(parts.map(String).join(" "));
    });
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit called");
    }) as never);

    await expect(import("@config")).rejects.toThrow("process.exit called");

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(messages.join("\\n")).toContain("API_EDGE_SECRET");
  });

  it("rejects API edge authentication when trusted proxy mode is also enabled", async () => {
    process.env.API_EDGE_SECRET = "x".repeat(32);
    process.env.TRUST_PROXY = "1";
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    await expect(import("@config")).rejects.toThrow(
      "Invalid configuration in test environment",
    );

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("TRUST_PROXY"),
    );
  });

  it("requires explicit configuration when NODE_ENV=test, without production fallbacks", async () => {
    delete process.env.JWT_ACCESS_SECRET;
    delete process.env.JWT_REFRESH_SECRET;
    delete process.env.DATABASE_URL;

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit should not be called in test env");
    });

    await expect(import("@config")).rejects.toThrow(
      "Invalid configuration in test environment. Check required test environment variables.",
    );
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("DATABASE_URL"),
    );
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it("loads required test secrets from Vitest setup before config validation", async () => {
    const { config } = await import("@config");
    expect(config.JWT_ACCESS_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(config.JWT_REFRESH_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(config.JWT_PREAUTH_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(config.DATABASE_URL).toBeTruthy();
  });

  it.each([
    ["REDIS_URL", "REDIS_URL"],
    ["FRONTEND_URL", "FRONTEND_URL"],
    ["CORS_ORIGIN", "CORS_ORIGIN"],
    ["JWT_ACCESS_SECRET", "JWT_ACCESS_SECRET"],
    ["JWT_REFRESH_SECRET", "JWT_REFRESH_SECRET"],
    ["JWT_PREAUTH_SECRET", "JWT_PREAUTH_SECRET"],
    ["TOTP_ENCRYPTION_KEY", "TOTP_ENCRYPTION_KEY"],
  ] as const)(
    "rejects missing %s in production without test fallbacks",
    async (key, field) => {
      process.env.NODE_ENV = "production";
      process.env.CLOUDINARY_CLOUD_NAME = "test-cloud";
      process.env.CLOUDINARY_API_KEY = "test-key";
      process.env.CLOUDINARY_API_SECRET = "test-secret";
      delete process.env[key];

      const messages: string[] = [];
      vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
        messages.push(parts.map(String).join(" "));
      });
      const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
        throw new Error("process.exit called");
      }) as never);

      await expect(import("@config")).rejects.toThrow("process.exit called");
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(messages.join("\\n")).toContain(field);
    },
  );

  it.each([
    ["PORT", "abc"],
    ["PORT", "65536"],
    ["RATE_LIMIT_WINDOW_MS", "0"],
    ["RATE_LIMIT_MAX", "-1"],
    ["IDEMPOTENCY_TTL", "1.5"],
  ] as const)(
    "rejects invalid numeric environment variable %s=%s",
    async (key, value) => {
      process.env[key] = value;
      const messages: string[] = [];
      vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
        messages.push(parts.map(String).join(" "));
      });

      await expect(import("@config")).rejects.toThrow(
        "Invalid configuration in test environment. Check required test environment variables.",
      );

      expect(messages.join("\n")).toContain(key);
    },
  );

  it("coerces valid numeric environment variables to numbers", async () => {
    process.env.PORT = "8080";
    process.env.RATE_LIMIT_WINDOW_MS = "30000";
    process.env.RATE_LIMIT_MAX = "50";
    process.env.IDEMPOTENCY_TTL = "3600";

    const { config } = await import("@config");

    expect(config.PORT).toBe(8080);
    expect(config.RATE_LIMIT_WINDOW_MS).toBe(30000);
    expect(config.RATE_LIMIT_MAX).toBe(50);
    expect(config.IDEMPOTENCY_TTL).toBe(3600);
    expect(typeof config.PORT).toBe("number");
    expect(typeof config.RATE_LIMIT_WINDOW_MS).toBe("number");
    expect(typeof config.RATE_LIMIT_MAX).toBe("number");
    expect(typeof config.IDEMPOTENCY_TTL).toBe("number");
  });

  it("tách CORS_ORIGIN thành mảng khi biến môi trường được cung cấp", async () => {
    process.env.CORS_ORIGIN = "http://localhost:3000,http://localhost:4000";

    const { config } = await import("@config");

    expect(config.CORS_ORIGIN).toEqual([
      "http://localhost:3000",
      "http://localhost:4000",
    ]);
  });

  it("disables Facebook OAuth by default and requires an explicit true flag", async () => {
    delete process.env.FACEBOOK_OAUTH_ENABLED;
    const defaultConfig = await import("@config");
    expect(defaultConfig.config.FACEBOOK_OAUTH_ENABLED).toBe(false);

    vi.resetModules();
    process.env.FACEBOOK_OAUTH_ENABLED = "true";
    const enabledConfig = await import("@config");
    expect(enabledConfig.config.FACEBOOK_OAUTH_ENABLED).toBe(true);
  });

  it("returns empty array for CORS_ORIGIN when env var is not set", async () => {
    delete process.env.CORS_ORIGIN;
    const { config } = await import("@config");
    expect(config.CORS_ORIGIN).toEqual([]);
  });
  it("normalizes an empty METRICS_BEARER_TOKEN to undefined", async () => {
    process.env.METRICS_BEARER_TOKEN = "";

    const { config } = await import("@config");

    expect(config.METRICS_BEARER_TOKEN).toBeUndefined();
  });

  it("accepts a high-entropy URL-safe metrics bearer token", async () => {
    process.env.METRICS_BEARER_TOKEN = "a".repeat(64);

    const { config } = await import("@config");

    expect(config.METRICS_BEARER_TOKEN).toBe("a".repeat(64));
  });

  it("rejects a metrics bearer token shorter than 32 characters", async () => {
    process.env.METRICS_BEARER_TOKEN = "too-short";

    await expect(import("@config")).rejects.toThrow(
      "Invalid configuration in test environment",
    );
  });

});
