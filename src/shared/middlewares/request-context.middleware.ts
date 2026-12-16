import { randomUUID } from "node:crypto";
import { Request, Response, NextFunction } from "express";

type ContextRequest = Request & { requestId?: string };

export function requestContext(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const requestId = randomUUID();

  (req as ContextRequest).requestId = requestId;
  res.setHeader("X-Request-Id", requestId);

  next();
}
