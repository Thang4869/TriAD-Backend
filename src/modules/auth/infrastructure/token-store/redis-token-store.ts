import redis from "@core/redis/client";
import { TokenStorePort } from "../../application/ports/token-store.port";

export class RedisTokenStore implements TokenStorePort {
  async get(key: string): Promise<string | null> {
    return redis.get(key);
  }

  async set(
    key: string,
    value: string,
    expiresInSeconds: number,
  ): Promise<void> {
    await redis.set(key, value, "EX", expiresInSeconds);
  }

  async delete(key: string): Promise<void> {
    await redis.del(key);
  }

  async deleteIfValue(key: string, expectedValue: string): Promise<boolean> {
    const result = await redis.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]); end; return 0",
      1,
      key,
      expectedValue,
    );

    return Number(result) === 1;
  }

  async getAndDelete(key: string): Promise<string | null> {
    const result = await redis.eval(
      "local value = redis.call('get', KEYS[1]); if value then redis.call('del', KEYS[1]); return value end; return false",
      1,
      key,
    );

    return typeof result === "string" ? result : null;
  }

  async setIfAbsent(
    key: string,
    value: string,
    expiresInSeconds: number,
  ): Promise<boolean> {
    const result = await redis.set(key, value, "EX", expiresInSeconds, "NX");

    return result === "OK";
  }

  async incrementWithExpiry(
    key: string,
    expiresInSeconds: number,
  ): Promise<number> {
    const result = await redis.eval(
      "local value = redis.call('incr', KEYS[1]); if value == 1 then redis.call('expire', KEYS[1], ARGV[1]); end; return value",
      1,
      key,
      String(expiresInSeconds),
    );

    return Number(result);
  }
}
