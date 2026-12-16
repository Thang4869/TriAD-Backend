import express, { Application } from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import { json, urlencoded } from "express";

import cookieParser from "cookie-parser";
import swaggerUi from "swagger-ui-express";
import { swaggerSpec } from "@config/swagger";
import config from "@config";
import { parseTrustProxy } from "@config/trust-proxy";
import { createTrustedEdgeMiddleware } from "@shared/middlewares/trusted-edge.middleware";

import { rateLimiter } from "@shared/middlewares/rate-limit.middleware";
import { notFoundHandler } from "@shared/middlewares/error-handler.middleware";
import { authMiddleware, errorHandler } from "@/container";
import { requestLogger } from "@shared/middlewares/logger.middleware";
import { requestContext } from "@shared/middlewares/request-context.middleware";

import { authRoutes } from "@modules/auth/auth.routes";
import { userRoutes } from "@modules/users/users.routes";
import { productRoutes } from "@modules/products/products.routes";
import { cartRoutes } from "@modules/cart/cart.routes";
import { checkoutRoutes } from "@modules/checkout/checkout.routes";
import { orderRoutes } from "@modules/orders/orders.routes";
import { reviewRoutes } from "@modules/reviews/reviews.routes";
import { notificationRoutes } from "@modules/notifications/notifications.routes";
import { wishlistRoutes } from "@modules/wishlist/wishlist.routes";
import { dashboardRoutes } from "@modules/admin/dashboard/dashboard.routes";
import { auditRoutes } from "@modules/admin/audit/audit.routes";
import { adminUsersRoutes } from "@modules/admin/users/admin-users.routes";
import {
  publicSupportRoutes,
  staffSupportRoutes,
} from "@modules/support/support.routes";

import { composeHealthRoutes } from "@/composition/create-health-routes";
import { metricsMiddleware } from "@core/metrics/metrics.middleware";
import { metricsRoutes } from "@core/metrics/metrics.routes";
import { createMetricsAuthMiddleware } from "@core/metrics/metrics.auth.middleware";
import { csrfProtection } from "@shared/middlewares/csrf.middleware";
import { AuthorizationError } from "@shared/errors/application-error";

const app: Application = express();
app.set("trust proxy", parseTrustProxy(config.TRUST_PROXY));

// Generate a server-owned correlation ID before any middleware can log or reject.
app.use(requestContext);
// Before CORS/preflight, body parsing, logging and every /api rate limiter.
app.use("/api", createTrustedEdgeMiddleware(config.API_EDGE_SECRET));

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "https:"],
      },
    },
    hsts: {
      maxAge: 31536000,
      includeSubDomains: true,
      preload: true,
    },
    frameguard: { action: "deny" },
    noSniff: true,
    xssFilter: true,
  }),
);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);

      if (config.isDevelopment) {
        try {
          const hostname = new URL(origin).hostname;
          if (["localhost", "127.0.0.1", "::1"].includes(hostname)) {
            return callback(null, true);
          }
        } catch {
          return callback(new AuthorizationError("Origin not allowed"), false);
        }

        return callback(new AuthorizationError("Origin not allowed"), false);
      }

      const allowedOrigins = config.CORS_ORIGIN;
      if (allowedOrigins.length === 0) {
        return callback(
          new Error("CORS_ORIGIN not configured in production"),
          false,
        );
      }
      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      callback(new AuthorizationError("Origin not allowed"), false);
    },
    credentials: true,
    exposedHeaders: ["X-Request-Id"],
  }),
);

app.use(compression());
app.use(requestLogger);
app.use(cookieParser());
app.use(csrfProtection);
app.use(metricsMiddleware);

app.use(json({ limit: "100kb" }));
app.use(urlencoded({ extended: true, limit: "100kb" }));


app.use("/api", rateLimiter());

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    environment: config.NODE_ENV,
  });
});

if (!config.isProduction) {
  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));
}

app.use("/api/auth", authRoutes);
app.use("/api/users", authMiddleware, userRoutes);
app.use("/api/products", productRoutes);
app.use("/api/cart", authMiddleware, cartRoutes);
app.use("/api/checkout", authMiddleware, checkoutRoutes);
app.use("/api/orders", authMiddleware, orderRoutes);
app.use("/api/reviews", reviewRoutes);
app.use("/api/notifications", authMiddleware, notificationRoutes);
app.use("/api/wishlist", authMiddleware, wishlistRoutes);
app.use("/api/admin/dashboard", dashboardRoutes);
app.use("/api/admin/audit-logs", auditRoutes);
app.use("/api/admin/users", adminUsersRoutes);
app.use("/api/support", publicSupportRoutes);
app.use("/api/admin/support", staffSupportRoutes);
app.use("/health", composeHealthRoutes());
if (!config.isProduction) {
  app.use("/metrics", metricsRoutes);
} else if (config.METRICS_BEARER_TOKEN) {
  app.use(
    "/metrics",
    createMetricsAuthMiddleware(config.METRICS_BEARER_TOKEN),
    metricsRoutes,
  );
}

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
