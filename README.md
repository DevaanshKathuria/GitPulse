# GitPulse

> Semantic Code Intelligence & Repository Analytics Platform

[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript)](https://typescriptlang.org)
[![Node.js](https://img.shields.io/badge/Node.js-24-339933?style=flat-square&logo=node.js)](https://nodejs.org)
[![pnpm](https://img.shields.io/badge/pnpm-9-F69220?style=flat-square&logo=pnpm)](https://pnpm.io)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)](LICENSE)
[![CI](https://github.com/DevaanshKathuria/GitPulse/actions/workflows/ci.yml/badge.svg)](https://github.com/DevaanshKathuria/GitPulse/actions/workflows/ci.yml)

GitPulse ingests any GitHub repository and provides semantic code search, AST-powered architecture analysis, PR risk scoring, contributor ownership maps, and engineering analytics through a distributed async pipeline.

## Screenshots

### Semantic code search

![GitPulse semantic search returning results from a live indexed repository](docs/assets/gitpulse-search.jpg)

The search results come from the Docker Compose stack indexing this repository and executing a real BM25 query.

### Repository architecture

![GitPulse dependency graph for the indexed repository](docs/assets/gitpulse-architecture.jpg)

The architecture view renders file-level dependencies with `@xyflow/react` + `@dagrejs/dagre` and summarizes graph health, including edge counts, circular dependencies, over-coupled modules, and dead-code candidates.

---

## What it does

Most developer tools let you _browse_ code. GitPulse lets you _understand_ it.

Point it at any GitHub repo and it:

- **Finds code by meaning, not keywords.** Ask "where is rate limiting implemented?" and retrieve ranked AST-aware code chunks via vector, BM25, or hybrid search.
- **Maps your architecture automatically.** Generates a dependency and cross-file call graph, detects circular dependencies, flags over-coupled modules, computes coupling scores, and surfaces dead-code candidates.
- **Scores every PR for risk.** Automatically queues ingested PRs, detects AST-backed breaking symbol changes and changed dependencies, scores risk (0–100), and generates technical summaries.
- **Quantifies contributor ownership.** Shows who owns which subsystems, calculates bus factor per directory, surfaces knowledge concentration risks, and charts 12-week commit trends.

---

## Architecture overview

```mermaid
flowchart TD
  Web["Next.js 16 Web UI"] --> API["Fastify 5 API"]
  API --> Queue["BullMQ Queues (Redis 7)"]
  Queue --> Worker["Dedicated Worker Process"]
  Worker --> Ingestion["Ingestion Worker (streaming tar)"]
  Worker --> Parser["AST Parser (ts-morph / tree-sitter)"]
  Worker --> Embedding["Embedding Worker"]
  Worker --> PR["PR Analysis Worker"]
  Worker --> Contrib["Contributor Analysis Worker"]
  Ingestion --> Data["(PostgreSQL 16, Redis 7, Qdrant, Elasticsearch 8)"]
  Parser --> Data
  Embedding --> Data
  PR --> Data
  Contrib --> Data
```

---

## Tech stack

| Layer                | Technology                                                                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language & Runtime   | TypeScript 5.9 (strict mode), Node.js 24 (`>=24 <25`)                                                                                                     |
| Linting & Formatting | Biome 2                                                                                                                                                   |
| Testing              | Vitest 5                                                                                                                                                  |
| API                  | Fastify 5 + Zod validation (`fastify-type-provider-zod`) + `@fastify/rate-limit` + `@fastify/swagger`                                                     |
| Queue                | BullMQ 6 + Redis 7 (separate worker process `dist/worker.js`)                                                                                             |
| Vector DB            | Qdrant (`@qdrant/js-client-rest`)                                                                                                                         |
| Keyword search       | Elasticsearch 8 (`code_analyzer` with `word_delimiter_graph` BM25)                                                                                        |
| Database             | PostgreSQL 16 + Prisma 6 (`prisma migrate`)                                                                                                               |
| AST parsing          | `ts-morph` (TypeScript, JavaScript), `tree-sitter` (Python, Go) + sliding-window fallback for other files                                                 |
| Embeddings           | OpenAI-compatible API: Google Gemini free tier (`gemini-embedding-001`), local Ollama (`nomic-embed-text`), or OpenAI (`text-embedding-3-small`)          |
| Reranking            | Local in-process `@huggingface/transformers` (`Xenova/ms-marco-MiniLM-L-6-v2`) with optional HuggingFace router fallback                                  |
| LLM                  | OpenAI-compatible API: Google Gemini free tier (`gemini-2.5-flash`), local Ollama (`qwen2.5-coder:7b`), OpenAI (`gpt-4o`), or deterministic diff fallback |
| Cache                | Redis (`ioredis`) with stale-while-revalidate                                                                                                             |
| Metrics              | Prometheus (`prom-client`) + `/metrics` dashboard                                                                                                         |
| Logging              | `pino` (structured JSON)                                                                                                                                  |
| Frontend             | Next.js 16 (App Router) + React 19 + Tailwind CSS + `@xyflow/react` + `@dagrejs/dagre` + `recharts`                                                       |
| Infra                | Docker + Docker Compose + Turborepo + pnpm 9 workspaces                                                                                                   |
| CI/CD                | GitHub Actions                                                                                                                                            |

---

## Core features

### Hybrid semantic code search

Three retrieval strategies available per query:

- **Vector search:** embeds the query and searches Qdrant by cosine similarity with `repoId`, `language`, and `filePattern` filters
- **BM25:** runs an Elasticsearch keyword search using a code-aware `word_delimiter_graph` analyzer (camelCase/snake_case splitting) with `repoId`, `language`, and `filePattern` filters
- **Hybrid + reranking:** uses Reciprocal Rank Fusion (RRF) to merge both result sets, then reranks the top 20 candidates with local `@huggingface/transformers` (`Xenova/ms-marco-MiniLM-L-6-v2`) or an optional HuggingFace router key

Chunking is AST-aware for **TypeScript, JavaScript, Python, and Go**: functions and classes become their own chunks, preserving semantic boundaries. All other non-binary text files fall back to sliding-window chunking so they remain searchable.

Example query:

```json
POST /api/v1/search
{
  "query": "where is rate limiting implemented?",
  "repoId": "clx...",
  "strategy": "hybrid",
  "filters": { "language": "typescript", "filePattern": "apps/api/*" }
}
```

### AST parsing engine

Every **TypeScript, JavaScript, Python, and Go** file is parsed after ingestion (`ts-morph` for TS/JS, `tree-sitter` for Python/Go). Extracted per file:

- All function and class declarations with line ranges (plus interfaces and Fastify/Express route declarations in TS/JS)
- Import and export statements (internal vs external, resolving NodeNext `.js` -> `.ts` ESM imports and `@/` aliases)
- Cross-file `call` and `import` `DependencyEdge` records

### Architecture intelligence

```
GET /api/v1/repos/:id/architecture
```

Returns a dependency + call graph as nodes + edges (rendered with `@xyflow/react` and `@dagrejs/dagre`), plus:

- Circular dependency list (DFS cycle detection)
- Over-coupled modules (files with `>15` dependents)
- Module coupling scores (`fanIn`, `fanOut`, instability-weighted score)
- Dead-code candidates (unimported files with exported symbols, excluding entrypoints and tests)

### PR intelligence

```
GET /api/v1/repos/:id/prs/:prId/intelligence
```

Automatically queued during repository ingestion (when `GITHUB_TOKEN` is set) and on `pull_request` webhooks, or on-demand via the UI with live polling:

- Concise technical summary (3–5 sentences via Gemini / Ollama / OpenAI, with a deterministic diff fallback when keyless)
- Risk score (0–100) based on: complexity, files touched, critical paths, dependency changes, and test coverage signals
- AST-backed breaking change detection (removed/renamed exported functions, classes, and interfaces)
- Changed dependency map (added/removed imports)

### Contributor analytics

```
GET /api/v1/repos/:id/bus-factor
GET /api/v1/repos/:id/contributors/:login/activity
```

- File ownership map from the latest 100 commits (a contributor with `>50%` of changes to a file owns it)
- Bus factor per top-level directory
- Knowledge concentration risk: `critical` (1 owner), `high` (2 owners), `medium` (`<=3` owners)
- Interactive 12-week commit activity trend chart per contributor (`recharts`)

### Async ingestion pipeline

Repositories are ingested through a 5-queue BullMQ pipeline running in the dedicated worker process:

```
repo-ingestion -> file-parsing -> embedding-generation
                               -> pr-analysis
                               -> contributor-analysis
```

Repository source is streamed as a single GitHub tarball (`tar-stream` + `zlib.createGunzip()`) with a 500 KB per-file cap, and deleted files are pruned from PostgreSQL, Qdrant, and Elasticsearch on re-sync. Individual file failures mark `indexStatus = "failed"` after 3 retry attempts so one bad file cannot stall the repository in `indexing` indefinitely.

All jobs are idempotent, retry-safe (3 attempts, exponential backoff), and failure-isolated.

---

## Historical retrieval evaluation baseline

The table below reflects the baseline measured locally on **August 13, 2026** (prior to the Elasticsearch `code_analyzer` and local `@huggingface/transformers` reranker upgrades) after indexing 122 files of this repository with `text-embedding-3-small` and 20 labeled developer-intent queries:

| Strategy     |  Recall@5 | Recall@10 |       MRR |   nDCG@10 | Mean latency | p95 latency |
| ------------ | --------: | --------: | --------: | --------: | -----------: | ----------: |
| BM25         |     35.0% |     55.0% |     0.197 |     0.279 |         21ms |        19ms |
| Vector       | **95.0%** | **95.0%** | **0.749** | **0.798** |        631ms |      1034ms |
| Hybrid (RRF) |     75.0% |     90.0% |     0.477 |     0.576 |        642ms |      1143ms |

See [`docs/benchmarks.md`](docs/benchmarks.md) for methodology, per-query results, and instructions to re-run `pnpm eval -- --repoId <your-repo-id>` against your live stack.

---

## Project structure

| Path                       | Purpose                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `apps/api`                 | Fastify 5 REST API (`src/index.ts`) and BullMQ worker entrypoint (`src/worker.ts`)              |
| `apps/web`                 | Next.js 16 + React 19 frontend                                                                  |
| `packages/shared`          | Shared constants, Redis/cache, Pino logger, Prometheus metrics, and utilities                   |
| `packages/db`              | Prisma 6 schema, migrations, and PostgreSQL client                                              |
| `packages/queue`           | BullMQ queue definitions and `WorkerBase`                                                       |
| `packages/ingestion`       | Streaming GitHub archive ingestion and Fastify webhook handler                                  |
| `packages/parser`          | AST parsing (`ts-morph`, `tree-sitter`) and dependency/coupling graph builder                   |
| `packages/retrieval`       | AST-aware chunking, Gemini/Ollama/OpenAI embeddings, Qdrant, Elasticsearch, and local reranking |
| `tests`                    | Vitest unit and Fastify integration tests                                                       |
| `docs`                     | Architecture, pipeline, OpenAPI, benchmark, and design documentation                            |
| `.github/workflows/ci.yml` | Biome lint, typecheck, Vitest, build, and Docker build jobs                                     |

---

## Getting started

### Prerequisites

- Docker + Docker Compose
- Node.js 24 (see [`.nvmrc`](.nvmrc))
- pnpm 9+

No API keys are required to index and BM25-search a public repository. Free AI providers are supported out of the box:

| Variable              | Required for                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| `GITHUB_TOKEN`        | Private repositories and full commit/PR/contributor analytics                                     |
| `GEMINI_API_KEY`      | Free-tier Google Gemini embeddings (`gemini-embedding-001`) and PR summaries (`gemini-2.5-flash`) |
| `OLLAMA_BASE_URL`     | 100% free local Ollama embeddings (`nomic-embed-text`) and PR summaries (`qwen2.5-coder:7b`)      |
| `OPENAI_API_KEY`      | Optional OpenAI embeddings and PR summaries                                                       |
| `RERANKER_PROVIDER`   | `local` (default, free in-process Transformers.js), `huggingface`, or `none`                      |
| `HUGGINGFACE_API_KEY` | Optional authenticated HuggingFace router reranking                                               |

### 1. Clone and install

```bash
git clone https://github.com/DevaanshKathuria/GitPulse.git
cd GitPulse
pnpm install
```

### 2. Configure environment

```bash
cp .env.example .env
# Add optional GEMINI_API_KEY / GITHUB_TOKEN or use local Ollama
```

### 3. Start infrastructure

```bash
docker compose up -d postgres redis qdrant elasticsearch
# Optional local Ollama container:
# docker compose --profile local-ai up -d ollama
```

### 4. Run database migrations

```bash
pnpm --filter @gitpulse/db prisma:migrate
```

### 5. Start API, workers, and web UI

```bash
pnpm dev
```

### 6. Open the UI

Visit [http://localhost:3000](http://localhost:3000), click "Add Repository", and paste any public GitHub URL.

### Fastest path: full Docker stack

```bash
docker compose up -d --build
```

Once the services are healthy, open [http://localhost:3000](http://localhost:3000) and add a public GitHub repository.

---

## API reference

| Method | Endpoint                                         | Description                                                     |
| ------ | ------------------------------------------------ | --------------------------------------------------------------- |
| GET    | `/health`                                        | Process health check                                            |
| GET    | `/metrics`                                       | Prometheus metrics exposition                                   |
| GET    | `/openapi.json`                                  | Live Fastify-generated OpenAPI JSON                             |
| POST   | `/api/v1/repos`                                  | Add a repository for indexing                                   |
| GET    | `/api/v1/repos`                                  | List all repositories with counts                               |
| GET    | `/api/v1/repos/:id`                              | Repository details + stats                                      |
| POST   | `/api/v1/repos/:id/sync`                         | Trigger incremental sync                                        |
| POST   | `/api/v1/search`                                 | Semantic / BM25 / hybrid code search                            |
| GET    | `/api/v1/repos/:id/architecture`                 | Dependency + call graph, cycles, coupling, dead-code candidates |
| GET    | `/api/v1/repos/:id/prs`                          | PR list ordered by risk score                                   |
| GET    | `/api/v1/repos/:id/prs/:prId/intelligence`       | Full PR analysis                                                |
| GET    | `/api/v1/repos/:id/contributors`                 | Contributor analytics                                           |
| GET    | `/api/v1/repos/:id/bus-factor`                   | Bus factor by directory                                         |
| GET    | `/api/v1/repos/:id/contributors/:login/activity` | 12-week commit trend                                            |
| POST   | `/webhooks/github`                               | GitHub webhook receiver (HMAC-SHA256 verified)                  |

---

## Testing, linting, and evaluation

Run linting, typechecking, and tests:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

The Vitest suite covers Fastify HTTP validation/routes, TAR stream extraction, ESM/TS/Python/Go AST parsing, dependency/coupling/dead-code graph computation, AST-aware chunking, RRF + reranking, PR intelligence, contributor bus-factor calculations, and Prometheus metric parsing.

### Retrieval evaluation

```bash
# Index a repo first, then run against its repoId
pnpm eval -- --repoId <your-repo-id>
```

Outputs a strategy comparison table and writes results to `docs/benchmarks.md`.

## Observability

A visual metrics dashboard is available in the web app at `/metrics`. Prometheus-compatible raw metrics remain available from the API at `/metrics`:

- `gitpulse_ingestion_jobs_total`: ingestion job count by status
- `gitpulse_ingestion_duration_seconds`: ingestion duration histogram
- `gitpulse_search_latency_seconds`: search latency by strategy
- `gitpulse_search_requests_total`: search request count by strategy
- `gitpulse_cache_hits_total` / `gitpulse_cache_misses_total`
- `gitpulse_queue_depth`: live queue depth per queue
- `gitpulse_worker_job_duration_seconds`: worker job duration by queue
- `gitpulse_embedding_batches_total`: embedding API batches processed

---

## Documentation

- [Architecture](docs/architecture.md): system design, component responsibilities, and data flow
- [Ingestion flow](docs/ingestion-flow.md): sequence diagram from repository creation to indexing
- [Retrieval pipeline](docs/retrieval-pipeline.md): chunking, RRF fusion, and reranking
- [Benchmarks](docs/benchmarks.md): evaluation methodology and results
- [OpenAPI specification](docs/openapi.yaml): HTTP API contract
- [Design decisions](docs/design-decisions.md): engineering tradeoffs and rationale
- [Contributing](CONTRIBUTING.md): local workflow and change guidelines

---

## License

MIT
