import { Request, Response, NextFunction } from "express";
import { trace, isSpanContextValid } from "@opentelemetry/api";
import { logger } from "@core/logger/winston";

const sensitiveFields = [
  "password",
  "currentPassword",
  "newPassword",
  "token",
  "refreshToken",
];

const sanitizeBody = (body: unknown): unknown => {
  if (!body || typeof body !== "object") return body;
  const sanitized: Record<string, unknown> = {
    ...(body as Record<string, unknown>),
  };
  for (const field of sensitiveFields) {
    if (field in sanitized) {
      sanitized[field] = "***REDACTED***";
    }
  }
  return sanitized;
};

type AppRequest = Request & { requestId?: string };

const getTraceContext = () => {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (!spanContext || !isSpanContextValid(spanContext)) return {};

  return {
    traceId: spanContext.traceId,
    spanId: spanContext.spanId,
  };
};

export const requestLogger = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const start = Date.now();
  const { method, url, query, body, ip, headers } = req;
  const requestId = (req as AppRequest).requestId || "N/A";
  const traceContext = getTraceContext();

  logger.info(`Incoming ${method} ${url}`, {
    requestId,
    ...traceContext,
    method,
    url,
    query,
    body: sanitizeBody(body),
    ip,
    userAgent: headers["user-agent"],
  });

  res.on("finish", () => {
    const duration = Date.now() - start;
    logger.info(`Response ${method} ${url} - ${res.statusCode}`, {
      requestId,
      ...traceContext,
      status: res.statusCode,
      duration: `${duration}ms`,
    });
  });

  next();
};
