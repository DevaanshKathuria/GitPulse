import { type Prisma, prisma } from "@gitpulse/db";
import { SearchEngine, type SearchResult } from "@gitpulse/retrieval";
import {
  CacheKeys,
  cache,
  createLogger,
  hashText,
  observeSearch,
  toJsonSafe
} from "@gitpulse/shared";
import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";

const logger = createLogger("gitpulse-api");
const searchEngine = new SearchEngine();

const searchSchema = z.object({
  query: z.string().min(3),
  repoId: z.string().min(1),
  strategy: z.enum(["vector", "bm25", "hybrid"]).default("hybrid"),
  filters: z
    .object({
      language: z.string().min(1).optional(),
      filePattern: z.string().min(1).optional()
    })
    .optional(),
  topK: z.number().int().positive().max(20).default(10)
});

interface CachedSearchPayload {
  results: SearchResult[];
  strategy: "vector" | "bm25" | "hybrid";
}

const isSearchResult = (value: unknown): value is SearchResult => {
  return (
    typeof value === "object" &&
    value !== null &&
    "chunkId" in value &&
    "fileId" in value &&
    "filePath" in value &&
    "language" in value &&
    "content" in value &&
    "score" in value &&
    typeof (value as { chunkId: unknown }).chunkId === "string" &&
    typeof (value as { fileId: unknown }).fileId === "string" &&
    typeof (value as { filePath: unknown }).filePath === "string" &&
    typeof (value as { language: unknown }).language === "string" &&
    typeof (value as { content: unknown }).content === "string" &&
    typeof (value as { score: unknown }).score === "number"
  );
};

const parseCachedSearch = (cached: unknown): CachedSearchPayload | null => {
  if (
    typeof cached === "object" &&
    cached !== null &&
    "results" in cached &&
    "strategy" in cached &&
    Array.isArray((cached as { results: unknown }).results) &&
    (cached as { results: unknown[] }).results.every(isSearchResult) &&
    (cached as { strategy: unknown }).strategy !== undefined
  ) {
    return cached as CachedSearchPayload;
  }

  return null;
};

const logRetrieval = async (params: {
  query: string;
  repoId: string;
  results: SearchResult[];
  latencyMs: number;
  strategy: string;
}): Promise<void> => {
  await prisma.retrievalLog.create({
    data: {
      query: params.query,
      repoId: params.repoId,
      results: toJsonSafe<Prisma.InputJsonValue>({ items: params.results }),
      latencyMs: params.latencyMs,
      strategy: params.strategy
    }
  });
};

export const searchPlugin: FastifyPluginAsync = async (fastify) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.post("/api/v1/search", { schema: { body: searchSchema } }, async (request) => {
    const parsed = request.body;
    const startedAt = Date.now();
    const queryHash = hashText(
      JSON.stringify({
        query: parsed.query,
        repoId: parsed.repoId,
        strategy: parsed.strategy,
        filters: parsed.filters,
        topK: parsed.topK
      })
    );
    const cacheKey = CacheKeys.search(queryHash);
    const cached = parseCachedSearch(await cache.get<unknown>(cacheKey));

    if (cached !== null) {
      const latencyMs = Date.now() - startedAt;
      observeSearch(cached.strategy, latencyMs);
      await logRetrieval({
        query: parsed.query,
        repoId: parsed.repoId,
        results: cached.results,
        latencyMs,
        strategy: cached.strategy
      });

      return {
        results: cached.results,
        strategy: cached.strategy,
        latencyMs,
        cached: true
      };
    }

    const results = await searchEngine.search(parsed);
    const latencyMs = Date.now() - startedAt;

    logger.info(
      {
        query: hashText(parsed.query),
        strategy: parsed.strategy,
        latencyMs,
        resultCount: results.length
      },
      "search request"
    );

    await logRetrieval({
      query: parsed.query,
      repoId: parsed.repoId,
      results,
      latencyMs,
      strategy: parsed.strategy
    });
    await cache.set(
      cacheKey,
      { results, strategy: parsed.strategy },
      { ttl: 60 * 60, staleWhileRevalidate: true }
    );

    return {
      results,
      strategy: parsed.strategy,
      latencyMs,
      cached: false
    };
  });
};
