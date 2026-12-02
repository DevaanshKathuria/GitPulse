# Design Decisions

## Why Fastify Over Express 4

Fastify 5 provides native `async`/`await` error forwarding (avoiding Express 4's unhandled promise rejections), schema-driven Zod validation via `fastify-type-provider-zod`, OpenAPI 3 generation via `@fastify/swagger`, and built-in plugins for CORS, rate limiting, and raw-body HMAC verification.

## Why Separate API And Worker Processes

Running BullMQ workers in a dedicated `worker` entrypoint (`apps/api/src/worker.ts`) keeps heavy AST parsing, tarball streaming, and embedding batches from blocking HTTP API latency or event-loop responsiveness while sharing the same built Docker image.

## Why BullMQ Over Alternatives

BullMQ fits GitPulse because the workload is Redis-backed, retry-heavy, and naturally split into independent jobs. It gives delayed retries, concurrency controls, progress updates, and permanent failure hooks (`onPermanentFailure`) so individual file failures never stall a repository in `indexing`.

## Why Qdrant + Elasticsearch Over Vector-Only Or Single-Store

Qdrant provides strong metadata-filtered cosine vector search, while Elasticsearch provides BM25 lexical precision using a custom `code_analyzer` (`word_delimiter_graph` splitting camelCase and snake_case identifiers) and wildcard `filePattern` filtering. Keeping both behind `SearchEngine` supports vector, BM25, and hybrid RRF retrieval.

## Free AI Providers & Reranking

GitPulse uses OpenAI-compatible client configuration so embeddings and PR summaries run for free using Google Gemini's free tier (`gemini-embedding-001` / `gemini-2.5-flash`) or local Ollama (`nomic-embed-text` / `qwen2.5-coder:7b`), with a deterministic diff summary fallback when no key or local server is configured. Cross-encoder reranking defaults to an in-process `@huggingface/transformers` ONNX model (`Xenova/ms-marco-MiniLM-L-6-v2`) with graceful RRF fallback.

## Why ts-morph And Tree-sitter For Parsing

`ts-morph` exposes the TypeScript compiler model through a shared `Project` instance for accurate TypeScript/JavaScript functions, classes, interfaces, imports, exports, call relationships, and route discovery. `tree-sitter` covers Python and Go declarations and imports. Files in other languages still flow through sliding-window chunking rather than being excluded from search.
