# Retrieval Pipeline

## Chunking Strategy

GitPulse uses AST-aware chunking when parser output exists for the four AST-supported languages (`typescript`, `javascript`, `python`, `go`). Functions and classes become first-class chunks with file path, language, symbol name, and line metadata. Large symbols (>1,500 estimated tokens) are split into overlapping windows to preserve context without oversized embedding requests. All other files or files without AST nodes fall back to 512-token sliding windows with 128-token overlap.

```mermaid
flowchart LR
  CodeFile["CodeFile content"] --> HasAST{"AST nodes in TS/JS/Py/Go?"}
  HasAST -->|yes| SymbolChunks["Function/class chunks"]
  HasAST -->|no| Windows["Sliding windows"]
  SymbolChunks --> Chunks["Normalized chunks"]
  Windows --> Chunks
```

## Embedding Generation And Caching

The embedding worker batches chunks in groups of at most 50 and sends them to the configured OpenAI-compatible provider (Google Gemini `gemini-embedding-001`, local Ollama `nomic-embed-text`, or OpenAI `text-embedding-3-small`). Embeddings are cached in Redis by `model:content` SHA-256 hash for seven days.

## Keyword Indexing (`code_analyzer`)

Elasticsearch indexes code chunks using a custom `code_analyzer` configured with `word_delimiter_graph` (`split_on_case_change: true`, `split_on_numerics: true`, `preserve_original: true`) and `lowercase`, enabling accurate lexical matching on camelCase and snake_case identifiers alongside `filePath` wildcard filtering.

## Hybrid Fusion & Local Reranking

Hybrid search runs vector retrieval and BM25 keyword retrieval concurrently, then merges ranked lists using Reciprocal Rank Fusion:

```text
RRF score = sum(1 / (60 + rank_i))
```

When `RERANKER_PROVIDER` is `local` (the default), the top 20 fused candidates are reranked in-process using `@huggingface/transformers` (`Xenova/ms-marco-MiniLM-L-6-v2`). If local weights are unavailable or `RERANKER_PROVIDER=none`, GitPulse falls back gracefully to RRF ordering (or HuggingFace router when `HUGGINGFACE_API_KEY` is configured).

## Cache Layer

Search responses are cached in Redis using a SHA-256 hash of the query, repo, strategy, filters, and `topK`. Repository architecture, contributor, bus factor, and stats (`gitpulse:stats:v2:<repoId>`) endpoints also use Redis with stale-while-revalidate support.
