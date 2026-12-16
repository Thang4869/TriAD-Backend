import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

const digest = (value: string): Buffer =>
  createHash("sha256").update(value).digest();

function rejectMetricsRequest(res: Parameters<RequestHandler>[1]): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("WWW-Authenticate", 'Bearer realm="metrics"');
  res.status(401).json({
    success: false,
    error: "Metrics authentication required",
  });
}

/**
 * Protects the Prometheus scrape endpoint with a dedicated, high-entropy
 * bearer secret. The secret is never copied into request state or logs.
 */
export function createMetricsAuthMiddleware(
  configuredToken?: string,
): RequestHandler {
  const expectedDigest = configuredToken ? digest(configuredToken) : undefined;

  return (req, res, next): void => {
    if (!expectedDigest) {
      res.setHeader("Cache-Control", "no-store");
      res.sendStatus(404);
      return;
    }

    const authorization = req.headers.authorization;
    const match =
      typeof authorization === "string"
        ? /^Bearer ([A-Za-z0-9_-]{32,256})$/i.exec(authorization)
        : null;

    if (
      !match ||
      !timingSafeEqual(expectedDigest, digest(match[1]))
    ) {
      rejectMetricsRequest(res);
      return;
    }

    res.setHeader("Cache-Control", "no-store");
    next();
  };
}
