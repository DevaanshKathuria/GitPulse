import {
  createLogger,
  errorMessage,
  hashText,
  observeSearch,
  type RetrievalFilters,
  type SearchStrategy,
  type StoreFilters
} from "@gitpulse/shared";
import { Embedder } from "./embedder.js";
import { KeywordStore } from "./keyword-store.js";
import type { SearchResult } from "./types.js";
import { VectorStore } from "./vector-store.js";

const vectorCandidateCount = 20;
const bm25CandidateCount = 20;
const rrfK = 60;
const rerankCandidateCount = 20;
const defaultHybridTopK = 10;
const huggingFaceRouterUrl =
  "https://router.huggingface.co/hf-inference/models/cross-encoder/ms-marco-MiniLM-L-6-v2";
const localRerankModel = "Xenova/ms-marco-MiniLM-L-6-v2";
const logger = createLogger("gitpulse-retrieval");

type TextPairScorer = (query: string, passages: string[]) => Promise<number[] | null>;

interface RerankScore {
  index: number;
  score: number;
}

const vectorToSearchResult = (
  result: Awaited<ReturnType<VectorStore["search"]>>[number]
): SearchResult => ({
  chunkId: result.id,
  fileId: result.payload.fileId,
  filePath: result.payload.filePath,
  language: result.payload.language,
  functionName: result.payload.functionName,
  content: result.payload.chunkContent,
  score: result.score,
  startLine: result.payload.startLine,
  endLine: result.payload.endLine,
  strategy: "vector"
});

const keywordToSearchResult = (
  result: Awaited<ReturnType<KeywordStore["search"]>>[number]
): SearchResult => ({
  chunkId: result.id,
  fileId: result.chunk.fileId,
  filePath: result.chunk.metadata.filePath,
  language: result.chunk.metadata.language,
  functionName: result.chunk.metadata.functionName,
  content: result.chunk.content,
  score: result.score,
  startLine: result.chunk.metadata.startLine,
  endLine: result.chunk.metadata.endLine,
  strategy: "bm25"
});

const parseRerankScores = (payload: unknown): RerankScore[] | null => {
  if (!Array.isArray(payload)) {
    return null;
  }

  return payload
    .map((item, index): RerankScore | null => {
      if (typeof item === "number") {
        return { index, score: item };
      }

      if (
        typeof item === "object" &&
        item !== null &&
        "score" in item &&
        typeof (item as { score: unknown }).score === "number"
      ) {
        return { index, score: (item as { score: number }).score };
      }

      return null;
    })
    .filter((item): item is RerankScore => item !== null);
};

let cachedLocalClassifier:
  | ((input: { text: string; text_pair: string }[]) => Promise<Array<{ score?: number }>>)
  | null = null;
let localModelUnavailable = false;

const defaultLocalReranker: TextPairScorer = async (query, passages) => {
  if (localModelUnavailable || process.env.RERANKER_PROVIDER === "none") {
    return null;
  }

  try {
    if (cachedLocalClassifier === null) {
      const { pipeline } = await import("@huggingface/transformers");
      const classifier = await pipeline("text-classification", localRerankModel);
      cachedLocalClassifier = classifier as unknown as NonNullable<typeof cachedLocalClassifier>;
    }

    const outputs = await cachedLocalClassifier(
      passages.map((passage) => ({ text: query, text_pair: passage.slice(0, 1000) }))
    );

    return outputs.map((item) => (typeof item.score === "number" ? item.score : 0));
  } catch (error: unknown) {
    localModelUnavailable = true;
    logger.debug(
      { error: errorMessage(error) },
      "local Transformers.js reranker unavailable; falling back to RRF"
    );
    return null;
  }
};

export const fuseWithRrf = (
  vectorResults: SearchResult[],
  keywordResults: SearchResult[]
): SearchResult[] => {
  const byChunk = new Map<string, SearchResult>();
  const scores = new Map<string, number>();

  const addScores = (results: SearchResult[]): void => {
    for (const [index, result] of results.entries()) {
      const rank = index + 1;
      byChunk.set(result.chunkId, result);
      scores.set(result.chunkId, (scores.get(result.chunkId) ?? 0) + 1 / (rrfK + rank));
    }
  };

  addScores(vectorResults);
  addScores(keywordResults);

  return [...byChunk.values()]
    .map((result) => ({
      ...result,
      score: scores.get(result.chunkId) ?? 0
    }))
    .sort((left, right) => right.score - left.score);
};

export class SearchEngine {
  private readonly embedder: Embedder;
  private readonly vectorStore: VectorStore;
  private readonly keywordStore: KeywordStore;
  private readonly localReranker: TextPairScorer;

