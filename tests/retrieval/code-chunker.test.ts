import { describe, expect, it } from "vitest";
import { CodeChunker } from "../../packages/retrieval/src/chunker.js";
import { toElasticsearchWildcard } from "../../packages/retrieval/src/keyword-store.js";
import { fuseWithRrf, SearchEngine } from "../../packages/retrieval/src/search-engine.js";

type AstNode = Parameters<CodeChunker["chunk"]>[4][number];

const astNode = (values: Partial<AstNode>): AstNode => ({
  id: "node-1",
  fileId: "file-1",
  type: "function",
  name: "authenticate",
  startLine: 2,
  endLine: 4,
  metadata: null,
  createdAt: new Date(0),
  ...values
});

describe("Retrieval chunking, filters, RRF, and reranking", () => {
  it("CodeChunker creates chunks from function boundaries", () => {
    const content = [
      "const version = 1;",
      "export function authenticate(token: string) {",
      "  return token.length > 10;",
      "}",
      "export const unrelated = true;"
    ].join("\n");

    const chunks = new CodeChunker().chunk("file-1", "src/auth.ts", content, "typescript", [
      astNode({})
    ]);

    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.metadata.type).toBe("function");
    expect(chunks[0]?.metadata.functionName).toBe("authenticate");
    expect(chunks[0]?.metadata.startLine).toBe(2);
    expect(chunks[0]?.content).toMatch(/return token\.length/);
    expect(chunks[0]?.content).not.toMatch(/unrelated/);
  });

  it("CodeChunker falls back to window chunks without AST nodes", () => {
    const content = "const message = 'fallback content long enough to index';";
    const chunks = new CodeChunker().chunk("file-2", "src/plain.ts", content, "typescript", []);

    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.chunkIndex).toBe(0);
    expect(chunks[0]?.metadata.type).toBe("window");
    expect(chunks[0]?.content).toBe(content);
  });

  it("normalizes filePattern wildcards for Elasticsearch", () => {
    expect(toElasticsearchWildcard("routes")).toBe("*routes*");
    expect(toElasticsearchWildcard("src/*.ts")).toBe("src/*.ts");
  });

  it("fuses vector and keyword rankings using RRF and applies local reranker", async () => {
    const vectorHits = [
      {
        chunkId: "c1",
        fileId: "f1",
        filePath: "src/a.ts",
        language: "typescript",
        content: "alpha",
        score: 0.9,
        strategy: "vector"
      },
      {
        chunkId: "c2",
        fileId: "f2",
        filePath: "src/b.ts",
        language: "typescript",
        content: "beta",
        score: 0.8,
        strategy: "vector"
      }
    ];
    const [firstHit, secondHit] = vectorHits;
    if (firstHit === undefined || secondHit === undefined) {
      throw new Error("Expected two vector hits");
    }
    const keywordHits = [
      { ...secondHit, strategy: "bm25", score: 12 },
      { ...firstHit, strategy: "bm25", score: 6 }
    ];

    const fused = fuseWithRrf(vectorHits, keywordHits);
    expect(fused).toHaveLength(2);
    expect(fused[0]?.score).toBeCloseTo(1 / 61 + 1 / 62, 6);

    const mockEmbedder = { embedText: async () => [0.1, 0.2] };
    const mockVectorStore = {
      search: async () => [
        {
          id: "c1",
          score: 0.9,
          payload: {
            fileId: "f1",
            repoId: "r1",
            chunkIndex: 0,
            chunkContent: "alpha",
            filePath: "src/a.ts",
            language: "typescript",
            type: "function" as const
          }
        }
      ]
    };
    const mockKeywordStore = {
      search: async () => [
        {
          id: "c2",
          score: 5,
          chunk: {
            id: "c2",
            fileId: "f2",
            repoId: "r1",
            chunkIndex: 0,
            content: "beta",
            metadata: {
              filePath: "src/b.ts",
              language: "typescript",
              type: "function" as const
            }
          }
        }
      ]
    };

    const engine = new SearchEngine(
      mockEmbedder as never,
      mockVectorStore as never,
      mockKeywordStore as never,
      async (_query, passages) => passages.map((p) => (p === "beta" ? 0.99 : 0.1))
    );

    const results = await engine.search({
      query: "find beta function",
      repoId: "r1",
      strategy: "hybrid",
      topK: 5
    });

    expect(results[0]?.chunkId).toBe("c2");
    expect(results[0]?.strategy).toBe("hybrid");
  });
});
