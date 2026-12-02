import {
  CacheKeys,
  createLogger,
  embeddingBatchesTotal,
  errorMessage,
  getRedis,
  hashText,
  safeMetric,
  sleep
} from "@gitpulse/shared";
import OpenAI from "openai";
import type { Chunk, EmbeddedChunk } from "./types.js";

const logger = createLogger("gitpulse-retrieval");
const embeddingCacheTtlSeconds = 7 * 24 * 60 * 60;
const embeddingBatchSize = 50;
const maxRetries = 3;
const geminiOpenAiBaseUrl = "https://generativelanguage.googleapis.com/v1beta/openai/";

const parseCachedEmbedding = (cached: string | null): number[] | null => {
  if (cached === null) {
    return null;
  }

  try {
    const parsed = JSON.parse(cached) as unknown;
    return Array.isArray(parsed) && parsed.every((value) => typeof value === "number")
      ? parsed
      : null;
  } catch {
    return null;
  }
};

export interface EmbedderConfig {
  apiKey?: string;
  baseURL?: string;
  model?: string;
  dimensions?: number;
}

const resolveEmbedderConfig = (overrides?: EmbedderConfig) => {
  const configuredApiKey =
    overrides?.apiKey ??
    process.env.EMBEDDING_API_KEY?.trim() ??
    process.env.GEMINI_API_KEY?.trim() ??
    process.env.OPENAI_API_KEY?.trim() ??
    "";

  const explicitBaseUrl = overrides?.baseURL ?? process.env.EMBEDDING_BASE_URL?.trim();
  const ollamaBaseUrl = process.env.OLLAMA_BASE_URL?.trim();
  const hasGeminiKey =
    (process.env.GEMINI_API_KEY?.trim().length ?? 0) > 0 &&
    (process.env.OPENAI_API_KEY?.trim().length ?? 0) === 0 &&
    (process.env.EMBEDDING_API_KEY?.trim().length ?? 0) === 0;

  let baseURL = explicitBaseUrl;
  let model = overrides?.model ?? process.env.EMBEDDING_MODEL?.trim();
  let apiKey = configuredApiKey;

  if (baseURL === undefined || baseURL.length === 0) {
    if (
      hasGeminiKey ||
      ((process.env.GEMINI_API_KEY?.trim().length ?? 0) > 0 &&
        apiKey === process.env.GEMINI_API_KEY?.trim())
    ) {
      baseURL = geminiOpenAiBaseUrl;
      model ??= "gemini-embedding-001";
    } else if (apiKey.length === 0 && ollamaBaseUrl !== undefined && ollamaBaseUrl.length > 0) {
      baseURL = ollamaBaseUrl.endsWith("/v1")
        ? ollamaBaseUrl
        : `${ollamaBaseUrl.replace(/\/$/, "")}/v1`;
      apiKey = "ollama";
      model ??= "nomic-embed-text";
    }
  } else if (apiKey.length === 0 && baseURL.includes("11434")) {
    apiKey = "ollama";
    model ??= "nomic-embed-text";
  }

  const rawDims = Number(overrides?.dimensions ?? process.env.EMBEDDING_DIMENSIONS ?? "0");
  const dimensions = Number.isInteger(rawDims) && rawDims > 0 ? rawDims : undefined;

  return {
    apiKey,
    baseURL: baseURL && baseURL.length > 0 ? baseURL : undefined,
    model: model && model.length > 0 ? model : "text-embedding-3-small",
    dimensions
  };
};

export class Embedder {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly dimensions: number | undefined;
  private readonly client: OpenAI | null;

  public constructor(configOrApiKey?: string | EmbedderConfig) {
    const resolved = resolveEmbedderConfig(
      typeof configOrApiKey === "string" ? { apiKey: configOrApiKey } : configOrApiKey
    );
    this.apiKey = resolved.apiKey;
    this.model = resolved.model;
    this.dimensions = resolved.dimensions;
    this.client =
      this.apiKey.length > 0
        ? new OpenAI({ apiKey: this.apiKey, baseURL: resolved.baseURL })
        : null;
  }

  public async embedText(content: string): Promise<number[] | null> {
    const [embedded] = await this.embedChunks([
      {
        fileId: "query",
        chunkIndex: 0,
        content,
        metadata: {
          filePath: "query",
          language: "text",
          type: "window"
        }
      }
    ]);

    return embedded?.embedding ?? null;
  }

  public async embedChunks(chunks: Chunk[]): Promise<EmbeddedChunk[]> {
    if (this.client === null) {
      logger.error("embedding skipped because no embedding API key or Ollama URL is configured");
      return chunks.map((chunk) => ({
        ...chunk,
        embedding: null
      }));
    }

    const results = new Map<number, number[] | null>();
    const pending: Array<{ index: number; chunk: Chunk; cacheKey: string }> = [];
    const redis = getRedis();

    for (const [index, chunk] of chunks.entries()) {
      const cacheKey = CacheKeys.embedding(hashText(`${this.model}:${chunk.content}`));
      try {
        const cached = parseCachedEmbedding(await redis.get(cacheKey));
        if (cached !== null) {
          results.set(index, cached);
          continue;
        }
      } catch {
        // Redis is optional.
      }

      pending.push({ index, chunk, cacheKey });
    }

    for (let start = 0; start < pending.length; start += embeddingBatchSize) {
      const batch = pending.slice(start, start + embeddingBatchSize);
      const embeddings = await this.embedBatchWithRetry(batch.map((item) => item.chunk.content));
      safeMetric(() => embeddingBatchesTotal.inc());

      if (embeddings === null) {
        for (const item of batch) {
          results.set(item.index, null);
        }
        continue;
      }

      for (const [batchIndex, embedding] of embeddings.entries()) {
        const item = batch[batchIndex];
        if (item === undefined) {
          continue;
        }

        results.set(item.index, embedding);
        try {
          await redis.set(item.cacheKey, JSON.stringify(embedding), "EX", embeddingCacheTtlSeconds);
        } catch {
          // Redis is optional.
        }
      }
    }

    return chunks.map((chunk, index) => ({
      ...chunk,
      embedding: results.get(index) ?? null
    }));
  }

  private async embedBatchWithRetry(inputs: string[]): Promise<number[][] | null> {
    if (this.client === null) {
      return null;
    }

    for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
      try {
        const response = await this.client.embeddings.create({
          model: this.model,
          input: inputs,
          ...(this.dimensions !== undefined ? { dimensions: this.dimensions } : {})
        });

        return response.data.map((item) => item.embedding);
      } catch (error: unknown) {
        if (attempt === maxRetries) {
          logger.error(
            { error: errorMessage(error, "Embedding request error") },
            "embedding failed"
          );
          return null;
        }

        await sleep(2 ** attempt * 1000);
      }
    }

    return null;
  }
}
