import { describe, it, expect, vi, beforeEach } from "vitest";
import { requestLogger } from "@shared/middlewares/logger.middleware";
import { Request, Response, NextFunction } from "express";
import { logger } from "@core/logger/winston";
import { trace } from "@opentelemetry/api";

vi.mock("@core/logger/winston", () => ({
  logger: { info: vi.fn(), error: vi.fn() },
}));

vi.mock("@opentelemetry/api", () => ({
  trace: { getActiveSpan: vi.fn() },
  isSpanContextValid: (context: { traceId: string; spanId: string }) =>
    /^[0-9a-f]{32}$/i.test(context.traceId) &&
    !/^0{32}$/i.test(context.traceId) &&
    /^[0-9a-f]{16}$/i.test(context.spanId) &&
    !/^0{16}$/i.test(context.spanId),
}));

describe("requestLogger middleware", () => {
  let req: Partial<Request>;
  let res: Partial<Response>;
  let next: NextFunction;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(trace.getActiveSpan).mockReturnValue(undefined);
    req = {
      method: "POST",
      url: "/api/login",
      query: {},
      body: { email: "test@test.com", password: "secret123" },
      ip: "127.0.0.1",
      headers: { "user-agent": "test-agent" },
      requestId: "req-test-123",
    } as Partial<Request>;
    res = {
      statusCode: 200,
      on: vi.fn().mockImplementation(function (
        this: any,
        event: string,
        cb: () => void,
      ) {
        if (event === "finish") {
          this._finishCb = cb;
        }
        return this;
      }),
      end: vi.fn().mockImplementation(function (this: any) {
        if (this._finishCb) {
          this._finishCb();
        }
      }),
    } as any;
    next = vi.fn();
  });

  it("logs the server request ID and redacts sensitive fields", () => {
    requestLogger(req as Request, res as Response, next);
    expect(logger.info).toHaveBeenCalledWith("Incoming POST /api/login", {
      requestId: "req-test-123",
      method: "POST",
      url: "/api/login",
      query: {},
      body: { email: "test@test.com", password: "***REDACTED***" },
      ip: "127.0.0.1",
      userAgent: "test-agent",
    });
    expect(next).toHaveBeenCalled();
  });

  it("adds active trace and span IDs to both request and response logs", () => {
    vi.mocked(trace.getActiveSpan).mockReturnValue({
      spanContext: () => ({
        traceId: "0123456789abcdef0123456789abcdef",
        spanId: "0123456789abcdef",
        traceFlags: 1,
      }),
    } as any);

    requestLogger(req as Request, res as Response, next);
    res.end?.();

    expect(logger.info).toHaveBeenNthCalledWith(
      1,
      "Incoming POST /api/login",
      expect.objectContaining({
        requestId: "req-test-123",
        traceId: "0123456789abcdef0123456789abcdef",
        spanId: "0123456789abcdef",
      }),
    );
    expect(logger.info).toHaveBeenNthCalledWith(
      2,
      "Response POST /api/login - 200",
      expect.objectContaining({
        requestId: "req-test-123",
        traceId: "0123456789abcdef0123456789abcdef",
        spanId: "0123456789abcdef",
      }),
    );
  });

  it("does not log invalid OpenTelemetry span identifiers", () => {
    vi.mocked(trace.getActiveSpan).mockReturnValue({
      spanContext: () => ({
        traceId: "00000000000000000000000000000000",
        spanId: "0000000000000000",
        traceFlags: 0,
      }),
    } as any);

    requestLogger(req as Request, res as Response, next);

    expect(logger.info).toHaveBeenCalledWith(
      "Incoming POST /api/login",
      expect.not.objectContaining({ traceId: expect.anything() }),
    );
  });

  it("returns the body as-is when it is not an object (e.g. empty/undefined)", () => {
    req.body = undefined;
    requestLogger(req as Request, res as Response, next);
    expect(logger.info).toHaveBeenCalledWith(
      "Incoming POST /api/login",
      expect.objectContaining({ body: undefined }),
    );
  });

  it("logs response duration on finish", () => {
    requestLogger(req as Request, res as Response, next);
    res.end?.();
    expect(logger.info).toHaveBeenCalledWith(
      "Response POST /api/login - 200",
      expect.objectContaining({
        status: 200,
        duration: expect.stringMatching(/\\d+ms/),
      }),
    );
  });
});
