# GitPulse Ingestion Flow

```mermaid
sequenceDiagram
  participant User
  participant API as Fastify API
  participant Redis as Redis / BullMQ
  participant IngestWorker as Ingestion Worker
  participant GitHubAPI as GitHub API
  participant DB as PostgreSQL 16
  participant ParseWorker as File Parsing Worker
  participant EmbedWorker as Embedding Worker
  participant PRWorker as PR Analysis Worker
  participant ContribWorker as Contributor Worker
  participant Qdrant
  participant Elasticsearch

  User->>API: POST /api/v1/repos
  API->>DB: Create Repository and IngestionJob
  API->>Redis: Enqueue RepoIngestionJob
  Redis->>IngestWorker: Process job
  IngestWorker->>GitHubAPI: Fetch optional analytics + streaming source tarball
  GitHubAPI-->>IngestWorker: Repository data
  IngestWorker->>DB: Prune deleted files & upsert records/CodeFiles
  IngestWorker->>Qdrant: Delete chunks for pruned files
  IngestWorker->>Elasticsearch: Delete chunks for pruned files

  IngestWorker->>Redis: Enqueue FileParsingJob, PRAnalysisJob, ContributorAnalysisJob
  Redis->>ParseWorker: Process file
  ParseWorker->>DB: Store ASTNodes (incl. exports) and DependencyEdges (import + call)

  ParseWorker->>Redis: Enqueue EmbeddingJob
  Redis->>EmbedWorker: Process file chunks
  EmbedWorker->>Qdrant: Upsert vectors
  EmbedWorker->>Elasticsearch: Index keyword documents
  EmbedWorker->>DB: Upsert EmbeddingChunk & mark CodeFile indexed

  Redis->>PRWorker: Analyze PR diff + ASTNodes
  PRWorker->>DB: Save riskScore, breakingChanges, summary
  Redis->>ContribWorker: Compute ownership & directory bus factor
  ContribWorker->>DB: Save ownedFiles & contributorAnalytics
```