  public constructor(
    embedder = new Embedder(),
    vectorStore = new VectorStore(),
    keywordStore = new KeywordStore(),
    localReranker: TextPairScorer = defaultLocalReranker
  ) {
    this.embedder = embedder;
    this.vectorStore = vectorStore;
    this.keywordStore = keywordStore;
    this.localReranker = localReranker;
  }

  public async search(params: {
    query: string;
    repoId: string;
    strategy: SearchStrategy;
    filters?: RetrievalFilters;
    topK?: number;
  }): Promise<SearchResult[]> {
    const startedAt = Date.now();
    const topK = params.topK ?? defaultHybridTopK;
    let results: SearchResult[];

    if (params.strategy === "vector") {
      results = await this.searchVector(params.query, params.repoId, params.filters, topK);
    } else if (params.strategy === "bm25") {
      results = await this.searchKeyword(params.query, params.repoId, params.filters, topK);
    } else {
      results = await this.searchHybrid(params.query, params.repoId, params.filters, topK);
    }

    const latencyMs = Date.now() - startedAt;
    observeSearch(params.strategy, latencyMs);
    logger.info(
      {
        query: hashText(params.query),
        strategy: params.strategy,
        latencyMs,
        resultCount: results.length
      },
      "search query completed"
    );
    return results;
  }

  private async searchVector(
    query: string,
    repoId: string,
    filters: RetrievalFilters | undefined,
    topK: number
  ): Promise<SearchResult[]> {
    const queryVector = await this.embedder.embedText(query);
    if (queryVector === null) {
      return [];
    }

    const storeFilters: StoreFilters = { ...filters, repoId };
    const results = await this.vectorStore.search(queryVector, storeFilters, topK);
    return results.map(vectorToSearchResult);
  }

  private async searchKeyword(
    query: string,
    repoId: string,
    filters: RetrievalFilters | undefined,
    topK: number
  ): Promise<SearchResult[]> {
    const results = await this.keywordStore.search(query, { ...filters, repoId }, topK);
    return results.map(keywordToSearchResult);
  }

  private async searchHybrid(
    query: string,
    repoId: string,
    filters: RetrievalFilters | undefined,
    topK: number
  ): Promise<SearchResult[]> {
    const [vectorResults, keywordResults] = await Promise.all([
      this.searchVector(query, repoId, filters, vectorCandidateCount),
      this.searchKeyword(query, repoId, filters, bm25CandidateCount)
    ]);
    const fused = fuseWithRrf(vectorResults, keywordResults).slice(0, rerankCandidateCount);
    const reranked = await this.rerank(query, fused);

    return reranked.slice(0, topK).map((result) => ({
      ...result,
      strategy: "hybrid"
    }));
  }

  private async rerank(query: string, results: SearchResult[]): Promise<SearchResult[]> {
    if (results.length === 0) {
      return [];
    }

    const provider = process.env.RERANKER_PROVIDER?.trim().toLowerCase() ?? "local";
    const huggingFaceApiKey = process.env.HUGGINGFACE_API_KEY?.trim() ?? "";

    if (provider === "none") {
      return results;
    }

    if (provider === "huggingface" && huggingFaceApiKey.length > 0) {
      const remoteScores = await this.rerankViaHuggingFaceRouter(query, results, huggingFaceApiKey);
      if (remoteScores !== null) {
        return remoteScores;
      }
    }

    const localScores = await this.localReranker(
      query,
      results.map((result) => result.content)
    );
    if (localScores !== null && localScores.length === results.length) {
      return results
        .map((result, index) => ({ ...result, score: localScores[index] ?? result.score }))
        .sort((left, right) => right.score - left.score);
    }

    if (huggingFaceApiKey.length > 0) {
      const remoteScores = await this.rerankViaHuggingFaceRouter(query, results, huggingFaceApiKey);
      if (remoteScores !== null) {
        return remoteScores;
      }
    }

    return results;
  }

  private async rerankViaHuggingFaceRouter(
    query: string,
    results: SearchResult[],
    apiKey: string
  ): Promise<SearchResult[] | null> {
    try {
      const response = await fetch(huggingFaceRouterUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          inputs: {
            query,
            passages: results.map((result) => result.content)
          }
        })
      });

      if (!response.ok) {
        return null;
      }

      const scores = parseRerankScores(await response.json());
      if (scores === null || scores.length === 0) {
        return null;
      }

      return scores
        .map((score) => {
          const result = results[score.index];
          return result === undefined ? null : { ...result, score: score.score };
        })
        .filter((result): result is SearchResult => result !== null)
        .sort((left, right) => right.score - left.score);
    } catch {
      return null;
    }
  }
}
