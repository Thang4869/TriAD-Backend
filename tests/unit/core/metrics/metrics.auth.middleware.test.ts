import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createMetricsAuthMiddleware } from "@core/metrics/metrics.auth.middleware";

const token = "a".repeat(64);

function createApp(configuredToken?: string) {
  return express()
    .use(createMetricsAuthMiddleware(configuredToken))
    .get("/metrics", (_req, res) => res.type("text/plain").send("triad_metric 1"));
}

describe("metrics bearer authentication", () => {
  it("returns 404 when the production scrape secret is not configured", async () => {
    const response = await request(createApp()).get("/metrics");

    expect(response.status).toBe(404);
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it.each([
    undefined,
    "Basic abc",
    "Bearer wrong",
    `Bearer ${"x".repeat(257)}`,
  ])(
    "rejects missing, malformed, or incorrect credentials",
    async (authorization) => {
      let req = request(createApp(token)).get("/metrics");
      if (authorization) req = req.set("Authorization", authorization);

      const response = await req;

      expect(response.status).toBe(401);
      expect(response.headers["www-authenticate"]).toBe(
        'Bearer realm="metrics"',
      );
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).toEqual({
        success: false,
        error: "Metrics authentication required",
      });
    },
  );

  it("allows the configured bearer token without returning it in the response", async () => {
    const response = await request(createApp(token))
      .get("/metrics")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.text).toBe("triad_metric 1");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.text).not.toContain(token);
  });
});
