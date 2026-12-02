import { Client } from "@elastic/elasticsearch";
import { createOnce } from "@gitpulse/shared";
import type { Chunk, StoreFilters } from "./types.js";

const indexName = "code-chunks";

export interface IndexedChunk extends Chunk {
  id: string;
  repoId: string;
}

export interface KeywordSearchResult {
  id: string;
  score: number;
  chunk: IndexedChunk;
}

interface KeywordDocument {
  fileId: string;
  repoId: string;
  chunkIndex: number;
  content: string;
  filePath: string;
  language: string;
  functionName?: string;
  startLine?: number;
  endLine?: number;
  type: "function" | "class" | "window";
}

export const toElasticsearchWildcard = (filePattern: string): string => {
  const trimmed = filePattern.trim();
  if (trimmed.includes("*") || trimmed.includes("?")) {
    return trimmed;
  }
  return `*${trimmed}*`;
};

export class KeywordStore {
  private readonly client: Client;
  private readonly ensureInitialized: () => Promise<void>;

  public constructor(node = process.env.ELASTICSEARCH_URL ?? "http://localhost:9200") {
    this.client = new Client({ node, requestTimeout: 10_000 });
    this.ensureInitialized = createOnce(async () => {
      const exists = await this.client.indices.exists({ index: indexName });
      if (!exists) {
        await this.client.indices.create({
          index: indexName,
          settings: {
            analysis: {
              filter: {
                code_word_delimiter: {
                  type: "word_delimiter_graph",
                  split_on_case_change: true,
                  split_on_numerics: true,
                  preserve_original: true,
                  catenate_words: true
                }
              },
              analyzer: {
                code_analyzer: {
                  type: "custom",
                  tokenizer: "standard",
                  filter: ["code_word_delimiter", "lowercase"]
                }
              }
            }
          },
          mappings: {
            properties: {
              fileId: { type: "keyword" },
              repoId: { type: "keyword" },
              chunkIndex: { type: "integer" },
              content: { type: "text", analyzer: "code_analyzer" },
              filePath: { type: "keyword" },
              language: { type: "keyword" },
              functionName: { type: "text", analyzer: "code_analyzer" }
            }
          }
        });
      }
    });
  }

  public async initialize(): Promise<void> {
    await this.ensureInitialized();
  }

  public async index(chunks: IndexedChunk[]): Promise<void> {
    if (chunks.length === 0) {
      return;
    }

    await this.initialize();
    const operations = chunks.flatMap((chunk) => [
      { index: { _index: indexName, _id: chunk.id } },
      {
        fileId: chunk.fileId,
        repoId: chunk.repoId,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        filePath: chunk.metadata.filePath,
        language: chunk.metadata.language,
        functionName: chunk.metadata.functionName,
        startLine: chunk.metadata.startLine,
        endLine: chunk.metadata.endLine,
        type: chunk.metadata.type
      } satisfies KeywordDocument
    ]);

    await this.client.bulk({ operations, refresh: true });
  }

  public async deleteByFileIds(fileIds: string[]): Promise<void> {
    if (fileIds.length === 0) {
      return;
    }

    await this.initialize();
    await this.client.deleteByQuery({
      index: indexName,
      refresh: true,
      query: {
        terms: { fileId: fileIds }
      }
    });
  }

  public async search(
    query: string,
    filters: StoreFilters,
    topK: number
  ): Promise<KeywordSearchResult[]> {
    await this.initialize();

    const filter: Array<Record<string, unknown>> = [];
    if (filters.repoId !== undefined) {
      filter.push({ term: { repoId: filters.repoId } });
    }
    if (filters.language !== undefined) {
      filter.push({ term: { language: filters.language } });
    }
    if (filters.filePattern !== undefined && filters.filePattern.trim().length > 0) {
      filter.push({
        wildcard: {
          filePath: {
            value: toElasticsearchWildcard(filters.filePattern),
            case_insensitive: true
          }
        }
      });
    }

    const response = await this.client.search<KeywordDocument>({
      index: indexName,
      size: topK,
      query: {
        bool: {
          must: [
            {
              multi_match: {
                query,
                fields: ["content", "functionName^2"]
              }
            }
          ],
          filter
        }
      }
    });

    return response.hits.hits
      .filter((hit) => hit._source !== undefined && hit._id !== undefined)
      .map((hit) => {
        const source = hit._source as KeywordDocument;
        const id = hit._id ?? "";
        return {
          id,
          score: hit._score ?? 0,
          chunk: {
            id,
            fileId: source.fileId,
            repoId: source.repoId,
            chunkIndex: source.chunkIndex,
            content: source.content,
            metadata: {
              filePath: source.filePath,
              language: source.language,
              functionName: source.functionName,
              startLine: source.startLine,
              endLine: source.endLine,
              type: source.type
            }
          }
        };
      });
  }
}
