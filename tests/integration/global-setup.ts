import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import type { TestProject } from "vitest/node";

let postgresContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
let redisContainer: Awaited<ReturnType<RedisContainer["start"]>>;

export default async function setup({ provide }: TestProject) {
  postgresContainer = await new PostgreSqlContainer("postgres:16-alpine")
    .withDatabase("triad_test")
    .withUsername("postgres")
    .withPassword("postgres")
    .withReuse()
    .start();

  redisContainer = await new RedisContainer("redis:7-alpine")
    .withReuse()
    .start();

  const databaseUrl = postgresContainer.getConnectionUri();
  const redisUrl = `redis://${redisContainer.getHost()}:${redisContainer.getMappedPort(6379)}`;
  const testRunId = randomUUID().replaceAll("-", "").slice(0, 8);

  process.env.DATABASE_URL = databaseUrl;
  process.env.REDIS_URL = redisUrl;
  process.env.QUEUE_REDIS_URL = redisUrl;
  process.env.NODE_ENV = "test";

  execSync("npx prisma migrate deploy", {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "inherit",
  });

  provide("databaseUrl", databaseUrl);
  provide("redisUrl", redisUrl);
  provide("testRunId", testRunId);

  return async () => {
    await redisContainer.stop();
    await postgresContainer.stop();
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
    testRunId: string;
  }
}
