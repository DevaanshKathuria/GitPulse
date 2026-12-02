import net from "node:net";
import { Redis } from "ioredis";
import { createLogger } from "./logger.js";
import { observeCacheHit, observeCacheMiss } from "./metrics.js";
import { errorMessage } from "./utils.js";

export type { Redis };

const logger = createLogger("gitpulse-redis");

export interface RedisConnectionConfig {
  host: string;
  port: number;
  password: string | undefined;
}

export const getRedisConnection = (
  redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379"
): RedisConnectionConfig => {
  const parsed = new URL(redisUrl);
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 6379),
    password: parsed.password.length > 0 ? decodeURIComponent(parsed.password) : undefined
  };
};

export const isRedisAvailable = async (timeoutMs = 500): Promise<boolean> => {
  const connection = getRedisConnection();

  return new Promise((resolve) => {
    const socket = net.createConnection({
      host: connection.host,
      port: connection.port
    });

    const finish = (available: boolean): void => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(available);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });
};

let sharedRedis: Redis | null = null;

export const getRedis = (): Redis => {
  if (sharedRedis !== null) {
    return sharedRedis;
  }

  const client = new Redis({
    ...getRedisConnection(),
    enableOfflineQueue: false,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null
  });

  client.on("error", (error) => {
    logger.warn({ error: errorMessage(error, "connection failed") }, "redis cache unavailable");
  });

  sharedRedis = client;
  return client;
};

export const closeRedis = async (): Promise<void> => {
  if (sharedRedis === null) {
    return;
  }

  const connection = sharedRedis;
  sharedRedis = null;
  await connection.quit().catch(() => {
    connection.disconnect();
  });
};

export interface CacheOptions {
  ttl?: number;
  staleWhileRevalidate?: boolean;
}

const defaultTtlSeconds = 60;
const staleKey = (key: string): string => `${key}:stale`;

const keyType = (key: string): string => {
  const [, type] = key.split(":");
  return type ?? "unknown";
};

const parseCacheValue = <T>(value: string | null): T | null => {
  if (value === null) {
    return null;
  }

  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
};

export class CacheService {
  public async get<T>(key: string): Promise<T | null> {
    const type = keyType(key);

    try {
      const client = getRedis();
      const cached = parseCacheValue<T>(await client.get(key));
      if (cached !== null) {
        observeCacheHit(type);
        logger.debug({ key, keyType: type }, "cache hit");
        return cached;
      }

      const stale = parseCacheValue<T>(await client.get(staleKey(key)));
      if (stale !== null) {
        observeCacheHit(type);
        logger.debug({ key, keyType: type }, "cache stale hit");
        return stale;
      }

      observeCacheMiss(type);
      return null;
    } catch (error: unknown) {
      observeCacheMiss(type);
      logger.debug({ key, keyType: type, error: errorMessage(error) }, "cache get failed");
      return null;
    }
  }

  public async set<T>(key: string, value: T, options: CacheOptions = {}): Promise<void> {
    const ttl = options.ttl ?? defaultTtlSeconds;
    const payload = JSON.stringify(value);

    try {
      const client = getRedis();
      await client.set(key, payload, "EX", ttl);

      if (options.staleWhileRevalidate === true) {
        await client.set(staleKey(key), payload, "EX", ttl * 2);
      }
    } catch (error: unknown) {
      logger.debug({ key, error: errorMessage(error) }, "cache set failed");
    }
  }

  public async remember<T>(
    key: string,
    options: CacheOptions,
    loader: () => Promise<T>
  ): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== null) {
      return cached;
    }

    const value = await loader();
    await this.set(key, value, options);
    return value;
  }

  public async invalidate(key: string): Promise<void> {
    try {
      await getRedis().del(key, staleKey(key));
    } catch (error: unknown) {
      logger.debug({ key, error: errorMessage(error) }, "cache invalidate failed");
    }
  }

  public async invalidatePattern(pattern: string): Promise<void> {
    const keys: string[] = [];

    try {
      const client = getRedis();
      const stream = client.scanStream({ match: pattern, count: 100 });

      for await (const chunk of stream) {
        if (Array.isArray(chunk)) {
          keys.push(...chunk.filter((key): key is string => typeof key === "string"));
        }
      }

      if (keys.length > 0) {
        await client.del(...keys, ...keys.map(staleKey));
      }
    } catch (error: unknown) {
      logger.debug({ pattern, error: errorMessage(error) }, "cache pattern invalidate failed");
    }
  }
}

export const cache = new CacheService();
