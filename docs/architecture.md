# GitPulse Architecture

## System Overview

```mermaid
flowchart LR
  User["User"] --> Web["Next.js 16 Web"]
  Web --> API["Fastify 5 API"]
  API --> Postgres["PostgreSQL 16 + Prisma"]
  API --> Redis["Redis 7 / BullMQ"]
  API --> Search["Retrieval Service"]
  Redis --> IngestQ["Repo Ingestion Queue"]
  Redis --> ParseQ["File Parsing Queue"]
  Redis --> EmbedQ["Embedding Queue"]
  Redis --> PrQ["PR Analysis Queue"]
  Redis --> ContribQ["Contributor Analysis Queue"]
  IngestQ --> Worker["Dedicated Worker Process"]
  ParseQ --> Worker
  EmbedQ --> Worker
  PrQ --> Worker
  ContribQ --> Worker
  Worker --> GitHub["GitHub API"]
  Worker --> Postgres
  Worker --> Qdrant["Qdrant"]
  Worker --> Elastic["Elasticsearch 8"]
  Search --> Qdrant
  Search --> Elastic
```

## Component Responsibilities

| Component           | Responsibility                                                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Next.js web         | Presents repository, search, architecture (`@xyflow/react` + `@dagrejs/dagre`), PR, contributor (`recharts`), and metrics views.                            |
| Fastify API         | Owns HTTP routing, Zod schema validation, rate limiting, CORS, raw-body webhook handling, cache access, and `/metrics`.                                     |
| Worker process      | Runs BullMQ workers (`IngestionWorker`, `FileParsingWorker`, `EmbeddingWorker`, `PRAnalysisWorker`, `ContributorAnalysisWorker`) and queue depth telemetry. |
| Shared package      | Centralizes constants, `CacheKeys`, Redis client + SWR `CacheService`, Pino logger, Prometheus metrics, and language/URL utilities.                         |
| PostgreSQL / Prisma | Stores repositories, commits, PRs, issues, files, AST nodes, dependency/call edges, chunks, and logs via checked-in migrations.                             |
| Redis / BullMQ      | Provides queue transport, response/embedding cache storage, and async job coordination.                                                                     |
| Retrieval service   | Executes vector, BM25 (`code_analyzer`), and hybrid RRF + local cross-encoder searches over indexed code chunks.                                            |

## Data Flow: What Happens When You Add A Repo

1. The web app calls `POST /api/v1/repos` with a GitHub URL.
2. The API validates the URL, creates a `Repository` and pending `IngestionJob`, and enqueues `RepoIngestionJob`.
3. `IngestionWorker` fetches optional analytics (when `GITHUB_TOKEN` is configured), streams the repository tarball via `tar-stream`, prunes deleted files across PostgreSQL/Qdrant/Elasticsearch, and queues `PRAnalysisJob` + `ContributorAnalysisJob`.
4. Code files are upserted into PostgreSQL (`indexStatus = "pending"`) and each file enqueues a `FileParsingJob`.
5. `FileParsingWorker` extracts AST nodes, internal import edges (including ESM `.js` -> `.ts` resolution), and cross-file call edges for TypeScript, JavaScript, Python, and Go, then enqueues an `EmbeddingJob`.
6. `EmbeddingWorker` chunks and indexes the file into Qdrant and Elasticsearch, marks `indexStatus = "indexed"`, and transitions the repository to `ready` once no `pending` files remain.

## Data Flow: What Happens When You Search

1. The web app calls `POST /api/v1/search` with `query`, `repoId`, strategy, and optional `language` / `filePattern` filters.
2. Fastify validates the payload with Zod and checks Redis for an identical cached query.
3. On cache miss, `SearchEngine` runs vector, BM25, or hybrid retrieval.
4. Hybrid search merges vector and keyword candidates using Reciprocal Rank Fusion and optionally reranks candidates locally via `@huggingface/transformers`.
5. Results are logged to `RetrievalLog`, cached in Redis, and returned to the web UI.
