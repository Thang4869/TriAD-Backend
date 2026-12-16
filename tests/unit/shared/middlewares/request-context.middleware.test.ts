import { describe, expect, it, vi } from "vitest";
import { Request, Response, NextFunction } from "express";
import { requestContext } from "@shared/middlewares/request-context.middleware";

describe("requestContext middleware", () => {
  it("creates a server-owned request ID and returns it to the caller", () => {
    const req = {
      headers: { "x-request-id": "caller-controlled-value" },
    } as unknown as Request;
    const res = { setHeader: vi.fn() } as unknown as Response;
    const next = vi.fn() as NextFunction;

    requestContext(req, res, next);

    const requestId = (req as Request & { requestId?: string }).requestId;
    expect(requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(requestId).not.toBe("caller-controlled-value");
    expect(res.setHeader).toHaveBeenCalledWith("X-Request-Id", requestId);
    expect(next).toHaveBeenCalledOnce();
  });
});
