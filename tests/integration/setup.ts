import { beforeAll, afterAll, afterEach, inject } from "vitest";
import { execSync } from "node:child_process";

type PrismaClientType =
  (typeof import("../../src/core/database/prisma"))["default"];
type RedisClientType =
  (typeof import("../../src/core/redis/client"))["default"];

let prisma: PrismaClientType;
let redis: RedisClientType;

// setupFiles executes before test modules are imported. Configure scoped URLs
// here so top-level Prisma/Redis singletons capture the isolated worker targets.
const baseDatabaseUrl = inject("databaseUrl");
const baseRedisUrl = inject("redisUrl");
const testRunId = inject("testRunId");
const poolId = process.env.VITEST_POOL_ID ?? "1";
const schema = `test_${testRunId}_w${poolId}`;

const databaseUrl = new URL(baseDatabaseUrl);
databaseUrl.searchParams.set("schema", schema);

const redisUrl = new URL(baseRedisUrl);
redisUrl.pathname = `/${Number(poolId) % 16}`;

process.env.DATABASE_URL = databaseUrl.toString();
process.env.REDIS_URL = redisUrl.toString();
process.env.QUEUE_REDIS_URL = redisUrl.toString();
process.env.NODE_ENV = "test";

beforeAll(async () => {
  const { PrismaClient } = await import("@prisma/client");
  const admin = new PrismaClient({
    datasources: { db: { url: baseDatabaseUrl } },
  });
  await admin.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  await admin.$disconnect();

  // Apply the real migrations so generated columns and custom SQL objects exist.
  execSync("npx prisma migrate deploy", {
    env: { ...process.env, DATABASE_URL: databaseUrl.toString() },
    stdio: "inherit",
  });

  const prismaMod = await import("../../src/core/database/prisma");
  const redisMod = await import("../../src/core/redis/client");
  prisma = prismaMod.default;
  redis = redisMod.default;

  await prisma.$connect();
  await redis.ping?.();
  await redis.flushdb();
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "order_history_projection",
      "product_catalog_projection",
      "admin_dashboard_projection",
      "outbox_handler_log",
      "outbox_events",
      "wishlist_items",
      "cart_items",
      "carts",
      "order_items",
      "orders",
      "reviews",
      "notifications",
      "refresh_tokens",
      "discounts",
      "users",
      "products"
    RESTART IDENTITY CASCADE;
  `);
});

afterAll(async () => {
  if (prisma) await prisma.$disconnect();
  await redis?.quit?.();
  try {
    const { stopQueueInfrastructure } =
      await import("../../src/core/queue/bull");

    await stopQueueInfrastructure();
  } catch {
    /* ignore */
  }
});

afterEach(async () => {
  if (!prisma) return;
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "order_history_projection",
      "product_catalog_projection",
      "admin_dashboard_projection",
      "outbox_handler_log",
      "outbox_events",
      "wishlist_items",
      "cart_items",
      "carts",
      "order_items",
      "orders",
      "reviews",
      "notifications",
      "refresh_tokens",
      "discounts",
      "users",
      "products"
    RESTART IDENTITY CASCADE;
  `);
});
